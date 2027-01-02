// Meta Ads daily report -> Slack Block Kit. Pure maths + layout: app/api/cron/ads-report/route.ts fetches the numbers. No AI anywhere;
// the three insight cards are fixed rules over the same numbers.
export type Insight = {
  ad_id?: string; campaign_name?: string; action_values?: { action_type: string; value: string }[];
  ad_name?: string; spend?: string; impressions?: string; reach?: string; frequency?: string;
  inline_link_clicks?: string; clicks?: string; date_start?: string; date_stop?: string; campaign_id?: string; objective?: string; actions?: { action_type: string; value: string }[];
  outbound_clicks_ctr?: { action_type: string; value: string }[]; // Meta's own "Outbound CTR", already a percent
  purchase_roas?: { action_type: string; value: string }[]; // Meta's own "Purchase ROAS" (purchase value / spend)
};
export type Row = { name: string; spend: number; impr: number; linkClicks: number; clicks: number; lpv: number; atc: number; chk: number };
export type Report = {
  account: string; currency: string; date: string; // date = YYYY-MM-DD, the day being reported
  spend: number; impr: number; reach: number; frequency: number; atc: number; checkouts: number; purchases: number; // account level
  ads: Row[];
};

export const act = (i: Insight | undefined, type: string) => Number(i?.actions?.find((a) => a.action_type === type)?.value ?? 0);
const toRow = (i: Insight): Row => ({
  name: i.ad_name ?? "(unnamed)", spend: +(i.spend ?? 0), impr: +(i.impressions ?? 0), linkClicks: +(i.inline_link_clicks ?? 0),
  clicks: +(i.clicks ?? 0), lpv: act(i, "landing_page_view"), atc: act(i, "add_to_cart"), chk: act(i, "initiate_checkout"),
});

/** Meta's raw account-level + ad-level insight rows -> Report. `total` is undefined when the account had no delivery. */
export function toReport(acct: { name: string; currency: string }, total: Insight | undefined, ads: Insight[], date: string): Report {
  return {
    account: acct.name, currency: acct.currency, date,
    spend: +(total?.spend ?? 0), impr: +(total?.impressions ?? 0), reach: +(total?.reach ?? 0), frequency: +(total?.frequency ?? 0),
    atc: act(total, "add_to_cart"), checkouts: act(total, "initiate_checkout"), purchases: act(total, "purchase"),
    ads: ads.map(toRow).filter((r) => r.spend > 0 || r.impr > 0),
  };
}

const sum = (a: Row[], k: Exclude<keyof Row, "name">) => a.reduce((s, r) => s + r[k], 0);
const div = (a: number, b: number) => (b ? a / b : 0);
const n0 = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const n2 = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n: number) => `${n.toFixed(2)}%`;
const plural = (n: number, w: string) => `${n0(n)} ${w}${n === 1 ? "" : "s"}`;
const MAX_ROWS = 15; // keeps the code block under Slack's 3000-char limit; the Total row still covers every ad

