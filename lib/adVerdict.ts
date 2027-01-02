// Per-ad verdicts for Meta Sales campaigns: one verdict, one action and a rupee amount per ad. Pure maths, no AI, no I/O.
// Callers: app/api/cron/ads-verdicts/route.ts (live) and scripts/ads-backtest.mjs (replays history through this same file).
// Purchases are too rare to judge one ad on, so add-to-carts decide and purchases confirm. Every ad is compared with the OTHER ads of its account on the SAME days.
import { act, type Insight } from "./adsReport.ts";

/** One ad on one day. d = day number (days since 1970). */
export type Day = { d: number; id: string; s: number; im: number; c: number; l: number; a: number; i: number; p: number; v: number };
export type AdInfo = { id: string; name: string; campaign: string; learning?: string; ageDays?: number };
export type V = "scale" | "stop" | "loser" | "nosales" | "worn" | "working" | "weak" | "average" | "early" | "idle";
export type Step = "clicks" | "views" | "carts" | "checkouts" | "purchases";
export type Judged = AdInfo & {
  v: V; score: number; sure: number; spend: number; carts: number; expected: number; purchases: number; roas?: number;
  stake: number; // rupees wasted (bad ads) or earned over average (good ads) in the window
  step?: Step; needs?: number; drop?: number;
};
export type Notice = { key: string; text: string; do: string };
export type Rules = { breakeven?: number; roas?: boolean; mute?: RegExp };

// Per-brand settings; key = text in the Meta ad account name. breakeven = ROAS at which a sale stops losing money (1 / gross margin).
// Unset breakeven = 1.0, which is too generous: it ignores product cost.
export const RULES: Record<string, Rules> = {
  michri: { mute: /^\s*TBC\b/i }, // "TBC | ..." campaigns are run by the client: compared against, never alerted
  veda: { roas: false }, // gifted product: purchases carry no value
};
export const rulesFor = (account: string): Rules => Object.entries(RULES).find(([k]) => account.toLowerCase().includes(k))?.[1] ?? {};

// Tuned by scripts/ads-backtest.mjs on 90 days to 2027-01-01. Re-run it before changing any of these.
export const W = 28, HALF_LIFE = 5, PRIOR = 8, HOLD = 2;
const MIN_BENCH = 10; // carts the other ads need before they are a fair yardstick
/** Share that should get through each step. ponytail: judgement calls from our own accounts' 28-day funnels, not industry data; tune per brand if they misfire. */
export const FLOOR: Partial<Record<Step, number>> = { views: 0.5, carts: 0.02, checkouts: 0.15, purchases: 0.2 };
const FROM = { clicks: "im", views: "c", carts: "l", checkouts: "a", purchases: "i" } as const;
const TO = { clicks: "c", views: "l", carts: "a", checkouts: "i", purchases: "p" } as const;

export const dayNo = (iso: string) => Math.floor(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 864e5);
export const toDay = (i: Insight): Day => ({
  d: dayNo(i.date_start!), id: i.ad_id!, s: +(i.spend ?? 0), im: +(i.impressions ?? 0), c: +(i.inline_link_clicks ?? 0), l: act(i, "landing_page_view"),
  a: act(i, "add_to_cart"), i: act(i, "initiate_checkout"), p: act(i, "purchase"), v: +(i.action_values?.find((x) => x.action_type === "purchase")?.value ?? 0),
});

// ---- Statistics ----
const lnGamma = (x: number) => {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.001208650973866179, -0.000005395239384953];
  const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  return -t + Math.log((2.5066282746310005 * c.reduce((s, k, j) => s + k / (x + 1 + j), 1.000000000190015)) / x);
};
/** Gamma(a, 1) CDF at x (regularised lower incomplete gamma): the chance a true rate lies below x. */
export function gammaP(a: number, x: number) {
  if (!(x > 0)) return 0;
  const k = Math.exp(-x + a * Math.log(x) - lnGamma(a));
  if (x < a + 1) { let t = 1 / a, s = t; for (let n = 1; n < 1000 && t > s * 1e-12; n++) s += t *= x / (a + n); return s * k; }
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) { const q = -i * (i - a); b += 2; d = 1 / (q * d + b || 1e-300); c = b + q / c || 1e-300; h *= d * c; if (Math.abs(d * c - 1) < 1e-12) break; }
  return 1 - k * h;
}
/** P(X <= k) for a Poisson count with mean m. */
export const poissonCdf = (k: number, m: number) => (k < 0 ? 0 : 1 - gammaP(k + 1, m));

