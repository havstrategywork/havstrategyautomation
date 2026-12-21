import { logged } from "@/lib/logs";
import { ObjectId } from "mongodb";
import { unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { BASELINE_POSTS, WINDOWS, cleanMetrics, dueWindows, judge, slackPost, snapshotText, type WindowKey } from "@/lib/postReview";

// POST { window: "24h"|"72h"|"7d", metrics: { reach, impressions?, likes?, comments?, saves?, shares?, profileVisits? } } as read from the post's Business Suite insights.
// The server compares reach with the average of this brand+platform's earlier posts at the same window, stores the verdict, and replies in the post's Slack thread.
async function POSTHandler(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const bad = unauthorized(req); if (bad) return bad;
  const { id } = await params;
  if (!ObjectId.isValid(id)) return Response.json({ error: "bad id" }, { status: 400 });
  const b = await req.json().catch(() => null), window = b?.window as WindowKey, metrics = cleanMetrics(b?.metrics);
  if (!WINDOWS.some((w) => w.key === window)) return Response.json({ error: `window must be ${WINDOWS.map((w) => w.key).join(", ")}` }, { status: 400 });
  if (typeof metrics.reach !== "number") return Response.json({ error: "metrics.reach is required (a number)" }, { status: 400 });
  const { postReviews } = await db();
  const post = await postReviews.findOne({ _id: new ObjectId(id) });
  if (!post?.publishedAt) return Response.json({ error: "no such published post" }, { status: 404 });
  if (!dueWindows(post.publishedAt, post.snapshots).includes(window)) return Response.json({ duplicate: true, note: `${window} is not due or already saved` });

  const earlier = await postReviews.find({ _id: { $ne: post._id }, brand: post.brand, platform: post.platform, publishedAt: { $lt: post.publishedAt }, "snapshots.window": window }).sort({ publishedAt: -1 }).limit(BASELINE_POSTS).toArray();
  const j = judge(metrics, earlier.map((p) => p.snapshots.find((s) => s.window === window)!.metrics));
  const snap = { window, at: new Date(), metrics, ratio: j.ratio, verdict: j.verdict, baselineN: j.baselineN };
  const upd = await postReviews.updateOne({ _id: post._id, "snapshots.window": { $ne: window } }, { $push: { snapshots: snap }, $set: { updatedAt: new Date() } }); // two runs at once can't double-save
  if (!upd.modifiedCount) return Response.json({ duplicate: true });
  const slack = await slackPost(`${post.brand} · ${post.caption.slice(0, 60).replace(/\s+/g, " ")}…\n${snapshotText(window, metrics, j)}`, post.slackTs);
  if (slack.ok && !post.slackTs) await postReviews.updateOne({ _id: post._id }, { $set: { slackTs: slack.ts } }); // a post nobody reviewed first: its first result starts its thread
  return Response.json({ saved: true, verdict: j.verdict, ratio: j.ratio, slack: slack.ok ? "posted" : slack.error });
}
export const POST = logged(POSTHandler);
