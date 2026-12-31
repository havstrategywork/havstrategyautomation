// "Action work": the part of a competitor analysis that says who does what next. Written into the report as a section, then read back out of it and turned into tasks
// (syncStudies in lib/teamSyncRun.ts). The section is the contract, so a report written by the app, by Claude or by hand all work, and editing it before the sync changes the tasks.
// No imports, so node can test it directly.
export const OWNERS = [
  { name: "Shreya", role: "manager, oversees performance marketing" },
  { name: "Mayank", role: "performance marketing" },
] as const;
export type Action = { owner: string; title: string; due?: string; why?: string };
type B = { type: string; text: string; checked?: boolean };
const MAX = 5; // per person per report

const SYSTEM = `From a competitor analysis for one client of the agency HavStrategy, write the next work for two people.
Shreya: manager who oversees performance marketing. Decides and unblocks: agree targets and budget split, get approvals, data and assets from the client, raise problems with the client, brief designers, editors and creators on named angles, review Mayank's test results on a date. Never hands-on: nothing inside the ad account, no tracking tests, no page checks.
Mayank: performance marketer. Hands-on: test tracking, check ad-to-landing-page match, exclude placements, build and launch campaigns, audiences and tests, move budget once decided, pause ads by the kill rules, report numbers.
Rules: 3 to 5 tasks each, most urgent first. Every task must come from a finding or recommendation in the analysis. Start with a verb, max 16 words, specific: name the ad, product, audience, budget or number the analysis gives. One action per task. No two tasks may cover the same thing, for one person or across both: if Mayank does it, Shreya has no task for it. Never invent a number, competitor or finding. Never write a task the analysis advises against. No vague tasks such as "monitor performance" or "analyse competitors".
Before answering, check each Shreya task: if it is done inside the ad account, on the website or in tracking, give it to Mayank instead. Check each Mayank task: if it is a client conversation, an approval or a brief, give it to Shreya instead.
Reply with ONLY this JSON: {"Shreya":[{"task":"","days":1,"why":""}],"Mayank":[{"task":"","days":1,"why":""}]}
days = days from today until due, 1 to 30. why = the finding behind it in plain words, max 20 words, with its figure if there is one; never "Finding 4" or a section name.`;

const iso = (today: string, days: number) => {
  const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1); // Sunday -> Monday
  return d.toISOString().slice(0, 10);
};

/** The model's {"Shreya":[{task,days,why}],"Mayank":[...]} -> actions, at most MAX per person. Items without a task or a usable day count are dropped; anything that isn't JSON gives []. */
export function parseActions(text: string, today: string): Action[] {
  let o: Record<string, unknown>;
  try { o = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)); } catch { return []; }
  return OWNERS.flatMap(({ name }) => (Array.isArray(o?.[name]) ? (o[name] as Record<string, unknown>[]) : []).flatMap((x) => {
    const title = String(x?.task ?? "").replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim(), days = Math.round(Number(x?.days));
    return title && days > 0 ? [{ owner: name as string, title: title.slice(0, 160), due: iso(today, Math.min(30, days)), why: String(x?.why ?? "").replace(/\s+/g, " ").replace(/^\s*(?:finding|action plan|recommendation)[^:]{0,20}:\s*/i, "").trim().slice(0, 300) || undefined }] : [];
  }).slice(0, MAX));
}

const line = (a: Action) => `${a.title}${a.due ? ` (due ${a.due})` : ""}${a.why ? `. Why: ${a.why}` : ""}`;
/** The section as blocks (appended to an existing Notion page) and as markdown (part of a new report). */
export const actionBlocks = (list: Action[]): B[] => [{ type: "heading_2", text: "Action work" }, ...OWNERS.flatMap((o) => {
  const mine = list.filter((a) => a.owner === o.name);
  return mine.length ? [{ type: "heading_3", text: `${o.name} (${o.role})` }, ...mine.map((a) => ({ type: "bulleted_list_item", text: line(a) }))] : [];
})];
export const actionMarkdown = (list: Action[]) => actionBlocks(list).map((b) => `${{ heading_2: "\n## ", heading_3: "\n### " }[b.type] ?? "- "}${b.text}`).join("\n").trim();

/** Reads the section back: "Action work" heading > a heading starting with the person's name > bullets "Task (due 2027-01-02). Why: ...". Ticked to-dos are skipped. */
export function readActions(blocks: B[]): Action[] {
  const out: Action[] = [];
  let on = false, owner: string | undefined;
  for (const b of blocks) {
    const t = b.text.trim();
    if (b.type.startsWith("heading_")) {
      const who = OWNERS.find((o) => t.toLowerCase().startsWith(o.name.toLowerCase()))?.name;
      if (/^action work\b/i.test(t)) { on = true; owner = undefined; }
      else if (on && who) owner = who;
      else { owner = undefined; if (b.type !== "heading_3") on = false; }
      continue;
    }
    if (!on || !owner || !t || b.checked || !/^(bulleted_list_item|numbered_list_item|to_do)$/.test(b.type)) continue;
    const [head, ...why] = t.split(/\.?\s*\bWhy:\s*/), due = head.match(/\(due (\d{4}-\d{2}-\d{2})\)/i)?.[1];
    const title = head.replace(/\s*\(due [^)]*\)/i, "").replace(/[.\s]+$/, "").trim();
    if (title) out.push({ owner, title: title.slice(0, 180), due, why: why.join(" ").trim() || undefined });
  }
  return out;
}

/** The analysis text -> who does what next. One call; throws a readable reason if the AI is off, fails, or replies with nothing usable. `waitMs` = the longest rate-limit wait allowed. */
export async function actionWork(project: string, report: string, today: string, waitMs = 0): Promise<Action[]> {
  if (!process.env.AI_API_KEY) throw new Error("AI_API_KEY is not set");
  const base = (process.env.AI_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/$/, "");
  for (let tries = 0; ; tries++) {
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST", headers: { Authorization: `Bearer ${process.env.AI_API_KEY}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({ model: process.env.AI_MODEL ?? "openai/gpt-oss-20b", temperature: 0.2, max_tokens: 3500, reasoning_effort: "low", include_reasoning: false, response_format: { type: "json_object" }, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `Client: ${project}. Today: ${today}.\n\nANALYSIS:\n${report.slice(0, 16000)}` }] }), // low effort: the model's hidden reasoning counts against max_tokens and once ate the whole reply. Sized for the free tier's 8k tokens a minute
    });
    if (r.status === 429 && waitMs && tries < 2) { await new Promise((ok) => setTimeout(ok, Math.min(+(r.headers.get("retry-after") ?? 20) * 1000, waitMs))); continue; }
    if (!r.ok) throw new Error(`AI ${r.status}`);
    const got = parseActions((await r.json()).choices?.[0]?.message?.content ?? "", today);
    if (OWNERS.some((o) => !got.some((a) => a.owner === o.name))) throw new Error("the AI's reply was cut short or unusable"); // half a list would silently leave one person without work
    return got;
  }
}