type Key = "s" | "im" | "c" | "l" | "a" | "i" | "p" | "v";
const sum = (r: Day[], k: Key) => r.reduce((n, x) => n + x[k], 0);
/** What the ad got (got) against what the rest of the account would have got for the same `per` on the same days (want). halfLife 0 = all days count equally. */
export function compare(rows: Day[], id: string, t: number, k: Key, per: Key = "s", window = W, halfLife = 0) {
  const w = (d: number) => (halfLife ? 2 ** (-(t - d) / halfLife) : 1);
  const mine = rows.filter((r) => r.id === id && r.d > t - window && r.d <= t), on = new Set(mine.map((r) => r.d));
  let got = 0, base = 0, oGot = 0, oBase = 0;
  for (const r of mine) { got += w(r.d) * r[k]; base += w(r.d) * r[per]; }
  for (const r of rows) if (r.id !== id && on.has(r.d)) { oGot += w(r.d) * r[k]; oBase += w(r.d) * r[per]; }
  return { got, base, others: oGot, want: oBase ? (base * oGot) / oBase : 0 };
}
/** 1 = average. Small samples stay near 1; recent days count more. sure = chance the ad is truly worse than average. */
export function cartScore(rows: Day[], id: string, t: number) {
  const x = compare(rows, id, t, "a", "s", W, HALF_LIFE);
  return { score: (PRIOR + x.got) / (PRIOR + x.want), sure: gammaP(PRIOR + x.got, PRIOR + x.want) };
}
/** Chance that the ad's true ROAS beats break-even. Its sales rate is blended with its cart score, which predicts sales better than past sales do. */
export function roasOdds(rows: Day[], id: string, t: number, breakeven: number, score: number) {
  const x = compare(rows, id, t, "p"), acct = rows.filter((r) => r.d > t - W && r.d <= t), mine = acct.filter((r) => r.id === id);
  const allP = sum(acct, "p"); if (!allP || !x.base) return 0;
  const order = (sum(mine, "v") + 3 * (sum(acct, "v") / allP)) / (x.got + 3); // order value, pulled towards the account's
  const need = order ? (breakeven * x.base) / order : Infinity; // purchases needed to break even
  if (need === Infinity) return 0;
  return x.want ? 1 - gammaP(3 * score + x.got, ((3 + x.want) * need) / x.want) : 1 - gammaP(x.got + 0.5, need);
}
/** Click rate of the last 7 days against the 21 before: the drop (0.3 = 30% lower) when it is large and not luck, else undefined. */
export function wornOut(rows: Day[], id: string, t: number) {
  const g = (from: number, to: number) => { const r = rows.filter((x) => x.id === id && x.d > from && x.d <= to); return [sum(r, "im"), sum(r, "c")]; };
  const [i1, c1] = g(t - 7, t), [i0, c0] = g(t - 28, t - 7);
  if (i1 < 2000 || i0 < 2000 || c0 < 20) return undefined;
  const p = (c0 + c1) / (i0 + i1), z = (c1 / i1 - c0 / i0) / Math.sqrt(p * (1 - p) * (1 / i0 + 1 / i1)), drop = 1 - c1 / i1 / (c0 / i0);
  return z < -2 && drop >= 0.2 ? drop : undefined;
}

// ---- 1. Can we trust the data? 2. Is it the website? ----
const STEP_TEXT: Record<Step, string> = { clicks: "people who see the ad click", views: "clicks reach the page", carts: "page views add to cart", checkouts: "carts reach checkout", purchases: "checkouts become purchases" };
const STEP_FIX: Record<Step, string> = {
  clicks: "Refresh the hooks and images across the account.", views: "Check the link, page speed and the pixel's page-view event.", carts: "Fix the product page: price, offer, proof and photos. New ads will not solve this.",
  checkouts: "Check the cart: shipping cost, forced login, coupon box, broken button.", purchases: "Check the checkout: payment methods, COD, errors, delivery charges.",
};
const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

