// Slack + MoM -> Notion team tasks. No AI: everything keys off fixed formats, so people write in them and the rules do the rest.
//   Slack message starting "todo:" or "action:"  -> one task per @mentioned person (poster if nobody is mentioned)
//   MoM page, "Action items" heading, lines "Task — @Owner — 20 Dec" -> one task per line for that owner
// Pure functions only (no network) so lib/teamSync.test.ts can run them; the I/O lives in lib/teamSyncRun.ts.

export type Member = { name: string; slackId: string; taskDb: string };
export type Project = { name: string; channel?: string /* only if the Slack channel isn't "<name>-x-havstrategy" */; projectPage: string; logDb?: string; logPage?: string /* the page linked in Project Status "Client Slack log"; the log database lives in it */; momDb?: string; momPage?: string /* the brand's "<Brand> MoM" page, found via Project Status "Brand MOM" */; research?: string /* the brand's "<Brand> Competitor Research" page, found via Project Status "Competitor Research" */; owner?: string /* team member who gets this brand's HavStrategy-side MoM items; set in TEAM_SYNC_CONFIG */; team?: string[] /* first names working on this brand: role-routed tasks go ONLY to these people; unset = everyone in the role */ };
/** TEAM_SYNC_CONFIG "projects" entries only OVERRIDE what is auto-found (Project Status rows, "<name>-x-havstrategy" channels, "<name> ... Log" databases). */
export type Override = Partial<Project> & { name: string; skip?: boolean /* leave this project out entirely */ };
export type Config = { team?: Member[] /* optional: people are found by name in Notion when absent */; projects: Override[]; weeklyChecklist?: string[]; roles?: Record<string, string[]> /* overrides DEFAULT_ROLES */ };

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

const esc = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Discussion notes: past-tense openers ("Discussed pricing", "Client liked the reel"), questions. */
const TALK = /^(discuss(ed|ion)|talked|spoke|mentioned|noted|reviewed|explained|shared that|informed|updated|asked (about|whether|if)|(client|they|he|she|team|we)\s+(said|felt|liked|loved|wants?ed|discussed|mentioned|noted|asked|was|were|had|is|are)\b)|\?\s*$/i;
/** One MoM action line -> task(s). Real MoMs read "HavStrategy to send the shortlist", "Prateek and Trishla to shoot X", or just "Revise slides".
 *  Ours = a "@Name" owner, a team first name in the line, or no named subject / "HavStrategy" (then `brandOwner`). Another party as subject
 *  (the client side) -> null: not our task. owners [] = ours but nobody to give it to. */
export function parseMomItem(line: string, names: string[], brandOwner?: string, now = new Date()): { title: string; owners: string[]; due?: string } | null {
  line = line.replace(/^incomplete to-?do item\s*/i, "").replace(/\s*\[\d+\]$/, ""); // Notion's to-do text and footnote marks
  if (/^no (other|further|additional)\b/i.test(line)) return null;
  if (TALK.test(line.trim())) return null; // a discussion point or question, not something to do
  const a = parseActionLine(line, now);
  if (!a) return null;
  const sub = a.title.match(/^([^:]{2,60}):\s+(.+)$/) ?? a.title.match(/^([A-Z][\w&.'-]*(?:(?:,|\s+and|\s+&)?\s+[A-Z][\w&.'-]*){0,3})\s+to\s+(.+)$/);
  const mentioned = (t: string) => names.filter((n) => new RegExp(`\\b${esc(n)}\\b`, "i").test(t));
  const isUs = (t: string) => /hav\s*strategy|\bhs\b|\bour team\b|\bwe\b|\bboth\b|\bagency\b/i.test(t);
  let owners = a.owner ? [a.owner] : [], title = a.title;
  if (sub && !a.owner) {
    const who = mentioned(sub[1]);
    if (!who.length && !isUs(sub[1])) return null;
    owners = who; title = sub[2];
  }
  if (!owners.length) owners = mentioned(title);
  if (!owners.length && brandOwner) owners = [brandOwner];
  return { title: title.charAt(0).toUpperCase() + title.slice(1), owners: [...new Set(owners)], due: a.due };
}

