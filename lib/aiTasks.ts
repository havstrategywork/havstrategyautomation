// Optional AI pass for MoM action items: reads the lines, says which are HavStrategy's work, writes a clean task title, picks the team member / kind of work.
// Any OpenAI-compatible chat API works; default is Groq's free tier (gpt-oss-20b, no card). Env: AI_API_KEY (unset = AI off, rules in lib/teamSync.ts are used),
// AI_BASE_URL (default https://api.groq.com/openai/v1), AI_MODEL (default openai/gpt-oss-20b).
// Token-lean on purpose: short prompt, one compact line per task as output, 15 items per call. Only the action-item lines and the brand name are sent, never the full MoM or a transcript. The original line is kept verbatim in the task body by the caller.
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
    const title = typeof it.title === "string" && it.title.trim() ? it.title.trim().slice(0, 200) : lines[k].slice(0, 200);
    const assignee = names.find((n) => typeof it.assignee === "string" && n.toLowerCase() === it.assignee.trim().split(/\s+/)[0].toLowerCase());
    const role = roles.find((r) => it.role === r);
    out.push({ ours: it.ours, title, assignee, role });
  }
  return out;
}

// gpt-oss "thinks" before answering: reasoning_effort low + no reasoning in the reply keeps that to a few tokens.
const CHUNK = 15; // lines per call: keeps each request small enough for the free tier's tokens-per-minute cap

/** "Y|Send the deck to Priya|Shreya|graphic" lines (one per input item, in order; no numbering: the model drops it half the time) -> the items shape
 *  normalizeAi reads. One short line per task is far fewer tokens than JSON. */
export function parseAiLines(text: string, offset = 0) {
  const items: { i: number; ours: boolean; title: string; assignee?: string; role?: string }[] = [];
  for (const line of text.split("\n")) {
    const f = line.split("|").map((x) => x.trim());
    if (f.length < 4 || !/^[YN]$/i.test(f[0])) continue;
    const dash = (x: string) => (x === "-" ? undefined : x);
    items.push({ i: offset + items.length + 1, ours: /^y$/i.test(f[0]), title: f.slice(1, -2).join("|"), assignee: dash(f[f.length - 2]), role: dash(f[f.length - 1]) });
  }
  return { items };
}

export async function classifyItems(brand: string, lines: string[], names: string[], roles: Record<string, string[]>): Promise<AiItem[] | null> {
  const base = (process.env.AI_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/$/, "");
  const system = `Triage action items from a meeting with client ${brand} for the agency HavStrategy. One output line per item, in order: Y or N|title|assignee|role
Y = the agency does it, N = the client or a third party does. title: verb first, max 12 words, keep names, numbers, dates. assignee: first name from [${names.join(",")}] only if the item names them, else -. role: ${Object.keys(roles).join("|")} for the kind of work, else -. graphic=design, creatives, logos, banners; video=reels, shoots, editing; website=site changes, tracking, access; ads=Meta/Google ads, campaigns. Output only the lines.`;
  const all: AiItem[] = [];
  for (let at = 0; at < lines.length; at += CHUNK) {
    const part = lines.slice(at, at + CHUNK);
    for (let tries = 0; ; tries++) {
      const r = await fetch(`${base}/chat/completions`, {
        method: "POST", headers: { Authorization: `Bearer ${process.env.AI_API_KEY}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(25000),
        body: JSON.stringify({ model: process.env.AI_MODEL ?? "openai/gpt-oss-20b", temperature: 0, max_tokens: 40 * part.length + 300, reasoning_effort: "low", include_reasoning: false, messages: [{ role: "system", content: system }, { role: "user", content: part.map((l, k) => `${k + 1}. ${l.slice(0, 300)}`).join("\n") }] }),
      });
      if (r.status === 429 && tries < 2) { await new Promise((ok) => setTimeout(ok, Math.min(+(r.headers.get("retry-after") ?? 5), 15) * 1000)); continue; }
      if (!r.ok) throw new Error(`AI ${r.status}`);
      let got: AiItem[] | null = null;
      try { got = normalizeAi(parseAiLines((await r.json()).choices[0].message.content), part, names, Object.keys(roles)); } catch { /* unusable reply */ }
      if (!got) return null;
      all.push(...got);
      break;
    }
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

/** "Share the influencer list|2026-12-26" lines (one per input, in order) -> clean titles + optional ISO due date. null if the reply can't be trusted (count mismatch). */
export function parseTitles(text: string, n: number): { title: string; due?: string }[] | null {
  const got = text.split("\n").map((l) => l.trim().replace(/^\d+[.)]\s*/, "")).filter((l) => l.includes("|")).map((l) => {
    const i = l.lastIndexOf("|"), title = l.slice(0, i).trim().slice(0, 200), d = l.slice(i + 1).trim();
    return { title, due: /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined };
  }).filter((x) => x.title);
  return got.length === n ? got : null;
}

/** A client's requests to one of our team members -> proper task titles (verb first, status notes dropped) and due dates. One call per message; null = AI off/failed, the caller keeps the plain titles. */
export async function tidyTitles(brand: string, lines: string[], today: string): Promise<{ title: string; due?: string }[] | null> {
  if (!aiOn() || !lines.length) return null;
  const base = (process.env.AI_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/$/, "");
  const system = `Each numbered line is a request from client ${brand} to a HavStrategy team member. Rewrite it as a task title: verb first, max 12 words, keep names, numbers and dates. Drop status notes and handoff chatter ("Done", "@x to confirm", "we are waiting for"). Then give the due date as YYYY-MM-DD if the line states or implies one (today is ${today}), else -. Output one line per request, in order: title|due. Only the lines.`;
  let r: Response;
  for (let tries = 0; ; tries++) { // free tier: one wait-and-retry on 429
    r = await fetch(`${base}/chat/completions`, {
    method: "POST", headers: { Authorization: `Bearer ${process.env.AI_API_KEY}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(25000),
    body: JSON.stringify({ model: process.env.AI_MODEL ?? "openai/gpt-oss-20b", temperature: 0, max_tokens: 100 * lines.length + 600, reasoning_effort: "low", include_reasoning: false, messages: [{ role: "system", content: system }, { role: "user", content: lines.map((l, k) => `${k + 1}. ${l.slice(0, 400)}`).join("\n") }] }),
  });
    if (r.status === 429 && tries < 1) { await new Promise((ok) => setTimeout(ok, Math.min(+(r.headers.get("retry-after") ?? 5), 10) * 1000)); continue; }
    break;
  }
  if (!r.ok) return null;
  return parseTitles((await r.json()).choices?.[0]?.message?.content ?? "", lines.length);
}