export function accountChecks(rows: Day[], t: number, opt: { shopify?: number; roas?: boolean } = {}) {
  const notices: Notice[] = [], siteSteps = new Set<Step>(), now = rows.filter((r) => r.d > t - W && r.d <= t), P = sum(now, "p");
  let roasOk = opt.roas !== false;
  const last3 = rows.filter((r) => r.d > t - 3 && r.d <= t);
  if (sum(last3, "c") >= 50 && !sum(last3, "l")) { notices.push({ key: "noviews", text: `${sum(last3, "c")} clicks in 3 days but no page views: link or tracking broken`, do: "Open an ad's link on a phone, then check the pixel in Events Manager." }); siteSteps.add("views").add("carts"); }

  const lastP = Math.max(t - 56, ...rows.filter((r) => r.p > 0 && r.d <= t).map((r) => r.d)), since = rows.filter((r) => r.d > lastP && r.d <= t), before = rows.filter((r) => r.d <= lastP);
  const closeRate = sum(before, "i") >= 10 ? Math.min(1, sum(before, "p") / sum(before, "i")) : FLOOR.purchases!;
  if (t - lastP >= 7 && sum(since, "i") * closeRate >= 3) { notices.push({ key: "nopurchases", text: `${sum(since, "i")} checkouts but no purchase for ${t - lastP} days`, do: "Place a test order, then check that the Purchase event fires." }); siteSteps.add("purchases"); }

  if (opt.shopify != null && P > opt.shopify * 1.1 + 2) { roasOk = false; notices.push({ key: "double", text: `Meta counts ${P} purchases, Shopify has only ${opt.shopify} orders: purchases are counted twice`, do: "Remove the duplicate pixel or Purchase event. ROAS is ignored until then." }); }
  if (P > 0 && !sum(now, "v")) { if (roasOk) notices.push({ key: "novalue", text: `${P} purchases carry no value, so ROAS cannot be read`, do: "Send value and currency with the Purchase event." }); roasOk = false; }

  for (const step of ["clicks", "views", "carts", "checkouts", "purchases"] as Step[]) {
    if (siteSteps.has(step)) continue;
    const [f, k, floor] = [FROM[step], TO[step], FLOOR[step]], n = sum(now, f), got = sum(now, k);
    // below the floor: clearly for the account as a whole AND for most ads that have enough volume, so one bad ad cannot blame the website
    const low = (r: Day[]) => floor! * sum(r, f) >= 5 && poissonCdf(sum(r, k), floor! * sum(r, f)) < 0.05;
    const big = [...new Set(now.map((r) => r.id))].map((id) => now.filter((r) => r.id === id)).filter((r) => floor && floor * sum(r, f) >= 5);
    const under = !!floor && low(now) && big.filter(low).length * 2 >= big.length;
    // dropped: last 14 days against the 42 before, only over ads that ran in both, so switching campaigns does not look like a broken website
    const a0 = rows.filter((r) => r.d > t - 14 && r.d <= t && r.s > 0), b0 = rows.filter((r) => r.d <= t - 14 && r.d > t - 56 && r.s > 0), [inA, inB] = [a0, b0].map((r) => new Set(r.map((x) => x.id)));
    const a = a0.filter((r) => inB.has(r.id)), b = b0.filter((r) => inA.has(r.id)), past = sum(b, f) ? sum(b, k) / sum(b, f) : 0, recent = sum(a, f) ? sum(a, k) / sum(a, f) : 0;
    const dropped = past <= 1.2 && sum(b, k) >= 20 && /* over 120% = the earlier step was not tracked properly then, so it is no baseline */ past * sum(a, f) >= 10 && recent < past * 0.6 && poissonCdf(sum(a, k), past * sum(a, f) * 0.8) < 0.05;
    if (!under && !dropped) continue;
    siteSteps.add(step);
    notices.push({ key: step, text: dropped ? `Only ${pct(recent)} of ${STEP_TEXT[step]}, down from ${pct(past)}, in the same ads across the account` : `Only ${pct(got / n)} of ${STEP_TEXT[step]}, across most ads (should be over ${pct(floor!)})`, do: STEP_FIX[step] });
  }
  return { notices, siteSteps, roasOk };
}

