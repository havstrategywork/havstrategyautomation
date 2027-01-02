// One test per case in the plan. Run: node --experimental-strip-types lib/adVerdict.test.ts
import assert from "node:assert/strict";
import { accountChecks, budgetAdvice, dailyMessages, explain, gammaP, judgeAccount, judgeAd, markPosted, moneyFmt, moveTo, poissonCdf, remember, rulesFor, scoreCalls, selfCheck, toDay, toPost, urgent, weeklyMessages, type AdInfo, type AdState, type Call, type Day, type Judged, type V } from "./adVerdict.ts";

const T = 20000, near = (a: number, b: number, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);
// A healthy ad-day: 1000 rupees, 10000 views, 200 clicks, 160 page views, 8 carts, 4 checkouts, 1 purchase worth 1500.
const day = (id: string, d: number, o: Partial<Day> = {}): Day => ({ id, d, s: 1000, im: 10000, c: 200, l: 160, a: 8, i: 4, p: 1, v: 1500, ...o });
const run = (id: string, o: Partial<Day> = {}, n = 28, end = T) => Array.from({ length: n }, (_, k) => day(id, end - k, o));
const ad = (id: string, o: Partial<AdInfo> = {}): AdInfo => ({ id, name: id, campaign: "Sales", ageDays: 40, ...o });
const peers = [...run("p1"), ...run("p2"), ...run("p3")];
const judge = (o: Partial<Day>, info: Partial<AdInfo> = {}, n = 28, opt = {}) => judgeAd(ad("x", info), [...peers, ...run("x", o, n)], T, opt);

// statistics, against textbook values
near(gammaP(1, 1), 1 - Math.exp(-1)); near(gammaP(5, 5), 0.5595067149, 1e-6); near(gammaP(8, 20), 0.9992214, 1e-5); near(poissonCdf(0, 3), Math.exp(-3)); near(poissonCdf(2, 3), 0.4231900811); assert.equal(poissonCdf(-1, 3), 0);
// reading Meta's rows
assert.deepEqual(toDay({ ad_id: "1", date_start: "2026-12-11", spend: "9.5", impressions: "100", inline_link_clicks: "3", actions: [{ action_type: "add_to_cart", value: "2" }], action_values: [{ action_type: "purchase", value: "50" }] }), { d: 20798, id: "1", s: 9.5, im: 100, c: 3, l: 0, a: 2, i: 0, p: 0, v: 50 });
assert.ok(rulesFor("Michri India").mute!.test("TBC | ABO | Sales")); assert.ok(!rulesFor("Michri India").mute!.test("Dec sales")); assert.equal(rulesFor("IN- 01 Veda Luxe").roas, false); assert.deepEqual(rulesFor("Other"), {});

// 1. data checks
const keys = (rows: Day[], o = {}) => { const r = accountChecks(rows, T, o); return [r.notices.map((n) => n.key), r.roasOk] as const; };
const long = [...run("p1", {}, 56), ...run("p2", {}, 56)];
assert.deepEqual(keys(long), [[], true], "healthy account is quiet");
assert.ok(keys(long.map((r) => (r.d > T - 3 ? { ...r, l: 0 } : r)))[0].includes("noviews"));
assert.ok(keys(long.map((r) => (r.d > T - 8 ? { ...r, p: 0, v: 0 } : r)))[0].includes("nopurchases"));
assert.ok(!keys(long.map((r) => (r.d > T - 5 ? { ...r, p: 0, v: 0 } : r)))[0].includes("nopurchases"), "5 quiet days is not a week");
assert.deepEqual(keys(long, { shopify: 20 }), [["double"], false]); assert.deepEqual(keys(long, { shopify: 56 }), [[], true]);
assert.deepEqual(keys(long.map((r) => ({ ...r, v: 0 }))), [["novalue"], false]); assert.deepEqual(keys(long.map((r) => ({ ...r, v: 0 })), { roas: false }), [[], false], "known gifted brand: no nagging");

// 2. website, not ads
assert.deepEqual(keys(long.map((r) => ({ ...r, a: r.d % 2 })))[0], ["carts"], "0.3% of views add to cart everywhere");
assert.ok(keys(long.map((r) => (r.d > T - 14 ? { ...r, a: 3, i: 2 } : r)))[0].includes("carts"), "carts dropped against the account's own past");
assert.ok(!keys([...run("old", {}, 42, T - 14), ...run("new1", { a: 3, i: 2 }, 14), ...run("new2", { a: 3, i: 2 }, 14)])[0].includes("carts"), "new ads are not compared with a finished campaign");
assert.ok(!keys([...long, ...run("bad", { a: 0, i: 0, p: 0, v: 0 })])[0].includes("carts"), "one bad ad does not blame the website");
assert.equal(judgeAccount([ad("p1")], long.map((r) => ({ ...r, a: r.d % 2 })), T).ads.some((j) => j.v === "weak"), false);

