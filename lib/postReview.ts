// Post review agent: pure maths + Slack text. The scheduled Claude task reads Meta Business Suite and reports here (app/api/post-reviews/*);
// the server does the baseline, the verdict and the Slack posting. Internal only: nothing here is client-facing.
// ponytail: baseline = plain mean of the last 10 posts of the same brand+platform at the same window; a median/trimmed mean if one viral post skews it.

export const WINDOWS = [{ key: "24h", hours: 24 }, { key: "72h", hours: 72 }, { key: "7d", hours: 168 }] as const;
export type WindowKey = (typeof WINDOWS)[number]["key"];
export const METRICS = ["reach", "impressions", "likes", "comments", "saves", "shares", "profileVisits"] as const;
export type Metrics = Partial<Record<(typeof METRICS)[number], number>>;
export type Snapshot = { window: WindowKey; at: Date; metrics: Metrics; ratio?: number; verdict: Verdict; baselineN: number };
export type Verdict = "above" | "on par" | "below" | "no baseline";

export const BASELINE_POSTS = 10, MIN_BASELINE = 3, ABOVE = 1.2, BELOW = 0.8, MATCH_MINUTES = 10; // MATCH_MINUTES: two published times this close are the same post

/** Keeps only known metric names with finite non-negative numbers. */
export function cleanMetrics(v: unknown): Metrics {
  const out: Metrics = {};
  if (v && typeof v === "object") for (const k of METRICS) { const n = (v as Record<string, unknown>)[k]; if (typeof n === "number" && Number.isFinite(n) && n >= 0) out[k] = Math.round(n); }
  return out;
}

/** Windows that have elapsed since publishing and have no snapshot yet. */
export function dueWindows(publishedAt: Date, done: { window: WindowKey }[], now = new Date()): WindowKey[] {
  const have = new Set(done.map((s) => s.window));
  return WINDOWS.filter((w) => !have.has(w.key) && now.getTime() >= publishedAt.getTime() + w.hours * 3600e3).map((w) => w.key);
}

/** Verdict on reach vs. the mean reach of earlier posts. Reach is the one number every post has; the other metrics are shown, not judged. */
export function judge(metrics: Metrics, prior: Metrics[]): { verdict: Verdict; ratio?: number; baselineN: number; base?: Metrics } {
  const rows = prior.filter((m) => typeof m.reach === "number").slice(0, BASELINE_POSTS);
  if (rows.length < MIN_BASELINE || typeof metrics.reach !== "number") return { verdict: "no baseline", baselineN: rows.length };
  const base: Metrics = {};
  for (const k of METRICS) { const xs = rows.map((m) => m[k]).filter((n): n is number => typeof n === "number"); if (xs.length) base[k] = xs.reduce((a, b) => a + b, 0) / xs.length; }
  const ratio = base.reach ? metrics.reach / base.reach : undefined;
  if (ratio === undefined) return { verdict: "no baseline", baselineN: rows.length };
  return { verdict: ratio >= ABOVE ? "above" : ratio <= BELOW ? "below" : "on par", ratio, baselineN: rows.length, base };
}

const n = (v?: number) => (v === undefined ? "?" : v >= 10000 ? `${(v / 1000).toFixed(1)}k` : v >= 1000 ? `${(v / 1000).toFixed(2).replace(/0$/, "")}k` : String(v));
const LABEL: Record<string, string> = { reach: "reach", impressions: "impr", likes: "likes", comments: "comments", saves: "saves", shares: "shares", profileVisits: "profile visits" };

export function preReviewText(r: { brand: string; person?: string; taskName?: string; notionUrl?: string; platform: string; format?: string; caption: string; issues: string[] }) {
  const task = r.taskName ? (r.notionUrl ? `<${r.notionUrl}|${r.taskName}>` : r.taskName) : "";
  const head = `*${r.brand}* · ${r.platform}${r.format ? ` ${r.format}` : ""}${task ? ` · ${task}` : ""}${r.person ? ` · ${r.person}` : ""}`;
  const quote = r.caption.slice(0, 140).replace(/\s+/g, " ").trim();
  return `${head}\n${quote ? `> ${quote}${r.caption.length > 140 ? "…" : ""}\n` : ""}${r.issues.length ? `*${r.issues.length} to fix before it goes live:*\n${r.issues.map((i) => `• ${i}`).join("\n")}` : "No issues found. Good to go."}`;
}

