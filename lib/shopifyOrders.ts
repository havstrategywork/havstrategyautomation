// Orders a Shopify store took between two dates (store timezone, inclusive), via ShopifyQL: needs only the app's read_reports scope.
// SHOPIFY_STORES='{"michri":{"shop":"xxxx.myshopify.com","id":"<client id>","secret":"<client secret>"}}' - key = text in the Meta ad account name.
type Store = { shop: string; id: string; secret: string };
export const shopifyStores = (): Record<string, Store> => { try { return JSON.parse(process.env.SHOPIFY_STORES ?? "{}"); } catch { return {}; } };

export async function shopifyOrders(s: Store, from: string, to: string): Promise<number> {
  const t = await fetch(`https://${s.shop}/admin/oauth/access_token`, {
    method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ client_id: s.id, client_secret: s.secret, grant_type: "client_credentials" }),
  }).then((r) => r.json() as Promise<{ access_token?: string }>);
  if (!t.access_token) throw new Error("no Shopify token");
  const r = await fetch(`https://${s.shop}/admin/api/${process.env.SHOPIFY_API_VERSION?.trim() || "2026-10"}/graphql.json`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": t.access_token }, signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ query: `{shopifyqlQuery(query:"FROM sales SHOW orders SINCE ${from} UNTIL ${to}"){tableData{rows} parseErrors}}` }),
  }).then((x) => x.json() as Promise<{ data?: { shopifyqlQuery?: { tableData?: { rows: Record<string, string>[] }; parseErrors: unknown[] } }; errors?: { message: string }[] }>);
  const q = r.data?.shopifyqlQuery;
  if (!q || q.parseErrors?.length) throw new Error(r.errors?.[0]?.message ?? "ShopifyQL failed");
  return (q.tableData?.rows ?? []).reduce((n, row) => n + Number(row.orders ?? 0), 0);
}