assert.ok(!keys(long.map((r) => (r.d <= T - 14 ? { ...r, i: 1, p: 2 } : { ...r, i: 8, p: 2 })))[0].includes("purchases"), "200% is a tracking gap, not a baseline");

// 3. can it be judged?
assert.equal(judgeAd(ad("x"), peers, T).v, "idle"); assert.equal(judgeAd(ad("x", { ageDays: 1 }), peers, T).v, "early");
assert.equal(judgeAd(ad("x"), run("x", { a: 0 }), T).v, "early", "the only ad has no yardstick");
assert.equal(judgeAd(ad("x"), [...run("x", { a: 0, c: 50 }, 7), ...run("x", { a: 0 }, 21, T - 7)], T).v, "worn", "the only ad can still wear out");

// 4. verdicts
assert.equal(judge({ a: 10, p: 2, v: 6000 }).v, "scale");
assert.equal(judge({ a: 10, p: 2, v: 6000 }, {}, 28, { roasOk: false }).v, "average", "no ROAS, no scale");
assert.notEqual(judge({ a: 10, p: 2, v: 6000 }, { learning: "LEARNING" }).v, "scale");
assert.notEqual(judge({ a: 10, p: 2, v: 6000 }, {}, 28, { breakeven: 12 }).v, "scale", "a high break-even blocks it");
assert.equal(judge({ a: 0, i: 0, p: 0, v: 0 }).v, "stop");
const edge = (learning?: string, cut?: number) => judgeAd(ad("x", { learning }), [...peers, ...run("x", { s: 520, im: 5200, c: 104, l: 83, a: 0, i: 0, p: 0, v: 0 }, 1)], T, { cut }); // about 4 carts expected, none came: ~91% sure
assert.ok(edge().sure > 0.9 && edge().sure < 0.95, String(edge().sure)); assert.equal(edge().v, "loser"); assert.equal(edge("LEARNING").v, "early", "learning needs 95%"); assert.equal(edge(undefined, 0.95).v, "early", "a stricter cut");
assert.notEqual(judge({ a: 2, p: 1, v: 100 }).v, "stop", "3+ purchases are never stopped on carts alone");
assert.equal(judge({ p: 0, v: 0 }).v, "nosales"); assert.equal(judge({ p: 0, v: 0 }, {}, 28, { siteSteps: new Set(["purchases"]) }).v, "average");
assert.equal(judgeAd(ad("x"), [...peers, ...run("x", { c: 120, l: 96, v: 100 }, 7), ...run("x", { v: 100 }, 21, T - 7)], T).v, "worn");
assert.equal(judge({ a: 14, v: 100 }).v, "working"); assert.match(explain(judge({ a: 14, v: 100 }), moneyFmt("INR"))[0], /still losing money/);
const weak = judge({ a: 7, c: 60, l: 48, v: 100 }); assert.equal(weak.v, "weak"); assert.equal(weak.step, "clicks");
assert.equal(judge({ a: 7, l: 60, v: 100 }).step, "views"); assert.equal(judge({ a: 7, im: 30000, c: 600, l: 480, v: 100 }).step, "carts");
assert.equal(judge({ a: 7, c: 60, l: 48, v: 100 }, {}, 28, { siteSteps: new Set(["clicks"]) }).v, "average");
assert.equal(judge({ v: 100 }).v, "average");
const early = judge({ s: 100, a: 1, p: 0, v: 0 }, {}, 2); assert.equal(early.v, "early"); near(early.needs!, 425, 1);

