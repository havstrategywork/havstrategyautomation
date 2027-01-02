// The I/O half of lib/teamSync.ts: Slack Web API + Notion API. Called from app/api/cron/team-sync. Everything is discovered by name, so
// TEAM_SYNC_CONFIG is only for overrides: Project Status rows -> projects, "<project>-x-havstrategy" -> channel, "<project> ... Log" -> log database,
// "<Person> ... tasks" -> that person's task database.
// ponytail: threads older than RESCAN_DAYS are not re-read for new replies; one Slack/Notion call at a time. Events API if near-real-time matters.
import { createHash, createSign } from "node:crypto";
import { db } from "./db.ts";
import { notionApi } from "./notion.ts";
import { actionBlocks, actionWork, readActions } from "./actionWork.ts";
import { pageText } from "./projectNotion.ts";
import { aiOn, classifyItems, clientTasks, creativeFeedback } from "./aiTasks.ts";
import {
  actionItems, clientAsks, parseMomItem, roleFor, fixRole, isStanding, isStatement, sameTask, DEFAULT_ROLES, assignedKey, keyOf, defaultPriority, channelFor, initialStatus, isAck, logDbFor, messageText, norm, parseActionLine, parseTodo, propValue, reactors, slackMomItems, statusKey, taskDbsFor, taskTitle, titleProp, weekKey,
  type Config, type Project, type Schema, type SimpleBlock,
} from "./teamSync.ts";

// TESTING PHASE: every task lands in this one person's current-month task database, titled "[intended owner] ...", never in anyone else's.
// Live by default: tasks go to each person. Testing = set TEAM_SYNC_TEST_ONLY=Akshit (every task goes to that person, titled "[owner] ...").
const TEST_ONLY = (process.env.TEAM_SYNC_TEST_ONLY ?? "off").trim();
const testing = !!TEST_ONLY && !/^(off|false|0)$/i.test(TEST_ONLY);
const tagged = (who: string, title: string) => (testing ? `[${who.split(/\s+/)[0]}] ${title}` : title);

// Brands left out of this workflow entirely (no Slack log, no MoM tasks). TEAM_SYNC_SKIP="A,B" replaces the default; empty = none.
const SKIP = new Set((process.env.TEAM_SYNC_SKIP ?? "Lavanae").split(",").map(norm).filter(Boolean));

const REACT = "memo"; // 📝 on a message = "add this to my tasks"
const RESCAN_DAYS = 3; // reactions land after a message is posted, so recent messages are re-read each run (duplicates are blocked by the Slack link)
const BACKFILL_DAYS = Number(process.env.TEAM_SYNC_BACKFILL_DAYS) || 1; // how far back a channel's FIRST run reads

