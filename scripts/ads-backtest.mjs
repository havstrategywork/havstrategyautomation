// Replays the last 90 days through lib/adVerdict.ts and checks each red/green call against the 14 days that followed. Read-only: no Slack, no database.
// Run before changing any threshold:  node --env-file=.env.local --experimental-strip-types scripts/ads-backtest.mjs [--from=43] [--skip=veda] [saved-data.json]
//   --from  first day (of 90) whose calls count; 43 = the half the thresholds were NOT tuned on.  --skip  account-name fragments to leave out, comma-separated.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { SALES_OBJECTIVES } from "../lib/adsReport.ts";
import { dayNo, judgeAccount, LABEL, remember, rulesFor, scoreCalls, toDay } from "../lib/adVerdict.ts";

const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1] ?? d;
const file = process.argv.slice(2).find((a) => !a.startsWith("--")), from = +arg("from", 43), skip = arg("skip", "veda").toLowerCase().split(",").filter(Boolean);

async function pull() {
  const token = process.env.META_ADS_TOKEN, iso = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const get = async (path, q) => {
    const out = []; let u = new URL(`https://graph.facebook.com/${process.env.META_GRAPH_API_VERSION?.trim() || "v27.0"}${path}`);
    for (const [k, v] of Object.entries({ ...q, access_token: token })) u.searchParams.set(k, v);
    while (u) { const j = await (await fetch(u, { signal: AbortSignal.timeout(50_000) })).json(); if (j.error) throw new Error(`${path}: ${j.error.message}`); out.push(...j.data); u = j.paging?.next ?? null; }
    return out;
  };
  return Promise.all((await get("/me/adaccounts", { fields: "name", limit: "100" })).map(async (a) => ({ name: a.name.trim(), rows: (await Promise.all([[90, 61], [60, 31], [30, 1]].map(([f, t]) => get(`/${a.id}/insights`, {
    level: "ad", fields: "ad_id,ad_name,campaign_name,objective,spend,impressions,inline_link_clicks,actions,action_values", time_range: JSON.stringify({ since: iso(f), until: iso(t) }), time_increment: "1", limit: "500",
  })))).flat() })));
}
const data = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : await pull();
if (file && !existsSync(file)) writeFileSync(file, JSON.stringify(data));

const first = Math.min(...data.flatMap((a) => a.rows.map((r) => dayNo(r.date_start)))), last = Math.max(...data.flatMap((a) => a.rows.map((r) => dayNo(r.date_start))));
const calls = [], count = {}; let changes = 0;
for (const a of data.filter((x) => !skip.some((s) => x.name.toLowerCase().includes(s)))) {
  const sales = a.rows.filter((r) => SALES_OBJECTIVES.has(r.objective)), rows = sales.map(toDay), info = new Map(sales.map((r) => [r.ad_id, { id: r.ad_id, name: r.ad_name, campaign: r.campaign_name }])), mem = new Map();
  for (let t = first + 7; t <= last; t++) {
    const on = [...new Set(rows.filter((r) => r.d >= t - 1 && r.d <= t && r.s > 0).map((r) => r.id))], recent = rows.filter((r) => r.d > t - 56 && r.d <= t);
    for (const j of judgeAccount(on.map((id) => info.get(id)), recent, t, rulesFor(a.name)).ads) {
      const was = mem.get(j.id), now = remember(was, j.v, t); mem.set(j.id, now);
      if (now.v !== (was?.v ?? "early")) { changes++; if (t >= first + from) { count[now.v] = (count[now.v] ?? 0) + 1; if (now.calls.length > (was?.calls.length ?? 0)) calls.push({ acc: a.name, name: j.name, ...(t <= last - 7 ? scoreCalls([now.calls.at(-1)], rows, j.id, t + 14)[0] : now.calls.at(-1)), side: now.calls.at(-1).v, v2: now.v }); } }
    }
  }
}
console.log(`Verdict changes: ${(changes / ((last - first - 6) / 7)).toFixed(1)} a week. From day ${from}:`, Object.entries(count).map(([v, n]) => `${LABEL[v]} ${n}`).join(", "));
for (const [name, f] of [["RED (all)", (c) => c.side === "red"], ["  Stop, 95%", (c) => c.v2 === "stop"], ["  Likely loser, 90%", (c) => c.v2 === "loser"], ["GREEN (all)", (c) => c.side === "green"], ["  Scale", (c) => c.v2 === "scale"], ["  Working", (c) => c.v2 === "working"]]) {
  const all = calls.filter(f), z = all.filter((c) => typeof c.ok === "boolean");
  console.log(name.padEnd(20), `${all.length} calls, right ${z.filter((c) => c.ok).length} of ${z.length} that could be scored; carts after the call ${z.reduce((n, c) => n + c.got, 0)}, expected if average ${z.reduce((n, c) => n + c.want, 0).toFixed(0)}`);
}
if (process.argv.includes("--list")) for (const c of calls) console.log([c.v2, c.acc, c.name, new Date(c.d * 864e5).toISOString().slice(0, 10), c.ok, `${c.got}/${c.want?.toFixed(1)}`].join(" | "));
