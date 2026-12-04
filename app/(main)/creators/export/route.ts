import { db } from "@/lib/db";
import { exportCsv } from "@/lib/csv";
import { searchCreators } from "@/lib/queries";
import type { MatchMode, QuerySort } from "@/lib/creatorQuery";

export const dynamic = "force-dynamic";

const SORTS = new Set<QuerySort>(["relevance", "score", "followers", "engagement", "recent", "random"]);

// UI download: exports either the active filtered/shuffled query or the full creator directory.
export async function GET(req: Request) {
  const u = new URL(req.url).searchParams;
  const hasFilters = ["q", "clientId", "niche", "status", "tier", "minScore", "sort", "random", "seed"].some((k) => !!u.get(k));
  const { creators, clients } = await db();
  const names = new Map((await clients.find().toArray()).map((c) => [String(c._id), c.name]));

  const rows = hasFilters
    ? (
        await searchCreators({
          q: u.get("q") ?? undefined,
          clientId: u.get("clientId") ?? undefined,
          niche: u.get("niche") ?? undefined,
          status: u.get("status") ?? undefined,
          tier: u.get("tier") ?? undefined,
          minScore: Number(u.get("minScore") ?? 0),
          matchMode: (u.get("matchMode") || undefined) as MatchMode | undefined,
          sort:
            u.get("random") === "true" || u.get("random") === "1"
              ? "random"
              : SORTS.has(u.get("sort") as QuerySort)
                ? (u.get("sort") as QuerySort)
                : undefined,
          seed: u.get("seed") ?? undefined,
        })
      ).items
    : await creators.find().sort({ createdAt: 1 }).toArray();

  const body = exportCsv(rows, (id) => names.get(String(id)) ?? String(id));
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="creators-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
}