const slack = async (method: string, params: Record<string, string>) => {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) throw new Error("SLACK_BOT_TOKEN is not set");
  for (let tries = 0; ; tries++) {
    const r = await fetch(`https://slack.com/api/${method}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
    if (r.status === 429 && tries < 3) { await new Promise((ok) => setTimeout(ok, Math.min(+(r.headers.get("retry-after") ?? 5), 20) * 1000)); continue; } // rate limited: wait as told, then retry
    const j = await r.json();
    if (!j.ok) throw new Error(`Slack ${method}: ${j.error}`);
    return j;
  }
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

/** A person's current task database and the one before it: TEAM_SYNC_CONFIG "team" entry by name if there is one, else found in Notion by name. */
async function dbsOfPerson(cfg: Config, name: string): Promise<string[]> {
  if (testing) name = TEST_ONLY;
  const first = name.trim().split(/\s+/)[0].toLowerCase();
  const hit = cfg.team?.find((m) => m.name.toLowerCase() === first || m.name.toLowerCase() === name.toLowerCase());
  return hit?.taskDb ? [hit.taskDb] : taskDbsFor(name, await allDbs()).slice(0, 2);
}
/** Where a person's new tasks go. */
const dbOfPerson = async (cfg: Config, name: string): Promise<string | undefined> => (await dbsOfPerson(cfg, name))[0];
/** The same person's table before `taskDb` (December's, for Jan-Mar): finished tasks stay there, so duplicate checks must look in it too. */
async function prevDb(taskDb: string): Promise<string | undefined> {
  const dbs = await allDbs(), title = dbs.find((d) => d.id === taskDb)?.title;
  if (!title) return undefined;
  const mine = taskDbsFor(title, dbs);
  return mine[mine.indexOf(taskDb) + 1];
}

/** The projects: every row of the "Project Status" database (minus HS / ALL brands), with config overrides merged in. */
async function loadProjects(cfg: Config, only?: string, skipped = false): Promise<Project[]> {
  const dbs = await allDbs(), ps = dbs.find((d) => /^project status/i.test(d.title));
  if (!ps) throw new Error('No "Project Status" database visible to the Notion integration (share the Project Status page with it)');
  const rows = ((await notionApi(`/databases/${ps.id}/query`, "POST", { page_size: 100 })) as { results: { id: string; properties: Record<string, { type: string; title?: { plain_text: string }[]; rich_text?: { href?: string | null }[]; multi_select?: { name: string }[] }> }[] }).results;
  return rows.flatMap((r) => {
    const name = (Object.values(r.properties).find((x) => x.type === "title")?.title ?? []).map((t) => t.plain_text).join("").trim();
    if (!name || SKIP.has(norm(name)) || /^(hs|all brands)$/i.test(name) || (only && norm(only) !== norm(name))) return [];
    const o = cfg.projects.find((x) => norm(x.name) === norm(name));
    if (o?.skip && !skipped) return [];
    const momHref = r.properties["Brand MOM"]?.rich_text?.find((t) => t.href)?.href?.replace(/-/g, "").match(/[0-9a-f]{32}/i)?.[0]; // "Project Status" > Brand MOM links the brand's MoM page
    const research = r.properties["Competitor Research"]?.rich_text?.find((t) => t.href)?.href?.replace(/-/g, "").match(/[0-9a-f]{32}/i)?.[0];
    const logPage = r.properties["Client Slack log"]?.rich_text?.find((t) => t.href)?.href?.replace(/-/g, "").match(/[0-9a-f]{32}/i)?.[0];
    return [{ name, projectPage: r.id, research, logPage, channel: o?.channel, logDb: o?.logDb ?? logDbFor(name, dbs), momDb: o?.momDb, momPage: o?.momPage ?? momHref, owner: o?.owner, team: (r.properties.Team?.multi_select ?? []).map((x) => x.name).concat(o?.team ?? []).filter(Boolean) }];
  });
}

// ---- cursors (Mongo settings doc "teamSync") ----
async function cursors() { return (await (await db()).settings.findOne({ _id: "teamSync" }))?.cursors ?? {}; }
async function setCursor(key: string, value: string) {
  await (await db()).settings.updateOne({ _id: "teamSync" }, { $set: { [`cursors.${key}`]: value, updatedAt: new Date() } }, { upsert: true });
}

/** A task row in the task database `taskDb`. Returns false when it already exists: same Slack link (any status), or same title on the
 *  same project while still open. Property names differ per person's database, so they are looked up, not assumed. */
const OPEN_DAYS = 14, DONE_DAYS = 3; // a reworded copy counts as the same task while the first is open (two weeks), or for 3 days after it was made even if done
const recent = new Map<string, Promise<{ title: string; done: boolean; at: string; project?: string }[]>>();
/** Is a task saying the same thing already in this person's database (or the one before it) for this brand? Read once per database per run. */
async function already(taskDb: string, project: Project | undefined, title: string): Promise<boolean> {
  const prev = await prevDb(taskDb);
  return (await alreadyIn(taskDb, project, title)) || (!!prev && (await alreadyIn(prev, project, title)));
}
async function alreadyIn(taskDb: string, project: Project | undefined, title: string): Promise<boolean> {
  const s = await schemaOf(taskDb), sk = statusKey(s), at = (days: number) => new Date(Date.now() - days * 86400_000).toISOString();
  if (!recent.has(taskDb)) recent.set(taskDb, (async () => {
    const rows: { title: string; done: boolean; at: string; project?: string }[] = [];
    for (let c = ""; ; ) {
      const j = (await notionApi(`/databases/${taskDb}/query`, "POST", { page_size: 100, filter: { timestamp: "created_time", created_time: { on_or_after: at(OPEN_DAYS) } }, ...(c && { start_cursor: c }) })) as { results: { created_time: string; properties: Record<string, any> }[]; has_more: boolean; next_cursor: string };
      rows.push(...j.results.map((r) => ({ title: (r.properties[titleProp(s)]?.title ?? []).map((t: { plain_text: string }) => t.plain_text).join(""), done: sk ? /done|complete/i.test(r.properties[sk]?.status?.name ?? "") : false, at: r.created_time, project: r.properties["Project"]?.relation?.[0]?.id })));
      if (!j.has_more) return rows;
      c = j.next_cursor;
    }
  })());
  return (await recent.get(taskDb)!).some((r) => (!project || r.project === project.projectPage) && (!r.done || r.at > at(DONE_DAYS)) && sameTask(r.title, title));
}

export async function addTask(taskDb: string, project: Project | undefined, title: string, extra: { link?: string; source: string; due?: string; anyStatus?: boolean; body?: string; asked?: boolean /* someone explicitly asked for this task (todo: / 📝): never treated as a rewording of another */ }) {
  const s = await schemaOf(taskDb), tp = titleProp(s), sk = statusKey(s), dk = assignedKey(s), pr = defaultPriority(s);
  const byLink = extra.link && s["Slack Message URL"]?.type === "url";
  if (byLink) for (const d of [taskDb, await prevDb(taskDb)]) // the rescan window crosses a table change: a task finished in the old table must not come back in the new one
    if (d && (await schemaOf(d))["Slack Message URL"]?.type === "url" && await find(d, { property: "Slack Message URL", url: { equals: extra.link } })) return false;
  // Same title on the same project while still open is the same task even with a different link: the same MoM lives in Notion AND is posted in Slack.
  const dup: unknown[] = [{ property: tp, title: { equals: title } }];
  if (project && s["Project"]?.type === "relation") dup.push({ property: "Project", relation: { contains: project.projectPage } });
  if (sk && !extra.anyStatus) dup.push({ property: sk, status: { does_not_equal: "Done" } });
  if (await find(taskDb, { and: dup })) return false;
  if (!extra.asked && await already(taskDb, project, title)) return false;
  await createPage(taskDb, {
    ...propValue(s, tp, title), ...propValue(s, "Project", project?.projectPage), ...(sk ? propValue(s, sk, initialStatus(s[sk].status)) : {}),
    ...(dk ? propValue(s, dk, new Date().toISOString()) : {}), ...(pr ? propValue(s, pr[0], pr[1]) : {}), ...propValue(s, "Slack Message URL", extra.link), ...propValue(s, "Task Source", extra.source),
    ...(extra.due ? propValue(s, "Due date", extra.due) : {}),
  }, extra.body ? paras(extra.body) : undefined); // the note exactly as written in the MoM
  (await recent.get(taskDb))?.push({ title, done: false, at: new Date().toISOString(), project: project?.projectPage }); // two wordings in one run
  return true;
}

/** The log database inside the brand's "Client Slack log" page (whatever it is titled), created there if the page has none: a new brand's page starts empty. */
async function logDbIn(p: Project): Promise<string | undefined> {
  if (!p.logPage) return undefined;
  const kids = (await notionApi(`/blocks/${p.logPage}/children?page_size=100`, "GET")) as { results: { id: string; type: string }[] };
  const have = kids.results.find((b) => b.type === "child_database");
  if (have) return have.id;
  return ((await notionApi("/databases", "POST", { parent: { type: "page_id", page_id: p.logPage }, title: rt(`${p.name.trim()} Slack Message Log`),
    properties: { Message: { title: {} }, "Message preview": { rich_text: {} }, Sender: { rich_text: {} }, "Slack message link": { url: {} }, "Date & time": { date: {} } } })) as { id: string }).id;
}

/** One Slack message into a brand's log database: Message (title or text, whichever the database has), Message preview, Sender, link, date. */
async function logMessage(logDb: string, text: string, sender: string, link: string, ts: string, kind: "message" | "reply", dedupe = true) {
  const s = await schemaOf(logDb), tp = titleProp(s);
  const urlK = Object.keys(s).find((k) => s[k].type === "url"), dateK = Object.keys(s).find((k) => s[k].type === "date");
  if (dedupe && urlK && await find(logDb, { property: urlK, url: { equals: link } })) return false; // backfill and the live sync overlap, so a Slack link is never logged twice
  const when = new Date(+ts * 1000), preview = (kind === "reply" ? "↳ " : "") + text.replace(/\s+/g, " ").slice(0, 100);
  const props = {
    ...propValue(s, "Message", text), ...propValue(s, "Message preview", preview), ...propValue(s, "Sender", sender),
    ...(urlK ? propValue(s, urlK, link) : {}), ...(dateK ? propValue(s, dateK, when.toISOString()) : {}),
  } as Record<string, unknown>;
  if (!props[tp]) Object.assign(props, propValue(s, tp, preview));
  await createPage(logDb, props, [...paras(text), para(`${when.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST · ${link}`)]);
  return true;
}

// ---- 1. Slack channels -> each brand's log (every CLIENT message, replies and files included; team messages are not logged) + 📝 / todo: tasks ----
type Msg = { ts: string; thread_ts?: string; user?: string; bot_id?: string; subtype?: string; text?: string; files?: { name?: string }[]; reply_count?: number; latest_reply?: string; reactions?: { name: string; users?: string[] }[] };
const istMidnight = () => { const d = new Date(Date.now() + 5.5 * 3600e3); d.setUTCHours(0, 0, 0, 0); return (+d - 5.5 * 3600e3) / 1000; }; // Slack MoMs: only today's, never older chat
const human = (m: Msg) => m.user && !m.bot_id && [undefined, "file_share", "thread_broadcast"].includes(m.subtype) && messageText(m);

export async function syncSlack(cfg: Config, out: Report, only?: string, deadline = Date.now() + 50_000, bf = false) {
  // bf = backfill (?job=backfill): the whole channel history, oldest first, logged only (no tasks), own cursor "bf:<channel>", duplicates skipped by Slack link. Re-run until nothing is "out of time".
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
      p.logDb ??= await logDbIn(p);
      if (!p.logDb) out.skipped.push(`${p.name}: no Slack log database and no "Client Slack log" page linked in Project Status (only 📝 tasks work)`);
      const seen = bf ? cur[`bf:${ch}`] ?? "0" : cur[`slack:${ch}`] ?? String(Date.now() / 1000 - BACKFILL_DAYS * 86400); // first run: BACKFILL_DAYS, never the whole history
      const oldest = bf ? seen : String(Math.min(+seen, Date.now() / 1000 - RESCAN_DAYS * 86400));

      const top: Msg[] = [];
      for (let c = "", pages = 0; pages < (bf ? 1000 : 10); pages++) { // newest first; up to 2000 messages a run, the cursor carries the rest to the next run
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
        const fresh = +m.ts > +seen, wanted = bf ? [] : [...new Set(reactors(m.reactions, REACT))], text = messageText(m);
        const t = fresh && !bf ? parseTodo(text) : null;
        const mom = !bf && team.has(m.user!) && +m.ts > istMidnight() ? slackMomItems(text) : []; // a MoM the team posted in the channel
        if (!fresh && !wanted.length && !mom.length) continue; // old message nobody reacted to: nothing to do
        const reply = !!m.thread_ts && m.thread_ts !== m.ts;
        const link = `${base}/archives/${ch}/p${m.ts.replace(".", "")}${reply ? `?thread_ts=${m.thread_ts}&cid=${ch}` : ""}`;
        const sender = await who(m.user!); // apps like "Notion AI" post as users without a bot_id: not client messages either
        if (fresh && p.logDb && !isAck(text) && !team.has(m.user!) && !bots.has(m.user!)) { if (await logMessage(p.logDb, text, sender || m.user!, link, m.ts, reply ? "reply" : "message")) out.logged++; }
        if (fresh && !bf && !team.has(m.user!) && !bots.has(m.user!) && !isAck(text)) { // a client handing a team member work (@mention): a task for each person mentioned
          const d = await db(), ledger: Record<string, number> = (await d.settings.findOne({ _id: "teamSyncMoms" }))?.seen ?? {}, lid = `clientmsg:${ch}:${m.ts}`;
          const asks = clientAsks(text, (id) => team.has(id) && !bots.has(id)).filter((a) => !ledger[momHash(lid, a.line)]);
          const plainLines = await Promise.all(asks.map(async (a) => { let l = a.line; for (const id of new Set([...l.matchAll(/<@(\w+)>/g)].map((x) => x[1]))) l = l.replaceAll(`<@${id}>`, `@${(await who(id)) || "team"}`); return l; }));
          const ai = await clientTasks(p.name, plainLines, new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)).catch((e) => { out.skipped.push(`${p.name}: AI unavailable (${(e as Error).message}), only clear requests became tasks`); return null; }); // Groq: work or chat, clean title, due
          for (const [k, a] of asks.entries()) { // #k: one Slack link per task, so two items for one person are not taken for a duplicate
            const line = plainLines[k], title = (ai?.[k]?.title ?? taskTitle(line)).slice(0, 200), isTask = ai ? ai[k].task : a.sure;
            for (const id of isTask ? a.ids : []) {
              const name = await who(id), taskDb = name && (await dbOfPerson(cfg, name));
              if (!taskDb) { out.unassigned.push(`${p.name}: "${title}" (${name || `Slack user ${id}`}: no task database found)`); continue; }
              if (await addTask(taskDb, p, tagged(name, title), { link: `${link}#${k + 1}`, due: ai?.[k]?.due, source: "Client Message", body: `${line}\n\nClient message in ${p.name}: ${link}` })) out.tasks++;
            }
            ledger[momHash(lid, a.line)] = 1;
          }
          await d.settings.updateOne({ _id: "teamSyncMoms" }, { $set: { seen: ledger, updatedAt: new Date() } }, { upsert: true });
        }
        if (mom.length) { // its action items -> tasks like a Notion MoM; the ledger makes the rescan window harmless
          const d = await db(), ledger: Record<string, number> = (await d.settings.findOne({ _id: "teamSyncMoms" }))?.seen ?? {}, id = `slack:${ch}:${m.ts}`;
          await tasksFromLines(cfg, out, p, id, mom.filter((l) => !ledger[momHash(id, l)]), ledger, cur, await teamNames(cfg), deadline, `From the ${p.name} MoM posted in Slack: ${link}`, "Slack", link);
          await d.settings.updateOne({ _id: "teamSyncMoms" }, { $set: { seen: ledger, updatedAt: new Date() } }, { upsert: true });
        }
        // who gets a task: everyone who reacted with 📝, plus whoever a todo:/action: message @mentions (the poster if it mentions nobody)
        const people = new Set<string>(wanted);
        if (t) for (const id of t.mentions.length ? t.mentions : [m.user!]) people.add(id);
        const title = t?.title ?? taskTitle(text);
        for (const id of people) {
          const name = await who(id), taskDb = name && (await dbOfPerson(cfg, name));
          if (!taskDb) { out.unassigned.push(`${p.name}: "${title}" (${name || `Slack user ${id}`}: no task database found)`); continue; }
          if (await addTask(taskDb, p, tagged(name, title), { link, source: "Slack", asked: true })) out.tasks++;
        }
        if (fresh) await setCursor(`${bf ? "bf" : "slack"}:${ch}`, m.ts); // per message: a crash resumes after the last one that fully worked
      }
      if (!bf) await syncFeedback(cfg, out, p, ch, top, team, bots, who, deadline).catch((e) => out.errors.push(`${p.name} feedback: ${(e as Error).message}`));
    } catch (e) { out.errors.push(`${p.name} slack: ${(e as Error).message}`); }
  }
}

