import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { listCreators, upsertCreator } from "@/lib/queries";
import type { MatchMode, QuerySort } from "@/lib/creatorQuery";

async function GETHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const u = new URL(req.url).searchParams;
  const random = u.get("random") === "true" || u.get("random") === "1";
  const sort = random ? "random" : ((u.get("sort") || undefined) as QuerySort | undefined);
  return Response.json(
    await listCreators({
      clientId: u.get("clientId") ?? undefined,
      niche: u.get("niche") ?? undefined,
      q: u.get("q") ?? undefined,
      minScore: Number(u.get("minScore") ?? 0),
      status: u.get("status") ?? undefined,
      tier: u.get("tier") ?? undefined,
      matchMode: (u.get("matchMode") || undefined) as MatchMode | undefined,
      sort,
      seed: u.get("seed") ?? undefined,
      page: u.get("page") ? Number(u.get("page")) : undefined,
      limit: u.get("limit") ? Number(u.get("limit")) : undefined,
    })
  );
}

// body: one creator or an array. Upserts by igHandle/email, so re-pushing is safe.
async function POSTHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const body = await req.json();
  const results = [];
  for (const p of Array.isArray(body) ? body : [body]) {
    try { results.push({ ok: true, creator: await upsertCreator(p) }); }
    catch (e) { results.push({ ok: false, error: (e as Error).message, input: p }); }
  }
  return Response.json(results);
}
export const GET = logged(GETHandler);
export const POST = logged(POSTHandler);
