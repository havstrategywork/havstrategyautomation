// Pure Notion block -> text helpers (no imports, so node can test them directly).
export type Rich = { plain_text: string; href?: string | null }[];
export type Block = { id: string; type: string; has_children?: boolean; last_edited_time?: string; child_page?: { title: string }; [k: string]: unknown };
const get = (b: Block) => (b[b.type] ?? {}) as { rich_text?: Rich; cells?: Rich[]; checked?: boolean };

/** One block's own text (children are read separately). Tables: one row = cells joined by " | ". */
export function blockText(b: Block): string {
  const v = get(b);
  if (b.type === "table_row") return (v.cells ?? []).map((c) => c.map((t) => t.plain_text).join("")).join(" | ");
  const t = (v.rich_text ?? []).map((x) => x.plain_text).join("").trim();
  if (!t) return "";
  if (b.type.startsWith("heading")) return `\n## ${t}`;
  if (b.type === "bulleted_list_item" || b.type === "numbered_list_item") return `- ${t}`;
  if (b.type === "to_do") return `- [${v.checked ? "x" : " "}] ${t}`;
  return t;
}

/** The 32-hex page id inside a Notion href ("/p/<id>", a notion.so/app.notion.com link, dashed or not). */
export const idFromHref = (h?: string | null) => h?.replace(/-/g, "").match(/[0-9a-f]{32}/i)?.[0].toLowerCase() ?? null;