// ---- 1b. client feedback on the creatives the team shares -> "Client Review" of the task row (graphic designers + video editor) ----
// The team posts a task's Drive link in the client channel. Client replies in that message's thread, and (AI-checked) their next loose messages, are appended to Client Review.
const FB_PEOPLE = ["Akash", "Aryan"];
type FbRow = { id: string; db: string; review: string };
let fbRows: Map<string, FbRow[]> | undefined;
/** Drive file/folder id found in a Task Link -> the newest row with that link in each person's database. */
async function feedbackRows(cfg: Config) {
  if (fbRows) return fbRows;
  fbRows = new Map();
  for (const who of FB_PEOPLE) {
    const seenIds = new Set<string>();
    for (const dbId of await dbsOfPerson(cfg, who)) for (let c = "", n = 0; n < 8; n++) { // the current table, then the one before (feedback often comes after the task was finished); newest first, so the first row seen per link is the newest
      const j = (await notionApi(`/databases/${dbId}/query`, "POST", { page_size: 100, sorts: [{ timestamp: "created_time", direction: "descending" }], ...(c && { start_cursor: c }) })) as { results: { id: string; properties: Record<string, any> }[]; has_more: boolean; next_cursor: string };
      for (const r of j.results) {
        const id = (r.properties["Task Link"]?.url as string | null)?.match(/[-\w]{25,}/)?.[0];
        if (!id || seenIds.has(id)) continue;
        seenIds.add(id);
        fbRows.set(id, [...(fbRows.get(id) ?? []), { id: r.id, db: dbId, review: plain(r.properties["Client Review"]?.rich_text) }]);
      }
      if (!j.has_more) break;
      c = j.next_cursor;
    }
  }
  return fbRows;
}

