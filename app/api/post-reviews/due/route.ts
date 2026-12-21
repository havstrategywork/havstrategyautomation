import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { dueWindows } from "@/lib/postReview";

// Published posts that still need a 24h / 72h / 7d snapshot (a window counts once that long has passed since publishing). Posts older than 21 days are dropped.
async function GETHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const rows = await (await db()).postReviews.find({ publishedAt: { $gte: new Date(Date.now() - 21 * 864e5) } }).sort({ publishedAt: 1 }).limit(200).toArray();
  const due = rows.flatMap((r) => dueWindows(r.publishedAt!, r.snapshots).map((window) => ({ id: String(r._id), brand: r.brand, platform: r.platform, format: r.format, postUrl: r.postUrl, publishedAt: r.publishedAt, caption: r.caption.slice(0, 80), window })));
  return Response.json({ due });
}
export const GET = logged(GETHandler);