export function slackMessage(r: Report) {
  const sym = new Intl.NumberFormat("en", { style: "currency", currency: r.currency }).formatToParts(0).find((p) => p.type === "currency")?.value ?? r.currency;
  const m = (n: number) => sym + n2(n);
  const d = new Date(`${r.date}T00:00:00Z`);
  const when = `${d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })}, ${d.getUTCDate()} ${d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}`;
  const title = "Seore Meta Ads: daily report";
  const head = [
    { type: "header", text: { type: "plain_text", text: title } },
    { type: "context", elements: [{ type: "mrkdwn", text: `${when} · Account: ${r.account}` }] },
  ];
  if (!r.ads.length) return { text: `${title} - no ad delivery on ${when}`, blocks: [...head, { type: "section", text: { type: "mrkdwn", text: "No ad delivery on this day." } }] };

  const ads = [...r.ads].sort((a, b) => b.spend - a.spend);
  const cards: [string, string][] = [
    ["Amount spent", m(r.spend)], ["Reach", n0(r.reach)], ["Frequency", n2(r.frequency)], ["CPM", m(div(r.spend, r.impr) * 1000)],
    ["Add to cart", n0(r.atc)], ["Checkouts", n0(r.checkouts)], ["Purchases", r.purchases ? n0(r.purchases) : "None"],
  ];

  type Cell = Pick<Row, "spend" | "impr" | "linkClicks" | "clicks" | "lpv" | "atc">;
  const cells = (name: string, x: Cell) => [
    name.length > 22 ? `${name.slice(0, 21)}…` : name, n2(x.spend), n0(x.impr), n2(div(x.spend, x.impr) * 1000), n0(x.linkClicks), n2(div(x.spend, x.linkClicks)),
    pct(div(x.linkClicks, x.impr) * 100), n0(x.clicks), pct(div(x.clicks, x.impr) * 100), n0(x.lpv), x.lpv ? n2(x.spend / x.lpv) : "n/a", n0(x.atc),
  ];
  const total = cells("Total", { spend: sum(ads, "spend"), impr: sum(ads, "impr"), linkClicks: sum(ads, "linkClicks"), clicks: sum(ads, "clicks"), lpv: sum(ads, "lpv"), atc: r.atc });
  const table = [
    ["Ad", `Spend ${sym}`, "Impr.", `CPM ${sym}`, "Link clicks", `CPC ${sym}`, "Link CTR", "All clicks", "All CTR", "LPV", `${sym}/LPV`, "ATC"],
    ...ads.slice(0, MAX_ROWS).map((a) => cells(a.name, a)),
  ];
  const w = table[0].map((_, c) => Math.max(...[...table, total].map((row) => row[c].length)));
  const fmt = (row: string[]) => row.map((v, c) => (c ? v.padStart(w[c]) : v.padEnd(w[c]))).join("  ");
  const rule = "-".repeat(w.reduce((s, x) => s + x + 2, -2));
  const more = ads.length > MAX_ROWS ? [`+${ads.length - MAX_ROWS} more ads (included in Total)`] : [];
  const grid = [...table.map(fmt), ...more, rule, fmt(total)].join("\n");

  // The three insight cards: fixed rules, same numbers as the table.
  const byClicks = [...ads].sort((a, b) => b.linkClicks - a.linkClicks);
  const [tClicks, tLpv] = [total[4], total[9]].map((s) => Number(s.replace(/,/g, "")));
  const top = byClicks[0], rest = byClicks.slice(2);
  const best = [...ads].filter((a) => a.linkClicks >= 5).sort((a, b) => div(b.linkClicks, b.impr) - div(a.linkClicks, a.impr))[0]; // >=5 clicks so 1 click of 1 impression can't win
  const insights: [string, string][] = [];
  if (tClicks) insights.push([tLpv / tClicks < 0.5 ? "Clicks are not reaching the site" : "Clicks are reaching the site", `${plural(tClicks, "link click")} gave ${plural(tLpv, "landing page view")}. ${top.name} had ${n0(top.linkClicks)} clicks and ${plural(top.lpv, "view")}.`]);
  if (rest.length) insights.push(["Where the views came from", `The other ${rest.length} ads spent ${m(sum(rest, "spend"))} for ${plural(sum(rest, "linkClicks"), "link click")} and ${plural(sum(rest, "lpv"), "landing page view")}.`]);
  if (best) insights.push(["Strongest creative", `${best.name}: ${pct(div(best.linkClicks, best.impr) * 100)} link CTR, ${plural(best.lpv, "view")}${best.lpv ? ` at ${m(best.spend / best.lpv)} each` : ""} and ${plural(best.atc, "add to cart")}.`]);

  const lostAtc = r.atc - sum(ads, "atc"), lostChk = r.checkouts - sum(ads, "chk");
  const lost = [lostAtc > 0 && plural(lostAtc, "add to cart"), lostChk > 0 && plural(lostChk, "checkout")].filter(Boolean).join(" and ");
  const foot = `LPV = landing page views. ATC = add to cart.${lost ? ` ${lost} ${lostAtc > 0 && lostChk > 0 ? "are" : lostAtc === 1 || lostChk === 1 ? "is" : "are"} not tied to the ad rows shown.` : ""}`;

  return {
    text: `${title} - ${when}: ${m(r.spend)} spent`,
    blocks: [
      ...head,
      { type: "section", fields: cards.map(([k, v]) => ({ type: "mrkdwn", text: `*${k}*\n${v}` })) },
      { type: "section", text: { type: "mrkdwn", text: `\`\`\`${grid}\`\`\`` } },
      ...insights.map(([k, v]) => ({ type: "section", text: { type: "mrkdwn", text: `*${k}*\n${v}` } })),
      { type: "context", elements: [{ type: "mrkdwn", text: foot }] },
    ],
  };
}