async function syncFeedback(cfg: Config, out: Report, p: Project, ch: string, top: Msg[], team: Set<string>, bots: Set<string>, who: (id: string) => Promise<string>, deadline: number) {
  if (testing || Date.now() > deadline) return;
  const rows = await feedbackRows(cfg), msgs = top.filter(human).sort((a, b) => +a.ts - +b.ts);
  const anchors = msgs.flatMap((m) => {
    const hit = team.has(m.user!) ? [...messageText(m).matchAll(/[-\w]{25,}/g)].flatMap((x) => rows.get(x[0]) ?? []) : [];
    return hit.length ? [{ m, rows: hit }] : [];
  });
  if (!anchors.length) return;
  const d = await db(), ledger: Record<string, number> = (await d.settings.findOne({ _id: "teamSyncMoms" }))?.seen ?? {};
  const key = (m: Msg) => momHash(`fb:${ch}`, m.ts);
  const client = async (m: Msg) => { if (!human(m) || team.has(m.user!)) return false; await who(m.user!); return !bots.has(m.user!) && !isAck(messageText(m)) && !ledger[key(m)]; };
  const items: { m: Msg; a: (typeof anchors)[number]; loose: boolean }[] = [];
  for (const a of anchors) if ((a.m.reply_count ?? 0) > 0) {
    for (const r of ((await slack("conversations.replies", { channel: ch, ts: a.m.ts, limit: "200" })).messages as Msg[])) if (r.ts !== a.m.ts && await client(r)) items.push({ m: r, a, loose: false });
  }
  for (const m of msgs) { // loose: a client message after a shared link, before the next one, within 2 days
    const a = anchors.filter((x) => +x.m.ts < +m.ts).pop();
    if (a && +m.ts - +a.m.ts < 172800 && !anchors.some((x) => x.m.ts === m.ts) && await client(m)) items.push({ m, a, loose: true });
  }
  const loose = items.filter((i) => i.loose), verdict = loose.length ? await creativeFeedback(loose.map((i) => messageText(i.m))) : [];
  const keep = items.filter((i) => !i.loose || verdict?.[loose.indexOf(i)]);
  for (const i of items) if (i.loose && verdict && !verdict[loose.indexOf(i)]) ledger[key(i.m)] = 1; // AI said it is about something else: never ask again
  for (const i of keep.sort((x, y) => +x.m.ts - +y.m.ts)) {
    let text = messageText(i.m); for (const id of new Set([...text.matchAll(/<@(\w+)>/g)].map((x) => x[1]))) text = text.replaceAll(`<@${id}>`, `@${(await who(id)) || "team"}`);
    const when = new Date(+i.m.ts * 1000).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");
    const line = `[${when}] ${(await who(i.m.user!)) || "Client"}: ${text}`;
    for (const row of i.a.rows) {
      if (row.review.includes(text.slice(0, 40))) continue; // already pasted by hand
      row.review = row.review ? `${row.review}\n${line}` : line;
      await notionApi(`/pages/${row.id}`, "PATCH", { properties: { "Client Review": { rich_text: (row.review.match(/[\s\S]{1,1900}/g) ?? []).slice(0, 20).map((c) => ({ type: "text", text: { content: c } })) } } });
      out.feedback++;
    }
    ledger[key(i.m)] = 1;
  }
  await d.settings.updateOne({ _id: "teamSyncMoms" }, { $set: { seen: ledger, updatedAt: new Date() } }, { upsert: true });
}

// ---- 2. MoM pages -> tasks (only projects with a "momDb" override: a database whose pages have an "Action items" section) ----
const plain = (r: { plain_text: string }[] = []) => r.map((x) => x.plain_text).join("");
/** Every block of a page in reading order, paginated, and descending into toggles / columns / Notion AI "transcription" blocks (where the
 *  action items of AI meeting notes live). Tables and sub-pages are not entered. */
async function blocksOf(id: string, depth = 0): Promise<SimpleBlock[]> {
  const out: SimpleBlock[] = [];
  for (let c = ""; ; ) {
    const j = (await notionApi(`/blocks/${id}/children?page_size=100${c ? `&start_cursor=${c}` : ""}`, "GET")) as { results: Record<string, any>[]; has_more: boolean; next_cursor: string };
    for (const b of j.results) {
      out.push({ type: b.type, text: plain(b[b.type]?.rich_text), checked: b[b.type]?.checked });
      if (b.has_children && depth < 3 && !["table", "child_page", "child_database"].includes(b.type)) out.push(...await blocksOf(b.id, depth + 1));
    }
    if (!j.has_more) return out;
    c = j.next_cursor;
  }
}

/** Meeting pages under a brand's MoM page (sub-pages, or the pages of a database inside it) edited after `since`. */
async function meetingPages(parent: string, since: string): Promise<string[]> {
  const ids: string[] = [];
  for (let c = ""; ; ) {
    const j = (await notionApi(`/blocks/${parent}/children?page_size=100${c ? `&start_cursor=${c}` : ""}`, "GET")) as { results: { id: string; type: string; last_edited_time: string }[]; has_more: boolean; next_cursor: string };
    for (const b of j.results) {
      if (b.type === "child_page" && b.last_edited_time > since) ids.push(b.id);
      if (b.type === "child_database") ids.push(...await dbPagesSince(b.id, since));
    }
    if (!j.has_more) return ids;
    c = j.next_cursor;
  }
}
async function dbPagesSince(dbId: string, since: string): Promise<string[]> {
  const ids: string[] = [];
  for (let c = ""; ; ) {
    const j = (await notionApi(`/databases/${dbId}/query`, "POST", { filter: { timestamp: "last_edited_time", last_edited_time: { after: since } }, page_size: 100, ...(c && { start_cursor: c }) })) as { results: { id: string }[]; has_more: boolean; next_cursor: string };
    ids.push(...j.results.map((x) => x.id));
    if (!j.has_more) return ids;
    c = j.next_cursor;
  }
}

const momHash = (pageId: string, line: string) => createHash("sha1").update(`${pageId}|${line}`).digest("hex").slice(0, 16);