// ---- 3 and 4. One verdict per ad; the first match wins ----
export function judgeAd(ad: AdInfo, rows: Day[], t: number, o: { cut?: number; breakeven?: number; roasOk?: boolean; siteSteps?: Set<Step> } = {}): Judged {
  const { cut = 0.9, breakeven = 1, roasOk = true, siteSteps = new Set<Step>() } = o;
  const mine = rows.filter((r) => r.id === ad.id && r.d > t - W && r.d <= t), x = compare(rows, ad.id, t, "a"), { score, sure } = cartScore(rows, ad.id, t);
  const spend = sum(mine, "s"), purchases = sum(mine, "p"), learning = ad.learning === "LEARNING";
  const out = (v: V, more: Partial<Judged> = {}): Judged => ({ ...ad, v, score, sure, spend, carts: x.got, expected: x.want, purchases, roas: roasOk && spend ? sum(mine, "v") / spend : undefined, stake: Math.abs(spend * (1 - score)), ...more });

  if (!mine.some((r) => r.d >= t && r.s > 0)) return (ad.ageDays ?? 9) < 2 ? out("early") : out("idle");
  const drop = wornOut(rows, ad.id, t);
  if (x.others < MIN_BENCH) return drop ? out("worn", { drop }) : out("early"); // no fair yardstick: only its own past counts

  if (roasOk && !learning && purchases >= 3 && roasOdds(rows, ad.id, t, breakeven, score) >= 0.8) return out("scale");
  if (score < 0.8 && purchases < 3) {
    if (sure >= 0.95) return out("stop");
    if (sure >= cut && !learning) return out("loser");
  }
  const sales = compare(rows, ad.id, t, "p", "a"); // sales expected from the carts it got
  if (!purchases && sales.want >= 3 && !siteSteps.has("purchases") && !siteSteps.has("checkouts")) return out("nosales");
  if (drop && !siteSteps.has("clicks")) return out("worn", { drop });
  if (x.got >= 10 && x.got >= 1.5 * x.want && 1 - poissonCdf(x.got - 1, x.want) < 0.1) return out("working");
  if (score < 1) for (const step of ["clicks", "views", "carts"] as Step[]) { // a weak step only matters when the ad is below average overall
    const s = compare(rows, ad.id, t, TO[step], FROM[step]);
    if (!siteSteps.has(step) && s.want >= (step === "carts" ? 5 : 20) && s.got <= 0.6 * s.want && gammaP(PRIOR + s.got, PRIOR + s.want) >= 0.95) return out("weak", { step });
  }
  if (x.want >= 5) return out("average");
  return out("early", { needs: x.want ? Math.max(0, ((5 - x.want) * spend) / x.want) : undefined });
}

export function judgeAccount(ads: AdInfo[], rows: Day[], t: number, o: Rules & { cut?: number; shopify?: number } = {}) {
  const acct = accountChecks(rows, t, { shopify: o.shopify, roas: o.roas });
  return { ...acct, ads: ads.map((a) => judgeAd(a, rows, t, { cut: o.cut, breakeven: o.breakeven, roasOk: acct.roasOk, siteSteps: acct.siteSteps })) };
}

// ---- 5. Memory: should we post? ----
export type Call = { d: number; v: "red" | "green"; got?: number; want?: number; ok?: boolean | null }; // ok: null = could not be scored (paused or too little spend)
export type AdState = { v: V; since: number; pend?: V; n?: number; day: number; posted?: V; postedDay?: number; reminded?: boolean; calls: Call[] };
const RED = new Set<V>(["stop", "loser"]);
export const ACTION = new Set<V>(["scale", "stop", "loser", "nosales", "worn", "working", "weak"]);

