// Notion side of the post review agent. Same integration and API version as the team sync (lib/notion.ts notionApi).
// The trigger is a task in any person's task database with Internal QC = Pending or blank and a Task Link; the verdict goes back into Internal QC + Internal Remarks.
// ponytail: databases come from one Notion search page (100); paginate if the workspace outgrows it. One request at a time.
import { notionApi } from "./notion.ts";
import { remarksText } from "./postReview.ts";

type Prop = { type: string; title?: { plain_text: string }[]; rich_text?: { plain_text: string }[]; url?: string | null; relation?: { id: string }[]; select?: { name: string } | null; status?: { name: string } | null };
type Page = { id: string; url: string; properties: Record<string, Prop> };
const plain = (p?: Prop) => ((p?.title ?? p?.rich_text) ?? []).map((t) => t.plain_text).join("").trim();

export type QueueItem = { notionPageId: string; notionUrl: string; person: string; brand: string; taskName: string; link: string; brief: string };

/** Tasks waiting for a review: Internal QC = Pending or blank, a Task Link, and not Done. Newest 20 per database. */
export async function reviewQueue(): Promise<QueueItem[]> {
  const dbs = ((await notionApi("/search", "POST", { filter: { property: "object", value: "database" }, page_size: 100 })) as { results: { id: string; title?: { plain_text: string }[]; properties: Record<string, { type: string }> }[] }).results
    .filter((d) => d.properties["Internal QC"]?.type === "select" && d.properties["Task Link"]?.type === "url");
  const brands = new Map<string, string>(), out: QueueItem[] = [];
  for (const d of dbs) {
    const person = (d.title ?? []).map((t) => t.plain_text).join("").trim().split(/\s+/)[0];
    const done = d.properties["Task Status"]?.type === "status" ? [{ property: "Task Status", status: { does_not_equal: "Done" } }] : [];
    const rows = ((await notionApi(`/databases/${d.id}/query`, "POST", { page_size: 20, filter: { and: [{ or: [{ property: "Internal QC", select: { equals: "Pending" } }, { property: "Internal QC", select: { is_empty: true } }] }, { property: "Task Link", url: { is_not_empty: true } }, ...done] } })) as { results: Page[] }).results;
    for (const r of rows) {
      const proj = r.properties.Project?.relation?.[0]?.id;
      if (proj && !brands.has(proj)) brands.set(proj, plain(Object.values(((await notionApi(`/pages/${proj}`, "GET")) as Page).properties).find((x) => x.type === "title")));
      out.push({ notionPageId: r.id, notionUrl: r.url, person, brand: (proj && brands.get(proj)) || "Unknown brand", taskName: plain(Object.values(r.properties).find((x) => x.type === "title")), link: r.properties["Task Link"]?.url ?? "", brief: plain(r.properties["Task Brief"]) });
    }
  }
  return out;
}

/** Writes the verdict back: Internal QC = Approved / Changes required, and the issues at the top of Internal Remarks (what was already there stays below it, cut at the 1900-char cell limit). */
export async function writeVerdict(pageId: string, issues: string[]) {
  const before = plain(((await notionApi(`/pages/${pageId}`, "GET")) as Page).properties["Internal Remarks"]);
  const note = `${remarksText(issues)}${before ? `\n\n--- earlier ---\n${before}` : ""}`.slice(0, 1900);
  await notionApi(`/pages/${pageId}`, "PATCH", { properties: {
    "Internal QC": { select: { name: issues.length ? "Changes required" : "Approved" } },
    "Internal Remarks": { rich_text: [{ type: "text", text: { content: note } }] },
  } });
}
