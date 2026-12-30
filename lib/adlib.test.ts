// Run: node --experimental-strip-types lib/adlib.test.ts
import assert from "node:assert/strict";
import { breakdownDigest, isOwnAccount, ownLine, fromShortsIntel, reachOf, fromAdLib, isPageOf, parseJsonObject, toPlan } from "./adlib.ts";

assert.ok(isPageOf("Acme Home Decor", "Acme")); assert.ok(!isPageOf("Beta Plumbing", "Acme")); assert.ok(!isPageOf(undefined, "Acme"));
const ads = fromAdLib([
  { id: "1", page_name: "Acme", ad_creative_bodies: ["Buy now"], ad_delivery_start_time: "2026-01-01" },
  { id: "2", page_name: "Acme", ad_delivery_stop_time: "2026-02-01" },
  { id: "3", page_name: "Other Co" },
], "Acme");
assert.equal(ads.length, 2); assert.equal(ads[0].active, true); assert.equal(ads[1].active, false); assert.equal(ads[1].copy, "");
assert.deepEqual(parseJsonObject('Sure!\n```json\n{"a":1}\n```'), { a: 1 }); assert.equal(parseJsonObject("no json"), null); assert.equal(parseJsonObject("{bad"), null);
const p = toPlan({ competitors: [{ name: "A", fromKT: true }, { name: "a" }, { name: "B", searchTerm: "B brand" }, { name: "" }], countries: ["in", "India", "AE"] })!;
assert.deepEqual(p.competitors.map((c) => c.name), ["A", "B"]); assert.deepEqual(p.countries, ["IN", "AE"]); assert.equal(p.competitors[1].searchTerm, "B brand");
assert.equal(toPlan({ competitors: [] }), null); assert.equal(toPlan({ competitors: [{ name: "A" }] })!.countries[0], "IN");
const r = reachOf({ id: "9", target_ages: ["18", "65+"], target_gender: "Women", target_locations: [{ name: "France" }, { name: "Spain", excluded: true }], eu_total_reach: 1200 })!;
assert.deepEqual([r.ages, r.gender, r.locations, r.euReach], ["18-65+", "Women", ["France"], 1200]);
assert.equal(reachOf({ id: "9" }), undefined); // no targeting published: nothing stored, nothing guessed
const si = fromShortsIntel([
  { id: "m1", media_type: "video", advertiser: { name: "Acme Skin" }, creative: { versions: [{ headline: "H", body: "B", cta: "Shop", link_url: "https://a.co" }] }, delivery: { first_shown: "2026-01-02", is_active: true, countries: ["IN", "AE"] } },
  { id: "m2", advertiser: { name: "Unrelated" } },
], "Acme");
assert.equal(si.length, 1); assert.deepEqual([si[0].copy, si[0].format, si[0].active, si[0].reach?.locations], ["B", "video", true, ["IN", "AE"]]);
assert.equal(breakdownDigest(null), "");
const bd = breakdownDigest({ messaging: { personas: ["urban women 25-40"] }, ads: ["ignored"], hook_bank: "x".repeat(5000) }, 100);
assert.match(bd, /### messaging\n\{"personas"/); assert.ok(!bd.includes("ignored")); assert.ok(bd.length < 400);
assert.equal(ownLine({ ad_name: "Reel A", spend: "500", impressions: "1000", inline_link_clicks: "20", actions: [{ action_type: "purchase", value: "2" }], purchase_roas: [{ value: "3.5" }] }),
  "Reel A, spend 500, impressions 1000, link CTR 2.00%, CPC 25.00, add to cart 0, purchases 2, ROAS 3.50");
assert.equal(ownLine({}), "total, spend 0, impressions 0, add to cart 0, purchases 0");
const kt = "- Legal entity: Koal Cosmetics India Private Limited";
assert.ok(isOwnAccount("Koal Cosmetics Ad Account", "Seore", kt)); assert.ok(isOwnAccount("Michri India", "Michri", "")); assert.ok(!isOwnAccount("Michri India", "Seore", kt));
assert.equal(ownLine({ region: "Delhi", spend: "10" }), "Delhi, spend 10, impressions 0");
console.log("adlib ok");