/** Yesterday's memory + today's verdict -> new memory. A verdict counts once it has held HOLD days; running twice on one day changes nothing. */
export function remember(prev: AdState | undefined, v: V, day: number): AdState {
  const s: AdState = prev ? { ...prev, calls: [...prev.calls] } : { v: "early", since: day, day: day - 1, calls: [] };
  if (day <= s.day) return s;
  const gap = day - s.day > 2; s.day = day; // a missed run or two breaks the streak
  if (v === s.v) { s.pend = undefined; s.n = 0; return s; }
  s.n = v === s.pend && !gap ? (s.n ?? 0) + 1 : 1; s.pend = v;
  if (s.n < HOLD) return s;
  const was = s.v; Object.assign(s, { v, since: day, pend: undefined, n: 0 });
  if (!ACTION.has(v)) Object.assign(s, { posted: undefined, postedDay: undefined, reminded: false }); // recovered: a later relapse posts again
  const side = RED.has(v) ? "red" : v === "working" || v === "scale" ? "green" : null;
  if (side && !(side === "red" ? RED.has(was) : was === "working" || was === "scale")) s.calls.push({ d: day, v: side });
  return s;
}
/** "new" = post the verdict, "reminder" = still spending 3 days after we said stop (once), null = stay quiet. */
export function toPost(s: AdState, day: number, spending: boolean): "new" | "reminder" | null {
  if (ACTION.has(s.v) && s.v !== s.posted && !(s.posted === "stop" && s.v === "loser")) return "new";
  return RED.has(s.v) && s.posted && !s.reminded && spending && day - (s.postedDay ?? day) >= 3 ? "reminder" : null;
}
export const markPosted = (s: AdState, kind: "new" | "reminder", day: number): AdState => (kind === "new" ? { ...s, posted: s.v, postedDay: day, reminded: RED.has(s.posted ?? "early") ? s.reminded : false } : { ...s, reminded: true });

/** Was the call right? Scored on the 14 days after it, against the other ads on the same days. */
export function scoreCalls(calls: Call[], rows: Day[], id: string, t: number): Call[] {
  return calls.map((c) => {
    if (c.ok !== undefined || t < c.d + 14) return c;
    const x = compare(rows.filter((r) => r.d > c.d), id, c.d + 14, "a", "s", 14);
    return { ...c, got: x.got, want: x.want, ok: x.want < 1 ? null : c.v === "red" ? x.got < x.want : x.got > x.want };
  });
}
/** Hit rates, and the certainty a red needs: 90%, or 95% once fewer than 70% of the last 20 reds were right. */
export function selfCheck(calls: Call[]) {
  const done = calls.filter((c) => typeof c.ok === "boolean").sort((a, b) => a.d - b.d), red = done.filter((c) => c.v === "red"), green = done.filter((c) => c.v === "green"), last = red.slice(-20);
  const right = (a: Call[]) => a.filter((c) => c.ok).length;
  return { red: [right(red), red.length], green: [right(green), green.length], cut: last.length === 20 && right(last) < 14 ? 0.95 : 0.9 };
}

// ---- Hourly: things that cannot wait ----
export type Live = { spend: number; hour: number; avg7: number; budget?: number; active: number; status?: number; ads: { id: string; name: string; clicks: number; views: number; spend: number }[] };
export function urgent(a: Live, money: (n: number) => string): Notice[] {
  const out: Notice[] = [];
  if (a.avg7 > 0 && a.status != null && a.status !== 1) out.push({ key: "account", text: "The ad account is not active", do: "Check billing and account quality in Ads Manager." });
  else if (a.avg7 > 0 && a.active > 0 && !a.spend && a.hour >= 10) out.push({ key: "stopped", text: `Nothing spent today; a normal day is ${money(a.avg7)}`, do: "Check billing, budgets and ad set end dates." });
  const limit = a.budget ? a.budget * 1.8 : a.avg7 * 2.5; // Meta itself may go up to 75% over a daily budget on one day
  if (limit > 0 && a.spend > limit) out.push({ key: "overspend", text: `${money(a.spend)} spent today against a ${a.budget ? `daily budget of ${money(a.budget)}` : `normal day of ${money(a.avg7)}`}`, do: "Check for a wrong budget or a duplicated campaign." });
  const dead = a.ads.filter((x) => x.clicks >= 50 && !x.views);
  if (dead.length > 2) out.push({ key: "links", text: `${dead.length} ads have clicks but no page views today`, do: "The site or pixel is probably down. Open the store now." });
  else for (const x of dead) out.push({ key: `link:${x.id}`, text: `"${x.name}": ${x.clicks} clicks today, 0 page views, ${money(x.spend)} spent`, do: "Open the ad's link; pause it if the page is broken." });
  return out;
}

