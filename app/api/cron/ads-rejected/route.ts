import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/access/api/cron-guard";
import { graphGet } from "@/lib/access/integrations/meta/graph-client";
import { db } from "@/lib/db";
import { notify } from "@/lib/notify";
import { isRejected, rejectedMessage, type RejectedAd } from "@/lib/adsReport";

// cron-job.org hits this every minute with `Authorization: Bearer $CRON_SECRET` (same as /api/cron/ads-report).
// Lists DISAPPROVED / WITH_ISSUES ads (a rejected ad can show as either; only those whose issue says the review rejected it alert) in every account META_ADS_TOKEN can see (minus META_ADS_SKIP), posts each newly rejected one to SLACK_ADS_WEBHOOK_URL once.
// An ad that is edited and rejected again has a new updated_time, so it alerts again. `?dry=1` returns what it would post.
// ponytail: polling, so an alert lands within the cron interval (1 min). Meta's ad_account webhook (with_issues_ad_objects) would be instant but needs app subscription + review.
type Acct = { id: string; name: string };
const WINDOW_H = 24; // only ads rejected recently: stops a first run from replaying every old rejection

export async function GET(req: Request) {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const token = process.env.META_ADS_TOKEN, hook = process.env.SLACK_ADS_WEBHOOK_URL;
  if (!token || !hook) return NextResponse.json({ error: "Set META_ADS_TOKEN and SLACK_ADS_WEBHOOK_URL." }, { status: 503 });
  const dry = new URL(req.url).searchParams.has("dry");
  const skip = (process.env.META_ADS_SKIP ?? "nuume").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);

  const list = await graphGet<{ data: Acct[] }>("/me/adaccounts", { fields: "name", limit: "100", access_token: token });
  if (!list.ok) { await notify("Meta rejected-ads check failed", list.error ?? "Could not list ad accounts"); return NextResponse.json({ error: list.error }, { status: 502 }); }
  const accounts = (list.data?.data ?? []).filter((a) => !skip.some((s) => a.name.toLowerCase().includes(s)));

  const d = await db(), seen: Record<string, number> = (await d.settings.findOne({ _id: "adsRejected" }))?.seen ?? {};
  const cutoff = Date.now() - WINDOW_H * 3600_000, failed: string[] = [], sent: string[] = [];
  for (const a of accounts) {
    const r = await graphGet<{ data: RejectedAd[] }>(`/${a.id}/ads`, {
      fields: "name,effective_status,updated_time,campaign{name},ad_review_feedback,issues_info", effective_status: JSON.stringify(["DISAPPROVED", "WITH_ISSUES"]), limit: "100", access_token: token,
    });
    if (!r.ok) { failed.push(`${a.name}: ${r.error}`); continue; }
    for (const ad of r.data?.data ?? []) {
      const at = Date.parse(ad.updated_time ?? "");
      if (!isRejected(ad) || seen[ad.id] === at || at < cutoff) continue;
      const msg = rejectedMessage(a.name.trim(), ad);
      if (!dry) {
        const res = await fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(msg), signal: AbortSignal.timeout(10_000) }).catch(() => null);
        if (!res?.ok) { failed.push(`Slack ${res?.status ?? "unreachable"} for ${ad.id}`); continue; } // not marked seen: retried next minute
        seen[ad.id] = at;
      }
      sent.push(`${a.name}: ${ad.name ?? ad.id}`);
    }
  }
  if (!dry) await d.settings.updateOne({ _id: "adsRejected" }, { $set: { seen, updatedAt: new Date() } }, { upsert: true });
  if (failed.length && !dry) await notify("Meta rejected-ads check: some accounts failed", failed.join("\n"));
  return NextResponse.json({ ok: !failed.length, alerts: sent, failed }, { status: failed.length ? 502 : 200 });
}
