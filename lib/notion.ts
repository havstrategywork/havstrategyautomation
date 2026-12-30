// Minimal Notion client: plain Bearer-token REST calls (no notion SDK dependency), mirroring lib/sheet.ts's style.
// Env: NOTION_API_KEY = an integration's "Internal Integration Secret" (notion.so/my-integrations, create one, no capabilities
// beyond the defaults needed). Share the destination page with that integration first (open it in Notion, "•••" menu >
// Connections > add the integration) — an API token alone can't see or write any page until it's shared.
const VERSION = "2026-03-11";

function headers(version = VERSION, envKey = "NOTION_API_KEY") {
  const key = process.env[envKey];
  if (!key) throw new Error(`${envKey} is not set (Notion integration secret); see .env.example`);
  return { Authorization: `Bearer ${key}`, "Notion-Version": version, "Content-Type": "application/json" };
}

async function call(path: string, method: string, body?: unknown, version?: string, envKey?: string) {
  let r: Response;
  for (let tries = 0; ; tries++) { // 429 (rate limit) and 5xx: wait as told, retry up to 3 times, so a busy moment doesn't drop a task
    r = await fetch(`https://api.notion.com/v1${path}`, { method, headers: headers(version, envKey), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
    if ((r.status === 429 || r.status >= 500) && tries < 3) { await new Promise((ok) => setTimeout(ok, Math.min(+(r.headers.get("retry-after") ?? 2 * (tries + 1)), 10) * 1000)); continue; }
    break;
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Notion API ${r.status}: ${j.message ?? "request failed"}`);
  return j;
}

/** The page id inside a pasted Notion page link (dashed or not, with or without a title slug). Anything else gives null. */
export function pageIdFromUrl(input: string): string | null {
  const m = input.trim().match(/([0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})(?:[?#][^/]*)?$/i);
  return m ? m[1].replace(/-/g, "").toLowerCase() : null;
}

/** Can this integration see the page? Returns its title, or throws a message the settings page shows as is.
 *  Notion deliberately returns the same 404 whether the id is wrong or just not shared with us — the message covers both. */
export async function checkPage(id: string) {
  try {
    const p = (await call(`/pages/${id}`, "GET")) as { properties?: { title?: { title?: { plain_text: string }[] } } };
    return p.properties?.title?.title?.map((t) => t.plain_text).join("") || "Untitled";
  } catch (e) {
    const m = (e as Error).message;
    if (/Notion API 404/.test(m)) throw new Error('Can\'t find that page. Open it in Notion, click "•••" in the top right > Connections, add this integration, then save again.');
    if (/Notion API 401/.test(m)) throw new Error("The Notion integration token (NOTION_API_KEY) was rejected. Check it in the environment.");
    if (/Notion API 403/.test(m)) throw new Error('This integration can\'t write there. Share the page with it first ("•••" > Connections), then save again.');
    throw e;
  }
}

export type Block = Record<string, unknown>;
const text = (s: string) => [{ type: "text", text: { content: s.slice(0, 1900) } }];
export const h2 = (s: string): Block => ({ object: "block", type: "heading_2", heading_2: { rich_text: text(s) } });
export const h3 = (s: string): Block => ({ object: "block", type: "heading_3", heading_3: { rich_text: text(s) } });
export const p = (s: string): Block => ({ object: "block", type: "paragraph", paragraph: { rich_text: text(s) } });
export const bullet = (s: string): Block => ({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: text(s) } });
export const divider = (): Block => ({ object: "block", type: "divider", divider: {} });
export const callout = (s: string, emoji = "🔗"): Block => ({ object: "block", type: "callout", callout: { icon: { emoji }, rich_text: text(s) } });

/** A new page under `parentId`, titled `title`, with `blocks` as its content. Notion caps one request at 100 blocks,
 *  so anything past that is appended in follow-up calls (a brief this long is not expected, but never silently truncated). */
export async function createBriefPage(parentId: string, title: string, blocks: Block[]) {
  const r = (await call("/pages", "POST", {
    parent: { type: "page_id", page_id: parentId },
    properties: { title: { title: [{ type: "text", text: { content: title.slice(0, 200) } }] } },
    children: blocks.slice(0, 100),
  })) as { id: string; url: string };
  for (let i = 100; i < blocks.length; i += 100) await call(`/blocks/${r.id}/children`, "PATCH", { children: blocks.slice(i, i + 100) });
  return { id: r.id, url: r.url };
}

/** A child page whose content is Markdown (headings, lists, tables): Notion converts it. Same integration as notionApi. */
export const markdownPage = (parentId: string, title: string, markdown: string) =>
  call("/pages", "POST", { parent: { type: "page_id", page_id: parentId }, properties: { title: { title: [{ type: "text", text: { content: title.slice(0, 200) } }] } }, markdown }, VERSION, process.env.NOTION_TEAM_KEY ? "NOTION_TEAM_KEY" : "NOTION_API_KEY") as Promise<{ id: string }>;

/** Raw call for the team-sync job (lib/teamSync.ts), using its own integration (NOTION_TEAM_KEY, falling back to NOTION_API_KEY).
 *  Pinned to the 2022-06-28 API so plain database ids work for query/create. */
export const notionApi = (path: string, method: string, body?: unknown) =>
  call(path, method, body, "2022-06-28", process.env.NOTION_TEAM_KEY ? "NOTION_TEAM_KEY" : "NOTION_API_KEY");