// ---- Weekly advice per account ----
export function budgetAdvice(rows: Day[], t: number, active: number, forPurchase: boolean): string[] {
  const now = rows.filter((r) => r.d > t - W && r.d <= t), carts = sum(now, "a") / 4, buys = sum(now, "p") / 4, out: string[] = [];
  if (forPurchase && buys < 50 && carts >= 50) out.push(`${buys.toFixed(0)} purchases a week is too few for Meta to learn from, but there are ${carts.toFixed(0)} carts. Test one ad set optimised for add to cart.`);
  const fits = Math.max(1, Math.floor(sum(now, "a") / 5)); // each ad needs the spend of about 5 carts per 28 days to be judged
  if (carts > 0 && active > fits) out.push(`${active} ads are on, but the spend can only test about ${fits}. Turn off the weakest.`);
  return out;
}

// ---- Slack layout ----
export const LABEL: Record<V, string> = { scale: "💰 Scale", stop: "🔴 Stop", loser: "🔴 Likely loser", nosales: "🟡 Carts but no sales", worn: "🟡 Worn out", working: "🟢 Working", weak: "🟡 Weak step", average: "⚫ Average", early: "⚪ Too early", idle: "⏸️ Not delivering" };
export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); // ad names are free text: no accidental <!channel>
export const moneyFmt = (currency: string) => { const f = new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }); return (n: number) => f.format(n); };
const n1 = (n: number) => (n >= 10 || Number.isInteger(n) ? n.toFixed(0) : n.toFixed(1));

export function explain(j: Judged, money: (n: number) => string, breakeven = 1): [why: string, todo: string] {
  const carts = `${money(j.spend)} spent, ${j.carts} cart${j.carts === 1 ? "" : "s"}. Other ads would have got about ${n1(j.expected)}.`, roas = j.roas != null ? ` ROAS ${j.roas.toFixed(2)}.` : "";
  switch (j.v) {
    case "scale": return [`${money(j.spend)} spent, ${j.purchases} purchases.${roas} Very likely above break-even (${breakeven}).`, "Raise its budget by 20%, then check again in 3 days."];
    case "stop": return [`${carts} ${Math.floor(j.sure * 100)}% sure it is below average.`, "Pause it."];
    case "loser": return [`${carts} ${Math.floor(j.sure * 100)}% sure it is below average.`, "Cut its budget by half or replace the creative."];
    case "nosales": return [`${carts} None of them bought.`, "Check that price, offer and audience match what the ad promises."];
    case "worn": return [`Click rate fell ${Math.round((j.drop ?? 0) * 100)}% against its previous 3 weeks.`, "Make a new version of this ad."];
    case "working": return [`${carts}${roas}${j.roas != null && j.roas < breakeven ? " Best here, but still losing money." : ""}`, "Keep it running and make variations of it."];
    case "weak": return [carts, { clicks: "Few people click: change the hook or image.", views: "Clicks do not reach the page: fix the link or page speed.", carts: "Visitors do not add to cart: match the ad to the product page, or improve the offer." }[j.step as "clicks" | "views" | "carts"]];
    case "average": return [carts, "Leave it alone."];
    case "early": return [j.needs ? `${money(j.spend)} spent. Needs about ${money(j.needs)} more to judge.` : `${money(j.spend)} spent. Not enough carts in the account to judge it fairly.`, "Wait."];
    case "idle": return ["Switched on, but it spent nothing yesterday.", "Meta prefers other ads here: turn it off, or give it its own ad set."];
  }
}