/** "Forget the old notes": remember every action-item line that exists right now as already handled and move each brand's cursor to now, so only
 *  lines written from here on become tasks. Run once (scripts or ?job=baseline); creates nothing. */
export async function baselineMoms(cfg: Config, out: Report) {
  const d = await db(), seen: Record<string, number> = (await d.settings.findOne({ _id: "teamSyncMoms" }))?.seen ?? {};
  for (const p of await loadProjects(cfg)) {
    if (!p.momDb && !p.momPage) continue;
    try {
      const started = new Date().toISOString(), all = "1970-01-01T00:00:00.000Z";
      for (const id of p.momDb ? await dbPagesSince(p.momDb, all) : await meetingPages(p.momPage!, all)) for (const line of actionItems(await blocksOf(id))) seen[momHash(id, line)] = 1;
      await setCursor(`mom:${p.momDb ?? p.momPage}`, started);
      out.skipped.push(`${p.name}: baselined`);
    } catch (e) { out.errors.push(`${p.name} baseline: ${(e as Error).message}`); }
  }
  await d.settings.updateOne({ _id: "teamSyncMoms" }, { $set: { seen, updatedAt: new Date() } }, { upsert: true });
}

const teamNames = async (cfg: Config) => [...new Set([...(cfg.team ?? []).map((m) => m.name.split(/\s+/)[0]), ...(await allDbs()).filter((x) => /tasks?\b/i.test(x.title)).map((x) => x.title.split(/\s+/)[0])])].filter((n) => n.length > 2 && !/^(hav|january|february|march|april|may|june|july|august|september|october|november|december)$/i.test(n)); // a "December 2026 — All Tasks" database is not a person

/** Action-item lines of one meeting (a Notion page or a Slack message, `id`) -> tasks: AI reads them in one call (keyword rules if it is off or fails),
 *  then named assignee > role pool (rotating) > brand owner > unassigned. Handled lines go into `seen`. Returns false if anything failed or time ran out. */
async function tasksFromLines(cfg: Config, out: Report, p: Project, id: string, lines: string[], seen: Record<string, number>, cur: Record<string, string>, names: string[], deadline: number, note: string, source: string, link?: string) {
  const roles: Record<string, string[]> = { account: DEFAULT_ROLES.account, ...(cfg.roles ?? DEFAULT_ROLES) };
  const ai = lines.length && aiOn() ? await classifyItems(p.name, lines, names, roles).catch((e) => { out.skipped.push(`${p.name} ${source}: AI unavailable (${(e as Error).message}), keyword rules used`); return null; }) : null;
  let clean = true;
  for (const [k, line] of lines.entries()) {
    const h = momHash(id, line);
    if (Date.now() > deadline) return false;
    try {
      if (/^client\b[^:]{0,40}:/i.test(line) || (!ai && isStatement(line))) { seen[h] = 1; continue; } // written down as the client's, or a statement (only guessed at when no AI read it)
      const x = ai?.[k];
      const a: { title: string; owners: string[]; due?: string; role?: string } | null = x ? (x.ours ? { title: x.title, owners: x.assignee ? [x.assignee] : [], role: x.role } : null) : parseMomItem(line, names);
      if (!a) { seen[h] = 1; continue; } // the client's action item, not ours
      if (!a.owners.length) { // route by kind of work: graphic -> GDs, ads -> performance team ...; rotates inside a role
        const role = fixRole(a.role ?? roleFor(a.title), line), mine = p.team?.length ? p.team.map(norm) : undefined, pool = role ? roles[role]?.filter((n) => !mine || mine.includes(norm(n))) : undefined;
        if (pool?.length) { // a rewording must not rotate to the next person
          const dbs = await Promise.all(pool.map((n) => dbOfPerson(cfg, n)));
          let dup = false; for (const x of dbs) if (x && await already(x, p, a.title)) { dup = true; break; }
          if (dup) { seen[h] = 1; continue; }
          const k = `rr:${mine ? p.name + ":" : ""}${role}`, n = +(cur[k] ?? 0); a.owners = [pool[n % pool.length]]; cur[k] = String(n + 1); await setCursor(k, String(n + 1));
        }
        else if (p.owner) a.owners = [p.owner];
      }
      if (!a.owners.length) { out.unassigned.push(`${p.name} ${source}: ${a.title}`); seen[h] = 1; continue; }
      for (const o of a.owners) {
        const taskDb = await dbOfPerson(cfg, o);
        if (!taskDb) { out.unassigned.push(`${p.name} ${source}: ${a.title} (@${o}: no task database found)`); continue; }
        if (await addTask(taskDb, p, tagged(o, a.title), { source, link, due: a.due, body: `${line}\n\n${note}` })) out.tasks++;
      }
      seen[h] = 1;
    } catch (e) { clean = false; out.errors.push(`${p.name} ${source} "${line.slice(0, 50)}": ${(e as Error).message}`); }
  }
  return clean;
}

/** MoM -> tasks. Per brand, per meeting page edited since the last run. Safe to re-run: every handled line is remembered (settings "teamSyncMoms",
 *  keyed by page + line), so editing an old MoM never re-creates a task someone already finished. A failure on one line is reported and the
 *  brand's cursor is held back, so the next run retries it instead of skipping it. */
export async function syncMoms(cfg: Config, out: Report, only?: string, deadline = Date.now() + 50_000) {
  const cur = await cursors(), d = await db();
  const seen: Record<string, number> = (await d.settings.findOne({ _id: "teamSyncMoms" }))?.seen ?? {};
  const names = await teamNames(cfg);
  for (const p of await loadProjects(cfg, only)) {
    if (!p.momDb && !p.momPage) { out.skipped.push(`${p.name}: no "Brand MOM" link in Project Status, MoM tasks not synced`); continue; }
    if (Date.now() > deadline) { out.skipped.push(`${p.name} MoM: out of time, next run continues`); continue; }
    try {
      const key = `mom:${p.momDb ?? p.momPage}`, started = new Date().toISOString();
      const since = cur[key] ?? new Date(Date.now() - 86400_000).toISOString(); // a brand with no cursor yet (new in Project Status): just the last day. Existing brands are baselined by baselineMoms
      const ids = p.momDb ? await dbPagesSince(p.momDb, since) : await meetingPages(p.momPage!, since);
      let clean = true;
      for (const id of ids) {
        const lines = actionItems(await blocksOf(id)).filter((l) => !seen[momHash(id, l)]);
        if (!(await tasksFromLines(cfg, out, p, id, lines, seen, cur, names, deadline, `From the ${p.name} MoM.`, "MoM"))) clean = false;
        if (!clean) break;
      }
      await d.settings.updateOne({ _id: "teamSyncMoms" }, { $set: { seen, updatedAt: new Date() } }, { upsert: true });
      if (clean) await setCursor(key, started);
    } catch (e) { out.errors.push(`${p.name} mom: ${(e as Error).message}`); }
  }
}

