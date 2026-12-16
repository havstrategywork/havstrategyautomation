// Run: node --experimental-strip-types lib/teamSync.test.ts
import assert from "node:assert/strict";
import { defaultPriority, initialStatus, assignedKey, keyOf, logDbFor, messageText, taskDbFor, reactors, taskTitle, actionItems, channelFor, memberByName, parseActionLine, parseConfig, parseTodo, propValue, titleProp, weekKey } from "./teamSync.ts";

assert.deepEqual(parseTodo("todo: send <@U1> the <https://x.com/a|report> by Friday"), { title: "send the report by Friday", mentions: ["U1"] });
assert.deepEqual(parseTodo("Action:  fix CRO <@U1> <@U2>"), { title: "fix CRO", mentions: ["U1", "U2"] });
assert.equal(parseTodo("just chatting about todo: later"), null);
assert.equal(parseTodo("todo:   "), null);

const now = new Date(2026, 11, 15);
assert.deepEqual(parseActionLine("Send report — @Akshit — 20 Dec", now), { title: "Send report", owner: "Akshit", due: "2026-12-20" });
assert.deepEqual(parseActionLine("Fix pixel | @Raman", now), { title: "Fix pixel", owner: "Raman", due: undefined });
assert.deepEqual(parseActionLine("Plain task", now), { title: "Plain task", owner: undefined, due: undefined });
assert.equal(parseActionLine("  ", now), null);

const blocks = [
  { type: "paragraph", text: "intro" }, { type: "heading_2", text: "Decisions" }, { type: "bulleted_list_item", text: "not me" },
  { type: "heading_2", text: "Action Items" }, { type: "to_do", text: "A — @Akshit", checked: false }, { type: "to_do", text: "done one", checked: true },
  { type: "bulleted_list_item", text: "B" }, { type: "heading_2", text: "Next" }, { type: "to_do", text: "not me either" },
];
assert.deepEqual(actionItems(blocks), ["A — @Akshit", "B"]);
assert.deepEqual(actionItems([{ type: "paragraph", text: "no heading" }]), []);

const schema = { Name: { type: "title" }, Status: { type: "status" }, URL: { type: "url" }, Project: { type: "relation" }, Src: { type: "select" } };
assert.equal(titleProp(schema), "Name");
assert.deepEqual(propValue(schema, "Status", "Not started"), { Status: { status: { name: "Not started" } } });
assert.deepEqual(propValue(schema, "Project", "abc"), { Project: { relation: [{ id: "abc" }] } });
assert.deepEqual(propValue(schema, "Missing", "x"), {}); // unknown property: skipped, not an error
assert.deepEqual(propValue(schema, "URL", undefined), {});

assert.equal(weekKey(new Date(2026, 11, 15)), "2026-12-14"); // Tue -> Mon
assert.equal(weekKey(new Date(2026, 11, 13)), "2026-12-07"); // Sun -> previous Mon
const team = [{ name: "Akshit", slackId: "U1", taskDb: "d" }];
assert.equal(memberByName(team, "akshit")?.slackId, "U1");
assert.equal(memberByName(team, "nobody"), undefined);

