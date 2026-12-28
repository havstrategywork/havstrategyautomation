// Run: node --experimental-strip-types lib/notionText.test.ts
import assert from "node:assert/strict";
import { blockText, idFromHref } from "./notionText.ts";

const rt = (s: string) => [{ plain_text: s }];
assert.equal(idFromHref("/p/426680b73752810db76ecc488556a2a3"), "426680b73752810db76ecc488556a2a3");
assert.equal(idFromHref("https://app.notion.com/p/Client-Slack-Messages-432680b737528139b501c01ebec0ad5d"), "432680b737528139b501c01ebec0ad5d");
assert.equal(idFromHref("https://notion.so/x/426680b7-3752-810d-b76e-cc488556a2a3?pvs=4"), "426680b73752810db76ecc488556a2a3");
assert.equal(idFromHref(null), null);
assert.equal(blockText({ id: "1", type: "heading_2", heading_2: { rich_text: rt("Goals") } }), "\n## Goals");
assert.equal(blockText({ id: "1", type: "to_do", to_do: { rich_text: rt("Ship"), checked: true } }), "- [x] Ship");
assert.equal(blockText({ id: "1", type: "table_row", table_row: { cells: [rt("Budget"), rt("50k")] } }), "Budget | 50k");
assert.equal(blockText({ id: "1", type: "paragraph", paragraph: { rich_text: [] } }), "");
console.log("notionText ok");
