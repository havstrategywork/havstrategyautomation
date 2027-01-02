// Optional AI pass for MoM action items: reads the lines, says which are HavStrategy's work, writes a clean task title, picks the team member / kind of work.
// Any OpenAI-compatible chat API works; default is Groq's free tier (gpt-oss-20b, no card). Env: AI_API_KEY (unset = AI off, rules in lib/teamSync.ts are used),
// AI_BASE_URL (default https://api.groq.com/openai/v1), AI_MODEL (default openai/gpt-oss-20b).
// Token-lean on purpose: short prompt, 15 items per call. Only the action-item lines and the brand name are sent, never the full MoM or a transcript. The original line is kept verbatim in the task body by the caller.
// Replies are JSON with the line's number on every item: plain "one line per item" replies slipped out of step and gave a task another line's title.
export type AiItem = { ours: boolean; title: string; assignee?: string; role?: string };
export const aiOn = () => !!process.env.AI_API_KEY;

/** The model's JSON -> one AiItem per input line (same order), or null if it can't be trusted. Titles fall back to the note's own text; an assignee
 *  that isn't a known team member or a role that isn't a known role is dropped, so the AI can never route a task somewhere that doesn't exist. */
export function normalizeAi(raw: unknown, lines: string[], names: string[], roles: string[]): AiItem[] | null {
  const items = (raw as { items?: { i?: number; ours?: unknown; title?: unknown; assignee?: unknown; role?: unknown }[] })?.items;
  if (!Array.isArray(items)) return null;
  const out: AiItem[] = [];
  for (let k = 0; k < lines.length; k++) {
    const it = items.find((x) => x?.i === k + 1);
    if (!it || typeof it.ours !== "boolean") return null; // a missing line must not silently vanish: fall back to rules for the whole meeting
    const t = typeof it.title === "string" ? it.title.trim().slice(0, 200) : "", title = t && fromLine(t, lines[k]) ? t : lines[k].slice(0, 200); // a title about something else is dropped
    const assignee = names.find((n) => typeof it.assignee === "string" && n.toLowerCase() === it.assignee.trim().split(/\s+/)[0].toLowerCase());
    const role = roles.find((r) => it.role === r);
    out.push({ ours: it.ours, title, assignee, role });
  }
  return out;
}

/** One JSON-mode call; the parsed object, or null if the reply isn't JSON. gpt-oss "thinks" before answering: low effort + no reasoning in the reply keeps that to a few tokens. */
async function chatJson(system: string, user: string, maxTokens: number): Promise<unknown> {
  const base = (process.env.AI_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/$/, "");
  for (let tries = 0; ; tries++) {
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST", headers: { Authorization: `Bearer ${process.env.AI_API_KEY}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(25000),
      body: JSON.stringify({ model: process.env.AI_MODEL ?? "openai/gpt-oss-20b", temperature: 0, max_tokens: maxTokens, reasoning_effort: "low", include_reasoning: false, response_format: { type: "json_object" }, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
    });
    if (r.status === 429 && tries < 2) { await new Promise((ok) => setTimeout(ok, Math.min(+(r.headers.get("retry-after") ?? 5), 15) * 1000)); continue; } // free tier: wait as told, then retry
    if (r.status === 400 && tries < 1) continue; // the model sometimes breaks its own JSON: one more try
    if (!r.ok) throw new Error(`AI ${r.status} ${(await r.text()).slice(0, 160)}`);
    try { return JSON.parse((await r.json()).choices[0].message.content); } catch { return null; }
  }
}
const numbered = (lines: string[], cap: number) => lines.map((l, k) => `${k + 1}. ${l.replace(/\s+/g, " ").slice(0, cap)}`).join("\n");
const CHUNK = 15; // lines per call: keeps each request small enough for the free tier's tokens-per-minute cap

const words = (t: string) => new Set((t.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? []).map((w) => w.slice(0, 5)));
/** Does a title come from this line? A title sharing no word with it belongs to another line. */
export const fromLine = (title: string, line: string) => { const l = words(line); return [...words(title)].some((w) => l.has(w)); };

