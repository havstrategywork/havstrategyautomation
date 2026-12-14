// Shopify order / checkout counts for the ads report. Read-only, no SDK.
// Auth: one Dev Dashboard app (scope read_orders) installed on every brand's store; SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET trade for a 24h token per store.
// Which store belongs to which brand: SHOPIFY_STORES="veda luxe=nixym0-c1,michri=7542a5" (lowercase fragment of the Meta ad account name = store handle).
// Every failure throws an Error with a readable message; the caller prints it in Slack, nothing is swallowed here.

/** "veda luxe=nixym0-c1, michri=7542a5" -> [["veda luxe","nixym0-c1.myshopify.com"], ...] */
export function parseStores(raw: string | undefined): [string, string][] {
  return (raw ?? "").split(",").map((p) => p.split("=").map((s) => s.trim())).filter((p) => p.length === 2 && p[0] && p[1])
    .map(([k, v]) => [k.toLowerCase(), v.includes(".") ? v : `${v}.myshopify.com`]);
}

export const storeFor = (stores: [string, string][], brand: string) => stores.find(([k]) => brand.toLowerCase().includes(k))?.[1];

/** Midnight at the start of `date` (YYYY-MM-DD) in the IANA zone `tz`, as an ISO string with that zone's offset, e.g. 2026-12-13T00:00:00+05:30. */
export function dayStart(date: string, tz: string) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(new Date(`${date}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = name.match(/([+-])(\d{1,2})(?::(\d{2}))?/);
  return `${date}T00:00:00${m ? `${m[1]}${m[2].padStart(2, "0")}:${m[3] ?? "00"}` : "+00:00"}`;
}

const nextDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
const version = () => process.env.SHOPIFY_API_VERSION?.trim() || "2026-10";
const tokens = new Map<string, { token: string; until: number }>(); // ponytail: per-instance cache; a cold start just asks Shopify again

async function token(shop: string) {
  const hit = tokens.get(shop);
  if (hit && hit.until > Date.now()) return hit.token;
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ client_id: process.env.SHOPIFY_CLIENT_ID, client_secret: process.env.SHOPIFY_CLIENT_SECRET, grant_type: "client_credentials" }),
  });
  const j = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
  if (!res.ok || !j?.access_token) throw new Error(`token request failed (HTTP ${res.status}) - is the app installed on ${shop}?`);
  tokens.set(shop, { token: j.access_token, until: Date.now() + (j.expires_in ?? 3600) * 1000 - 60_000 });
  return j.access_token;
}

async function gql<T>(shop: string, query: string, variables?: Record<string, string>): Promise<T> {
  const res = await fetch(`https://${shop}/admin/api/${version()}/graphql.json`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": await token(shop) }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ query, variables }),
  });
  const j = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string }[] } | null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (j?.errors?.length || !j?.data) throw new Error(j?.errors?.[0]?.message ?? "empty response");
  return j.data;
}

/**
 * Orders = non-cancelled, non-test orders created in [from, to] (store time zone). Checkouts = those orders + checkouts that were started and abandoned.
 * This counts ALL store orders, not only Meta-attributed ones, so the Meta column next to it shows the gap.
 */
export async function shopifyCounts(shop: string, from: string, to: string): Promise<{ orders: number; checkouts: number }> {
  const { shop: s } = await gql<{ shop: { ianaTimezone: string } }>(shop, "{ shop { ianaTimezone } }");
  const range = `created_at:>='${dayStart(from, s.ianaTimezone)}' created_at:<'${dayStart(nextDay(to), s.ianaTimezone)}'`;
  const d = await gql<{ orders: { count: number }; abandoned: { count: number } }>(
    shop,
    "query($o:String,$c:String){ orders: ordersCount(query:$o){count} abandoned: abandonedCheckoutsCount(query:$c){count} }",
    { o: `${range} test:false -status:cancelled`, c: range },
  );
  return { orders: d.orders.count, checkouts: d.orders.count + d.abandoned.count };
}