// ---- 2b. competitor analyses -> tasks for Shreya (manager) and Mayank (performance marketing) ----
const STUDY_DAYS = 14, SETTLE_MS = 10 * 60_000; // older analyses are history; one edited in the last 10 minutes may still be being written
/** Every page under a brand's "Competitor Research" is one analysis. Its "Action work" section (lib/actionWork.ts) becomes tasks, once per page (cursor "study:<page>").
 *  A page without that section (written by hand, or the AI was busy when it was made) gets one written from its text first. `dry` only reports, and writes nothing. */
export async function syncStudies(cfg: Config, out: Report, opts: { only?: string; dry?: boolean } = {}, deadline = Date.now() + 50_000) {
  const cur = await cursors(), since = new Date(Date.now() - STUDY_DAYS * 86400_000).toISOString();
  for (const p of await loadProjects(cfg, opts.only, true)) { // "skip" is for brands with no Slack channel; their analyses still count
    if (!p.research) continue;
    try {
      for (const id of await meetingPages(p.research, since)) {
        const key = `study:${id.replace(/-/g, "")}`;
        if (cur[key]) continue;
        const pg = (await notionApi(`/pages/${id}`, "GET")) as { created_time: string; last_edited_time: string };
        if (pg.created_time < since || Date.now() - Date.parse(pg.last_edited_time) < SETTLE_MS) continue;
        if (Date.now() > deadline) { out.skipped.push(`${p.name} competitor analysis: out of time, next run continues`); return; }
        let work = readActions(await blocksOf(id));
        if (!work.length) {
          work = await actionWork(p.name, await pageText(id, 0, 16000), new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10));
          if (!opts.dry) await notionApi(`/blocks/${id}/children`, "PATCH", { children: actionBlocks(work).map((b) => ({ object: "block", type: b.type, [b.type]: { rich_text: rt(b.text.slice(0, 1900)) } })) });
        }
        let clean = true;
        for (const a of work) {
          const by = a.due ? ` (by ${new Date(`${a.due}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })})` : ""; // the task tables have no due-date column
          if (opts.dry) { out.skipped.push(`would add for ${a.owner}: ${a.title}${by}${a.why ? ` | ${a.why}` : ""}`); continue; }
          const taskDb = await dbOfPerson(cfg, a.owner);
          if (!taskDb) { clean = false; out.unassigned.push(`${p.name} competitor analysis: ${a.title} (@${a.owner}: no task database found)`); continue; }
          if (await addTask(taskDb, p, tagged(a.owner, a.title + by), { source: "Competitor Analysis", due: a.due, body: `${a.why ? `Why: ${a.why}\n\n` : ""}From the ${p.name} competitor analysis: https://app.notion.com/p/${id.replace(/-/g, "")}` })) out.tasks++;
        }
        if (clean && !opts.dry) await setCursor(key, new Date().toISOString());
      }
    } catch (e) { out.errors.push(`${p.name} competitor analysis: ${(e as Error).message}`); }
  }
}

