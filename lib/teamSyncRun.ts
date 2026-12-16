// The I/O half of lib/teamSync.ts: Slack Web API + Notion API. Called from app/api/cron/team-sync. Everything is discovered by name, so
// TEAM_SYNC_CONFIG is only for overrides: Project Status rows -> projects, "<project>-x-havstrategy" -> channel, "<project> ... Log" -> log database,
// "<Person> ... tasks" -> that person's task database.
// ponytail: threads older than RESCAN_DAYS are not re-read for new replies; one Slack/Notion call at a time. Events API if near-real-time matters.
import { db } from "./db.ts";
import { notionApi } from "./notion.ts";
import {
  actionItems, assignedKey, defaultPriority, channelFor, initialStatus, logDbFor, messageText, norm, parseActionLine, parseTodo, propValue, reactors, statusKey, taskDbFor, taskTitle, titleProp, weekKey,
  type Config, type Project, type Schema, type SimpleBlock,
} from "./teamSync.ts";

const REACT = "memo"; // 📝 on a message = "add this to my tasks"
const RESCAN_DAYS = 3; // reactions land after a message is posted, so recent messages are re-read each run (duplicates are blocked by the Slack link)
const BACKFILL_DAYS = Number(process.env.TEAM_SYNC_BACKFILL_DAYS) || 1; // how far back a channel's FIRST run reads

const slack = async (method: string, params: Record<string, string>) => {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Error("SLACK_BOT_TOKEN is not set");
  const r = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
  const j = await r.json();
  if (!j.ok) throw new Error(`Slack ${method}: ${j.error}`);
  return j;
};

// ---- Notion helpers ----
const schemas = new Map<string, Schema>();
async function schemaOf(dbId: string): Promise<Schema> {
  if (!schemas.has(dbId)) schemas.set(dbId, ((await notionApi(`/databases/${dbId}`, "GET")) as { properties: Schema }).properties);
  return schemas.get(dbId)!;
}
/** First row of `dbId` matching `filter`, or null. */
const find = async (dbId: string, filter: unknown) => ((await notionApi(`/databases/${dbId}/query`, "POST", { filter, page_size: 1 })) as { results: { id: string }[] }).results[0] ?? null;
const createPage = (dbId: string, properties: Record<string, unknown>, children?: unknown[]) => notionApi("/pages", "POST", { parent: { database_id: dbId }, properties, children });
const rt = (s: string) => [{ type: "text", text: { content: s } }];
const para = (s: string) => ({ object: "block", type: "paragraph", paragraph: { rich_text: rt(s.slice(0, 1900)) } });
const todo = (s: string) => ({ object: "block", type: "to_do", to_do: { rich_text: rt(s.slice(0, 1900)), checked: false } });
const paras = (s: string) => (s.match(/[\s\S]{1,1900}/g) ?? [""]).slice(0, 90).map(para); // Notion caps a text block at 2000 chars, a request at 100 blocks

/** Every database the integration can see, newest-edited first (one page of 100: ponytail, paginate if the workspace outgrows it). */
let dbsCache: { id: string; title: string }[] | null = null;
async function allDbs() {
  dbsCache ??= ((await notionApi("/search", "POST", { filter: { property: "object", value: "database" }, sort: { direction: "descending", timestamp: "last_edited_time" }, page_size: 100 })) as
    { results: { id: string; title?: { plain_text: string }[] }[] }).results.map((d) => ({ id: d.id, title: (d.title ?? []).map((t) => t.plain_text).join("").trim() }));
  return dbsCache;
}

/** A person's task database: TEAM_SYNC_CONFIG "team" entry by name if there is one, else found in Notion by name. */
async function dbOfPerson(cfg: Config, name: string): Promise<string | undefined> {
  const first = name.trim().split(/\s+/)[0].toLowerCase();
  const hit = cfg.team?.find((m) => m.name.toLowerCase() === first || m.name.toLowerCase() === name.toLowerCase());
  return hit?.taskDb || taskDbFor(name, await allDbs());
}

/** The projects: every row of the "Project Status" database (minus HS / ALL brands), with config overrides merged in. */
async function loadProjects(cfg: Config, only?: string): Promise<Project[]> {
  const dbs = await allDbs(), ps = dbs.find((d) => /^project status/i.test(d.title));
  if (!ps) throw new Error('No "Project Status" database visible to the Notion integration (share the Project Status page with it)');
  const rows = ((await notionApi(`/databases/${ps.id}/query`, "POST", { page_size: 100 })) as { results: { id: string; properties: Record<string, { type: string; title?: { plain_text: string }[] }> }[] }).results;
  return rows.flatMap((r) => {
    const name = (Object.values(r.properties).find((x) => x.type === "title")?.title ?? []).map((t) => t.plain_text).join("").trim();
    if (!name || /^(hs|all brands)$/i.test(name) || (only && norm(only) !== norm(name))) return [];
    const o = cfg.projects.find((x) => norm(x.name) === norm(name));
    if (o?.skip) return [];
    return [{ name, projectPage: r.id, channel: o?.channel, logDb: o?.logDb ?? logDbFor(name, dbs), momDb: o?.momDb }];
  });
}

