// Slack + MoM -> Notion team tasks. No AI: everything keys off fixed formats, so people write in them and the rules do the rest.
//   Slack message starting "todo:" or "action:"  -> one task per @mentioned person (poster if nobody is mentioned)
//   MoM page, "Action items" heading, lines "Task — @Owner — 20 Dec" -> one task per line for that owner
// Pure functions only (no network) so lib/teamSync.test.ts can run them; the I/O lives in lib/teamSyncRun.ts.

export type Member = { name: string; slackId: string; taskDb: string };
export type Project = { name: string; channel?: string /* only if the Slack channel isn't "<name>-x-havstrategy" */; projectPage: string; logDb?: string; momDb?: string };
/** TEAM_SYNC_CONFIG "projects" entries only OVERRIDE what is auto-found (Project Status rows, "<name>-x-havstrategy" channels, "<name> ... Log" databases). */
export type Override = Partial<Project> & { name: string; skip?: boolean /* leave this project out entirely */ };
export type Config = { team?: Member[] /* optional: people are found by name in Notion when absent */; projects: Override[]; weeklyChecklist?: string[] };

/** TEAM_SYNC_CONFIG env (JSON). Throws a readable message so a bad paste is obvious in the cron response. */
export function parseConfig(raw: string | undefined): Config {
  if (!raw) return { team: [], projects: [] }; // everything is auto-discovered
  let c: Config;
  try { c = JSON.parse(raw); } catch { throw new Error("TEAM_SYNC_CONFIG is not valid JSON"); }
  if (c.projects !== undefined && !Array.isArray(c.projects)) throw new Error('TEAM_SYNC_CONFIG "projects" must be an array');
  c.projects ??= [];
  c.team ??= [];
  return c;
}

/** Slack markup out of a message: mentions dropped, <url|label> -> label, whitespace squeezed, capped at 200 chars. */
export const cleanText = (t: string) => t.replace(/<@[A-Z0-9]+>/g, "").replace(/<([^|>]+)\|([^>]+)>/g, "$2").replace(/<([^>]+)>/g, "$1").replace(/\s+/g, " ").trim().slice(0, 200);

/** Slack text -> { title, mentions } when it starts with todo:/action:, else null. Mentions arrive as <@U123>; links as <url|label>. */
export function parseTodo(text: string): { title: string; mentions: string[] } | null {
  const m = text.match(/^\s*(?:todo|action)\s*:\s*([\s\S]+)/i);
  if (!m) return null;
  const mentions = [...m[1].matchAll(/<@([A-Z0-9]+)>/g)].map((x) => x[1]);
  const title = cleanText(m[1]);
  return title ? { title, mentions } : null;
}

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** "Task — @Owner — 20 Dec" (separators: em/en dash or |). Owner and due are both optional; a due date with no year gets `now`'s year. */
export function parseActionLine(line: string, now = new Date()): { title: string; owner?: string; due?: string } | null {
  const parts = line.split(/\s+[—–]\s+|\s*\|\s*/).map((s) => s.trim()).filter(Boolean);
  if (!parts[0]) return null;
  let owner: string | undefined, due: string | undefined;
  for (const x of parts.slice(1)) {
    if (x.startsWith("@")) owner = x.slice(1).trim();
    else {
      const d = new Date(/\d{4}/.test(x) ? x : `${x} ${now.getFullYear()}`);
      if (!isNaN(d.getTime())) due = iso(d);
    }
  }
  return { title: parts[0].slice(0, 200), owner, due };
}

export type SimpleBlock = { type: string; text: string; checked?: boolean };

/** The lines under the first "Action items" heading, up to the next heading. Ticked to-dos are skipped (already done). */
export function actionItems(blocks: SimpleBlock[]): string[] {
  const out: string[] = [];
  let on = false;
  for (const b of blocks) {
    if (/^heading_/.test(b.type)) { if (on) break; on = /action\s*items?/i.test(b.text); continue; }
    if (on && /^(to_do|bulleted_list_item|numbered_list_item|paragraph)$/.test(b.type) && b.text.trim() && !b.checked) out.push(b.text.trim());
  }
  return out;
}

type StatusDef = { options: { id: string; name: string }[]; groups: { name: string; option_ids: string[] }[] };
export type Schema = Record<string, { type: string; status?: StatusDef; select?: { options: { name: string }[] } }>;

/** The real property name for `name`, ignoring case ("assigned date" = "Assigned Date"). */
export const keyOf = (schema: Schema, name: string) => Object.keys(schema).find((k) => k.toLowerCase() === name.toLowerCase());
/** The status-type property (databases call it Status, Task Status or Final Status). */
export const statusKey = (schema: Schema) => Object.keys(schema).find((k) => schema[k].type === "status");
/** The status a new task starts in: first option of the "To-do" group (Not started / To do / To do👀 depending on the database). */
export function initialStatus(def?: StatusDef): string | undefined {
  const g = def?.groups.find((x) => /to.?do/i.test(x.name)) ?? def?.groups[0];
  return def?.options.find((o) => o.id === g?.option_ids[0])?.name ?? def?.options[0]?.name;
}
/** The priority a new task gets, as [property, option]: views often filter on priority, so a task with none would not show up. Status-type
 *  priority ("Low priority" is the To-do group's first option) or select-type with a "low" option; none if the database has no such property. */