/** Same post? Word overlap of two captions (0..1). Used to tie a published post in Business Suite back to the task that was reviewed (the caption may have been fixed in between). */
export function captionMatch(a: string, b: string) {
  const w = (t: string) => new Set(t.toLowerCase().replace(/https?:\/\/\S+|#\w+|@\w+/g, " ").match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const x = w(a), y = w(b);
  if (!x.size || !y.size) return 0;
  let both = 0; for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
}
export const SAME_POST = 0.5;

/** Slack Block-free text for the Notion Internal Remarks cell. */
export const remarksText = (issues: string[]) => (issues.length ? `Changes required:\n${issues.map((i) => `- ${i}`).join("\n")}` : "Approved: no issues found.").slice(0, 1900);

export function snapshotText(window: WindowKey, m: Metrics, j: ReturnType<typeof judge>) {
  const nums = METRICS.filter((k) => m[k] !== undefined).map((k) => `${LABEL[k]} ${n(m[k])}`).join(" · ");
  const vs = j.ratio === undefined ? `no baseline yet (${j.baselineN}/${MIN_BASELINE} earlier posts)` : `${j.verdict === "above" ? "above" : j.verdict === "below" ? "below" : "on par with"} average: ${j.ratio.toFixed(1)}x reach (avg ${n(j.base?.reach)}, last ${j.baselineN} posts)`;
  return `*${window}:* ${nums}\n${vs}`;
}

type Done = { brand: string; platform: string; caption: string; postUrl?: string; snapshots: Snapshot[] };
/** Monday digest: per brand, the best and worst post (by reach ratio, latest snapshot) among posts with a snapshot in the period. */
export function digestText(rows: Done[], days = 7) {
  const by = new Map<string, { s: Snapshot; r: Done }[]>();
  for (const r of rows) { const s = r.snapshots.filter((x) => typeof x.ratio === "number").at(-1); if (s) by.set(r.brand, [...(by.get(r.brand) ?? []), { s, r }]); }
  if (!by.size) return `*Post review digest (last ${days} days)*\nNo posts with a comparable result yet.`;
  const line = ({ s, r }: { s: Snapshot; r: Done }) => `${r.postUrl ? `<${r.postUrl}|` : ""}${r.caption.slice(0, 50).replace(/\s+/g, " ").trim()}…${r.postUrl ? ">" : ""} (${s.window}, ${s.ratio!.toFixed(1)}x, reach ${n(s.metrics.reach)})`;
  const parts = [...by].sort(([a], [b]) => a.localeCompare(b)).map(([brand, xs]) => {
    xs.sort((a, b) => b.s.ratio! - a.s.ratio!);
    return `*${brand}* (${xs.length} post${xs.length > 1 ? "s" : ""})\n• Best: ${line(xs[0])}${xs.length > 1 ? `\n• Weakest: ${line(xs[xs.length - 1])}` : ""}`;
  });
  return `*Post review digest (last ${days} days)*\n${parts.join("\n")}`;
}

const CHANNEL = () => (process.env.POST_REVIEW_CHANNEL || "social-media-review").trim().replace(/^#/, "");
let channelId: string | undefined;
async function resolveChannel(token: string): Promise<string> {
  const c = CHANNEL();
  if (/^[CG][A-Z0-9]{8,}$/.test(c)) return c;
  if (channelId) return channelId;
  for (let cursor = ""; ;) {
    const r = await fetch(`https://slack.com/api/conversations.list?${new URLSearchParams({ types: "public_channel,private_channel", exclude_archived: "true", limit: "200", ...(cursor && { cursor }) })}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    const hit = j.channels.find((x: { name: string; id: string }) => x.name === c);
    if (hit) return (channelId = hit.id);
    if (!(cursor = j.response_metadata?.next_cursor)) throw new Error(`no channel named "${c}" that the bot can see: create it and invite the bot (/invite @bot)`);
  }
}

/** Posts to the internal channel (POST_REVIEW_CHANNEL: name or id, default social-media-review) with the same bot as the team sync. No token = skipped (the review is still saved). Never throws. threadTs = reply in that thread. */
export async function slackPost(text: string, threadTs?: string): Promise<{ ok: true; ts: string } | { ok: false; error: string }> {
  const token = process.env.SLACK_BOT_TOKEN;
  if (!token) return { ok: false, error: "SLACK_BOT_TOKEN is not set" };
  try {
    const channel = await resolveChannel(token);
    const r = await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({ channel, text, ...(threadTs && { thread_ts: threadTs }), unfurl_links: false }), signal: AbortSignal.timeout(10_000),
    });
    const j = await r.json();
    return j.ok ? { ok: true, ts: j.ts } : { ok: false, error: `slack: ${j.error}${j.error === "not_in_channel" ? " (invite the bot to the channel)" : ""}` };
  } catch (e) { return { ok: false, error: `slack: ${(e as Error).message}` }; }
}