// ---- cursors (Mongo settings doc "teamSync") ----
async function cursors() { return (await (await db()).settings.findOne({ _id: "teamSync" }))?.cursors ?? {}; }
async function setCursor(key: string, value: string) {
  await (await db()).settings.updateOne({ _id: "teamSync" }, { $set: { [`cursors.${key}`]: value, updatedAt: new Date() } }, { upsert: true });
}

/** A task row in the task database `taskDb`. Returns false when it already exists: same Slack link (any status), or same title on the
 *  same project while still open. Property names differ per person's database, so they are looked up, not assumed. */
export async function addTask(taskDb: string, project: Project | undefined, title: string, extra: { link?: string; source: string; due?: string }) {
  const s = await schemaOf(taskDb), tp = titleProp(s), sk = statusKey(s), dk = assignedKey(s), pr = defaultPriority(s);
  const byLink = extra.link && s["Slack Message URL"]?.type === "url";
  const dup: unknown[] = byLink ? [{ property: "Slack Message URL", url: { equals: extra.link } }] : [{ property: tp, title: { equals: title } }];
  if (!byLink) {
    if (project && s["Project"]?.type === "relation") dup.push({ property: "Project", relation: { contains: project.projectPage } });
    if (sk) dup.push({ property: sk, status: { does_not_equal: "Done" } });
  }
  if (await find(taskDb, { and: dup })) return false;
  await createPage(taskDb, {
    ...propValue(s, tp, title), ...propValue(s, "Project", project?.projectPage), ...(sk ? propValue(s, sk, initialStatus(s[sk].status)) : {}),
    ...(dk ? propValue(s, dk, new Date().toISOString()) : {}), ...(pr ? propValue(s, pr[0], pr[1]) : {}), ...propValue(s, "Slack Message URL", extra.link), ...propValue(s, "Task Source", extra.source),
    ...(extra.due ? propValue(s, "Due date", extra.due) : {}),
  });
  return true;
}

/** One Slack message into a brand's log database: Message (title or text, whichever the database has), Message preview, Sender, link, date. */
async function logMessage(logDb: string, text: string, sender: string, link: string, ts: string, kind: "message" | "reply") {
  const s = await schemaOf(logDb), tp = titleProp(s);
  const urlK = Object.keys(s).find((k) => s[k].type === "url"), dateK = Object.keys(s).find((k) => s[k].type === "date");
  const when = new Date(+ts * 1000), preview = (kind === "reply" ? "↳ " : "") + text.replace(/\s+/g, " ").slice(0, 100);
  const props = {
    ...propValue(s, "Message", text), ...propValue(s, "Message preview", preview), ...propValue(s, "Sender", sender),
    ...(urlK ? propValue(s, urlK, link) : {}), ...(dateK ? propValue(s, dateK, when.toISOString()) : {}),
  } as Record<string, unknown>;
  if (!props[tp]) Object.assign(props, propValue(s, tp, preview));
  await createPage(logDb, props, [...paras(text), para(`${when.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST · ${link}`)]);
}

// ---- 1. Slack channels -> each brand's log (every CLIENT message, replies and files included; team messages are not logged) + 📝 / todo: tasks ----
type Msg = { ts: string; thread_ts?: string; user?: string; bot_id?: string; subtype?: string; text?: string; files?: { name?: string }[]; reply_count?: number; latest_reply?: string; reactions?: { name: string; users?: string[] }[] };
const human = (m: Msg) => m.user && !m.bot_id && [undefined, "file_share", "thread_broadcast"].includes(m.subtype) && messageText(m);