// ---- Compact view: one row per brand (ad account), seven numbers each. This is what the cron route posts. ----
export type Brand = { name: string; currency: string; date: string; to: string; spend: number; reach: number; frequency: number; atc: number; checkouts: number; purchases: number; outCtr: number; roas: number; shopify?: number }; // shopify = orders the brand's Shopify store took in the period (undefined = no store linked)

/** Meta campaign objectives that count as "Sales" (the newer OUTCOME_SALES plus the two legacy ones that old campaigns still carry). */
export const SALES_OBJECTIVES = new Set(["OUTCOME_SALES", "CONVERSIONS", "PRODUCT_CATALOG_SALES"]);

/** Account-level insight row -> Brand. `t` is undefined when the account had no delivery. */
export function toBrand(acct: { name: string; currency: string }, t: Insight | undefined, date: string): Brand {
  return {
    name: acct.name.trim(), currency: acct.currency, date: t?.date_start ?? date, to: t?.date_stop ?? t?.date_start ?? date,
    spend: +(t?.spend ?? 0), reach: +(t?.reach ?? 0), frequency: +(t?.frequency ?? 0),
    atc: act(t, "add_to_cart"), checkouts: act(t, "initiate_checkout"), purchases: act(t, "purchase"), outCtr: +(t?.outbound_clicks_ctr?.[0]?.value ?? 0),
    roas: +(t?.purchase_roas?.[0]?.value ?? 0),
  };
}

export function summaryMessage(brands: Brand[], kind: "daily" | "weekly" | "monthly" = "daily") {
  const title = `Seore Meta Ads: ${kind} report · Sales campaigns`;
  const day = (s: string, weekday = true) => {
    const d = new Date(`${s}T00:00:00Z`), u = { timeZone: "UTC" } as const;
    return `${weekday ? `${d.toLocaleDateString("en-US", { weekday: "short", ...u })} ` : ""}${d.getUTCDate()} ${d.toLocaleDateString("en-US", { month: "short", ...u })}`;
  };
  const ref = brands.find((b) => b.spend > 0) ?? brands[0], today = new Date().toISOString().slice(0, 10);
  const [from, to] = [ref?.date ?? today, ref?.to ?? ref?.date ?? today];
  const year = from.slice(0, 4);
  const when = from === to ? `${day(from)} ${year}` : `${day(from)} – ${day(to)} ${year}`;
  const live = brands.filter((b) => b.spend > 0).sort((a, b) => b.spend - a.spend);
  const idle = brands.filter((b) => b.spend <= 0).map((b) => b.name);
  const head = [
    { type: "header", text: { type: "plain_text", text: title } },
    { type: "context", elements: [{ type: "mrkdwn", text: `${when} · ${live.length} of ${brands.length} accounts delivering` }] },
  ];
  const idleNote = idle.length ? [{ type: "context", elements: [{ type: "mrkdwn", text: `No Sales-campaign delivery: ${idle.join(", ")}` }] }] : [];
  if (!live.length) return { text: `${title} - no Sales-campaign delivery ${when}`, blocks: [...head, ...idleNote] };

  const sym = (c: string) => new Intl.NumberFormat("en", { style: "currency", currency: c }).formatToParts(0).find((p) => p.type === "currency")?.value ?? c;
  const table = [
    ["Brand", "Spend", "Reach", "Freq.", "ATC", "Checkouts", "Purchases", "Purch. (Shopify)", "ROAS", "Outbound CTR"],
    ...live.map((b) => [
      b.name.length > 28 ? `${b.name.slice(0, 27)}…` : b.name, sym(b.currency) + n2(b.spend), n0(b.reach), n2(b.frequency), n0(b.atc), n0(b.checkouts), n0(b.purchases), b.shopify == null ? "-" : n0(b.shopify),
      b.roas ? `${n2(b.roas)}x` : "-", pct(b.outCtr),
    ]),
  ];
  const w = table[0].map((_, c) => Math.max(...table.map((row) => row[c].length)));
  const grid = table.map((row) => row.map((v, c) => (c ? v.padStart(w[c]) : v.padEnd(w[c]))).join("  ")).join("\n");
  return {
    text: `${title} - ${when}: ${live.length} accounts delivering`,
    blocks: [...head, { type: "section", text: { type: "mrkdwn", text: `\`\`\`${grid}\`\`\`` } }, ...idleNote],
  };
}

