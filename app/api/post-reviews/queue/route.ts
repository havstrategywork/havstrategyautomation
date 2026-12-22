import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { reviewQueue } from "@/lib/postReviewNotion";

// Notion tasks waiting for a pre-post review (Internal QC = Pending or blank + a Task Link). Each item: notionPageId, notionUrl, person, brand, taskName, link (the creative), brief (the caption/brief text in the task).
async function GETHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  try { return Response.json({ items: await reviewQueue() }); }
  catch (e) { return Response.json({ error: (e as Error).message }, { status: 502 }); }
}
export const GET = logged(GETHandler);
