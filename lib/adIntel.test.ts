// Run: node --experimental-strip-types lib/adIntel.test.ts
import assert from "node:assert/strict";
import { adHash, longevityDays, scoreAds, toFormat, type Ad } from "./adIntel.ts";

const D = (s: string) => new Date(s);
const mk = (extId: string, copy: string, start: string, last: string, e?: Ad["engagement"]): Ad =>
  ({ competitorId: "c1" as never, source: "t", extId, copy, format: "video", hash: adHash(copy), startedAt: D(start), firstSeen: D(last), lastSeen: D(last), active: true, engagement: e });

assert.equal(adHash("Buy NOW!!"), adHash("buy now"));           // punctuation/case don't make a new creative
assert.equal(toFormat("VIDEO"), "video"); assert.equal(toFormat("reel"), "other");
assert.equal(longevityDays(mk("a", "x", "2026-01-01", "2026-01-31")), 30);

const r = scoreAds([
  mk("old", "hook A", "2026-01-01", "2026-03-15", { likes: 900, comments: 50 }),
  mk("v2", "hook A", "2026-02-01", "2026-03-15", { likes: 100 }),   // same creative re-run: repetition
  mk("new", "hook B", "2026-03-14", "2026-03-15", { likes: 5 }),
]);
assert.equal(r[0].ad.extId, "old"); assert.equal(r[2].ad.extId, "new"); // long-running + repeated + engaging ranks first
assert.equal(r[0].variants, 2); assert.ok(r[0].basis.includes("engagement"));
assert.deepEqual(scoreAds([mk("solo", "z", "2026-01-01", "2026-02-01")])[0].basis, ["longevity", "repetition"]); // no engagement data: not guessed
console.log("adIntel ok");