// ---- Rejected-ad alert (app/api/cron/ads-rejected): one Slack post per ad that Meta disapproves. ----
export type RejectedAd = { id: string; name?: string; updated_time?: string; effective_status?: string; issues_info?: { error_summary?: string; error_message?: string }[]; campaign?: { name?: string }; ad_review_feedback?: Record<string, Record<string, string> | string> };

const isRejectIssue = (i: { error_summary?: string; error_message?: string }) => /review rejected|disapprov|rejected in its latest review/i.test(`${i.error_summary} ${i.error_message}`);
/** A rejected ad shows up as DISAPPROVED, or as WITH_ISSUES whose issue says the review rejected it (what Ad 3 did). Other WITH_ISSUES (processing errors, payment) are not rejections. */
export const isRejected = (a: RejectedAd) => a.effective_status === "DISAPPROVED" || (a.issues_info ?? []).some(isRejectIssue);

/** Meta's ad_review_feedback ({global: {"<policy>": "<why>"}, placement_specific: {...}}) -> readable reason lines. */
export function rejectReasons(a: RejectedAd): string[] {
  const out: string[] = (a.issues_info ?? []).filter(isRejectIssue).map((i) => i.error_message ?? i.error_summary ?? "");
  for (const v of Object.values(a.ad_review_feedback ?? {})) {
    if (typeof v === "string") out.push(v);
    else for (const [k, why] of Object.entries(v ?? {})) out.push(why && why !== k ? `${k}: ${why}` : k);
  }
  return [...new Set(out)];
}

/** Slack user ids paged on every rejected ad: Mayank, Shreya, Harshita. */
export const ALERT_MENTIONS = ["U0C5ZUPP7GU", "U0C3HHDK8RH", "U0C6JBK8PL5"];

export function rejectedMessage(account: string, a: RejectedAd) {
  const acct = account.replace(/^act_/, ""), why = rejectReasons(a);
  const tag = ALERT_MENTIONS.map((u) => `<@${u}>`).join(" "), text = `:rotating_light: ${tag} Meta rejected an ad: ${a.name ?? a.id} (${account})`;
  const url = `https://adsmanager.facebook.com/adsmanager/manage/ads?act=${acct}&selected_ad_ids=${a.id}`;
  return {
    text,
    blocks: [
      { type: "header", text: { type: "plain_text", text: "Ad rejected by Meta" } },
      { type: "section", text: { type: "mrkdwn", text: tag } },
      { type: "section", fields: [
        { type: "mrkdwn", text: `*Ad*\n${a.name ?? "(unnamed)"}` }, { type: "mrkdwn", text: `*Ad ID*\n${a.id}` },
        { type: "mrkdwn", text: `*Account*\n${account}` }, { type: "mrkdwn", text: `*Campaign*\n${a.campaign?.name ?? "-"}` },
      ] },
      { type: "section", text: { type: "mrkdwn", text: `*Why*\n${why.length ? why.join("\n") : "Meta gave no reason; open the ad in Ads Manager."}` } },
      { type: "section", text: { type: "mrkdwn", text: `<${url}|Open in Ads Manager> to edit the ad or request a review.` } },
    ],
  };
}