/** Who does which kind of work (first names; tasks rotate between the people of a role). Override a role with TEAM_SYNC_CONFIG "roles". */
export const DEFAULT_ROLES: Record<string, string[]> = { account: ["Shreya", "Ishika", "Atharvan"], social: ["Ishika", "Adarsh"], graphic: ["Aryan", "Akash", "Shubhi"], video: ["Aryan"], website: ["Mayank"], ads: ["Mayank", "Haider", "Tushar"] };
const SPELLINGS: Record<string, string> = { atharavan: "Atharvan", subhi: "Shubhi" }; // how Notion titles write them -> how the roles do
/** First name in its one agreed spelling. */
export const personName = (name: string) => { const first = name.trim().split(/\s+/)[0]; return SPELLINGS[first.toLowerCase()] ?? first; };
/** The people of a role who are on the brand's Team (everyone in the role when the brand has no Team). Social work on a brand without a social person goes to its managers. */
export const poolFor = (roles: Record<string, string[]>, role: string, team?: string[]): string[] => {
  const mine = team?.length ? team.map((n) => norm(personName(n))) : undefined, pool = (roles[role] ?? []).filter((n) => !mine || mine.includes(norm(personName(n))));
  return !pool.length && role === "social" ? poolFor(roles, "account", team) : pool;
};
// First match wins, so "ad creatives" is graphic work, not ads, and "shoot a reel for the mood board" is video.
const RULES: [string, RegExp][] = [
  ["account", /\b(meeting minutes|follow-?up call|deck|client approval)\b/i],
  ["social", /\b(content calendar|calendar|captions?|hashtags?|post (copy|write-?ups?)|(schedule|publish) (the |all )?(posts?|stories)|community management)\b/i],
  ["website", /\b(website|web ?site|product pages?|landing pages?|home ?page|shopify|analytics|clarity|pixel|gtm|tracking|access)\b/i],
  ["video", /\b(reels?|shoots?|videos?|videograph\w*|(re-?)?edit(ing)?|teaser|b-?rolls?|voice ?over|footage|clips?|script)\b/i],
  ["graphic", /\b(creatives?|carousels?|banners?|logos?|design|mood ?boards?|posters?|thumbnails?|graphics?|visuals?|static|illustrat\w*|animat\w*|word ?mark|letterhead|visiting card)\b/i],
  ["ads", /\b(ads?|campaigns?|retarget\w*|roas|budget|performance|catalog(ue)?|instagram shop)\b/i],
];
/** The kind of work a task is (a key of the roles map), or undefined when no rule fits. */
export const roleFor = (title: string) => RULES.find(([, re]) => re.test(title))?.[0];
const VIDEO = /\b(reels?|videos?|videograph\w*|b-?rolls?|footage|voice ?over|raw clips?|teaser|shoots?)\b/i, STILL = /\b(covers?|thumbnails?|posters?|statics?|carousels?)\b/i;
/** Video work is never graphic work, whatever the AI or an "Owner: Creative Team" cell says: `role`, corrected by what the note itself is about. */
export const fixRole = (role: string | undefined, text: string) => (role === "graphic" && VIDEO.test(text) && !STILL.test(text) ? "video" : role === "ads" && /\bad creatives?\b/i.test(text) ? "graphic" : role);

/** A line that states something instead of asking for something: a goal, a concern, a direction. Only used where no AI has judged the line. */
export const isStatement = (line: string) => /^(the|this|these|that|it|they|there|overall|posting|further|currently)\b/i.test(line.trim()) && !/\b(will|to) be (shared|sent|delivered|submitted|provided|uploaded|published)\b/i.test(line);
/** Standing advice ("Maintain the improved quality", "Ensure the homepage remains clean") with no date or urgency: nothing to tick off. */
export const isStanding = (item: string, due = "") => (/^(maintain|continue|keep|track progress|monitor)\b/i.test(item.trim()) || /^ensure\b.*\b(remains?|stays?|continues?)\b/i.test(item.trim())) && !/\d|immediate|urgent|asap|today|tomorrow|(mon|tues|wednes|thurs|fri|satur)day/i.test(due);

const STOP = new Set("the and for with from that this into our your their will should team client before after once all any new today tomorrow".split(" "));
const tokens = (t: string) => new Set((t.toLowerCase().replace(/\(by [^)]*\)/g, "").match(/[\p{L}\d]{2,}/gu) ?? []).filter((w) => !STOP.has(w) && (w.length > 2 || /\d/.test(w))).map((w) => w.slice(0, 5)));
/** The same task in other words: at least 80% of the shorter title's words (3+) are in the longer one, and neither names a number or month the other contradicts. Meeting notes get reworded and re-saved. */
export function sameTask(a: string, b: string): boolean {
  const x = tokens(a), y = tokens(b), [s, l] = x.size <= y.size ? [x, y] : [y, x], num = (t: Set<string>) => [...t].filter((w) => /^(\d.*|janua|febru|march|april|june|july|augus|septe|octob|novem|decem|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)$/.test(w));
  if (s.size < 3) return norm(a) === norm(b);
  if (num(x).length && num(y).length && !num(x).some((n) => y.has(n))) return false;
  return [...s].filter((w) => l.has(w)).length / s.size >= 0.8;
}

