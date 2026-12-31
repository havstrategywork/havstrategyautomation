// Reads a project's knowledge from the "Project Status" Notion database: each row is a brand; its "Brand KT" and "Brand MOM" cells link to the KT page and the MoM page
// (whose child pages are the individual meetings). The only write is saveStudy: the "Competitor Research" column, laid out like MoM. Uses the team-sync integration (NOTION_TEAM_KEY, else NOTION_API_KEY), which must see Project Status.
import { markdownPage, notionApi } from "./notion.ts";
import { blockText, idFromHref, type Block, type Rich } from "./notionText.ts";

async function children(id: string): Promise<Block[]> {
  const out: Block[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 5; i++) { // up to 500 blocks per level: ponytail, KT/MoM pages are far smaller
    const r = (await notionApi(`/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`, "GET")) as { results: Block[]; has_more: boolean; next_cursor?: string };
    out.push(...r.results);
    if (!r.has_more) break;
    cursor = r.next_cursor;
  }
  return out;
}

/** A page's text. `pages` = how many levels of sub-pages to follow (the KT has none, the MoM page holds one sub-page per meeting). Stops once `budget` chars are collected. */
export async function pageText(id: string, pages = 0, budget = 12000): Promise<string> {
  const lines: string[] = [];
  let used = 0;
  const walk = async (pid: string, depth: number, subpages: number): Promise<void> => {
    if (depth > 4) return;
    const bs = await children(pid);
    const ordered = bs.filter((b) => b.type !== "child_page").concat(bs.filter((b) => b.type === "child_page").sort((a, b) => (b.last_edited_time ?? "").localeCompare(a.last_edited_time ?? ""))); // newest meetings first
    for (const b of ordered) {
      if (used >= budget) return;
      if (b.type === "child_page") { if (subpages > 0) { lines.push(`\n# ${b.child_page?.title ?? "Untitled"}`); await walk(b.id, depth + 1, subpages - 1); } continue; }
      const t = blockText(b);
      if (t) { lines.push(t); used += t.length; }
      if (b.has_children && b.type !== "child_database") await walk(b.id, depth + 1, subpages);
    }
  };
  await walk(id, 0, pages);
  return lines.join("\n").slice(0, budget);
}

type Row = { id: string; properties: Record<string, { type: string; title?: Rich; rich_text?: Rich }> };
const rowName = (r: Row) => (Object.values(r.properties).find((x) => x.type === "title")?.title ?? []).map((t) => t.plain_text).join("").trim();

async function statusDb(): Promise<string> {
  const found = (await notionApi("/search", "POST", { filter: { property: "object", value: "database" }, page_size: 100 })) as { results: { id: string; title?: { plain_text: string }[] }[] };
  const ps = found.results.find((d) => /^project status/i.test((d.title ?? []).map((t) => t.plain_text).join("").trim()));
  if (!ps) throw new Error('No "Project Status" database visible to the Notion integration (share the Project Status page with it).');
  return ps.id;
}

async function rows(id?: string): Promise<Row[]> {
  return ((await notionApi(`/databases/${id ?? (await statusDb())}/query`, "POST", { page_size: 100 })) as { results: Row[] }).results;
}

const SKIP = /^(hs|all brands|on track)$/i; // internal rows, not client brands
export async function listProjects() { return (await rows()).map(rowName).filter((n) => n && !SKIP.test(n)).sort(); }

/** KT + recent MoMs for one project, as plain text for the analyst. Throws a readable message if the project or its KT link is missing. */
export async function projectContext(name: string) {
  const row = (await rows()).find((r) => rowName(r).toLowerCase() === name.trim().toLowerCase());
  if (!row) throw new Error(`"${name}" is not in Project Status.`);
  const link = (k: string) => idFromHref(row.properties[k]?.rich_text?.find((t) => t.href)?.href);
  const kt = link("Brand KT"), mom = link("Brand MOM");
  if (!kt) throw new Error(`${rowName(row)} has no "Brand KT" link in Project Status, so there is nothing to base the analysis on.`);
  const [ktText, momText] = await Promise.all([pageText(kt, 0, 12000), mom ? pageText(mom, 1, 8000) : Promise.resolve("")]);
  return { project: rowName(row), context: `# KNOWLEDGE TRANSFER\n${ktText}${momText ? `\n\n# MEETING NOTES (newest first)\n${momText}` : ""}`, hasMom: !!momText };
}

const COLUMN = "Competitor Research";

/** Files one study as a dated page under the brand's "<Brand> Competitor Research" page, linked from its Project Status row. Adds the column the first time. */
export async function saveStudy(project: string, markdown: string, at: Date) {
  const db = await statusDb();
  const row = (await rows(db)).find((r) => rowName(r).toLowerCase() === project.trim().toLowerCase());
  if (!row) throw new Error(`"${project}" is not in Project Status.`);
  const name = rowName(row);
  if (!row.properties[COLUMN]) await notionApi(`/databases/${db}`, "PATCH", { properties: { [COLUMN]: { rich_text: {} } } });
  let folder = idFromHref(row.properties[COLUMN]?.rich_text?.find((t) => t.href)?.href);
  if (!folder) {
    const title = `${name} ${COLUMN}`;
    folder = (await markdownPage(row.id, title, "One page per study, named by date.")).id.replace(/-/g, "");
    await notionApi(`/pages/${row.id}`, "PATCH", { properties: { [COLUMN]: { rich_text: [{ text: { content: title, link: { url: `https://app.notion.com/p/${folder}` } } }] } } });
  }
  const when = at.toLocaleString("sv-SE", { timeZone: "Asia/Kolkata" }); // "2026-12-30 14:05:00"
  return (await markdownPage(folder, `${when.slice(0, 10)} · ${when.slice(11, 16)} IST · ${name} · ${COLUMN}`, markdown)).id;
}
