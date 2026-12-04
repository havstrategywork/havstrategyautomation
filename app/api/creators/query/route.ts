import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { searchCreators } from "@/lib/queries";
import { tierOf } from "@/lib/fields";
import type { MatchMode, QuerySort } from "@/lib/creatorQuery";

const SORTS = new Set<QuerySort>(["relevance", "score", "followers", "engagement", "recent", "random"]);

function normalizeParams(raw: Record<string, unknown>) {
  const random = raw.random === true || raw.random === "true" || raw.random === "1";
  const rawSort = typeof raw.sort === "string" && SORTS.has(raw.sort as QuerySort) ? (raw.sort as QuerySort) : undefined;
  const sort: QuerySort | undefined = random ? "random" : rawSort;
  const matchMode: MatchMode = raw.matchMode === "any" ? "any" : "all";
  const page = Math.max(1, Number(raw.page) || 1);
  const limit = Math.min(Math.max(1, Number(raw.limit) || 25), 200);
  const str = (k: string) => (typeof raw[k] === "string" && raw[k].trim() ? raw[k].trim() : undefined);

  return {
    q: str("q"),
    clientId: str("clientId"),
    niche: str("niche"),
    status: str("status"),
    tier: str("tier"),
    minScore: raw.minScore ? Number(raw.minScore) : 0,
    matchMode,
    sort,
    seed: raw.seed != null && String(raw.seed).trim() ? String(raw.seed).trim() : undefined,
    page,
    limit,
  };
}

async function runQuery(raw: Record<string, unknown>) {
  const opts = normalizeParams(raw);
  const res = await searchCreators(opts);
  const totalPages = Math.max(1, Math.ceil(res.total / opts.limit));

  return Response.json({
    total: res.total,
    page: opts.page,
    limit: opts.limit,
    totalPages,
    sort: res.sort,
    seed: res.seed ?? null,
    parsed: res.parsed,
    results: res.items.map((c) => ({
      id: c._id,
      name: c.name,
      igHandle: c.igHandle ?? null,
      igUrl: c.igHandle ? `https://www.instagram.com/${c.igHandle}/` : null,
      email: c.email ?? null,
      phone: c.phone ?? null,
      followers: c.followers,
      tier: tierOf(c.followers),
      engagementRate: c.engagementRate ?? null,
      location: c.location ?? null,
      igCategory: c.igCategory ?? null,
      niches: c.niches,
      status: c.status ?? "New",
      alreadyContacted: !!c.dmSentAt,
      quotedRate: c.quotedRate ?? null,
      agreedRate: c.agreedRate ?? null,
      notes: c.notes,
      score: c.score,
      relevance: c.relevance,
      matchedIn: c.matchedIn,
    })),
  });
}

async function GETHandler(req: Request) {
  const bad = unauthorized(req);
  if (bad) return bad;
  const sp = Object.fromEntries(new URL(req.url).searchParams.entries());
  return runQuery(sp);
}

async function POSTHandler(req: Request) {
  const bad = unauthorized(req);
  if (bad) return bad;
  const body = await req.json().catch(() => ({}));
  return runQuery(body && typeof body === "object" ? (body as Record<string, unknown>) : {});
}

export const GET = logged(GETHandler);
export const POST = logged(POSTHandler);
