import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/access/api/cron-guard";
import { graphGet } from "@/lib/access/integrations/meta/graph-client";
import { notify } from "@/lib/notify";
import { parseStores, shopifyCounts, storeFor } from "@/lib/shopify";
import { SALES_OBJECTIVES, summaryMessage, toBrand, type Brand, type Insight } from "@/lib/adsReport";

// cron-job.org hits this with `Authorization: Bearer $CRON_SECRET`.
// Reports yesterday (or last Monday-Sunday with ?period=weekly) for every ad account the META_ADS_TOKEN system user can see (minus META_ADS_SKIP names), one Slack post with a row per brand, Sales-objective campaigns only: spend, reach, frequency, add to cart, checkouts, purchases, outbound CTR.
// `?dry=1` returns the message and raw numbers without posting.
type Acct = { id: string; name: string; currency: string; timezone_name: string };

export async function GET(req: Request) {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const token = process.env.META_ADS_TOKEN, hook = process.env.SLACK_ADS_WEBHOOK_URL;
  if (!token || !hook) return NextResponse.json({ error: "Set META_ADS_TOKEN and SLACK_ADS_WEBHOOK_URL." }, { status: 503 });
  const skip = (process.env.META_ADS_SKIP ?? "nuume").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);

  const list = await graphGet<{ data: Acct[] }>("/me/adaccounts", { fields: "name,currency,timezone_name", limit: "100", access_token: token });
  if (!list.ok) {
    await notify("Meta ads report failed", list.error ?? "Could not list ad accounts");
    return NextResponse.json({ error: list.error }, { status: 502 });
  }
  const accounts = (list.data?.data ?? []).filter((a) => !skip.some((s) => a.name.toLowerCase().includes(s))).sort((a, b) => a.name.localeCompare(b.name));

  // Each ad account's own "yesterday" / "last Monday-Sunday" (its timezone), so it matches Ads Manager. ?period=weekly is the Monday report.
  const weekly = new URL(req.url).searchParams.get("period") === "weekly";
  const date_preset = weekly ? "last_week_mon_sun" : "yesterday";
  const failed: string[] = [], brands: Brand[] = [];
  for (const a of accounts) { // sequential: keeps Meta rate limits happy
    // Sales campaigns only: list the campaigns that delivered in the period with their objective, then ask for the account totals of just those
    // (filtering the account totals, rather than adding campaign rows up, keeps Reach and Frequency de-duplicated).
    const camps = await graphGet<{ data: Insight[] }>(`/${a.id}/insights`, { level: "campaign", fields: "campaign_id,objective", date_preset, limit: "500", access_token: token });
    if (!camps.ok) { failed.push(`${a.name}: ${camps.error}`); continue; }
    const ids = (camps.data?.data ?? []).filter((c) => SALES_OBJECTIVES.has(c.objective ?? "")).map((c) => c.campaign_id!);
    const fallback = new Date(Date.now() - 864e5).toLocaleDateString("en-CA", { timeZone: a.timezone_name });
    const span = camps.data?.data[0]; // any campaign row carries the period's dates, so an idle weekly report still shows Mon-Sun
    if (!ids.length) { brands.push(toBrand(a, span && { date_start: span.date_start, date_stop: span.date_stop }, fallback)); continue; }
    const r = await graphGet<{ data: Insight[] }>(`/${a.id}/insights`, {
      level: "account", fields: "spend,impressions,reach,frequency,actions,outbound_clicks_ctr", date_preset, access_token: token,
      filtering: JSON.stringify([{ field: "campaign.id", operator: "IN", value: ids }]),
    });
    if (!r.ok) { failed.push(`${a.name}: ${r.error}`); continue; }
    brands.push(toBrand(a, r.data?.data[0], fallback));
  }

  // Shopify orders/checkouts per brand. Anything that cannot be fetched is skipped AND reported in the Slack message (and via notify for real errors).
  const notes: string[] = [], shopErrors: string[] = [];
  const stores = parseStores(process.env.SHOPIFY_STORES);
  if (!process.env.SHOPIFY_CLIENT_ID || !process.env.SHOPIFY_CLIENT_SECRET || !stores.length) {
    notes.push("not connected (set SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET and SHOPIFY_STORES), Shopify columns skipped");
  } else {
    for (const b of brands.filter((x) => x.spend > 0)) {
      const shop = storeFor(stores, b.name);
      if (!shop) { notes.push(`${b.name}: no store in SHOPIFY_STORES`); continue; }
      try { b.shopify = await shopifyCounts(shop, b.date, b.to); }
      catch (e) { const why = `${b.name}: ${e instanceof Error ? e.message : "failed"}`; notes.push(why); shopErrors.push(why); }
    }
  }

  const msg = summaryMessage(brands, weekly ? "weekly" : "daily", notes);
  if (new URL(req.url).searchParams.has("dry")) return NextResponse.json({ msg, brands, failed, shopifyNotes: notes });
  const res = await fetch(hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(msg), signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res?.ok) failed.push(`Slack ${res?.status ?? "unreachable"}`);

  if (failed.length) await notify("Meta ads report: some accounts failed", failed.join("\n"));
  if (shopErrors.length) await notify("Meta ads report: Shopify failed for some brands", shopErrors.join("\n"));
  return NextResponse.json({ ok: !failed.length, brands: brands.length, failed, shopify: notes }, { status: failed.length ? 502 : 200 });
}