export type SimpleBlock = { type: string; text: string; checked?: boolean };

/** The lines under every "Action items" / "Next steps" / "Follow-ups" heading, each up to the next heading, plus loose to-dos anywhere
 *  (Notion AI notes and hand-written MoMs both end up in one of those). Ticked to-dos are skipped (already done). */
export function actionItems(blocks: SimpleBlock[]): string[] {
  const LIST = /^(bulleted_list_item|numbered_list_item)$/, out: string[] = [], para: string[] = [];
  let on = false, sectionLists = 0;
  const flush = () => { if (on && !sectionLists) out.push(...para.slice(0, 10)); para.length = 0; sectionLists = 0; };
  for (const b of blocks) {
    if (/^heading_/.test(b.type)) { flush(); on = /action\s*items?|next\s*steps?|follow[- ]?ups?/i.test(b.text); continue; }
    if (/^transcript\b/i.test(b.text.trim())) { flush(); on = false; continue; } // a meeting transcript is never a list of tasks
    if (!b.text.trim() || b.checked) continue;
    if (b.type === "to_do") out.push(b.text.trim());
    else if (on && LIST.test(b.type)) { out.push(b.text.trim()); sectionLists++; }
    else if (on && b.type === "paragraph") para.push(b.text.trim()); // plain lines count only when the section has no bullets (hand-written MoMs); a transcript after a bulleted list is ignored
  }
  flush();
  return [...new Set(out)].filter((l) => l.length <= 400);
}

/** A MoM posted as a Slack message (by the team): its action items, found the same way as on a Notion page. Slack bullets/bold are stripped. */
/** A CLIENT message that hands a team member work: each bullet of a list (2+ bullets) that @mentions one of us, or a short message that @mentions one of us. The AI then says which are work and which are chat (clientTasks); `sure` = the wording alone asks for something, used when there is no AI. Lines the client keeps for themselves have no team mention, so they never become our tasks. */
export function clientAsks(text: string, isTeam: (id: string) => boolean): { line: string; ids: string[]; sure: boolean }[] {
  const BUL = /^\s*(?:[-•*▪◦]|\d+[.)])\s+/, mine = (line: string) => [...new Set([...line.matchAll(/<@(\w+)>/g)].map((x) => x[1]).filter(isTeam))];
  const bullets = text.split("\n").filter((l) => BUL.test(l)).map((l) => l.replace(BUL, "").trim());
  const lines = bullets.length >= 2 ? bullets : text.length <= 600 ? [text.replace(/\s+/g, " ").trim()] : [], sure = bullets.length >= 2 || /\b(please|pls|kindly|can you|could you|would you|need you|requesting)\b/i.test(text);
  return [...new Map(lines.filter((l) => l.length > 15).map((l) => [l, { line: l, ids: mine(l), sure }])).values()].filter((x) => x.ids.length).slice(0, 15);
}

export function slackMomItems(text: string): string[] {
  const BUL = /^\s*(?:[-•*▪◦]|\d+[.)])\s+/, BOX = /^(\[ \]|☐|:white_large_square:)\s*/;
  const lines = text.split("\n"), CUE = /\b(will|shall|should|must|agreed|needs? to|asked (?:that|for)|action)\b|\bto (?:share|send|give|provide|set up|handle|prepare|create|submit|confirm|review|suggest|follow|check)\b/i;
  const items = actionItems(lines.map((raw): SimpleBlock => {
    const bullet = BUL.test(raw), t = raw.replace(BUL, "").trim(), box = BOX.test(t), bare = t.replace(BOX, "").replace(/^[*_]+|[*_:]+$/g, "").trim();
    if (!bullet && !box && /^(action\s*items?|next\s*steps?|follow[- ]?ups?)$/i.test(bare)) return { type: "heading_3", text: bare };
    return { type: box ? "to_do" : bullet ? "bulleted_list_item" : "paragraph", text: box ? bare : t };
  }));
  // a MoM with no "Action items" section (sections like "1. SCOPE", "2. PLAN"): its bullets that say somebody will do something; the AI / rules then pick ours
  if (items.length) return items.filter((l) => !/^(\d+[.)]\s*)?(immediate\s+)?(action\s*items?|next\s*steps?)\b.{0,25}$/i.test(l)); // drop heading-like lines
  if (!/minutes of (the )?meeting|\bmom\b/i.test(text.slice(0, 200))) return items;
  return [...new Set(lines.filter((l) => BUL.test(l)).map((l) => l.replace(BUL, "").trim()).filter((l) => l.length > 15 && CUE.test(l)))].slice(0, 30);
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
/** The Slack channel id for a project: its explicit `channel`, else the "<name>-x-havstrategy" channel. If several match, the one the bot is in wins.
 *  No exact match: the one channel with extra words in front ("nepal-on-track-x-havstrategy" for On Track). */
