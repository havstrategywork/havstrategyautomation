// Fixture = the numbers in the daily-report screenshot. Run: node --experimental-strip-types lib/adsReport.test.ts
import assert from "node:assert/strict";
import { isRejected, rejectedMessage, slackMessage, summaryMessage, toBrand, toReport, type Insight, type RejectedAd } from "./adsReport.ts";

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
const live: Insight = { spend: "1229.57", reach: "44546", frequency: "1.0371", date_start: "2026-12-13", date_stop: "2026-12-13", outbound_clicks_ctr: [{ action_type: "outbound_click", value: "0.5412" }], purchase_roas: [{ action_type: "omni_purchase", value: "2.345" }],
  actions: [{ action_type: "add_to_cart", value: "3" }, { action_type: "initiate_checkout", value: "2" }, { action_type: "purchase", value: "1" }] };
const sm = JSON.stringify(summaryMessage([toBrand({ name: "Svam", currency: "INR" }, undefined, "2026-12-13"), toBrand({ name: "Auroki- New ad account", currency: "INR" }, live, "2026-12-13")]));
for (const want of ["daily report · Sales campaigns", "Sun 13 Dec 2026 · 1 of 2 accounts delivering", "Purchases", "Outbound CTR", "Purch. (Shopify)", "ROAS", "2.35x", "Auroki- New ad account", "₹1,229.57", "44,546", "1.04", "0.54%", "No Sales-campaign delivery: Svam"]) assert.ok(sm.includes(want), `summary missing: ${want}`);

// weekly: title + Monday-Sunday range (taken from a delivering brand even when it is not first)
const wk = JSON.stringify(summaryMessage([toBrand({ name: "Idle", currency: "INR" }, undefined, "2026-12-13"), toBrand({ name: "Live", currency: "INR" }, { ...live, date_start: "2026-12-07", date_stop: "2026-12-13" }, "2026-12-13")], "weekly"));
for (const want of ["weekly report · Sales campaigns", "Mon 7 Dec – Sun 13 Dec 2026"]) assert.ok(wk.includes(want), `weekly missing: ${want}`);
const mo = JSON.stringify(summaryMessage([toBrand({ name: "Live", currency: "INR" }, { ...live, date_start: "2026-11-01", date_stop: "2026-11-30" }, "2026-11-30")], "monthly"));
for (const want of ["monthly report · Sales campaigns", "Sun 1 Nov – Mon 30 Nov 2026"]) assert.ok(mo.includes(want), `monthly missing: ${want}`);
assert.ok(JSON.stringify(summaryMessage([toBrand({ name: "Idle", currency: "INR" }, undefined, "2026-12-13")])).includes("no Sales-campaign delivery"));

const rj = JSON.stringify(rejectedMessage("act_123", { id: "999", name: "Ad 3", campaign: { name: "RM" }, ad_review_feedback: { global: { "Prohibited Commercial Practices": "falsely uses a public figure" } } }));
for (const want of ["Ad rejected by Meta", "<@U0C5ZUPP7GU> <@U0C3HHDK8RH> <@U0C6JBK8PL5>", "Ad 3", "999", "Prohibited Commercial Practices: falsely uses a public figure", "act=123&selected_ad_ids=999"]) assert.ok(rj.includes(want), `rejected missing: ${want}`);

// the real Ad 3: WITH_ISSUES + issues_info, no ad_review_feedback; a processing error is not a rejection
const real: RejectedAd = { id: "120252845123430323", name: "Ad 3", effective_status: "WITH_ISSUES", issues_info: [{ error_summary: "Cannot enable ad with ad review rejected", error_message: "Cannot enable ad with ad review rejected: Your ad has been rejected in its latest review and is currently disabled." }] };
assert.ok(isRejected(real) && isRejected({ id: "1", effective_status: "DISAPPROVED" }));
assert.ok(!isRejected({ id: "2", effective_status: "WITH_ISSUES", issues_info: [{ error_summary: "Ad processing error", error_message: "We are having trouble with processing your request." }] }));
assert.ok(JSON.stringify(rejectedMessage("act_1", real)).includes("rejected in its latest review"));

console.log("adsReport ok");
