import assert from "node:assert/strict";
import { actionBlocks, actionMarkdown, parseActions, readActions } from "./actionWork.ts";
const got = parseActions('ok: {"Shreya":[{"task":"Get the order export from Om since 1 Oct.","days":1,"why":"Real orders are unknown"}],"Mayank":[{"task":"Exclude Audience Network","days":3,"why":"209 of 493 views, no carts"},{"task":"no days","days":"soon"},{"task":""}],"X":[{"task":"nope","days":1}]}', "2026-12-31");
assert.deepEqual(got.map((a) => [a.owner, a.title, a.due, a.why]), [["Shreya", "Get the order export from Om since 1 Oct", "2027-01-01", "Real orders are unknown"], ["Mayank", "Exclude Audience Network", "2027-01-04", "209 of 493 views, no carts"]]); // 3 Jan 2027 is a Sunday
assert.equal(parseActions(JSON.stringify({ Mayank: Array(9).fill({ task: "a task", days: 2 }) }), "2026-12-31").length, 5);
assert.deepEqual(parseActions("sorry, no", "2026-12-31"), []);
assert.deepEqual(readActions(actionBlocks(got)), got); // written section reads back identically
assert.match(actionMarkdown(got), /^## Action work\n\n### Shreya \(manager.*\n- Get the order.*\(due 2027-01-01\)\. Why: Real/);
const b = (type: string, text: string, checked?: boolean) => ({ type, text, checked });
assert.deepEqual(readActions([b("heading_2", "Action plan"), b("bulleted_list_item", "not ours"), b("heading_2", "Action work"), b("bulleted_list_item", "no owner"), b("heading_3", "Mayank"), b("to_do", "done one", true), b("to_do", "Fix it"), b("heading_3", "Komal"), b("bulleted_list_item", "not a listed owner"), b("heading_2", "Need from client"), b("heading_3", "Shreya"), b("bulleted_list_item", "outside")]).map((a) => a.title), ["Fix it"]);
console.log("actionWork ok");