export const channelFor = (p: Override, channels: { id: string; name: string; is_member?: boolean }[]) => {
  if (p.channel) return p.channel;
  const base = channels.filter((c) => c.name.endsWith(SUFFIX)).map((c) => ({ ...c, words: c.name.slice(0, -SUFFIX.length).split("-") }));
  const exact = base.filter((c) => norm(c.words.join("")) === norm(p.name)).sort((a, b) => +!!b.is_member - +!!a.is_member)[0];
  const longer = exact ? [] : base.filter((c) => c.words.some((_, i) => i > 0 && norm(c.words.slice(i).join("")) === norm(p.name)));
  return (exact ?? (longer.length === 1 ? longer[0] : undefined))?.id;
};

/** The task title for a message: its todo:/action: text if it has that prefix, else the cleaned message. */
export const taskTitle = (text: string) => parseTodo(text)?.title ?? cleanText(text);

/** Slack user ids who reacted with `emoji` (name without colons, e.g. "memo" for the 📝). */
export const reactors = (reactions: { name: string; users?: string[] }[] | undefined, emoji: string) =>
  (reactions ?? []).filter((r) => r.name === emoji || r.name.startsWith(`${emoji}::`)).flatMap((r) => r.users ?? []);

const MONTH = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i;
/** A person's task databases among Notion search results, the current one first: title starts with their first name (either spelling) and mentions "task".
 *  Current = the period that began most recently, going by the first month in the title: in January "Raman Jan-Mar tasks" beats "Haider Dec/Jan Tasks" and
 *  "Raman December Tasks"; a table made early for next quarter waits for its month. No month in the title = last. Ties keep the given order (newest-edited first).
 *  ponytail: years in titles are ignored (one is mislabelled 2026), so a table over a year old can outrank; archive it or add the year then. */
export const taskDbsFor = (name: string, dbs: { id: string; title: string }[], now = new Date()) => {
  const first = personName(name).toLowerCase();
  if (!first) return [];
  const age = (title: string) => { const m = title.match(MONTH)?.[1].slice(0, 3).toLowerCase(); return m ? (now.getMonth() - "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(m) / 3 + 12) % 12 : 12; };
  return dbs.filter((d) => personName(d.title).toLowerCase() === first && /task/i.test(d.title)).sort((a, b) => age(a.title) - age(b.title)).map((d) => d.id);
};
/** The one new tasks go into. */
export const taskDbFor = (name: string, dbs: { id: string; title: string }[], now?: Date): string | undefined => taskDbsFor(name, dbs, now)[0];

/** A message's text for the log: its own text, else the names of the files it shares ("" if neither). */
export const messageText = (m: { text?: string; files?: { name?: string }[] }) =>
  (m.text ?? "").trim() || (m.files?.length ? `[file: ${m.files.map((f) => f.name ?? "unnamed").join(", ")}]` : "");

const ACK = new Set("ok okay okk k kk sure thanks thank thx ty tysm you so much a lot got it noted cool great nice perfect awesome sounds good will do alright fine welcome np no problem received understood done".split(" "));
/** "ok", "thanks!", "got it 👍", "thank you so much :pray:": a pleasantry, not worth a log row. Anything with a real word in it is kept. */
export const isAck = (text: string) => {
  if (!text.trim()) return false;
  const w = text.toLowerCase().replace(/<[^>]*>|:[a-z0-9_+-]+:/g, " ").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  return w.length <= 6 && w.every((x) => ACK.has(x));
};

/** The log database for a brand: title has the brand name and "log" ("Veda Luxe Slack Message Log", "Aureed Client Message Log"). */
export const logDbFor = (brand: string, dbs: { id: string; title: string }[]) =>
  dbs.find((d) => norm(d.title).includes(norm(brand)) && /log/i.test(d.title) && !/deliver|feedback|track(ing|er)/i.test(d.title))?.id;