// ---- 3. weekly checklist for every team member (the config's "team", else the members of #all-havstrategy found by name) ----
async function teamDbs(cfg: Config): Promise<{ name: string; db: string }[]> {
  if (testing) { const db = await dbOfPerson(cfg, TEST_ONLY); return db ? [{ name: TEST_ONLY, db }] : []; }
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
  for (const mem of testing ? team.filter((m, i) => team.findIndex((x) => x.db === m.db) === i) : team) { // testing: everyone maps to one database, one checklist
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

// ---- 3. Client feedback pages -> tasks ("Client Feedback" database: one row per brand, weekly child pages with an "Action items" table: Action item | Owner | Due date | Status) ----
// Owner is usually a team or a role ("Performance Marketing", "Creative Team"), sometimes a name. Names win; otherwise each matched role rotates inside the brand's Team column.
const FB_ROLES: [string, RegExp][] = [["ads", /performance|\bads?\b|campaign|paid/i], ["website", /website|\bcro\b|develop|\bweb\b/i], ["video", /video|reel|edit/i], ["graphic", /creative|design|graphic/i], ["account", /account/i]];
const cellText = (c: { plain_text: string }[]) => c.map((t) => t.plain_text).join("").trim();

/** `dry` only reports what it would create. `days` re-reads pages edited in the last N days (the handled-lines ledger makes that safe); without it a run reads
 *  pages edited since the last run, and the very first run just sets that starting point (so the existing backlog is not turned into tasks by surprise). */
export async function syncFeedbackTasks(cfg: Config, out: Report, opts: { dry?: boolean; days?: number; only?: string } = {}, deadline = Date.now() + 50_000) {
  const fbDb = (await allDbs()).find((x) => /^client feedback/i.test(x.title));
  if (!fbDb) { out.skipped.push('No "Client Feedback" database visible to the Notion integration'); return; }
  const cur = await cursors(), key = `fbtasks:${fbDb.id}`, started = new Date().toISOString();
  if (!opts.days && !cur[key] && !opts.dry) { await setCursor(key, started); out.skipped.push("Client feedback tasks: starting from now (use ?job=feedback&days=14 to also read existing pages)"); return; }
  const since = opts.days ? new Date(Date.now() - opts.days * 86400_000).toISOString() : cur[key] ?? new Date(Date.now() - 14 * 86400_000).toISOString();
  const d = await db(), seen: Record<string, number> = (await d.settings.findOne({ _id: "teamSyncMoms" }))?.seen ?? {};
  const projects = await loadProjects(cfg, opts.only), names = await teamNames(cfg), roles = cfg.roles ?? DEFAULT_ROLES;
  const rows = (await notionApi(`/databases/${fbDb.id}/query`, "POST", { page_size: 100 })) as { results: { id: string; properties: Record<string, { type: string; title?: { plain_text: string }[] }> }[] };
  let clean = true;
  for (const row of rows.results) {
    const brand = (Object.values(row.properties).find((x) => x.type === "title")?.title ?? []).map((t) => t.plain_text).join("").trim();
    const p = projects.find((x) => norm(x.name) === norm(brand));
    if (!p) continue; // skipped in config, or not a project
    if (Date.now() > deadline) { out.skipped.push(`${p.name} feedback: out of time, next run continues`); clean = false; continue; }
    try {
      const kids = (await notionApi(`/blocks/${row.id}/children?page_size=100`, "GET")) as { results: { id: string; type: string; last_edited_time: string; child_page?: { title: string } }[] };
      for (const page of kids.results.filter((k) => k.type === "child_page" && k.last_edited_time >= since)) {
        const top = ((await notionApi(`/blocks/${page.id}/children?page_size=100`, "GET")) as { results: { id: string; type: string; heading_2?: { rich_text: { plain_text: string }[] } }[] }).results;
        const at = top.findIndex((b) => b.type === "heading_2" && /action items/i.test(cellText(b.heading_2!.rich_text)));
        const table = at < 0 ? undefined : top.slice(at + 1).find((b) => b.type === "table" || b.type === "heading_2");
        if (!table || table.type !== "table") continue;
        const trs = ((await notionApi(`/blocks/${table.id}/children?page_size=100`, "GET")) as { results: { table_row: { cells: { plain_text: string }[][] } }[] }).results.slice(1); // 1st row = header
        for (const tr of trs) {
          const [item, owner = "", due = "", status = ""] = tr.table_row.cells.map(cellText);
          if (!item || /done|complete/i.test(status)) continue;
          const h = momHash(page.id, item);
          if (seen[h]) continue;
          if (isStanding(item, due)) { if (!opts.dry) seen[h] = 1; else out.skipped.push(`standing advice, no task: ${item.slice(0, 80)}`); continue; }
          const named = names.filter((n) => new RegExp(`\\b${n}\\b`, "i").test(owner));
          const kinds = named.length ? [] : FB_ROLES.filter(([, re]) => re.test(owner)).map(([r]) => fixRole(r, item)!);
          if (!named.length && !kinds.length && /manage|coordinat|client|communicat|slack/i.test(owner)) kinds.push("account"); // a bare "Manager" / "Coordination" = the managers
          const who = [...named];
          for (const k of new Set(kinds)) {
            const mine = p.team?.length ? p.team.map(norm) : undefined, pool = (roles[k] ?? DEFAULT_ROLES[k] ?? []).filter((n) => !mine || mine.includes(norm(n)));
            if (!pool.length) { out.unassigned.push(`${p.name} feedback: ${item} (${owner}: nobody on the brand's Team for "${k}")`); continue; }
            const ck = `rr:fb:${p.name}:${k}`, n = +(cur[ck] ?? 0); who.push(pool[n % pool.length]); cur[ck] = String(n + 1); if (!opts.dry) await setCursor(ck, String(n + 1));
          }
          if (!who.length && p.owner) who.push(p.owner);
          if (!who.length) { out.unassigned.push(`${p.name} feedback: ${item} (owner "${owner}")`); seen[h] = 1; continue; }
          const body = `${item}\n\nFrom the client feedback "${page.child_page?.title ?? ""}" (${p.name}). Owner in the feedback: ${owner || "-"} · Due: ${due || "-"}\nhttps://www.notion.so/${page.id.replace(/-/g, "")}`;
          for (const o of new Set(who)) {
            const taskDb = await dbOfPerson(cfg, o);
            if (!taskDb) { out.unassigned.push(`${p.name} feedback: ${item} (@${o}: no task database found)`); continue; }
            if (opts.dry) { out.skipped.push(`would create for ${o}: [${p.name}] ${item.slice(0, 80)} (owner: ${owner})`); continue; }
            if (await addTask(taskDb, p, tagged(o, item.slice(0, 200)), { source: "Client Feedback", body })) out.tasks++;
          }
          if (!opts.dry) seen[h] = 1;
        }
      }
    } catch (e) { clean = false; out.errors.push(`${p.name} feedback tasks: ${(e as Error).message}`); }
  }
  if (!opts.dry) {
    await d.settings.updateOne({ _id: "teamSyncMoms" }, { $set: { seen, updatedAt: new Date() } }, { upsert: true });
    if (clean && !opts.days) await setCursor(key, started);
  }
}

// ---- 4. Creative library: one row per image/video in the Drive folders of the graphic team's tasks (twice a day; never deletes) ----
// Task Link = a Drive folder (or a single file) -> every image/video in it is a row of "Creative Library" with a Notion-hosted thumbnail and a permanent CR- id.
// Task-derived columns (Task, Task status, Client Review, Brand, Designer) follow the task; Approval / Published (and later the Meta stats) are filled by people / other jobs and left alone.
const driveId = (url: string) => url.match(/\/folders\/([-\w]{20,})/)?.[1] ?? url.match(/\/file\/d\/([-\w]{20,})/)?.[1] ?? url.match(/[?&]id=([-\w]{20,})/)?.[1];
type DriveFile = { id: string; name: string; mimeType: string; thumbnailLink?: string; webViewLink?: string };
const sizeless = (u: string) => u.replace(/=s\d+(-\w+)?$/, "=s800");

/** Service-account bearer for read-only Drive (GOOGLE_SA_JSON, the same key the Sheets features use). */
async function driveAuth() {
  const raw = process.env.GOOGLE_SA_JSON; if (!raw) throw new Error("GOOGLE_SA_JSON is not set");
  const sa = JSON.parse(raw) as { client_email: string; private_key: string }, b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url"), now = Math.floor(Date.now() / 1000);
  const head = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })}`;
  const j = await (await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${createSign("RSA-SHA256").update(head).sign(sa.private_key, "base64url")}` }) })).json();
  if (!j.access_token) throw new Error(`Google auth failed: ${j.error_description ?? j.error}`);
  return `Bearer ${j.access_token}`;
}

/** Thumbnail of a Drive file -> a Notion file upload id (hosted by Notion, so the gallery never breaks). Undefined if Drive has no thumbnail. */
async function thumbnailUpload(auth: string, f: DriveFile): Promise<string | undefined> {
  if (!f.thumbnailLink) return undefined;
  const img = await fetch(sizeless(f.thumbnailLink), { headers: { Authorization: auth }, signal: AbortSignal.timeout(20000) });
  if (!img.ok) return undefined;
  const type = img.headers.get("content-type")?.split(";")[0] || "image/jpeg", key = process.env.NOTION_TEAM_KEY || process.env.NOTION_API_KEY, H = { Authorization: `Bearer ${key}`, "Notion-Version": "2022-06-28" };
  const up = (await (await fetch("https://api.notion.com/v1/file_uploads", { method: "POST", headers: { ...H, "Content-Type": "application/json" }, body: JSON.stringify({ filename: `${f.id}.${type.split("/")[1] || "jpg"}`, content_type: type }) })).json()) as { id?: string };
  if (!up.id) return undefined;
  const form = new FormData(); form.append("file", new Blob([await img.arrayBuffer()], { type }), `${f.id}.jpg`);
  const sent = await fetch(`https://api.notion.com/v1/file_uploads/${up.id}/send`, { method: "POST", headers: H, body: form });
  return sent.ok ? up.id : undefined;
}