export type Item = { j: Judged; was?: V; kind: "new" | "reminder"; lost?: number };
export type Brand = { name: string; currency: string; breakeven?: number; items: Item[]; notices: Notice[]; all: Judged[]; advice?: string[] };
type Block = { type: string; text?: { type: string; text: string }; elements?: { type: string; text: string }[] };
const sec = (text: string): Block => ({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 2990) } });
/** Slack allows 50 blocks per post. */
const split = (title: string, blocks: Block[]) => Array.from({ length: Math.ceil(blocks.length / 45) }, (_, i) => ({ text: title, blocks: [{ type: "header", text: { type: "plain_text", text: title } }, ...blocks.slice(i * 45, i * 45 + 45)] as Block[] }));

/** Where money taken from red ads should go. */
export function moveTo(all: Judged[]) {
  const good = (["scale", "working"] as V[]).map((v) => all.filter((j) => j.v === v).sort((a, b) => b.score - a.score)).find((a) => a.length);
  return good ? `Move that money to: ${good.slice(0, 2).map((j) => `"${esc(j.name)}"`).join(" or ")}.` : "No ad here has earned more money yet: make new creatives.";
}
export function dailyMessages(brands: Brand[]) {
  const blocks: Block[] = [];
  for (const b of brands.filter((x) => x.items.length || x.notices.length)) {
    const m = moneyFmt(b.currency); blocks.push(sec(`*${esc(b.name)}*`));
    for (const n of b.notices) blocks.push(sec(`⚠️ *${esc(n.text)}*\n*Do:* ${esc(n.do)}`));
    for (const { j, was, kind, lost } of [...b.items].sort((x, y) => y.j.stake - x.j.stake)) {
      const [why, todo] = explain(j, m, b.breakeven), head = `*${esc(j.name)}* · ${esc(j.campaign)}`;
      blocks.push(sec(kind === "reminder" ? `${LABEL[j.v]} · ${head}\nStill running. About ${m(lost ?? 0)} wasted since we flagged it.\n*Do:* ${todo}` : `${LABEL[j.v]}${was && was !== "early" ? ` (was ${LABEL[was].slice(LABEL[was].indexOf(" ") + 1)})` : ""} · ${head}\n${why}\n*Do:* ${todo}`));
    }
    if (b.items.some((i) => RED.has(i.j.v))) blocks.push(sec(moveTo(b.all)));
  }
  return blocks.length ? split("Ad verdicts: what changed", blocks) : [];
}
export function weeklyMessages(brands: Brand[], check: ReturnType<typeof selfCheck>) {
  const blocks: Block[] = [];
  for (const b of brands.filter((x) => x.all.length)) {
    const m = moneyFmt(b.currency), red = b.all.filter((j) => RED.has(j.v)), order = Object.keys(LABEL);
    blocks.push(sec(`*${esc(b.name)}* · ${red.length} of ${b.all.length} ads are red, about ${m(red.reduce((n, j) => n + j.stake, 0))} wasted in 28 days`));
    for (const n of b.notices) blocks.push(sec(`⚠️ ${esc(n.text)}. *Do:* ${esc(n.do)}`));
    const lines = [...b.all].sort((x, y) => order.indexOf(x.v) - order.indexOf(y.v) || y.spend - x.spend).map((j) => `${LABEL[j.v]} · ${esc(j.name.slice(0, 60))} · ${m(j.spend)} · carts ${j.carts} · sales ${j.purchases}`);
    for (let i = 0; i < lines.length; i += 20) blocks.push(sec(lines.slice(i, i + 20).join("\n")));
    if (red.length) blocks.push(sec(moveTo(b.all)));
    for (const a of b.advice ?? []) blocks.push(sec(`💡 ${a}`));
  }
  const [rr, rn] = check.red, [gr, gn] = check.green;
  blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: rn + gn ? `How often we were right: 🔴 ${rr} of ${rn}, 🟢 ${gr} of ${gn}. Red needs ${check.cut * 100}% certainty.` : "No verdict is 14 days old yet, so there is no hit rate." }] });
  return split("Ad verdicts: weekly list", blocks);
}
export const urgentMessages = (list: { name: string; notices: Notice[] }[]) => (list.length ? split("Ads: needs a look now", list.flatMap((a) => a.notices.map((n) => sec(`🚨 *${esc(a.name)}* · ${esc(n.text)}\n*Do:* ${esc(n.do)}`)))) : []);
