import assert from "node:assert/strict";
import type { Creator } from "./db.ts";
import { parseCreatorQuery, queryCreators, seededShuffle } from "./creatorQuery.ts";

const make = (over: Partial<Creator>): Creator => ({
  name: "Test Creator",
  niches: [],
  followers: 25000,
  collab: { count: 0, rating: 0, notes: "" },
  notes: "",
  source: "manual",
  createdAt: new Date("2026-11-20T00:00:00Z"),
  ...over,
});

// 1. Parser extracts operators, tiers, follower bounds, engagement, money, flags, and leftover keywords
const p1 = parseCreatorQuery('mumbai skincare 10k-50k >3% with email not contacted -declined -"paid promo"');
assert.deepEqual(p1.terms, ["mumbai", "skincare"]);
assert.deepEqual(p1.excludeTerms, ["paid promo"]);
assert.deepEqual(p1.excludeStatuses, ["Declined"]);
assert.equal(p1.minFollowers, 10000);
assert.equal(p1.maxFollowers, 50000);
assert.equal(p1.minEngagement, 3);
assert.equal(p1.requireEmail, true);
assert.equal(p1.contacted, false);

const p2 = parseCreatorQuery("micro ayurveda under 15k INR er>=4 @skin_guru");
assert.deepEqual(p2.tiers, ["Micro"]);
assert.deepEqual(p2.terms, ["ayurveda", "skin_guru"]);
assert.deepEqual(p2.maxRate, { amt: 15000, cur: "INR" });
assert.equal(p2.minEngagement, 4);

const p3 = parseCreatorQuery("nano >5k no email status:Replied");
assert.deepEqual(p3.tiers, ["Nano"]);
assert.equal(p3.minFollowers, 5000);
assert.equal(p3.requireEmail, false);
assert.deepEqual(p3.statuses, ["Replied"]);

// Hyphenated word should not be parsed as follower range
const p4 = parseCreatorQuery("skin-care mid-tier");
assert.deepEqual(p4.terms, ["skin-care"]);
assert.deepEqual(p4.tiers, ["Mid-tier"]);
assert.equal(p4.minFollowers, undefined);

// 2. End-to-end query matching across multiple creator fields
const pool: Creator[] = [
  make({ name: "Dr. Sanya", igHandle: "sanyaskin", email: "sanya@example.com", location: "Mumbai, India", niches: ["skincare", "ayurveda"], followers: 28000, engagementRate: 4.2, notes: "Dermatologist sharing clean routines" }),
  make({ name: "Riya", igHandle: "riyafit", email: "riya@example.com", location: "Delhi", niches: ["fitness"], followers: 40000, engagementRate: 5.1, notes: "Gym workouts" }),
  make({ name: "Ananya", igHandle: "ananyabeauty", location: "Mumbai", niches: ["skincare"], followers: 18000, engagementRate: 3.5, notes: "Ayurvedic skincare rituals", dmSentAt: new Date(), status: "DM Sent" }),
  make({ name: "Kabir", igHandle: "kabir_declined", email: "k@example.com", location: "Mumbai", niches: ["skincare"], followers: 32000, engagementRate: 4.8, status: "Declined", notes: "Paid promo specialist" }),
  make({ name: "Meera", igHandle: "meeraglow", email: "m@example.com", location: "Bengaluru", niches: ["skincare"], followers: 22000, engagementRate: 4.1, quotedRate: "25k INR", notes: "Clean beauty" }),
];

const r1 = queryCreators(pool, { q: "mumbai skincare 10k-50k >3% with email not contacted -declined" });
assert.equal(r1.matches.length, 1);
assert.equal(r1.matches[0].creator.igHandle, "sanyaskin");
assert.ok(r1.matches[0].matchedIn.includes("location"));
assert.ok(r1.matches[0].matchedIn.includes("niches"));

// Rate cap filters out creator quoting above ceiling
const r2 = queryCreators(pool, { q: "skincare under 20k INR" });
assert.ok(r2.matches.every((m) => m.creator.igHandle !== "meeraglow"));

// Handle weight outranks bio mention
const r3 = queryCreators([
  make({ name: "A", igHandle: "other", notes: "talks about sanyaskin" }),
  make({ name: "B", igHandle: "sanyaskin", notes: "skincare" }),
], { q: "sanyaskin" });
assert.equal(r3.matches[0].creator.igHandle, "sanyaskin");
assert.ok(r3.matches[0].relevance > r3.matches[1].relevance);

// 3. Deterministic seeded shuffle
const s1 = seededShuffle([1, 2, 3, 4, 5, 6, 7, 8], "seed-42");
const s2 = seededShuffle([1, 2, 3, 4, 5, 6, 7, 8], "seed-42");
const s3 = seededShuffle([1, 2, 3, 4, 5, 6, 7, 8], "seed-99");
assert.deepEqual(s1, s2);
assert.notDeepEqual(s1, s3);

const randRes = queryCreators(pool, { q: "skincare", sort: "random", seed: "abc" });
assert.equal(randRes.seed, "abc");
assert.equal(randRes.matches.length, 4);

console.log("creatorQuery ok");
