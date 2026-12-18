// Client DMs a manager hasn't answered -> the bot reminds that manager in their own DM. No AI.
// Needs a Slack USER token of the manager (scopes im:history im:read mpim:history mpim:read users:read): DMs are invisible to the bot token.
// Env: DM_REMINDER_TOKENS='{"Shreya":"xoxp-..."}' (add Ishika later), SLACK_BOT_TOKEN (posts the reminder + lists #all-havstrategy = the team).
import { db } from "./db.ts";

export const WAIT = [30 * 60, 2 * 3600]; // seconds unanswered before reminder 1 and reminder 2; then it stops
const MAX_AGE = 3 * 86400;

/** 0 = nothing to do, n = send reminder n. last = newest message of the DM; stage = reminders already sent for it. */
export function dueStage(last: { user?: string; ts: string; subtype?: string; reactions?: { users?: string[] }[] }, me: string, stage: number, now = Date.now() / 1000, isClient = true) {
  if (!isClient || last.user === me || (last.subtype && last.subtype !== "file_share")) return 0;
  if (last.reactions?.some((r) => r.users?.includes(me))) return 0; // she reacted = seen
  const age = now - +last.ts, ist = new Date(now * 1000 + 19800_000).getUTCHours();
  if (age > MAX_AGE || ist < 9 || ist >= 21) return 0; // working hours only (IST); a night message is reminded at 9:00
  const next = stage + 1;
  return next <= WAIT.length && age >= WAIT[next - 1] ? next : 0;
}

type Msg = { user?: string; ts: string; text?: string; subtype?: string; reactions?: { users?: string[] }[] };
const call = async (token: string, method: string, params: Record<string, string> = {}, post = false) => {
  const r = await fetch(`https://slack.com/api/${method}${post ? "" : "?" + new URLSearchParams(params)}`, { method: post ? "POST" : "GET", headers: { Authorization: `Bearer ${token}`, ...(post && { "Content-Type": "application/json" }) }, body: post ? JSON.stringify(params) : undefined, signal: AbortSignal.timeout(15000) });
  const j = await r.json();
  if (!j.ok) throw new Error(`Slack ${method}: ${j.error}`);
  return j;
};

export async function dmReminders(out: { sent: number; errors: string[] }, deadline = Date.now() + 45_000) {
  const bot = process.env.SLACK_BOT_TOKEN, tokens = JSON.parse(process.env.DM_REMINDER_TOKENS || "{}") as Record<string, string>;
  if (!bot || !Object.keys(tokens).length) return;
  const chans = (await call(bot, "conversations.list", { types: "public_channel,private_channel", limit: "999", exclude_archived: "true" })).channels as { id: string; name: string }[];
  const all = chans.find((c) => c.name === "all-havstrategy");
  if (!all) { out.errors.push("#all-havstrategy not found: DM reminders skipped"); return; } // fail closed: no team list = can't tell clients apart
  const team = new Set<string>((await call(bot, "conversations.members", { channel: all.id, limit: "999" })).members);
  const d = await db(), id = "dmReminders", seen: Record<string, number> = (await d.settings.findOne({ _id: id }))?.seen ?? {}, kind: Record<string, boolean> = {};
  const isClient = async (u: string) => (kind[u] ??= u !== "USLACKBOT" && !team.has(u) && !(await call(bot, "users.info", { user: u })).user.is_bot);
  const now = Date.now() / 1000;
  for (const [name, token] of Object.entries(tokens)) try {
    const me = (await call(token, "auth.test")).user_id as string;
    const ims = (await call(token, "conversations.list", { types: "im", limit: "200", exclude_archived: "true" })).channels as { id: string; user: string; is_user_deleted?: boolean }[];
    for (const im of ims) {
      if (Date.now() > deadline) break;
      if (im.user === me || im.is_user_deleted) continue;
      const last = ((await call(token, "conversations.history", { channel: im.id, limit: "1" })).messages as Msg[])[0];
      if (!last) continue;
      const key = `${name}:${im.id}:${last.ts}`, n = dueStage(last, me, seen[key] ?? 0, now, last.user === im.user && (await isClient(im.user)));
      if (!n) continue;
      const link = (await call(token, "chat.getPermalink", { channel: im.id, message_ts: last.ts })).permalink as string;
      const who = (await call(bot, "users.info", { user: im.user })).user.real_name as string;
      const mins = Math.round((now - +last.ts) / 60), text = (last.text || "[file]").replace(/\s+/g, " ").slice(0, 200);
      await call(bot, "chat.postMessage", { channel: me, text: `⏰ ${n === 2 ? "Still no reply: " : ""}*${who}* DM'd you ${mins < 120 ? mins + " min" : Math.round(mins / 60) + " h"} ago and is waiting: “${text}” <${link}|Open the DM>` }, true);
      seen[key] = n; out.sent++;
    }
  } catch (e) { out.errors.push(`${name}: ${(e as Error).message}`); }
  for (const k of Object.keys(seen)) if (+k.split(":").pop()! < now - 5 * 86400) delete seen[k]; // forget old ones
  await d.settings.updateOne({ _id: id }, { $set: { seen, updatedAt: new Date() } }, { upsert: true });
}