export async function syncCreativeLibrary(cfg: Config, out: Report, deadline = Date.now() + 50_000) {
  const dbs = await allDbs(), lib = dbs.find((x) => /^creative library/i.test(x.title));
  if (!lib) { out.skipped.push('Creative library: no "Creative Library" database visible to the Notion integration'); return; }
  const bearer = await driveAuth();
  const ps = dbs.find((d) => /^project status/i.test(d.title)), brands = new Map<string, string>();
  if (ps) for (const r of ((await notionApi(`/databases/${ps.id}/query`, "POST", { page_size: 100 })) as { results: { id: string; properties: Record<string, { type: string; title?: { plain_text: string }[] }> }[] }).results)
    brands.set(r.id, (Object.values(r.properties).find((x) => x.type === "title")?.title ?? []).map((t) => t.plain_text).join("").trim());
  type P = { id: string; url: string; created_time: string; properties: Record<string, any> };
  const query = async (db: string, filter?: unknown) => { const all: P[] = []; for (let c = ""; ; ) { const j = (await notionApi(`/databases/${db}/query`, "POST", { page_size: 100, ...(filter ? { filter } : {}), ...(c && { start_cursor: c }) })) as { results: P[]; has_more: boolean; next_cursor: string }; all.push(...j.results); if (!j.has_more) return all; c = j.next_cursor; } };
  const mine = new Map((await query(lib.id)).map((p) => [plain(p.properties["Drive file ID"]?.rich_text), p]));
  const txt = (v: any) => plain(v?.title ?? v?.rich_text ?? []), sel = (v: any) => v?.select?.name ?? v?.status?.name ?? "";
  const opt = (v: string) => ({ select: v ? { name: v.replace(/,/g, ";").trim().slice(0, 95) } : null });
  const rich = (v: string) => ({ rich_text: v ? [{ text: { content: v.slice(0, 1900) } }] : [] });
  const folders = new Map<string, DriveFile[]>();
  const filesOf = async (link: string): Promise<DriveFile[]> => {
    const id = driveId(link); if (!id) return [];
    if (folders.has(id)) return folders.get(id)!;
    const fields = "id,name,mimeType,thumbnailLink,webViewLink";
    let files: DriveFile[] = [];
    if (/\/folders\//.test(link)) { // paginated: a folder can hold more than a page of files
      for (let c = ""; ; ) {
        const q = new URLSearchParams({ q: `'${id}' in parents and trashed=false and (mimeType contains 'image/' or mimeType contains 'video/')`, fields: `nextPageToken,files(${fields})`, pageSize: "200", supportsAllDrives: "true", includeItemsFromAllDrives: "true", ...(c && { pageToken: c }) });
        const j = (await (await fetch(`https://www.googleapis.com/drive/v3/files?${q}`, { headers: { Authorization: bearer } })).json()) as { files?: DriveFile[]; nextPageToken?: string; error?: { message: string } };
        if (j.error) throw new Error(`Drive: ${j.error.message}`);
        files.push(...(j.files ?? [])); if (!j.nextPageToken) break; c = j.nextPageToken;
      }
    } else {
      const f = (await (await fetch(`https://www.googleapis.com/drive/v3/files/${id}?fields=${fields}&supportsAllDrives=true`, { headers: { Authorization: bearer } })).json()) as DriveFile & { error?: unknown };
      if (!f.error && /^(image|video)\//.test(f.mimeType)) files = [f];
    }
    folders.set(id, files); return files;
  };
  let added = 0, updated = 0, thumbs = 0, other = 0;
  const done = new Set<string>(); // a folder shared by two tasks: the newest task owns the file
  const tables: [string, string][] = []; // each designer's current table, then the one before: finished creatives stay there and still get reviews
  for (const person of (cfg.roles ?? DEFAULT_ROLES).graphic ?? []) {
    const ids = await dbsOfPerson(cfg, person);
    if (!ids.length) out.unassigned.push(`Creative library: no task database found for ${person}`);
    tables.push(...ids.map((id): [string, string] => [person, id]));
  }
  for (const [person, taskDb] of tables) {
    const s = await schemaOf(taskDb), sk = statusKey(s), tl = keyOf(s, "Task Link"); if (!tl) continue;
    const rows = (await query(taskDb, { property: tl, url: { is_not_empty: true } })).sort((a, b) => b.created_time.localeCompare(a.created_time));
    const links = [...new Set(rows.map((r) => r.properties[tl].url as string).filter((l) => driveId(l)))]; // list the folders 8 at a time: sequentially it took ~45s of the 60s
    for (let i = 0; i < links.length; i += 8) await Promise.all(links.slice(i, i + 8).map((l) => filesOf(l).catch(() => [])));
    for (const r of rows) {
      const P = r.properties, link = P[tl].url as string;
      if (!driveId(link)) { other++; continue; }
      const rel = (P["Project"]?.relation ?? [])[0]?.id as string | undefined, task = txt(P[titleProp(s)]).slice(0, 200), status = sk ? sel(P[sk]) : "", review = txt(P["Client Review"]).slice(0, 1900), brand = rel ? brands.get(rel) ?? "" : "";
      let files: DriveFile[];
      try { files = await filesOf(link); } catch (e) { out.errors.push(`Creative library ${task}: ${(e as Error).message}`); continue; }
      for (const f of files) {
        if (done.has(f.id)) continue; done.add(f.id);
        if (Date.now() > deadline) { out.skipped.push("Creative library: out of time, next run continues"); return; }
        const have = mine.get(f.id), type = f.mimeType.startsWith("video/") ? "Video" : "Image";
        const taskProps = { Task: rich(task), "Task status": opt(status), "Client Review": rich(review), Brand: opt(brand), Designer: opt(person), "Task Link": { url: link }, "Original task": { url: r.url } };
        if (!have) {
          const up = Date.now() < deadline - 8000 ? await thumbnailUpload(bearer, f).catch(() => undefined) : undefined;
          await createPage(lib.id, { Name: { title: [{ text: { content: f.name.slice(0, 200) } }] }, Type: opt(type), "Drive file": { url: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view` }, "Drive file ID": rich(f.id), Added: { date: { start: new Date().toISOString() } }, Approval: opt("Pending"), Published: opt("Not live"), ...taskProps, ...(up ? { Image: { files: [{ name: f.name.slice(0, 100), type: "file_upload", file_upload: { id: up } }] } } : {}) });
          added++; if (up) thumbs++; continue;
        }
        const H = have.properties, changed: Record<string, unknown> = {};
        if (txt(H.Task) !== task) changed.Task = taskProps.Task;
        if (txt(H["Client Review"]) !== review) changed["Client Review"] = taskProps["Client Review"];
        if (sel(H["Task status"]).trim() !== status) changed["Task status"] = taskProps["Task status"];
        if (sel(H.Brand).trim() !== brand) changed.Brand = taskProps.Brand;
        if (sel(H.Designer) !== person) changed.Designer = taskProps.Designer;
        if (!(H.Image?.files ?? []).length && Date.now() < deadline - 8000) { // a thumbnail that failed last time
          const up = await thumbnailUpload(bearer, f).catch(() => undefined);
          if (up) { changed.Image = { files: [{ name: f.name.slice(0, 100), type: "file_upload", file_upload: { id: up } }] }; thumbs++; }
        }
        if (Object.keys(changed).length) { await notionApi(`/pages/${have.id}`, "PATCH", { properties: changed }); updated++; }
      }
    }
  }
  out.skipped.push(`Creative library: ${added} added (${thumbs} thumbnails), ${updated} updated${other ? `, ${other} tasks skipped (link is not a Drive file/folder)` : ""}`);
}

export type Report = { logged: number; tasks: number; feedback: number; checklists: number; unassigned: string[]; skipped: string[]; errors: string[] };
export const newReport = (): Report => ({ logged: 0, tasks: 0, feedback: 0, checklists: 0, unassigned: [], skipped: [], errors: [] });
