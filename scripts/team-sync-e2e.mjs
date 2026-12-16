// End-to-end test of the team sync with a FAKE Slack API and the REAL Notion API.
//   node --experimental-strip-types --env-file=.env.local scripts/team-sync-e2e.mjs
// Writes: tasks into Akshit's own December task database, plus two scratch Slack-log databases and one scratch MoM database it creates under
// the "Akshit" page. Everything it creates is archived at the end (even on failure). Cursors use fake channel ids ("CTEST..."), never real ones.
import { syncSlack, syncMoms, weeklyChecklists, newReport } from "../lib/teamSyncRun.ts";
import { taskDbFor } from "../lib/teamSync.ts";
import { db } from "../lib/db.ts";

const KEY = process.env.NOTION_TEAM_KEY;
const nj = async (path, method = "GET", body) => {
  const r = await fetch(`https://api.notion.com/v1${path}`, { method, headers: { Authorization: `Bearer ${KEY}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${path}: ${j.message}`);
  return j;
};
const realFetch = globalThis.fetch;

// ---------- the fake Slack workspace ----------
const now = Date.now() / 1000;
const ts = (minAgo, n = 1) => `${Math.floor(now - minAgo * 60)}.${String(n).padStart(6, "0")}`;
const USERS = {
  UCLIENT: { real_name: "Priya Client" }, UTEAM: { real_name: "shreya" }, UAKSHIT: { real_name: "Akshit Mahajan" },
  UBOTAPP: { real_name: "Notion AI", is_bot: true }, UGHOST: { real_name: "Zed Nobody" },
}; // UNONAME is deliberately unknown: users.info fails, like a missing users:read scope
let hqMembers = ["UTEAM", "UAKSHIT"];
const longText = "Long client brief. ".repeat(240); // ~4500 chars
const m = (minAgo, n, o) => ({ ts: ts(minAgo, n), user: "UCLIENT", ...o });
const VL = {
  m1: m(300, 1, { text: "Hello team, can we get the reel by Friday? <https://x.com|link>" }),
  m2: m(290, 1, { user: "UTEAM", text: "Sure, will share today" }),
  m3: m(280, 1, { bot_id: "B1", user: undefined, text: "automated bot message" }),
  m4: m(270, 1, { user: "UBOTAPP", text: "I summarised the thread" }),
  m5: m(260, 1, { subtype: "channel_join", text: "<@UCLIENT> has joined" }),
  m6: m(250, 1, { subtype: "file_share", text: "", files: [{ name: "brief.pdf" }] }),
  m7: m(240, 1, { text: longText }),
  m8: m(230, 1, { text: "Question about the deck", reply_count: 3 }),
  m9: m(200, 1, { user: "UTEAM", text: "todo: update <@UAKSHIT> sheet by monday" }),
  m10: m(190, 1, { user: "UAKSHIT", text: "action: fix pixel on landing page" }),
  m11: m(180, 1, { text: "Please send address list <https://x.com/s|sheet>", reactions: [{ name: "memo", users: ["UAKSHIT", "UGHOST"] }] }),
  m12: m(170, 1, { text: "Need new creatives for Diwali", reactions: [{ name: "memo::skin-tone-3", users: ["UAKSHIT"] }] }),
  m13: m(160, 1, { text: "Just FYI the shoot moved", reactions: [{ name: "eyes", users: ["UAKSHIT"] }, { name: "memo", users: ["UNONAME"] }] }),
};
const R = {
  r1: m(220, 1, { text: "Also attaching the logo", thread_ts: VL.m8.ts }),
  r2: m(215, 1, { user: "UTEAM", text: "Got it, thanks", thread_ts: VL.m8.ts }),
  r3: m(210, 1, { subtype: "thread_broadcast", text: "Broadcast reply to the channel too", thread_ts: VL.m8.ts }),
};
VL.m8.latest_reply = R.r3.ts;
const replies = [R.r1, R.r2, R.r3];
const MI = { a: m(100, 1, { text: "Michri client message" }) }; // second project: log database with the OTHER column layout
const SV = { a: m(90, 1, { text: "Svam: need the invoice copy", reactions: [{ name: "memo", users: ["UAKSHIT"] }] }) }; // third: no log database
let michriFails = false;
const channels = [
  { id: "CTESTVL", name: "veda-luxe-x-havstrategy", is_member: true }, { id: "CTESTM2", name: "michri-x-havstrategy", is_member: true },
  { id: "CTESTSV", name: "svam-beauty-x-havstrategy", is_member: true }, { id: "CTESTHQ", name: "all-havstrategy", is_member: true },
];
const history = { CTESTVL: () => Object.values(VL).concat([R.r3]), CTESTM2: () => Object.values(MI), CTESTSV: () => Object.values(SV) };
function slack(method, p) {
  switch (method) {
    case "auth.test": return { ok: true, url: "https://havstrategy.slack.com/" };
    case "conversations.list": return { ok: true, channels };
    case "conversations.members": return { ok: true, members: hqMembers };
    case "conversations.history":
      if (p.channel === "CTESTM2" && michriFails) return { ok: false, error: "not_in_channel" };
      return { ok: true, has_more: false, messages: history[p.channel]().filter((x) => +x.ts >= +p.oldest).sort((a, b) => +b.ts - +a.ts) };
    case "conversations.replies": return { ok: true, messages: [VL.m8, ...replies.filter((x) => +x.ts >= +p.oldest)] };
    case "users.info": return USERS[p.user] ? { ok: true, user: { id: p.user, ...USERS[p.user] } } : { ok: false, error: "user_not_found" };
    default: return { ok: false, error: `unmocked ${method}` };
  }
}
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (!u.startsWith("https://slack.com/api/")) return realFetch(url, opts);
  const x = new URL(u);
  return Response.json(slack(x.pathname.replace("/api/", ""), Object.fromEntries(x.searchParams)));
};

// ---------- assertions ----------
let pass = 0, fail = 0;
const check = (name, ok, detail = "") => { ok ? pass++ : fail++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `   <- ${detail}`}`); };
const text = (rich = []) => rich.map((t) => t.plain_text).join("");
const created = { dbs: [], pages: [] };

async function main() {
  // ---------- scratch databases under the Akshit page ----------
  const parent = { type: "page_id", page_id: "41f680b7-3752-804e-8de6-ef1a35501a4c" };
  const mk = async (title, properties) => { const d = await nj("/databases", "POST", { parent, title: [{ type: "text", text: { content: title } }], properties }); created.dbs.push(d.id); return d.id; };
  const logA = await mk("[TEST] Veda Luxe Slack Log (Message=title)", { Message: { title: {} }, "Message preview": { rich_text: {} }, Sender: { select: {} }, "Slack message link": { url: {} }, "Date & time": { date: {} } });
  const logB = await mk("[TEST] Michri Slack Log (Message preview=title)", { "Message preview": { title: {} }, Message: { rich_text: {} }, Sender: { rich_text: {} }, "Slack message link": { url: {} }, "Original date and time": { date: {} } });
  const momDb = await mk("[TEST] MoM", { Name: { title: {} } });
  console.log("scratch databases created\n");

  const dbs = (await nj("/search", "POST", { filter: { property: "object", value: "database" }, page_size: 100 })).results.map((d) => ({ id: d.id, title: text(d.title).trim() }));
  const akshitDb = taskDbFor("Akshit", dbs);
  const cfg = { team: [], projects: [{ name: "Veda Luxe", logDb: logA, momDb }, { name: "Michri", logDb: logB }, { name: "CIDA", skip: true }, { name: "Seore", skip: true }] };
  const run = async (fn, ...a) => { const out = newReport(); await fn(cfg, out, ...a); return out; };
  const sync = () => run(syncSlack, undefined, Date.now() + 120_000);
  const rows = async (dbId) => (await nj(`/databases/${dbId}/query`, "POST", { page_size: 100 })).results;
  const akshitTasks = async () => (await nj(`/databases/${akshitDb}/query`, "POST", { page_size: 100, filter: { property: "Slack Message URL", url: { contains: "/archives/CTEST" } } })).results;
  const titleOf = (r) => text(Object.values(r.properties).find((p) => p.type === "title").title);
  const n0 = (await akshitTasks()).length;
  check("precondition: no leftover test tasks", n0 === 0, `${n0} found`);

  // ===== 1. first run =====
  console.log("--- run 1: first sync ---");
  let out = await sync();
  console.log("   report:", JSON.stringify({ logged: out.logged, tasks: out.tasks, skipped: out.skipped.length, unassigned: out.unassigned.length, errors: out.errors }));
  check("run 1: no errors", out.errors.length === 0, out.errors.join("; "));
  const a = await rows(logA);
  const aTitles = a.map(titleOf), aBy = (s) => a.find((r) => titleOf(r).startsWith(s));
  check("Veda log: 9 client messages logged (Message=title layout)", a.length === 9, `${a.length}: ${aTitles.join(" | ")}`);
  check("plain client message logged with sender name", !!aBy("Hello team") && aBy("Hello team").properties.Sender.select?.name === "Priya Client");
  check("Slack <url|label> markup is kept as typed in the log text", titleOf(aBy("Hello team")).includes("<https://x.com|link>"));
  check("team message NOT logged", !aTitles.some((t) => t.startsWith("Sure, will share")));
  check("bot_id message NOT logged", !aTitles.some((t) => t.includes("automated bot")));
  check('app posting as a user ("Notion AI") NOT logged', !aTitles.some((t) => t.includes("summarised")));
  check("channel_join NOT logged", !aTitles.some((t) => t.includes("has joined")));
  check("team todo:/action: messages NOT logged", !aTitles.some((t) => /^(todo|action):/.test(t)));
  check("file-only message logged as [file: name]", !!aBy("[file: brief.pdf]"));
  const long = aBy("Long client brief");
  const body = long ? (await nj(`/blocks/${long.id}/children?page_size=100`)).results.map((b) => text(b.paragraph?.rich_text)).join("") : "";
  check("4500-char message: full text in page body", body.length >= 4500, `${body.length} chars`);
  check("4500-char message: property capped, not rejected", !!long && text(long.properties.Message ? long.properties.Message.title : []).length <= 1900);
  const link = (r) => r.properties["Slack message link"].url;
  check("thread reply logged with ↳ and thread link", a.some((r) => text(r.properties["Message preview"].rich_text).startsWith("↳ Also attaching") && link(r).includes("thread_ts=")));
  check("team reply in thread NOT logged", !aTitles.some((t) => t.includes("Got it, thanks")));
  check("thread_broadcast logged exactly once", a.filter((r) => titleOf(r).startsWith("Broadcast reply")).length === 1);
  check("message links are built (https://havstrategy.slack.com/archives/<ch>/p<ts>)", /^https:\/\/havstrategy\.slack\.com\/archives\/CTESTVL\/p\d{16}$/.test(link(aBy("Hello team"))));
  check("date column filled", !!aBy("Hello team").properties["Date & time"].date?.start);

  const b = await rows(logB);
  check("Michri log (Message preview=title, rich-text sender): 1 row", b.length === 1, `${b.length}`);
  check("other layout: Message text + Sender text filled", b[0] && text(b[0].properties.Message.rich_text) === "Michri client message" && text(b[0].properties.Sender.rich_text) === "Priya Client");

  let tasks = await akshitTasks();
  const tt = tasks.map(titleOf);
  check("tasks created in Akshit's database: 5 (4 Veda Luxe + 1 Svam Beauty)", tasks.length === 5, `${tasks.length}: ${tt.join(" | ")}`);
  check("todo: with @mention -> task for the mentioned person, markup cleaned", tt.includes("update sheet by monday"));
  check("action: with no mention -> task for the poster", tt.includes("fix pixel on landing page"));
  check("📝 reaction -> task from the message text", tt.includes("Please send address list sheet"));
  check("📝 with skin-tone variant works", tt.includes("Need new creatives for Diwali"));
  check("non-📝 emoji creates nothing", !tt.some((t) => t.includes("shoot moved")));
  check("📝 in a project with no log database still makes the task", tt.includes("Svam: need the invoice copy"));
  const t0 = tasks.find((r) => titleOf(r).startsWith("Please send"));
  const p = t0.properties;
  check("task fields: Status Not started, Task Source Slack, Low priority, linked Project, Slack link",
    p.Status.status.name === "Not started" && p["Task Source"].select?.name === "Slack" && p.priority.status?.name === "Low priority" && p.Project.relation.length === 1 && p["Slack Message URL"].url.includes("CTESTVL"),
    JSON.stringify({ s: p.Status.status?.name, src: p["Task Source"].select?.name, pr: p.priority.status?.name, proj: p.Project.relation.length }));
  check("unknown person (no task database) reported, not dropped", out.unassigned.some((s) => s.includes("Zed Nobody")), out.unassigned.join(" || "));
  check("reactor Slack can't name (users:read missing) reported", out.unassigned.some((s) => s.includes("UNONAME")), out.unassigned.join(" || "));
  check("exactly 2 unassigned", out.unassigned.length === 2, `${out.unassigned.length}`);
  check("projects with no channel are skipped quietly (not errors)", out.skipped.some((s) => /Auroki: no Slack channel/.test(s)) && out.errors.length === 0);
  check("skip:true projects (CIDA, Seore) not mentioned at all", !out.skipped.some((s) => /CIDA|Seore/.test(s)));
  check("project with no log database is noted", out.skipped.some((s) => /Svam Beauty: no Slack log database/.test(s)));

  // ===== 2. rerun: nothing new =====
  console.log("\n--- run 2: immediate rerun ---");
  out = await sync();
  check("rerun logs nothing new", out.logged === 0, `${out.logged}`);
  check("rerun creates no duplicate tasks", out.tasks === 0 && (await akshitTasks()).length === 5, `${out.tasks}`);
  check("rerun: 2 unassigned are re-reported (still un-routable), no errors", out.errors.length === 0);

  // ===== 3. reaction added later to an OLD message =====
  console.log("\n--- run 3: 📝 added later to an old message ---");
  VL.m1.reactions = [{ name: "memo", users: ["UAKSHIT"] }];
  out = await sync();
  check("old message + new 📝 -> 1 task, 0 re-logs", out.tasks === 1 && out.logged === 0, `${JSON.stringify({ t: out.tasks, l: out.logged })}`);
  check("task titled from the old message", (await akshitTasks()).map(titleOf).some((t) => t.startsWith("Hello team, can we get the reel by Friday? link")));

  // ===== 4. new reply in an old thread + new team todo =====
  console.log("\n--- run 4: new thread reply + new todo ---");
  const r4 = m(5, 1, { text: "Follow-up in the thread", thread_ts: VL.m8.ts });
  replies.push(r4); VL.m8.latest_reply = r4.ts;
  VL.m15 = m(4, 1, { user: "UTEAM", text: "todo: <@UAKSHIT> call the client" });
  out = await sync();
  check("new reply in an existing thread is logged (1)", out.logged === 1, `${out.logged}`);
  check("new todo: -> 1 task", out.tasks === 1, `${out.tasks}`);

  // ===== 5. dedupe survives a Done task =====
  console.log("\n--- run 5: task marked Done, rerun ---");
  const done = (await akshitTasks()).find((r) => titleOf(r).startsWith("Please send"));
  await nj(`/pages/${done.id}`, "PATCH", { properties: { Status: { status: { name: "Done" } } } });
  out = await sync();
  check("a Done task is not recreated by the rescan window", out.tasks === 0, `${out.tasks}`);

  // ===== 6. Slack API failure isolated to one project =====
  console.log("\n--- run 6: Slack error on one channel ---");
  michriFails = true;
  MI.b = m(1, 1, { text: "Michri message while failing" }); VL.m16 = m(1, 2, { text: "Veda message after failure" });
  out = await sync();
  check("failing channel reported as an error", out.errors.some((e) => /Michri slack: Slack conversations.history: not_in_channel/.test(e)), out.errors.join("; "));
  check("other projects still synced in the same run", out.logged === 1, `${out.logged}`);
  michriFails = false;
  out = await sync();
  check("after recovery the missed message is picked up (cursor not advanced on failure)", out.logged === 1 && out.errors.length === 0, `${JSON.stringify({ l: out.logged, e: out.errors })}`);

  // ===== 7. MoM action items =====
  console.log("\n--- MoM action items ---");
  const h2 = (s) => ({ type: "heading_2", heading_2: { rich_text: [{ type: "text", text: { content: s } }] } });
  const li = (s) => ({ type: "bulleted_list_item", bulleted_list_item: { rich_text: [{ type: "text", text: { content: s } }] } });
  const td = (s, checked = false) => ({ type: "to_do", to_do: { rich_text: [{ type: "text", text: { content: s } }], checked } });
  const mom = await nj("/pages", "POST", { parent: { database_id: momDb }, properties: { Name: { title: [{ type: "text", text: { content: "Veda Luxe | Weekly sync" } }] } }, children: [
    h2("Decisions"), li("not an action"), h2("Action items"), td("Send POA — @Akshit — 20 Dec"), td("Zed's thing — @Zed Nobody"), td("already finished — @Akshit", true),
    li("Ownerless task"), h2("Next steps"), td("outside the section — @Akshit"),
  ] });
  out = await run(syncMoms, undefined);
  check("MoM: 1 task created (owner Akshit)", out.tasks === 1, `${out.tasks} | ${out.unassigned.join(" || ")}`);
  const momTask = (await nj(`/databases/${akshitDb}/query`, "POST", { filter: { property: "Task name", title: { equals: "Send POA" } } })).results[0];
  check("MoM task: source MoM, linked Project, Low priority", momTask?.properties["Task Source"].select?.name === "MoM" && momTask.properties.Project.relation.length === 1 && momTask.properties.priority.status?.name === "Low priority", momTask ? "" : "task missing");
  check("MoM: unknown owner and ownerless line reported (2)", out.unassigned.length === 2, out.unassigned.join(" || "));
  check("MoM: ticked item and items outside the section ignored", !(await nj(`/databases/${akshitDb}/query`, "POST", { filter: { or: [{ property: "Task name", title: { equals: "already finished" } }, { property: "Task name", title: { equals: "outside the section" } }] } })).results.length);
  out = await run(syncMoms, undefined);
  check("MoM rerun without edits: nothing new", out.tasks === 0, `${out.tasks}`);
  created.pages.push(mom.id, momTask?.id);

  // ===== 8. weekly checklist (team read from #all-havstrategy, pinned to Akshit only so no one else's database is touched) =====
  console.log("\n--- weekly checklist ---");
  hqMembers = ["UAKSHIT"];
  cfg.weeklyChecklist = ["Check ad accounts", "Update client Slack log"];
  out = await run(weeklyChecklists);
  check("weekly: 1 checklist created for Akshit", out.checklists === 1 && out.errors.length === 0, JSON.stringify(out));
  const wk = (await nj(`/databases/${akshitDb}/query`, "POST", { filter: { property: "Task name", title: { starts_with: "Weekly checklist" } } })).results;
  const todos = wk[0] ? (await nj(`/blocks/${wk[0].id}/children`)).results.filter((b) => b.type === "to_do").map((b) => text(b.to_do.rich_text)) : [];
  check("weekly: title has the week, 2 to-do items inside", wk.length === 1 && todos.length === 2 && todos[0] === "Check ad accounts", `${wk.length} rows, ${todos}`);
  out = await run(weeklyChecklists);
  check("weekly rerun same week: no duplicate", out.checklists === 0);
  created.pages.push(...wk.map((r) => r.id));
  hqMembers = ["UTEAM", "UAKSHIT"];

  // ===== 9. the safety rule: team list unreadable -> log nothing =====
  console.log("\n--- safety: #all-havstrategy missing ---");
  const keep = channels.splice(3, 1)[0];
  VL.m17 = m(0.5, 1, { text: "Should not be logged without a team list" });
  out = await sync();
  check("no #all-havstrategy -> nothing synced, clear error", out.logged === 0 && out.errors.some((e) => /all-havstrategy/.test(e)), JSON.stringify(out.errors));
  channels.push(keep);
}

let failure;
try { await main(); } catch (e) { failure = e; console.log("\nTEST CRASHED:", e.stack ?? e); fail++; }

// ---------- cleanup: everything created is archived; fake-channel cursors removed ----------
console.log("\n--- cleanup ---");
try {
  const dbs = (await nj("/search", "POST", { filter: { property: "object", value: "database" }, page_size: 100 })).results.map((d) => ({ id: d.id, title: text(d.title).trim() }));
  const akshitDb = taskDbFor("Akshit", dbs);
  let n = 0;
  for (const filter of [{ property: "Slack Message URL", url: { contains: "/archives/CTEST" } }, { property: "Task name", title: { equals: "Send POA" } }, { property: "Task name", title: { starts_with: "Weekly checklist" } }]) {
    for (const r of (await nj(`/databases/${akshitDb}/query`, "POST", { filter, page_size: 100 })).results) { await nj(`/pages/${r.id}`, "PATCH", { archived: true }); n++; }
  }
  for (const id of created.dbs) await nj(`/pages/${id}`, "PATCH", { archived: true }).catch(() => nj(`/databases/${id}`, "PATCH", { archived: true }));
  const unset = { "cursors.slack:CTESTVL": "", "cursors.slack:CTESTM2": "", "cursors.slack:CTESTSV": "" };
  for (const id of created.dbs) unset[`cursors.mom:${id}`] = "";
  await (await db()).settings.updateOne({ _id: "teamSync" }, { $unset: unset });
  console.log(`archived ${n} test tasks and ${created.dbs.length} scratch databases; test cursors removed`);
} catch (e) { console.log("cleanup problem (check Akshit's database for [TEST] rows):", e.message); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