// 5. memory
const feed = (vs: V[], start?: AdState) => vs.reduce<AdState | undefined>((s, v, i) => remember(s, v, (start?.day ?? 99) + 1 + i), start)!;
assert.equal(feed(["stop"]).v, "early", "one day is not enough"); const red = feed(["stop", "stop"]); assert.equal(red.v, "stop"); assert.deepEqual(red.calls, [{ d: 101, v: "red" }]);
assert.equal(feed(["stop", "average", "stop"]).v, "early", "flicker is ignored"); assert.deepEqual(remember(red, "average", 101), red, "a second run on the same day changes nothing");
assert.equal(remember(remember(undefined, "stop", 100), "stop", 110).v, "early", "a long gap breaks the streak");
assert.equal(toPost(red, 101, true), "new"); const posted = markPosted(red, "new", 101); assert.equal(toPost(posted, 101, true), null);
const later = feed(["stop", "stop", "stop"], posted); assert.equal(toPost(later, 104, true), "reminder"); assert.equal(toPost(later, 104, false), null, "paused: no reminder"); assert.equal(toPost(markPosted(later, "reminder", 104), 105, true), null, "only once");
assert.equal(toPost(feed(["loser", "loser"], posted), 103, true), null, "stop -> likely loser is not news"); assert.equal(feed(["loser", "loser"], posted).calls.length, 1, "still the same red call");
const back = feed(["average", "average"], posted); assert.equal(toPost(back, 103, true), null); assert.equal(toPost(feed(["stop", "stop"], back), 105, true), "new", "a relapse posts again");

// checking itself
const after = [...peers, ...run("x", { a: 2 })]; const scored = scoreCalls([{ d: T - 14, v: "red" }, { d: T - 14, v: "green" }, { d: T - 5, v: "red" }], after, "x", T);
assert.deepEqual(scored.map((c) => c.ok), [true, false, undefined]); assert.equal(scoreCalls([{ d: T - 14, v: "red" }], peers, "x", T)[0].ok, null, "paused after the call: not scored");
const hist = (right: number, n: number): Call[] => Array.from({ length: n }, (_, d) => ({ d, v: "red", ok: d < right }));
assert.equal(selfCheck(hist(13, 20)).cut, 0.95); assert.equal(selfCheck(hist(14, 20)).cut, 0.9); assert.equal(selfCheck(hist(0, 19)).cut, 0.9, "needs 20 calls first");

// hourly
const live = (o = {}) => urgent({ spend: 1000, hour: 14, avg7: 1000, budget: 1000, active: 3, status: 1, ads: [], ...o }, moneyFmt("INR")).map((n) => n.key);
assert.deepEqual(live(), []); assert.deepEqual(live({ spend: 0 }), ["stopped"]); assert.deepEqual(live({ spend: 0, hour: 6 }), []); assert.deepEqual(live({ spend: 0, avg7: 0 }), [], "an idle account is not an emergency");
assert.deepEqual(live({ spend: 0, status: 2 }), ["account"]); assert.deepEqual(live({ spend: 1700 }), [], "Meta may overspend 75%"); assert.deepEqual(live({ spend: 1900 }), ["overspend"]); assert.deepEqual(live({ spend: 2600, budget: undefined }), ["overspend"]);
const dead = (n: number, clicks = 60) => Array.from({ length: n }, (_, i) => ({ id: `${i}`, name: "a", clicks, views: 0, spend: 5 }));
assert.deepEqual(live({ ads: dead(1) }), ["link:0"]); assert.deepEqual(live({ ads: dead(3) }), ["links"]); assert.deepEqual(live({ ads: dead(1, 40) }), []);

// advice, and the Slack layout
assert.equal(budgetAdvice(run("x"), T, 2, true).length, 1); assert.equal(budgetAdvice(run("x"), T, 2, false).length, 0); assert.match(budgetAdvice(run("x", { a: 1 }), T, 9, true)[0], /only test about 5/);
const stop = { ...judge({ a: 0, p: 0, v: 0 }), name: "<!channel> ad" } as Judged, work = { ...judge({ a: 14, v: 100 }), name: "Good" } as Judged;
assert.match(moveTo([stop, work]), /"Good"/); assert.match(moveTo([stop]), /new creatives/);
const brand = { name: "Brand", currency: "INR", items: [{ j: stop, kind: "new" as const }], notices: [], all: [stop, work], advice: ["Tip"] };
const text = JSON.stringify(dailyMessages([brand])); assert.match(text, /🔴 Stop/); assert.ok(!text.includes("<!channel>"), "ad names cannot ping the channel"); assert.deepEqual(dailyMessages([{ ...brand, items: [] }]), []);
const many = weeklyMessages([{ ...brand, all: Array.from({ length: 1200 }, () => stop) }], selfCheck([])); assert.ok(many.length > 1 && many.every((m) => m.blocks.length <= 50 && m.blocks.every((b) => (b.text?.text.length ?? 0) <= 3000)));
console.log("adVerdict: all tests passed");
