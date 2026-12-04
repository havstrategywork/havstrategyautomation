import assert from "node:assert/strict";
import { analyzeQuery, chipsForQuery, removeChipFromState, type ChatContext } from "./chatEngine.ts";

const vocab = {
  niches: ["fitness", "nutrition", "skincare", "luxury fashion"],
  locations: ["dubai", "mumbai", "delhi", "india", "uae"],
  clientNames: ["ORFA", "Nuume"],
};

// 1. Natural language creator query strips filler words and extracts structured filters
const q1 = analyzeQuery("find fitness creators in dubai >3% er with email under 15k inr, not declined", {}, vocab);
assert.equal(q1.intent, "creators");
assert.equal(q1.confidence, "high");
assert.deepEqual(q1.parsed.terms, ["fitness", "dubai"]);
assert.equal(q1.parsed.minEngagement, 3);
assert.equal(q1.parsed.requireEmail, true);
assert.deepEqual(q1.parsed.maxRate, { amt: 15000, cur: "INR" });
assert.deepEqual(q1.parsed.excludeStatuses, ["Declined"]);
assert.ok(q1.chips.some((c) => c.id === "requireEmail"));

// 2. Typo correction against live vocabulary
const qTypo = analyzeQuery("show fitnes creators in mumbai", {}, vocab);
assert.equal(qTypo.intent, "creators");
assert.deepEqual(qTypo.parsed.terms, ["fitness", "mumbai"]);
assert.deepEqual(qTypo.corrections, [{ from: "fitnes", to: "fitness" }]);

// 3. Natural status & sort extraction
const qStat = analyzeQuery("top highest engagement creators who agreed in india", {}, vocab);
assert.equal(qStat.intent, "creators");
assert.equal(qStat.sort, "engagement");
assert.deepEqual(qStat.parsed.statuses, ["Agreed"]);
assert.deepEqual(qStat.parsed.terms, ["india"]);

// 4. Multi-turn refinement merges with prior creator context
const ctx: ChatContext = { lastIntent: "creators", creatorQuery: q1.parsed, sort: q1.sort };
const qFollow = analyzeQuery("sort by followers and not contacted", ctx, vocab);
assert.equal(qFollow.intent, "creators");
assert.equal(qFollow.isRefinement, true);
assert.deepEqual(qFollow.parsed.terms, ["fitness", "dubai"]);
assert.equal(qFollow.parsed.requireEmail, true);
assert.equal(qFollow.parsed.contacted, false);
assert.equal(qFollow.sort, "followers");

// 5. Removal via text command ("remove dubai", "clear email")
const qDrop = analyzeQuery("remove dubai", { lastIntent: "creators", creatorQuery: qFollow.parsed, sort: qFollow.sort }, vocab);
assert.equal(qDrop.intent, "creators");
assert.equal(qDrop.isRefinement, true);
assert.deepEqual(qDrop.parsed.terms, ["fitness"]);

// 6. Chip removal helper
const afterChip = removeChipFromState(q1.parsed, "engagement", { key: "requireEmail" });
assert.equal(afterChip.parsed.requireEmail, undefined);
assert.ok(!chipsForQuery(afterChip.parsed, afterChip.sort).some((c) => c.key === "requireEmail"));

// 7. Non-creator intents
assert.equal(analyzeQuery("who needs human attention?", {}, vocab).intent, "needs_attention");
assert.equal(analyzeQuery("dms sent today & reply rate", {}, vocab).intent, "metrics");
assert.equal(analyzeQuery("pending briefs awaiting approval", {}, vocab).briefStatus, "awaiting_approval");
assert.equal(analyzeQuery("unassigned onboarding forms", {}, vocab).onboardingFilter, "unassigned");
assert.equal(analyzeQuery("what is the budget for ORFA?", {}, vocab).intent, "clients");
assert.equal(analyzeQuery("find creators for ORFA", {}, vocab).intent, "creators");
assert.equal(analyzeQuery("find creators for ORFA", {}, vocab).clientNameHint, "orfa");

const lookup = analyzeQuery("@asha.fit", {}, vocab);
assert.equal(lookup.intent, "creator_lookup");
assert.equal(lookup.handleQuery, "asha.fit");

assert.equal(analyzeQuery("reset", ctx, vocab).intent, "reset");
assert.equal(analyzeQuery("help", {}, vocab).intent, "help");

// 8. Real-world misspelled conversational query with "brand" + "influcers" + "skin care" + "colloab"
const qReal = analyzeQuery(
  "i want influcers for a skin care brand , its a barter colloab so follower count should be below 15k",
  {},
  vocab,
);
assert.equal(qReal.intent, "creators");
assert.equal(qReal.parsed.maxFollowers, 15000);
assert.deepEqual(qReal.parsed.terms, ["skincare", "barter"]);

console.log("chatEngine ok");