export function defaultPriority(schema: Schema): [string, string] | undefined {
  const k = Object.keys(schema).find((x) => /priority/i.test(x) && ["status", "select"].includes(schema[x].type));
  if (!k) return undefined;
  const v = schema[k].type === "status" ? initialStatus(schema[k].status) : schema[k].select?.options.find((o) => /low/i.test(o.name))?.name;
  return v ? [k, v] : undefined;
}
/** The date property a new task's "assigned" date goes in, if the database has one (not Completed On / created_time). */
export const assignedKey = (schema: Schema) => Object.keys(schema).find((k) => schema[k].type === "date" && /assign|task date/i.test(k));

/** One Notion property payload for `value`, shaped by the property's real type in the database. Unknown name/type -> nothing (never throws). */
export function propValue(schema: Schema, name: string, value: string | undefined): Record<string, unknown> {
  const k = keyOf(schema, name);
  const t = k && schema[k].type;
  if (!k || !t || !value) return {};
  name = k;
  const rt = [{ type: "text", text: { content: value.slice(0, 1900) } }];
  switch (t) {
    case "title": return { [name]: { title: rt } };
    case "rich_text": return { [name]: { rich_text: rt } };
    case "url": return { [name]: { url: value } };
    case "select": return { [name]: { select: { name: value } } };
    case "status": return { [name]: { status: { name: value } } };
    case "date": return { [name]: { date: { start: value } } };
    case "relation": return { [name]: { relation: [{ id: value }] } };
    default: return {};
  }
}

/** The database's title property name (every Notion database has exactly one). */
export const titleProp = (schema: Schema) => Object.keys(schema).find((k) => schema[k].type === "title") ?? "Name";

/** Monday of `d`'s week as YYYY-MM-DD, the idempotency key for the weekly checklist. */
export function weekKey(d: Date): string {
  const x = new Date(d);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return iso(x);
}

/** Case-insensitive team lookup by display name (MoM owners are typed by hand: "@akshit"). */
export const memberByName = (team: Member[], name?: string) => name ? team.find((m) => m.name.toLowerCase() === name.toLowerCase()) : undefined;

const SUFFIX = "-x-havstrategy"; // same convention as client-alerts/ack_bot.py
export const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, ""); // "Lavanaé" = lavanae, "Sense Within" = sense-with-in
/** The Slack channel id for a project: its explicit `channel`, else the "<name>-x-havstrategy" channel. If several match, the one the bot is in wins. */
export const channelFor = (p: Override, channels: { id: string; name: string; is_member?: boolean }[]) =>
  p.channel ?? channels.filter((c) => c.name.endsWith(SUFFIX) && norm(c.name.slice(0, -SUFFIX.length)) === norm(p.name)).sort((a, b) => +!!b.is_member - +!!a.is_member)[0]?.id;

/** The task title for a message: its todo:/action: text if it has that prefix, else the cleaned message. */
export const taskTitle = (text: string) => parseTodo(text)?.title ?? cleanText(text);

/** Slack user ids who reacted with `emoji` (name without colons, e.g. "memo" for the 📝). */
export const reactors = (reactions: { name: string; users?: string[] }[] | undefined, emoji: string) =>
  (reactions ?? []).filter((r) => r.name === emoji || r.name.startsWith(`${emoji}::`)).flatMap((r) => r.users ?? []);

/** The person's own task database among Notion search results: title starts with their first name and mentions "task"
 *  ("Akshit December 2026 tasks"). Prefers the one naming the current month ("Raman December Tasks" over "Raman November Tasks"). */
export const taskDbFor = (name: string, dbs: { id: string; title: string }[], now = new Date()) => {
  const first = name.trim().split(/\s+/)[0].toLowerCase();
  if (!first) return undefined;
  const mine = dbs.filter((d) => d.title.toLowerCase().startsWith(first) && /task/i.test(d.title));
  const month = now.toLocaleString("en-US", { month: "long" }).toLowerCase();
  return (mine.find((d) => d.title.toLowerCase().includes(month)) ?? mine[0])?.id;
};

/** A message's text for the log: its own text, else the names of the files it shares ("" if neither). */
export const messageText = (m: { text?: string; files?: { name?: string }[] }) =>
  (m.text ?? "").trim() || (m.files?.length ? `[file: ${m.files.map((f) => f.name ?? "unnamed").join(", ")}]` : "");

/** The log database for a brand: title has the brand name and "log" ("Veda Luxe Slack Message Log", "Aureed Client Message Log"). */
export const logDbFor = (brand: string, dbs: { id: string; title: string }[]) =>
  dbs.find((d) => norm(d.title).includes(norm(brand)) && /log/i.test(d.title) && !/deliver|feedback|track/i.test(d.title))?.id;
