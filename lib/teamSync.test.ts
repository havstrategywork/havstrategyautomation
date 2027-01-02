// Run: node --experimental-strip-types lib/teamSync.test.ts
import assert from "node:assert/strict";
import { fromLine, normalizeAi, normalizeAsks } from "./aiTasks.ts";
import { taskDbsFor, poolFor, DEFAULT_ROLES, defaultPriority, initialStatus, assignedKey, keyOf, logDbFor, messageText, isAck, parseMomItem, roleFor, fixRole, isStanding, isStatement, sameTask, taskDbFor, reactors, taskTitle, actionItems, slackMomItems, clientAsks, channelFor, memberByName, parseActionLine, parseConfig, parseTodo, propValue, titleProp, weekKey } from "./teamSync.ts";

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
assert.deepEqual(actionItems(blocks), ["A — @Akshit", "B", "not me either"]); // loose to-dos count wherever they sit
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
assert.equal(taskDbFor("Akshit Mahajan", dbs, new Date(2026, 11, 15)), "d1");
assert.equal(taskDbFor("raman", dbs), "d3");
assert.equal(taskDbFor("Nobody", dbs), undefined);
const dec = new Date(2026, 11, 15);
const two = [{ id: "n", title: "Raman November Tasks" }, { id: "d", title: "Raman December Tasks" }];
assert.equal(taskDbFor("Raman", two, dec), "d"); // current month wins even when listed second
assert.equal(taskDbFor("Raman", [two[0]], dec), "n"); // else any match
const q = [{ id: "dec", title: "Mayank 2026 December tasks" }, { id: "dj", title: "Mayank Dec/Jan Tasks" }, { id: "q1", title: "Mayank Jan-Mar 2026 tasks" }, { id: "x", title: "Mayank tasks" }]; // "May"ank is not May
for (const m of [0, 1, 2]) assert.equal(taskDbFor("Mayank", q, new Date(2027, m, 1)), "q1"); // the whole quarter, whatever was edited last
assert.equal(taskDbFor("Mayank", q, new Date(2027, 3, 2)), "q1"); // April table not made yet: stay on the latest, never back to December
assert.equal(taskDbFor("Mayank", [...q, { id: "q2", title: "Mayank Apr-Jun tasks" }], new Date(2027, 2, 31)), "q1"); // next quarter's table made early
assert.equal(taskDbFor("Mayank", [...q, { id: "q2", title: "Mayank Apr-Jun tasks" }], new Date(2027, 3, 1)), "q2");
assert.equal(taskDbFor("Mayank", q, dec), "dec");
assert.deepEqual(taskDbsFor("Mayank", q, new Date(2027, 0, 2)), ["q1", "dec", "dj", "x"]); // [1] = the table before, for duplicate checks
const logs = [{ id: "t", title: "Veda Luxe — Deliverables & Weekly Tracking" }, { id: "l", title: "Veda Luxe Slack Message Log" }, { id: "a", title: "Aureed Client Message Log" }, { id: "v", title: "Lavanaé Slack Message Log" }];
assert.equal(logDbFor("Veda Luxe", logs), "l"); // not the deliverables tracker
assert.equal(logDbFor("Lavanae", logs), "v");
assert.equal(logDbFor("Aureed", logs), "a");
assert.equal(logDbFor("On Track", [{ id: "x", title: "On Track — Deliverables & Weekly Tracking" }, { id: "o", title: "On Track Slack Message Log" }]), "o"); // the brand's own name contains "track"
const nepal = [{ id: "N", name: "nepal-on-track-x-havstrategy" }, { id: "S", name: "sensewithin-x-havstrategy" }];
assert.equal(channelFor({ name: "On Track" }, nepal), "N");
assert.equal(channelFor({ name: "Track Record" }, nepal), undefined);
assert.equal(channelFor({ name: "On Track" }, [...nepal, { id: "I", name: "india-on-track-x-havstrategy" }]), undefined); // two candidates: don't guess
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
for (const t of ["ok", "Thanks!", "thank you so much :pray:", "Got it 👍", "<@U1> noted, thanks", "👍"]) assert.ok(isAck(t), t);
for (const t of ["ok but can we move the shoot to Friday", "thanks, one more thing", "[file: a.pdf]", "yes", ""]) assert.ok(!isAck(t), t);
const names = ["Akshit", "Shreya"];
assert.deepEqual(parseMomItem("HavStrategy to send the shortlist", names, "Shreya"), { title: "Send the shortlist", owners: ["Shreya"], due: undefined });
assert.deepEqual(parseMomItem("Akshit and Shreya to fix the calendar", names), { title: "Fix the calendar", owners: ["Akshit", "Shreya"], due: undefined });
assert.equal(parseMomItem("Prateek and Trishla to shoot lift reel", names, "Shreya"), null);
assert.deepEqual(parseMomItem("Revise myth slides", names, "Shreya")?.owners, ["Shreya"]);
assert.deepEqual(parseMomItem("Revise myth slides", names)?.owners, []);
assert.deepEqual(parseMomItem("Share reel to the client", names, "Shreya")?.owners, ["Shreya"]);
assert.deepEqual(parseMomItem("Fix CRO — @Akshit — 20 Dec", names, "Shreya", new Date(2026, 11, 15)), { title: "Fix CRO", owners: ["Akshit"], due: "2026-12-20" });
assert.deepEqual(parseMomItem("Incomplete to-do itemHavStrategy creative team: Review the creatives.", names, "Shreya")?.owners, ["Shreya"]);
assert.equal(parseMomItem("Incomplete to-do itemPruthvi and Aprajita: Prepare examples", names, "Shreya"), null);
assert.equal(parseMomItem("Open issue: Clarify the Meta access process", names, "Shreya"), null);
assert.equal(parseMomItem("No other priority items were raised. [1]", names, "Shreya"), null);
for (const [t, r] of [["Refine ad creatives for go-live", "graphic"], ["Shoot a reel", "video"], ["Add dimensions to product pages", "website"], ["Start retargeting on Meta", "ads"], ["Book a call", undefined]] as const) assert.equal(roleFor(t), r, t);
assert.deepEqual(actionItems([
  { type: "heading_4", text: "Summary" }, { type: "paragraph", text: "talked" },
  { type: "heading_4", text: "Action items" }, { type: "bulleted_list_item", text: "A" }, { type: "to_do", text: "B", checked: true }, { type: "to_do", text: "C" },
  { type: "heading_4", text: "Notes" }, { type: "paragraph", text: "x" }, { type: "to_do", text: "D" },
  { type: "heading_2", text: "Next steps" }, { type: "numbered_list_item", text: "E" }, { type: "to_do", text: "A" },
]), ["A", "C", "D", "E"]);
const L = ["Send the deck", "Client to share logins"], R = ["graphic", "ads"];
assert.deepEqual(normalizeAi({ items: [{ i: 1, ours: true, title: " Send the deck to Priya ", assignee: "shreya", role: "graphic" }, { i: 2, ours: false, title: "", assignee: "Nobody", role: "x" }] }, L, ["Shreya"], R),
  [{ ours: true, title: "Send the deck to Priya", assignee: "Shreya", role: "graphic" }, { ours: false, title: "Client to share logins", assignee: undefined, role: undefined }]);
