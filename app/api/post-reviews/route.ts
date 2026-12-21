import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { db, type PostReview } from "@/lib/db";
import { MATCH_MINUTES, SAME_POST, captionMatch, preReviewText, slackPost } from "@/lib/postReview";
import { writeVerdict } from "@/lib/postReviewNotion";

// The post review agent reports here (Bearer API_KEY). Two kinds of item in { posts: [...] }:
//  REVIEW (before it goes live), from a task in GET /api/post-reviews/queue:
//    { notionPageId, notionUrl, person, brand, taskName, caption, issues: string[], platform?="instagram", format? }
//    Writes Internal QC (Approved / Changes required) + Internal Remarks on that Notion task and starts a Slack thread. The same task again is a no-op unless
//    the caption or issues changed (then the thread gets a "Re-checked" reply).
//  PUBLISHED (seen live in Meta Business Suite): { published: true, brand, caption, publishedAt (ISO), postUrl?, platform?, format? }
//    Tied to the reviewed task with the most similar caption (same brand), else to an already-tracked post (same postUrl or time +-10 min), else tracked on its own.
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const isoDate = (v: unknown) => { const d = new Date(String(v ?? "")); return isNaN(+d) ? undefined : d; };
type Result = { index: number; id?: string; slack?: string; notion?: string; error?: string };

async function POSTHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const b = await req.json().catch(() => null);
  const items: Record<string, unknown>[] = Array.isArray(b?.posts) ? b.posts.slice(0, 100) : [];
  if (!items.length) return Response.json({ error: "send { posts: [{ notionPageId, brand, caption, issues }] } and/or published posts" }, { status: 400 });
  const { postReviews } = await db();
  const results: Result[] = [];

  for (const [index, t] of items.entries()) {
    const brand = text(t.brand, 80), caption = text(t.caption, 2200) ?? "", platform = (text(t.platform, 30) ?? "instagram").toLowerCase(), format = text(t.format, 30), now = new Date();
    const postUrl = text(t.postUrl, 500);
    if (!brand) { results.push({ index, error: "brand is required" }); continue; }
    if (postUrl && !/^https:\/\/(www\.)?(instagram|facebook)\.com\//.test(postUrl)) { results.push({ index, error: "postUrl must be an instagram.com or facebook.com link" }); continue; }

    if (t.published === true) { // ---- PUBLISHED ----
      const at = isoDate(t.publishedAt);
      if (!at || !caption) { results.push({ index, error: "published posts need caption and publishedAt (ISO date-time)" }); continue; }
      const ms = MATCH_MINUTES * 60e3;
      let post: PostReview | null = (postUrl && await postReviews.findOne({ postUrl })) || await postReviews.findOne({ brand, platform, publishedAt: { $gte: new Date(+at - ms), $lte: new Date(+at + ms) } });
      if (!post) { // the reviewed-but-unpublished task whose caption is closest
        const open = await postReviews.find({ brand, platform, publishedAt: { $exists: false }, createdAt: { $gte: new Date(+at - 30 * 864e5) } }).toArray();
        const best = open.map((r) => ({ r, s: captionMatch(r.caption, caption) })).sort((x, y) => y.s - x.s)[0];
        if (best && best.s >= SAME_POST) post = best.r;
      }
      if (post) await postReviews.updateOne({ _id: post._id }, { $set: { caption, publishedAt: post.publishedAt ?? at, ...(postUrl && { postUrl }), ...(format && { format }), updatedAt: now } });
      else post = { _id: (await postReviews.insertOne({ brand, platform, caption, issues: [], publishedAt: at, snapshots: [], createdAt: now, updatedAt: now, ...(postUrl && { postUrl }), ...(format && { format }) })).insertedId } as PostReview;
      results.push({ index, id: String(post._id) });
      continue;
    }

    // ---- REVIEW ----
    const pageId = text(t.notionPageId, 40), notionUrl = text(t.notionUrl, 300), taskName = text(t.taskName, 200), person = text(t.person, 40);
    const issues = Array.isArray(t.issues) ? t.issues.map((i) => text(i, 300)).filter((i): i is string => !!i).slice(0, 10) : undefined;
    if (!pageId || !/^[0-9a-f-]{32,36}$/i.test(pageId)) { results.push({ index, error: "notionPageId is required (from /api/post-reviews/queue)" }); continue; }
    if (!issues) { results.push({ index, error: "issues is required (an empty list means approved)" }); continue; }
    if (notionUrl && !/^https:\/\/(www\.)?notion\.(so|site)\//.test(notionUrl)) { results.push({ index, error: "notionUrl must be a notion.so link" }); continue; }

    const old = await postReviews.findOne({ notionPageId: pageId });
    const changed = !old || old.caption !== caption || old.issues.join("\n") !== issues.join("\n");
    const set = { brand, platform, caption, issues, updatedAt: now, ...(format && { format }), ...(notionUrl && { notionUrl }), ...(taskName && { taskName }), ...(person && { person }) };
    let id = old?._id;
    if (old) await postReviews.updateOne({ _id: old._id }, { $set: set });
    else id = (await postReviews.insertOne({ notionPageId: pageId, snapshots: [], createdAt: now, ...set })).insertedId;

    // Notion first: that is where the SM person sees the verdict. A failure there is reported but never blocks the Slack post.
    // A step that failed last time (Slack channel missing, Notion not shared) is retried on the next send even when nothing changed.
    let notion = "skipped", slack = "skipped";
    if (changed || !old?.notionDone) {
      try { await writeVerdict(pageId, issues); notion = "written"; await postReviews.updateOne({ _id: id }, { $set: { notionDone: true } }); } catch (e) { notion = (e as Error).message.slice(0, 200); await postReviews.updateOne({ _id: id }, { $set: { notionDone: false } }); }
    }
    if (changed || !old?.slackTs) {
      const doc = { brand, platform, format: format ?? old?.format, caption, issues, taskName: taskName ?? old?.taskName, person: person ?? old?.person, notionUrl: notionUrl ?? old?.notionUrl };
      const r = await slackPost(old?.slackTs ? `Re-checked after an edit:\n${preReviewText(doc)}` : preReviewText(doc), old?.slackTs);
      if (r.ok) { slack = "posted"; if (!old?.slackTs) await postReviews.updateOne({ _id: id }, { $set: { slackTs: r.ts } }); } else slack = r.error;
    }
    results.push({ index, id: String(id), slack, notion });
  }
  return Response.json({ results });
}
export const POST = logged(POSTHandler);
