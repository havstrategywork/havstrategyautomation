import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/access/api/cron-guard";
import { graphGet } from "@/lib/access/integrations/meta/graph-client";
import { db } from "@/lib/db";
import { notify } from "@/lib/notify";
import { shopifyOrders, shopifyStores } from "@/lib/shopifyOrders";
import { act, SALES_OBJECTIVES, type Insight } from "@/lib/adsReport";
import { budgetAdvice, dailyMessages, dayNo, judgeAccount, markPosted, moneyFmt, remember, rulesFor, scoreCalls, selfCheck, toDay, toPost, urgent, urgentMessages, weeklyMessages, type AdInfo, type Brand, type Item, type Notice } from "@/lib/adVerdict";

// cron-job.org hits this with `Authorization: Bearer $CRON_SECRET`. All the rules live in lib/adVerdict.ts; this file only fetches, remembers and posts. It never changes anything in Meta.
//   (default)      daily 10:00 IST: one verdict per ad, posts only what changed; on Mondays also the full list with our hit rate
//   ?job=hourly    every hour: overspending, stopped accounts, clicks without page views
//   ?weekly=1      force the Monday list    ?dry=1  return the messages; no Slack, no database writes
// TEST MODE until ADS_VERDICTS_LIVE=true: verdicts are remembered (so they can be scored) but nothing goes to Slack; the response holds what it would have posted.
export const maxDuration = 60;
type Acct = { id: string; name: string; currency: string; timezone_name: string; account_status: number };
type Ad = { id: string; name: string; created_time: string; campaign?: { name: string; objective: string }; adset?: { optimization_goal?: string; learning_stage_info?: { status?: string }; promoted_object?: { custom_event_type?: string } } };
type Budget = { daily_budget?: string };
const ACTIVE = JSON.stringify(["ACTIVE"]);
const isoDay = (d: number) => new Date(d * 864e5).toISOString().slice(0, 10);

/** Every page of a Graph API list; throws with Meta's message, so half-read data is never judged. */
async function all<T>(path: string, params: Record<string, string>): Promise<T[]> {
  const out: T[] = [];
  for (let after = ""; ; ) {
    const r = await graphGet<{ data: T[]; paging?: { next?: string; cursors?: { after?: string } } }>(path, { ...params, ...(after && { after }), access_token: process.env.META_ADS_TOKEN! });
    if (!r.ok) throw new Error(r.error ?? "Meta request failed");
    out.push(...(r.data?.data ?? []));
    after = (r.data?.paging?.next && r.data.paging.cursors?.after) || "";
    if (!after) return out;
  }
}

async function post(messages: object[]): Promise<boolean> {
  for (const m of messages) {
    const r = await fetch(process.env.SLACK_ADS_WEBHOOK_URL!, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(m), signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!r?.ok) return false;
  }
  return true;
}

export async function GET(req: Request) {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  if (!process.env.META_ADS_TOKEN || !process.env.SLACK_ADS_WEBHOOK_URL) return NextResponse.json({ error: "Set META_ADS_TOKEN and SLACK_ADS_WEBHOOK_URL." }, { status: 503 });
  const q = new URL(req.url).searchParams, dry = q.has("dry"), live = process.env.ADS_VERDICTS_LIVE === "true" && !dry;
  const skip = (process.env.META_ADS_SKIP ?? "nuume").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  const failed: string[] = [];
  let accounts: Acct[];
  try { accounts = (await all<Acct>("/me/adaccounts", { fields: "name,currency,timezone_name,account_status", limit: "100" })).filter((a) => !skip.some((s) => a.name.toLowerCase().includes(s))); }
  catch (e) { await notify("Ad verdicts failed", (e as Error).message); return NextResponse.json({ error: (e as Error).message }, { status: 502 }); }

  const messages = q.get("job") === "hourly" ? await hourly(accounts, { dry, live, failed }) : await daily(accounts, { dry, live, failed, weekly: q.has("weekly") });
  if (failed.length && !dry) await notify("Ad verdicts: some steps failed", failed.join("\n"));
  return NextResponse.json({ ok: !failed.length, mode: dry ? "dry" : live ? "live" : "test", failed, messages }, { status: failed.length ? 502 : 200 });
}