assert.equal(normalizeAi({ items: [{ i: 1, ours: true, title: "x" }] }, L, [], R), null); // a dropped line -> rules for the whole meeting
assert.equal(normalizeAi("nope", L, [], R), null);
assert.deepEqual(parseMomItem("Agency to share the portfolio", names, "Shreya")?.owners, ["Shreya"]);
assert.deepEqual(slackMomItems("MINUTES OF MEETING (MoM)\n1. PLAN\n• Akshit will share the creator sheet.\n• Anchor creator: 1, about 70K followers.\n• Irina to give short feedback on 5-10 profiles"), ["Akshit will share the creator sheet.", "Irina to give short feedback on 5-10 profiles"]);
assert.deepEqual(slackMomItems("*MoM – Geltek*\nDiscussed pricing\n*Action Items*\n• Aryan to design the banner\n• [ ] Mayank to fix the site\n- Client to share logo"), ["Aryan to design the banner", "Mayank to fix the site", "Client to share logo"]);
assert.deepEqual(slackMomItems("hey, ok thanks"), []);
assert.equal(parseMomItem("Discussed pricing for Q1", ["Akshit"]), null);
assert.equal(parseMomItem("Client liked the reel", ["Akshit"]), null);
assert.equal(parseMomItem("Can we reuse the old banner?", ["Akshit"]), null);
assert.ok(parseMomItem("Akshit to share the sheet", ["Akshit"]));
// a transcript after a bulleted action list is never read as tasks; bare paragraphs still count when the section has no bullets
assert.deepEqual(actionItems([
  { type: "heading_2", text: "Action items" }, { type: "bulleted_list_item", text: "Share creatives" },
  { type: "paragraph", text: "Yeah understood, so I think we have a few limitations" }, { type: "paragraph", text: "This is again from the website, yeah." },
]), ["Share creatives"]);
assert.deepEqual(actionItems([{ type: "heading_2", text: "Action items" }, { type: "paragraph", text: "Send the plan" }, { type: "heading_2", text: "Transcript" }, { type: "paragraph", text: "blah" }]), ["Send the plan"]);
assert.deepEqual(actionItems([{ type: "heading_2", text: "Action items" }, { type: "bulleted_list_item", text: "Do X" }, { type: "paragraph", text: "Transcript" }, { type: "bulleted_list_item", text: "um okay" }]), ["Do X"]);
const isT = (id: string) => id === "UM" || id === "UR";
assert.deepEqual(clientAsks("• Share the product photos soon\n• Review the SEO deck (Done <@UM> to review)\n• Review the Reddit strategy (Done <@UR> to review)", isT).map((x) => x.ids), [["UM"], ["UR"]]);
assert.equal(clientAsks("<@UM> please update the offer banner today", isT).length, 1);
assert.deepEqual(clientAsks("please update the banner for the launch", isT), []); // no team mention: plain chat
assert.deepEqual(clientAsks("Thanks <@UM>, looks great!", isT).map((x) => x.sure), [false]);
assert.deepEqual(clientAsks("<@UM> well received, I will ask our distributor to arrange shipment. We send our Eye moisturizer and Rich cream to them right?", isT).map((x) => x.sure), [false]); // client talking about their own work: a task only if the AI says so
assert.deepEqual(clientAsks("<@UM> please update the offer banner today", isT).map((x) => x.sure), [true]);
assert.deepEqual(normalizeAsks({ items: [{ n: 2, task: true, t: "Fix banner text size", due: "2027-01-02" }, { n: 1, task: false, t: "" }] }, ["ok thanks", "the banner text is too large"]), [{ task: false, title: "ok thanks", due: undefined }, { task: true, title: "Fix banner text size", due: "2027-01-02" }]); // matched by number, not order
assert.equal(normalizeAsks({ items: [{ n: 1, task: true, t: "x" }] }, ["a", "b"]), null);
assert.equal(fromLine("Develop plan for marketing anniversary giveaway", "Client (owner not stated): Review the deck and provide feedback on typography"), false); // a real mix-up
for (const [r, t, want] of [["graphic", "Re-edit the teaser reel with a brighter treatment", "video"], ["graphic", "Chase the videographer for all videos", "video"], ["graphic", "Design the reel cover", "graphic"], ["graphic", "Rework the grid", "graphic"], ["ads", "Add 2 video variations", "ads"], ["ads", "Share the next round of ad creatives", "graphic"], [undefined, "Make a reel", undefined]] as const) assert.equal(fixRole(r, t), want, t);
assert.equal(roleFor("Send the content calendar today"), "social");
assert.equal(roleFor("Hold a follow-up call to walk through the content calendar"), "account");
const jan = [{ id: "sk", title: "Shubhankar December Tasks" }, { id: "s", title: "Subhi Tasks" }, { id: "at", title: "Atharavan Jan-Mar Tasks" }];
assert.equal(taskDbFor("Shubhi", jan), "s"); assert.equal(taskDbFor("Subhi", jan), "s"); assert.equal(taskDbFor("Atharvan", jan), "at"); assert.equal(taskDbFor("Shubhankar", jan), "sk");
assert.deepEqual(poolFor(DEFAULT_ROLES, "graphic", ["Akash", "Subhi"]), ["Akash", "Shubhi"]); // the Team column may use either spelling
assert.deepEqual(poolFor(DEFAULT_ROLES, "ads", ["Shreya"]), []);
assert.deepEqual(poolFor(DEFAULT_ROLES, "social", ["Shreya", "Akash"]), ["Shreya"]); // no social person on the brand: its manager
for (const t of ["The client expressed concerns that the feed appears static", "The focus will be on lifestyle-oriented visuals", "Posting will be planned accordingly once access is available", "Further refinements are required"]) assert.ok(isStatement(t), t);
for (const t of ["The first batch of six grid posts will be shared with the client", "Send the deck", "Themes to finalise"]) assert.ok(!isStatement(t), t);
for (const [t, d, want] of [["Maintain the improved creative quality.", "Ongoing", true], ["Ensure that the homepage remains clean.", "During website updates", true], ["Ensure the checkout is fixed", "Immediate", false], ["Keep 10 creatives ready", "2 Jan", false], ["Implement customer reviews", "Upcoming", false]] as const) assert.equal(isStanding(t, d), want, t);
for (const [a, b, want] of [["Hold follow-up call to walk through calendar and collect Instagram access", "Hold a follow-up call tomorrow (Thursday, December 31) to walk through the content calendar and collect Instagram access.", true], ["Replace old Diwali section with new gift section", "Replace old Diwali section with new gift section on home page", true], ["Send 5 reels to client", "Send 8 reels to client", false], ["Create December content calendar", "Create January content calendar", false], ["Share reference document for creatives", "Share next round ad creatives", false], ["Send content calendar today", "Send content calendar after client confirms visual elements", true], ["Send content calendar for January", "Send content calendar for February", false], ["Fix banner", "Fix banner text size on home page", false]] as const) assert.equal(sameTask(a, b), want, a);
console.log("teamSync ok");
