import assert from "node:assert/strict";
import { dueStage } from "./dmReminders.ts";
const noon = Date.UTC(2026, 11, 18, 6, 30) / 1000; // 12:00 IST
const m = (agoMin: number, extra = {}) => ({ user: "C", ts: String(noon - agoMin * 60), ...extra });
assert.equal(dueStage(m(10), "S", 0, noon), 0);            // too fresh
assert.equal(dueStage(m(31), "S", 0, noon), 1);            // 30 min -> reminder 1
assert.equal(dueStage(m(31), "S", 1, noon), 0);            // already sent
assert.equal(dueStage(m(125), "S", 1, noon), 2);           // 2 h -> reminder 2
assert.equal(dueStage(m(600), "S", 2, noon), 0);           // then stops
assert.equal(dueStage(m(60, { user: "S" }), "S", 0, noon), 0);                       // she spoke last
assert.equal(dueStage(m(60, { reactions: [{ users: ["S"] }] }), "S", 0, noon), 0);   // she reacted
assert.equal(dueStage(m(60), "S", 0, noon, false), 0);     // not a client
assert.equal(dueStage(m(60, { subtype: "channel_join" }), "S", 0, noon), 0);
assert.equal(dueStage(m(60), "S", 0, Date.UTC(2026, 11, 18, 19, 0) / 1000 + 0), 0);   // 00:30 IST night -> wait for morning
assert.equal(dueStage(m(5000), "S", 0, noon), 0);          // older than 3 days
console.log("dmReminders ok");