async function daily(accounts: Acct[], o: { dry: boolean; live: boolean; failed: string[]; weekly: boolean }) {
  const d = await db(), docs = await d.adVerdicts.find().toArray(), mem = new Map(docs.map((x) => [x._id, x])), check = selfCheck(docs.flatMap((x) => x.calls));
  const stores = shopifyStores();
  const done = await Promise.all(accounts.map(async (a) => {
    try {
      const t = dayNo(new Date().toLocaleDateString("en-CA", { timeZone: a.timezone_name })) - 1; // the account's own yesterday: today is never judged half-way
      const rules = rulesFor(a.name), store = Object.entries(stores).find(([k]) => a.name.toLowerCase().includes(k.toLowerCase()))?.[1];
      const insights = (from: number, to: number) => all<Insight>(`/${a.id}/insights`, { level: "ad", fields: "ad_id,ad_name,campaign_name,objective,spend,impressions,inline_link_clicks,actions,action_values", time_range: JSON.stringify({ since: isoDay(from), until: isoDay(to) }), time_increment: "1", limit: "500" });
      const [now, past, ads, shopify] = await Promise.all([
        insights(t - 27, t), insights(t - 55, t - 28),
        all<Ad>(`/${a.id}/ads`, { fields: "name,created_time,campaign{name,objective},adset{optimization_goal,learning_stage_info,promoted_object}", effective_status: ACTIVE, limit: "100" }),
        store ? shopifyOrders(store, isoDay(t - 27), isoDay(t)).catch((e) => { o.failed.push(`${a.name} Shopify: ${(e as Error).message}`); return undefined; }) : undefined,
      ]);
      const rows = [...now, ...past].filter((r) => SALES_OBJECTIVES.has(r.objective ?? "")).map(toDay), on = ads.filter((x) => SALES_OBJECTIVES.has(x.campaign?.objective ?? ""));
      if (on.length && rows.some((r) => r.d === t - 1) && !rows.some((r) => r.d === t)) throw new Error("no numbers for yesterday yet; kept the last verdicts");
      const info: AdInfo[] = on.map((x) => ({ id: x.id, name: x.name, campaign: x.campaign!.name, learning: x.adset?.learning_stage_info?.status, ageDays: t - dayNo(x.created_time) }));
      const j = judgeAccount(info, rows, t, { ...rules, cut: check.cut, shopify }), muted = (campaign: string) => !!rules.mute?.test(campaign);
      const items: Item[] = [], next = j.ads.map((x) => {
        const was = mem.get(x.id), s = remember(was, x.v, t), kind = muted(x.campaign) ? null : toPost(s, t, x.v !== "idle");
        if (kind) { // the message must match the verdict that held, so a wobble today waits for tomorrow
          if (x.v === s.v) items.push({ j: x, was: was?.posted, kind, lost: kind === "reminder" ? Math.max(0, rows.filter((r) => r.id === x.id && r.d > s.postedDay!).reduce((n, r) => n + r.s, 0) * (1 - x.score)) : undefined });
        }
        return { _id: x.id, account: a.id, name: x.name, campaign: x.campaign, ...s, calls: scoreCalls(s.calls, rows, x.id, t) };
      });
      // ads switched off since: still score their last calls
      const off = docs.filter((x) => x.account === a.id && !next.some((n) => n._id === x._id) && x.calls.some((c) => c.ok === undefined)).map((x) => ({ ...x, calls: scoreCalls(x.calls, rows, x._id, t) }));
      const forPurchase = on.some((x) => x.adset?.optimization_goal === "OFFSITE_CONVERSIONS" && x.adset.promoted_object?.custom_event_type === "PURCHASE");
      const brand: Brand = { name: a.name.trim(), currency: a.currency, breakeven: rules.breakeven, items, notices: j.notices, all: j.ads.filter((x) => !muted(x.campaign)), advice: budgetAdvice(rows, t, on.length, forPurchase) };
      return { id: a.id, t, brand, next, off };
    } catch (e) { o.failed.push(`${a.name}: ${(e as Error).message}`); return null; } // this account keeps yesterday's verdicts
  }));
  const ok = done.filter((x) => x !== null);

  // A website/tracking warning is posted once, then again only if it is still there a week later. The Monday list always shows it.
  const seen: Record<string, number> = { ...((await d.settings.findOne({ _id: "adVerdictNotices" }))?.seen ?? {}) };
  const fresh = ok.map((x) => ({ ...x.brand, notices: x.brand.notices.filter((n) => x.t - (seen[`${x.id}:${n.key}`] ?? 0) >= 7) }));
  const dailyMsgs = dailyMessages(fresh), monday = o.weekly || ok.some((x) => new Date((x.t + 1) * 864e5).getUTCDay() === 1), weeklyMsgs = monday ? weeklyMessages(ok.map((x) => x.brand), check) : [];
  if (o.dry) return [...dailyMsgs, ...weeklyMsgs];

  const sent = !o.live || (await post(dailyMsgs)); // test mode counts as sent, so going live starts with changes, not with a flood
  if (!sent) o.failed.push("Slack refused the daily post; it will be tried again on the next run");
  if (o.live && weeklyMsgs.length && !(await post(weeklyMsgs))) o.failed.push("Slack refused the weekly list");
  const writes = ok.flatMap((x) => [...x.next.map((n) => { const it = x.brand.items.find((i) => i.j.id === n._id); return it && sent ? { ...n, ...markPosted(n, it.kind, x.t) } : n; }), ...x.off]);
  if (writes.length) await d.adVerdicts.bulkWrite(writes.map((w) => ({ replaceOne: { filter: { _id: w._id }, replacement: w, upsert: true } })));
  if (sent) {
    ok.forEach((x, i) => fresh[i].notices.forEach((n) => { seen[`${x.id}:${n.key}`] = x.t; }));
    await d.settings.updateOne({ _id: "adVerdictNotices" }, { $set: { seen, updatedAt: new Date() } }, { upsert: true });
  }
  return [...dailyMsgs, ...weeklyMsgs];
}