export async function syncSlack(cfg: Config, out: Report, only?: string, deadline = Date.now() + 50_000) {
  const cur = await cursors(), names = new Map<string, string>(), bots = new Set<string>();
  const who = async (id: string) => { // needs the users:read scope; without it a person can't be named
    if (!names.has(id)) names.set(id, await slack("users.info", { user: id }).then((j) => { if (j.user.is_bot || j.user.is_app_user) bots.add(id); return j.user.real_name || j.user.name; }).catch(() => ""));
    return names.get(id)!;
  };
  const base = ((await slack("auth.test", {})).url as string).replace(/\/$/, ""); // https://<workspace>.slack.com: permalinks are built, not fetched
  const channels: { id: string; name: string; is_member?: boolean }[] = [];
  for (let c = ""; ; ) { // same listing ack_bot.py uses: public + private channels the bot is in
    const j = await slack("conversations.list", { types: "public_channel,private_channel", exclude_archived: "true", limit: "200", ...(c && { cursor: c }) });
    channels.push(...j.channels);
    if (!(c = j.response_metadata?.next_cursor)) break;
  }
  // The log is client messages only. Team = members of #all-havstrategy (the rule client-alerts/ack_bot.py uses). If that can't be read, log nothing: better a gap than team chatter in the KB.
  const hq = channels.find((c) => c.name === "all-havstrategy");
  if (!hq) { out.errors.push("no #all-havstrategy channel: can't tell team from clients, so nothing was synced"); return; }
  const team = new Set<string>();
  for (let c = ""; ; ) {
    const j = await slack("conversations.members", { channel: hq.id, limit: "200", ...(c && { cursor: c }) });
    (j.members as string[]).forEach((id) => team.add(id));
    if (!(c = j.response_metadata?.next_cursor)) break;
  }
  for (const p of await loadProjects(cfg, only)) {
    if (Date.now() > deadline) { out.skipped.push(`${p.name}: out of time, next run continues`); continue; }
    try {
      const ch = channelFor(p, channels);
      if (!ch) { out.skipped.push(`${p.name}: no Slack channel "${p.name}-x-havstrategy"`); continue; }
      if (!p.logDb) out.skipped.push(`${p.name}: no Slack log database (only 📝 tasks work)`);
      const seen = cur[`slack:${ch}`] ?? String(Date.now() / 1000 - BACKFILL_DAYS * 86400); // first run: BACKFILL_DAYS, never the whole history
      const oldest = String(Math.min(+seen, Date.now() / 1000 - RESCAN_DAYS * 86400));

      const top: Msg[] = [];
      for (let c = "", pages = 0; pages < 10; pages++) { // newest first; up to 2000 messages a run, the cursor carries the rest to the next run
        const h = await slack("conversations.history", { channel: ch, oldest, limit: "200", ...(c && { cursor: c }) });
        top.push(...(h.messages as Msg[]));
        if (!h.has_more || !(c = h.response_metadata?.next_cursor)) break;
      }
      const all = new Map<string, Msg>(top.map((m) => [m.ts, m]));
      for (const m of top) if ((m.reply_count ?? 0) > 0 && +(m.latest_reply ?? 0) > +seen) { // threads with something new
        for (const r of ((await slack("conversations.replies", { channel: ch, ts: m.ts, oldest: seen, limit: "200" })).messages as Msg[])) if (r.ts !== m.ts) all.set(r.ts, { ...r, thread_ts: m.ts });
      }
      const msgs = [...all.values()].filter(human).sort((a, b) => +a.ts - +b.ts);

      for (const m of msgs) {
        if (Date.now() > deadline) { out.skipped.push(`${p.name}: out of time, next run continues`); break; }
        const fresh = +m.ts > +seen, wanted = [...new Set(reactors(m.reactions, REACT))], text = messageText(m);
        const t = fresh ? parseTodo(text) : null;
        if (!fresh && !wanted.length) continue; // old message nobody reacted to: nothing to do
        const reply = !!m.thread_ts && m.thread_ts !== m.ts;
        const link = `${base}/archives/${ch}/p${m.ts.replace(".", "")}${reply ? `?thread_ts=${m.thread_ts}&cid=${ch}` : ""}`;
        const sender = await who(m.user!); // apps like "Notion AI" post as users without a bot_id: not client messages either
        if (fresh && p.logDb && !team.has(m.user!) && !bots.has(m.user!)) { await logMessage(p.logDb, text, sender || m.user!, link, m.ts, reply ? "reply" : "message"); out.logged++; }
        // who gets a task: everyone who reacted with 📝, plus whoever a todo:/action: message @mentions (the poster if it mentions nobody)
        const people = new Set<string>(wanted);
        if (t) for (const id of t.mentions.length ? t.mentions : [m.user!]) people.add(id);
        const title = t?.title ?? taskTitle(text);
        for (const id of people) {
          const name = await who(id), taskDb = name && (await dbOfPerson(cfg, name));
          if (!taskDb) { out.unassigned.push(`${p.name}: "${title}" (${name || `Slack user ${id}`}: no task database found)`); continue; }
          if (await addTask(taskDb, p, title, { link, source: "Slack" })) out.tasks++;
        }
        if (fresh) await setCursor(`slack:${ch}`, m.ts); // per message: a crash resumes after the last one that fully worked
      }
    } catch (e) { out.errors.push(`${p.name} slack: ${(e as Error).message}`); }
  }
}