/** Which lines of a meeting's notes are work for us, with a clean title, the person named and the kind of work. "Not work" (a concern, a goal, a decision, a standing reminder) and the client's own items both come back ours:false. */
export async function classifyItems(brand: string, lines: string[], names: string[], roles: Record<string, string[]>): Promise<AiItem[] | null> {
  const system = `You sort notes from a meeting between the agency HavStrategy and its client ${brand}. For every numbered line give k:
"task" = HavStrategy has to do one specific thing that can be finished and ticked off. A passive line counts if it names something to deliver ("The first six posts will be shared with the client"). A line that starts with an action verb after any "Name:" label (rework, re-edit, clarify, share, fix) is always a task, except a standing reminder. "Owner not stated", "Agency" and "<Name>'s team" mean us.
"client" = the client or a third party does it.
"talk" = nothing to do: an opinion, concern, compliment, goal, direction or strategy ("The focus will be on lifestyle visuals", "The client felt the feed is static"), a decision already made, something that depends on a later event with no action now ("Posting will be planned once access is available"), a standing reminder ("Maintain quality", "Ensure the page stays clean"), or a heading.
t = task title for "task" lines: verb first, max 14 words, keep names, numbers, dates; only what that line says. Else "".
who = a first name from [${names.join(", ")}] only if the line names that person as the doer, else "".
role = the kind of work, one of: ${Object.keys(roles).join(", ")}, else "". video = anything about reels, videos, footage, shoots, editing, voiceover, videographers. graphic = still images: static posts, ad creatives, carousels, banners, logos, mood boards, the feed grid. website = site changes, tracking, access. ads = Meta or Google campaigns. social = content calendar, captions, post and story write-ups, scheduling or publishing posts. account = decks, calls, minutes, approvals, reports to the client.
Reply with ONLY this JSON: {"items":[{"n":1,"k":"task","t":"","who":"","role":""}]}, one item per line, n = the line's number.`;
  const all: AiItem[] = [];
  for (let at = 0; at < lines.length; at += CHUNK) {
    const part = lines.slice(at, at + CHUNK);
    const o = (await chatJson(system, numbered(part.map((l) => l.replace(/^owner not stated:\s*/i, "")), 300), 80 * part.length + 500)) as { items?: { n?: number; k?: string; t?: string; who?: string; role?: string }[] } | null;
    const got = Array.isArray(o?.items) ? normalizeAi({ items: o.items.map((x) => ({ i: Number(x?.n), ours: ["task", "client", "talk"].includes(x?.k ?? "") ? x.k === "task" : undefined, title: x?.t, assignee: x?.who, role: x?.role })) }, part, names, Object.keys(roles)) : null;
    if (!got) return null;
    all.push(...got);
  }
  return all;
}

/** Per client message: is it feedback on the design/video/creative the agency just shared (Y) or something else (N)? One call, one letter per line;
 *  null if the AI is off or the reply can't be trusted (the caller then skips those messages rather than guess). */
export async function creativeFeedback(texts: string[]): Promise<boolean[] | null> {
  if (!aiOn() || !texts.length) return null;
  const base = (process.env.AI_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/$/, "");
  const system = "A designer/editor just shared creatives (designs, videos) with a client. For each numbered client message answer Y if it is feedback, approval, change request or comment on those creatives, N if it is about anything else (meetings, billing, products, chit-chat). Output only one letter per line, in order.";
  const r = await fetch(`${base}/chat/completions`, {
    method: "POST", headers: { Authorization: `Bearer ${process.env.AI_API_KEY}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(25000),
    body: JSON.stringify({ model: process.env.AI_MODEL ?? "openai/gpt-oss-20b", temperature: 0, max_tokens: 4 * texts.length + 200, reasoning_effort: "low", include_reasoning: false, messages: [{ role: "system", content: system }, { role: "user", content: texts.map((t, k) => `${k + 1}. ${t.slice(0, 300)}`).join("\n") }] }),
  });
  if (!r.ok) return null;
  const got = ((await r.json()).choices?.[0]?.message?.content ?? "").split("\n").map((l: string) => l.trim().match(/^(?:\d+[.:)]?\s*)?([YN])\b/i)?.[1]).filter(Boolean) as string[];
  return got.length === texts.length ? got.map((c) => c.toUpperCase() === "Y") : null;
}

export type Ask = { task: boolean; title: string; due?: string };
/** The model's items -> one Ask per line, or null if a line is missing (the caller then uses its own rules). */
export function normalizeAsks(raw: unknown, lines: string[]): Ask[] | null {
  const items = (raw as { items?: { n?: unknown; task?: unknown; t?: unknown; due?: unknown }[] })?.items;
  if (!Array.isArray(items)) return null;
  const out = lines.map((l, k): Ask | null => {
    const x = items.find((y) => Number(y?.n) === k + 1);
    if (!x || typeof x.task !== "boolean") return null;
    const t = typeof x.t === "string" ? x.t.trim().slice(0, 200) : "", due = typeof x.due === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x.due) ? x.due : undefined;
    return { task: x.task, title: t && fromLine(t, l) ? t : l.slice(0, 200), due };
  });
  return out.every(Boolean) ? (out as Ask[]) : null;
}

/** Client messages that @mention one of us: is each one real work or just chat, and if work, a proper task title (verb first) and due date. null = AI off or the reply can't be trusted. */
export async function clientTasks(brand: string, lines: string[], today: string): Promise<Ask[] | null> {
  if (!aiOn() || !lines.length) return null;
  const system = `Each numbered line is written by the client ${brand} to someone at the agency HavStrategy. task = true only if the client wants something made, changed, fixed, checked, written, reviewed or delivered by us; a complaint about our work counts, the task is to fix it. task = false if it is chat: thanks, approval, good news, an answer to our question, what the client or their own people will do, a yes/no or "right?" question, asking for the link to a call or meeting, or fixing its time.
t = for true: task title, verb first, max 14 words, keep names of products, numbers and dates, no @names, no status notes such as "Done" or "to confirm". Else "".
due = YYYY-MM-DD if the line states or clearly implies a date (today is ${today}), else "".
Reply with ONLY this JSON: {"items":[{"n":1,"task":true,"t":"","due":""}]}, one item per line, n = the line's number.`;
  return normalizeAsks(await chatJson(system, numbered(lines, 500), 80 * lines.length + 500), lines);
}