async function hourly(accounts: Acct[], o: { dry: boolean; live: boolean; failed: string[] }) {
  const d = await db(), seen = (await d.settings.findOne({ _id: "adUrgent" }))?.seen ?? {}, keep: Record<string, number> = {};
  const found = (await Promise.all(accounts.map(async (a): Promise<{ name: string; notices: Notice[] } | null> => {
    try {
      const local = new Date().toLocaleString("sv-SE", { timeZone: a.timezone_name }), today = dayNo(local);
      const [week, now, camps, sets, ads] = await Promise.all([
        all<Insight>(`/${a.id}/insights`, { level: "account", fields: "spend", date_preset: "last_7d" }),
        all<Insight>(`/${a.id}/insights`, { level: "ad", fields: "ad_id,ad_name,objective,spend,inline_link_clicks,actions", date_preset: "today", limit: "500" }),
        all<Budget>(`/${a.id}/campaigns`, { fields: "daily_budget", effective_status: ACTIVE, limit: "200" }), all<Budget>(`/${a.id}/adsets`, { fields: "daily_budget", effective_status: ACTIVE, limit: "200" }),
        all<{ id: string }>(`/${a.id}/ads`, { fields: "id", effective_status: ACTIVE, limit: "200" }),
      ]);
      const minor = 10 ** (new Intl.NumberFormat("en", { style: "currency", currency: a.currency }).resolvedOptions().maximumFractionDigits ?? 2); // budgets come in paise/cents
      const notices = urgent({
        spend: now.reduce((n, r) => n + +(r.spend ?? 0), 0), hour: +local.slice(11, 13), avg7: +(week[0]?.spend ?? 0) / 7, budget: [...camps, ...sets].reduce((n, b) => n + +(b.daily_budget ?? 0), 0) / minor || undefined, active: ads.length, status: a.account_status,
        ads: now.filter((r) => SALES_OBJECTIVES.has(r.objective ?? "")).map((r) => ({ id: r.ad_id!, name: r.ad_name ?? r.ad_id!, clicks: +(r.inline_link_clicks ?? 0), views: act(r, "landing_page_view"), spend: +(r.spend ?? 0) })),
      }, moneyFmt(a.currency)).filter((n) => seen[`${a.id}:${n.key}`] !== today); // each problem once a day
      for (const n of notices) keep[`${a.id}:${n.key}`] = today;
      return notices.length ? { name: a.name.trim(), notices } : null;
    } catch (e) { o.failed.push(`${a.name}: ${(e as Error).message}`); return null; }
  }))).filter((x) => x !== null);
  const messages = urgentMessages(found);
  if (o.dry || !messages.length) return messages;
  if (o.live && !(await post(messages))) { o.failed.push("Slack refused the urgent post; it will be tried again next hour"); return messages; }
  const recent = Object.fromEntries(Object.entries({ ...seen, ...keep }).filter(([, day]) => day > Date.now() / 864e5 - 3));
  await d.settings.updateOne({ _id: "adUrgent" }, { $set: { seen: recent, updatedAt: new Date() } }, { upsert: true });
  return messages;
}
