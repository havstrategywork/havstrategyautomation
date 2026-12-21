import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { digestText, slackPost } from "@/lib/postReview";

// Monday digest: best and weakest post per brand from the last 7 days of snapshots, posted as a new message in the internal channel. ?dry=1 returns the text without posting.
async function POSTHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const rows = await (await db()).postReviews.find({ "snapshots.at": { $gte: new Date(Date.now() - 7 * 864e5) } }).limit(500).toArray();
  const msg = digestText(rows);
  if (new URL(req.url).searchParams.has("dry")) return Response.json({ msg });
  const r = await slackPost(msg);
  return Response.json({ posted: r.ok, ...(!r.ok && { error: r.error }), msg });
}
export const POST = logged(POSTHandler);
