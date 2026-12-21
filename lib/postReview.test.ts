import assert from "node:assert";
import { captionMatch, cleanMetrics, digestText, dueWindows, judge, preReviewText, remarksText, SAME_POST, snapshotText } from "./postReview.ts";

// metrics: unknown keys and bad numbers dropped
assert.deepEqual(cleanMetrics({ reach: 1200.4, saves: -1, likes: "5", foo: 1, shares: NaN }), { reach: 1200 });

// windows: due only after they elapse, never twice
const pub = new Date("2026-12-01T10:00:00Z");
assert.deepEqual(dueWindows(pub, [], new Date("2026-12-01T20:00:00Z")), []);
assert.deepEqual(dueWindows(pub, [], new Date("2026-12-02T11:00:00Z")), ["24h"]);
assert.deepEqual(dueWindows(pub, [{ window: "24h" }], new Date("2026-12-04T11:00:00Z")), ["72h"]);
assert.deepEqual(dueWindows(pub, [], new Date("2026-12-09T11:00:00Z")), ["24h", "72h", "7d"]);

// verdict: needs 3 earlier posts; 1.2x above, 0.8x below
const prior = [{ reach: 1000 }, { reach: 1000 }, { reach: 1000 }];
assert.equal(judge({ reach: 5000 }, prior.slice(0, 2)).verdict, "no baseline");
assert.equal(judge({ reach: 1300 }, prior).verdict, "above");
assert.equal(judge({ reach: 1000 }, prior).verdict, "on par");
assert.equal(judge({ reach: 700 }, prior).verdict, "below");
assert.equal(judge({ likes: 9 }, prior).verdict, "no baseline"); // no reach on this post: not judged

// text
const j = judge({ reach: 1600, saves: 40 }, prior);
assert.match(snapshotText("72h", { reach: 1600, saves: 40 }, j), /1\.6x reach/);
assert.match(preReviewText({ brand: "Aurion", platform: "instagram", caption: "Hello", issues: ["No CTA"], taskName: "Diwali reel", person: "Hemant" }), /1 to fix[\s\S]*No CTA/);
assert.match(preReviewText({ brand: "Aurion", platform: "instagram", caption: "Hello", issues: [] }), /Good to go/);
const row = (reach: number, ratio: number) => ({ brand: "Aurion", platform: "instagram", caption: `post ${reach}`, snapshots: [{ window: "72h" as const, at: pub, metrics: { reach }, ratio, verdict: "on par" as const, baselineN: 5 }] });
const d = digestText([row(900, 0.9), row(2000, 2), row(500, 0.5)]);
assert.match(d, /Best: .*post 2000[\s\S]*Weakest: .*post 500/);
assert.match(digestText([]), /No posts/);
// Mongo returns an unset ratio as null: such a snapshot is skipped, not a crash
const nul = { ...row(1, 1), snapshots: [{ ...row(1, 1).snapshots[0], ratio: null as unknown as undefined }] };
assert.match(digestText([nul]), /No posts/);
// caption match: a fixed caption is still the same post, a different post is not
const orig = "Fresh drop is here! Our new serum glows skin in 7 days. Tap save for later #skincare @aurion", fixed = "Fresh drop is here! Our new serum glows your skin in 7 days. Tap save for later and shop via the link in bio";
assert.ok(captionMatch(orig, fixed) >= SAME_POST);
assert.ok(captionMatch(orig, "Behind the scenes of our packaging shoot with the whole team") < SAME_POST);
assert.equal(captionMatch("", orig), 0);
assert.match(remarksText(["No CTA", "Typo in line 2"]), /^Changes required:\n- No CTA\n- Typo/);
assert.match(remarksText([]), /^Approved/);
console.log("postReview.test ok");