assert.deepEqual(parseConfig(undefined), { team: [], projects: [] }); // all auto-discovered
assert.throws(() => parseConfig("{"), /valid JSON/);
assert.throws(() => parseConfig('{"projects":1}'), /array/);
assert.deepEqual(parseConfig('{"projects":[]}').team, []);
const chans = [{ id: "C1", name: "veda-luxe-x-havstrategy" }, { id: "C2", name: "random" }];
assert.equal(channelFor({ name: "Veda Luxe", projectPage: "p" }, chans), "C1");
assert.equal(channelFor({ name: "Seore", projectPage: "p" }, chans), undefined);
assert.equal(channelFor({ name: "Seore", projectPage: "p", channel: "C9" }, chans), "C9");
const real = [{ id: "A", name: "lavanaé-x-havstrategy" }, { id: "B", name: "sensewithin-x-havstrategy" }, { id: "C", name: "sense-with-in-x-havstrategy", is_member: true }];
assert.equal(channelFor({ name: "Lavanae", projectPage: "p" }, real), "A"); // accent
assert.equal(channelFor({ name: "Sense Within", projectPage: "p" }, real), "C"); // two candidates: the one the bot is in
assert.equal(taskTitle("todo: fix <@U1> pixel"), "fix pixel");
assert.equal(taskTitle("client wants <https://x.com|the deck>  by Friday"), "client wants the deck by Friday");
const rx = [{ name: "memo", users: ["U1", "U2"] }, { name: "eyes", users: ["U3"] }, { name: "memo::skin-tone-2", users: ["U4"] }];
assert.deepEqual(reactors(rx, "memo"), ["U1", "U2", "U4"]);
assert.deepEqual(reactors(undefined, "memo"), []);
const dbs = [{ id: "d1", title: "Akshit December 2026 tasks" }, { id: "d2", title: "Akshit November tasks" }, { id: "d3", title: "Raman December Tasks" }, { id: "d4", title: "Akshit notes" }];
assert.equal(taskDbFor("Akshit Mahajan", dbs), "d1"); // newest first
assert.equal(taskDbFor("raman", dbs), "d3");
assert.equal(taskDbFor("Nobody", dbs), undefined);
const dec = new Date(2026, 11, 15);
const two = [{ id: "n", title: "Raman November Tasks" }, { id: "d", title: "Raman December Tasks" }];
assert.equal(taskDbFor("Raman", two, dec), "d"); // current month wins even when listed second
assert.equal(taskDbFor("Raman", [two[0]], dec), "n"); // else any match
const logs = [{ id: "t", title: "Veda Luxe — Deliverables & Weekly Tracking" }, { id: "l", title: "Veda Luxe Slack Message Log" }, { id: "a", title: "Aureed Client Message Log" }, { id: "v", title: "Lavanaé Slack Message Log" }];
assert.equal(logDbFor("Veda Luxe", logs), "l"); // not the deliverables tracker
assert.equal(logDbFor("Lavanae", logs), "v");
assert.equal(logDbFor("Aureed", logs), "a");
assert.equal(logDbFor("CIDA", logs), undefined);
const sd = { options: [{ id: "1", name: "To do👀" }, { id: "2", name: "Done" }], groups: [{ name: "Complete", option_ids: ["2"] }, { name: "To-do", option_ids: ["1"] }] };
assert.equal(initialStatus(sd), "To do👀");
assert.equal(initialStatus(undefined), undefined);
assert.equal(assignedKey({ "assigned date": { type: "date" }, "Completed On": { type: "date" } }), "assigned date");
assert.equal(assignedKey({ "Assigned date": { type: "created_time" } }), undefined); // auto-filled, don't write
assert.equal(keyOf({ "Assigned Date": { type: "date" } }, "assigned date"), "Assigned Date");
assert.deepEqual(propValue({ "Task Status": { type: "status" } }, "task status", "Not started"), { "Task Status": { status: { name: "Not started" } } });
assert.equal(messageText({ text: " hi " }), "hi");
assert.equal(messageText({ text: "", files: [{ name: "a.pdf" }, {}] }), "[file: a.pdf, unnamed]");
assert.equal(messageText({}), "");
const pri = { priority: { type: "status", status: { options: [{ id: "1", name: "Low priority" }, { id: "2", name: "high priority" }], groups: [{ name: "To-do", option_ids: ["1"] }] } } };
assert.deepEqual(defaultPriority(pri), ["priority", "Low priority"]);
assert.deepEqual(defaultPriority({ "Priority Status": { type: "select", select: { options: [{ name: "High" }, { name: "Low" }] } } }), ["Priority Status", "Low"]);
assert.equal(defaultPriority({ Name: { type: "title" } }), undefined);
console.log("teamSync ok");
