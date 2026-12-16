// Checks SLACK_BOT_TOKEN for the team sync and prints what to put in TEAM_SYNC_CONFIG: the bot's scopes, every "<company>-x-havstrategy" channel
// it can see, and the #all-havstrategy members (the team) with their Slack ids.
// Run: node --env-file=.env.local scripts/slack-check.mjs
const token = process.env.SLACK_BOT_TOKEN;
if (!token) { console.error("SLACK_BOT_TOKEN is empty in .env.local"); process.exit(1); }
const call = async (m, p = {}) => {
  const r = await fetch(`https://slack.com/api/${m}?${new URLSearchParams(p)}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  if (!j.ok) throw new Error(`${m}: ${j.error}`);
  return { j, scopes: r.headers.get("x-oauth-scopes") };
};
const all = async (m, key, p) => { const out = []; for (let c = ""; ; ) { const { j } = await call(m, { limit: "200", ...p, ...(c && { cursor: c }) }); out.push(...j[key]); if (!(c = j.response_metadata?.next_cursor)) return out; } };

const { j: me, scopes } = await call("auth.test");
console.log(`Bot "${me.user}" in ${me.team}\nScopes: ${scopes}`);
for (const s of ["channels:history", "groups:history", "channels:read", "groups:read"]) if (!scopes?.includes(s)) console.log(`  MISSING scope ${s}`);
if (!scopes?.includes("users:read")) console.log("  (users:read missing: sender names will show as Slack ids; add it to fix)");

const chans = await all("conversations.list", "channels", { types: "public_channel,private_channel", exclude_archived: "true" });
const clients = chans.filter((c) => c.name.endsWith("-x-havstrategy"));
console.log(`\nClient channels (${clients.length}) - bot is a member of: ${clients.filter((c) => c.is_member).length}`);
for (const c of clients) console.log(`  ${c.is_member ? "ok " : "NOT IN CHANNEL"} ${c.name}  ${c.id}`);

const hq = chans.find((c) => c.name === "all-havstrategy");
if (hq) {
  const ids = await all("conversations.members", "members", { channel: hq.id });
  console.log(`\nTeam (#all-havstrategy, ${ids.length}) - paste into TEAM_SYNC_CONFIG "team" with each person's Notion task database id:`);
  for (const id of ids) {
    const u = (await call("users.info", { user: id }).catch(() => null))?.j.user;
    if (u && !u.is_bot && !u.deleted) console.log(`  {"name":"${(u.real_name || u.name).split(" ")[0]}","slackId":"${id}","taskDb":""}`);
  }
}