// ---- 2. MoM pages -> tasks (only projects with a "momDb" override: a database whose pages have an "Action items" section) ----
const plain = (r: { plain_text: string }[] = []) => r.map((x) => x.plain_text).join("");
async function blocksOf(pageId: string): Promise<SimpleBlock[]> {
  const j = (await notionApi(`/blocks/${pageId}/children?page_size=100`, "GET")) as { results: Record<string, any>[] };
  return j.results.map((b) => ({ type: b.type, text: plain(b[b.type]?.rich_text), checked: b[b.type]?.checked }));
}

export async function syncMoms(cfg: Config, out: Report, only?: string) {
  const cur = await cursors();
  for (const p of (await loadProjects(cfg, only)).filter((x) => x.momDb)) {
    try {
      const since = cur[`mom:${p.momDb}`], started = new Date().toISOString();
      const q = (await notionApi(`/databases/${p.momDb}/query`, "POST", {
        filter: { timestamp: "last_edited_time", last_edited_time: since ? { after: since } : { past_week: {} } }, page_size: 50,
      })) as { results: { id: string }[] };
      for (const page of q.results) {
        for (const line of actionItems(await blocksOf(page.id))) {
          const a = parseActionLine(line);
          if (!a) continue;
          const taskDb = a.owner && (await dbOfPerson(cfg, a.owner));
          if (!taskDb) { out.unassigned.push(`${p.name} MoM: ${a.title}${a.owner ? ` (@${a.owner}?)` : ""}`); continue; }
          if (await addTask(taskDb, p, a.title, { source: "MoM", due: a.due })) out.tasks++;
        }
      }
      await setCursor(`mom:${p.momDb}`, started);
    } catch (e) { out.errors.push(`${p.name} mom: ${(e as Error).message}`); }
  }
}

// ---- 3. weekly checklist for every team member (the config's "team", else the members of #all-havstrategy found by name) ----
async function teamDbs(cfg: Config): Promise<{ name: string; db: string }[]> {
  if (cfg.team?.length) return cfg.team.map((m) => ({ name: m.name, db: m.taskDb }));
  const hq = (await slack("conversations.list", { types: "public_channel,private_channel", exclude_archived: "true", limit: "999" })).channels.find((c: { name: string }) => c.name === "all-havstrategy");
  if (!hq) throw new Error('no #all-havstrategy channel to read the team from; add "team" to TEAM_SYNC_CONFIG');
  const res: { name: string; db: string }[] = [];
  for (const id of (await slack("conversations.members", { channel: hq.id, limit: "200" })).members as string[]) {
    const u = (await slack("users.info", { user: id }).catch(() => null))?.user;
    const taskDb = u && !u.is_bot && !u.deleted ? await dbOfPerson(cfg, u.real_name || u.name) : undefined;
    if (taskDb) res.push({ name: u.real_name || u.name, db: taskDb });
  }
  return res;
}

export async function weeklyChecklists(cfg: Config, out: Report) {
  if (!cfg.weeklyChecklist?.length) return;
  const title = `Weekly checklist — week of ${weekKey(new Date())}`;
  let team;
  try { team = await teamDbs(cfg); } catch (e) { out.errors.push(`weekly team: ${(e as Error).message}`); return; }
  for (const mem of team) {
    try {
      const s = await schemaOf(mem.db), tp = titleProp(s), sk = statusKey(s), dk = assignedKey(s);
      if (await find(mem.db, { property: tp, title: { equals: title } })) continue;
      await createPage(mem.db, {
        ...propValue(s, tp, title), ...(sk ? propValue(s, sk, initialStatus(s[sk].status)) : {}), ...(dk ? propValue(s, dk, new Date().toISOString()) : {}), ...propValue(s, "Task Source", "Weekly checklist"),
      }, cfg.weeklyChecklist.map(todo));
      out.checklists++;
    } catch (e) { out.errors.push(`${mem.name} checklist: ${(e as Error).message}`); }
  }
}

export type Report = { logged: number; tasks: number; checklists: number; unassigned: string[]; skipped: string[]; errors: string[] };
export const newReport = (): Report => ({ logged: 0, tasks: 0, checklists: 0, unassigned: [], skipped: [], errors: [] });
