// Fixture = the numbers in the daily-report screenshot. Run: node --experimental-strip-types lib/adsReport.test.ts
import assert from "node:assert/strict";
import { slackMessage, summaryMessage, toBrand, toReport, type Insight } from "./adsReport.ts";
import { dayStart, parseStores, storeFor } from "./shopify.ts";

const ad = (ad_name: string, spend: string, impressions: string, link: string, clicks: string, lpv: number, atc: number, chk = atc): Insight => ({
  ad_name, spend, impressions, inline_link_clicks: link, clicks,
  actions: [{ action_type: "landing_page_view", value: String(lpv) }, { action_type: "add_to_cart", value: String(atc) }, { action_type: "initiate_checkout", value: String(chk) }],
});
const ads = [
  ad("HN Toh Ruko reel", "346.58", "19793", "254", "387", 0, 0), ad("Aqua Splash carousel", "365.68", "82137", "910", "931", 4, 0),
  ad("Sunshield", "336.88", "449", "5", "9", 4, 1), ad("Acid Deep Creative 9", "370.92", "336", "2", "3", 1, 0),
  ad("Green Tea static", "231.47", "212", "1", "1", 1, 0), ad("Acid Deep 1 static", "311.64", "305", "3", "5", 3, 1),
  ad("Acid Deep 2 video", "314.40", "238", "6", "6", 5, 1),
];
const total: Insight = { spend: "2277.55", impressions: "103470", reach: "93841", frequency: "1.1026", date_start: "2026-12-11",
  actions: [{ action_type: "add_to_cart", value: "5" }, { action_type: "initiate_checkout", value: "6" }] };

// detailed per-ad report (slackMessage)
const msg = slackMessage(toReport({ name: "Koal Cosmetics", currency: "INR" }, total, ads, "2026-12-11"));
const s = JSON.stringify(msg);
for (const want of [
  "Friday, 11 December 2026 · Account: Koal Cosmetics", "*Amount spent*\\n₹2,277.55", "*Reach*\\n93,841", "*Frequency*\\n1.10", "*CPM*\\n₹22.01", "*Purchases*\\nNone",
  "1.28%", "126.53", "1.93", "Clicks are not reaching the site",
  "1,181 link clicks gave 18 landing page views. Aqua Splash carousel had 910 clicks and 4 views.",
  "The other 5 ads spent ₹1,565.31 for 17 link clicks and 14 landing page views.",
  "Acid Deep 2 video: 2.52% link CTR, 5 views at ₹62.88 each and 1 add to cart.",
  "2 add to carts and 3 checkouts are not tied to the ad rows shown.",
]) assert.ok(s.includes(want), `missing: ${want}`);
assert.ok(JSON.stringify(slackMessage(toReport({ name: "X", currency: "INR" }, undefined, [], "2026-12-11"))).includes("No ad delivery"));

// one row per brand: spend, reach, frequency, ATC, checkouts, purchases, outbound CTR; idle accounts only get a footnote
const live: Insight = { spend: "1229.57", reach: "44546", frequency: "1.0371", date_start: "2026-12-13", date_stop: "2026-12-13", outbound_clicks_ctr: [{ action_type: "outbound_click", value: "0.5412" }],
  actions: [{ action_type: "add_to_cart", value: "3" }, { action_type: "initiate_checkout", value: "2" }, { action_type: "purchase", value: "1" }] };
const sm = JSON.stringify(summaryMessage([toBrand({ name: "Svam", currency: "INR" }, undefined, "2026-12-13"), toBrand({ name: "Auroki- New ad account", currency: "INR" }, live, "2026-12-13")]));
for (const want of ["daily report · Sales campaigns", "Sun 13 Dec 2026 · 1 of 2 accounts delivering", "Purchases", "Outbound CTR", "Auroki- New ad account", "₹1,229.57", "44,546", "1.04", "0.54%", "No Sales-campaign delivery: Svam"]) assert.ok(sm.includes(want), `summary missing: ${want}`);

// weekly: title + Monday-Sunday range (taken from a delivering brand even when it is not first)
const wk = JSON.stringify(summaryMessage([toBrand({ name: "Idle", currency: "INR" }, undefined, "2026-12-13"), toBrand({ name: "Live", currency: "INR" }, { ...live, date_start: "2026-12-07", date_stop: "2026-12-13" }, "2026-12-13")], "weekly"));
for (const want of ["weekly report · Sales campaigns", "Mon 7 Dec – Sun 13 Dec 2026"]) assert.ok(wk.includes(want), `weekly missing: ${want}`);
assert.ok(JSON.stringify(summaryMessage([toBrand({ name: "Idle", currency: "INR" }, undefined, "2026-12-13")])).includes("no Sales-campaign delivery"));

// Shopify: columns appear only when some brand has numbers; a brand without them shows a dash; every skip is explained in a note
const A = toBrand({ name: "Auroki- New ad account", currency: "INR" }, live, "2026-12-13"), B = toBrand({ name: "Koal Cosmetics Ad Account", currency: "INR" }, live, "2026-12-13");
A.shopify = { orders: 7, checkouts: 19 };
const sh = JSON.stringify(summaryMessage([A, B], "daily", ["Koal Cosmetics Ad Account: token request failed (HTTP 400)"]));
for (const want of ["Shopify chk", "Shopify orders", "  19", "–", "⚠️ Shopify: Koal Cosmetics Ad Account: token request failed (HTTP 400)"]) assert.ok(sh.includes(want), `shopify missing: ${want}`);
const none = JSON.stringify(summaryMessage([toBrand({ name: "Auroki", currency: "INR" }, live, "2026-12-13")], "daily", ["not connected (set SHOPIFY_CLIENT_ID)"]));
assert.ok(!none.includes("Shopify chk") && none.includes("⚠️ Shopify: not connected"), "no columns when Shopify is not connected, but the reason is shown");

assert.deepEqual(parseStores("Veda Luxe=nixym0-c1, michri = 7542a5 ,bad,x=,auroki=auroki.myshopify.com"), [["veda luxe", "nixym0-c1.myshopify.com"], ["michri", "7542a5.myshopify.com"], ["auroki", "auroki.myshopify.com"]]);
const st = parseStores("koal=chznma-hd,veda luxe=nixym0-c1");
assert.equal(storeFor(st, "IN- 01 Veda Luxe "), "nixym0-c1.myshopify.com");
assert.equal(storeFor(st, "Michri India"), undefined);
assert.equal(dayStart("2026-12-13", "Asia/Kolkata"), "2026-12-13T00:00:00+05:30");
assert.equal(dayStart("2026-12-13", "America/New_York"), "2026-12-13T00:00:00-05:00");
assert.equal(dayStart("2026-12-13", "UTC"), "2026-12-13T00:00:00+00:00");

console.log("adsReport ok");
