import { ObjectId } from "mongodb";
import { db } from "./db";
import { ADLIB_FIELDS, ADLIB_TARGETING, breakdownDigest, isOwnAccount, ownLine, type OwnRow, fromAdLib, fromShortsIntel, type SiItem, parseJsonObject, toPlan, type AdLibRow, type Plan } from "./adlib";
import { actionMarkdown, actionWork } from "./actionWork";
import { ingestAds } from "./adIngest";
import { scoreAds } from "./adIntel";
import { graphGet } from "./access/integrations/meta/graph-client";
import { notify } from "./notify";
import { projectContext, saveStudy } from "./projectNotion";

export const STALE_MS = 15 * 60_000; // a "running" study this old (the function died) is picked up again by the cron

/** Starts a study: reads the project's KT + MoM from Notion NOW (a snapshot of exactly what the analysis will use) and queues it. */
export async function startStudy(project: string) {
  const { studies } = await db();
  const open = await studies.findOne({ project: new RegExp(`^${project.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), status: { $in: ["new", "running"] } });
  if (open) throw new Error(`A study for ${open.project} is already ${open.status}.`);
  const c = await projectContext(project);
  const now = new Date();
  return (await studies.insertOne({ project: c.project, context: c.context, hasMom: c.hasMom, status: "new", createdAt: now, updatedAt: now, runs: 0 })).insertedId;
}

// ---- the AI: any OpenAI-compatible chat API (env AI_API_KEY, AI_BASE_URL, AI_MODEL: the same ones the MoM triage uses). Point it at a stronger model for better strategy. ----
async function ask(system: string, user: string, maxTokens: number): Promise<string> {
  if (!process.env.AI_API_KEY) throw new Error("AI_API_KEY is not set (any OpenAI-compatible API: see .env.example).");
  const base = (process.env.AI_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/$/, "");
  for (let tries = 0; ; tries++) {
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST", headers: { Authorization: `Bearer ${process.env.AI_API_KEY}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({ model: process.env.AI_MODEL ?? "openai/gpt-oss-20b", temperature: 0.3, max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: user }] }),
    });
    if (r.status === 429 && tries < 3) { await new Promise((ok) => setTimeout(ok, Math.min(+(r.headers.get("retry-after") ?? 8), 65) * 1000)); continue; }
    if (!r.ok) throw new Error(`AI ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return (await r.json()).choices?.[0]?.message?.content ?? "";
  }
}

const PLAN_SYSTEM = `You read a client's Knowledge Transfer and meeting notes for the agency HavStrategy and plan a competitor study. Reply with ONLY one JSON object:
{"brand":"","sells":"one line","audience":"one line","countries":["IN"],"competitors":[{"name":"","why":"one line","searchTerm":"the brand name as people search it","fromKT":true}]}
countries = ISO codes of the markets the client sells in. competitors: first those the KT or notes name (fromKT true), then up to 5 TOTAL real brands you are confident exist that sell a similar product to the same audience in the same market (fromKT false). Never invent a brand. Fewer is fine.`;

const STRATEGY_SYSTEM = `You are the competitor-ad analyst for the agency HavStrategy. Write an INTERNAL strategy for one client from their Knowledge Transfer, meeting notes, and the competitor ad data given. Markdown, concise, specific to this brand, no filler. Sections:
## Us vs rivals (FIRST section. A table with one column for us and one per competitor, rows: active ads, longest-running ad, formats, hooks/angles, offers, CTA, audience. Then three short lists: where we are ahead, where we are behind, what rivals do that we do not. "Us" comes only from OUR ADS and OWN ACCOUNT DATA; if there is none, say so and leave that column "no data". Never compare spend or results: rivals' are not public. Plain text in cells, no HTML such as <br>.)
## Who we're up against (one line per competitor: what they do well / badly)
## What their ads show (hooks, angles, formats, offers, how long ads run. A long-running ad is a signal worth studying, not proof it is profitable.)
## Our own Meta ads, last 90 days (only when OWN ACCOUNT DATA is given: what is working, what is not, which age/gender/region buys; tag [OWN]. Build the test plan and KPI targets on these numbers.)
## Who they target (per competitor. Use [SEEN] only for TARGETING fields in the ad data (Meta publishes them only for UK/EU ads). Next use the [ANALYSED] personas, pain points, desires, awareness/funnel stage, objections and countries per competitor. Only where neither exists give a clearly labelled [INFERRED] read from the copy, offer, tone, language, price point and landing-page style: likely age band, gender, regions, interests, buyer stage. Say plainly that real targeting, interests and custom audiences are private to the advertiser.)
## Gaps and opportunities
## Recommended strategy (positioning; 3-5 creative angles/hooks to test with an example line each; formats; offer ideas; what to avoid; a 30-day test plan sized to the contracted services and budget in the KT)
## What this analysis could not see
Rules: tag every claim about a competitor's ads [SEEN] only if it is stated in the AD DATA (copy, dates, run length, published targeting), [ANALYSED] if it comes from the AUDIENCE & MESSAGING ANALYSIS (modelled from their creatives, not Meta data), [OWN] if it is the client's own performance from OWN ACCOUNT DATA, and [INFERRED] otherwise. The 0-100 score is our own ranking (run length, repeats, engagement), not a Meta figure. Never state competitor spend, reach, CTR, CPC or ROAS: they are not public. Obey the KT's rules, scope and claim limits. Never invent ads, numbers or dates. For a competitor with no ads in AD DATA, write "no data" for everything about their ads (hooks, formats, offers, run length, targeting), even as [INFERRED]. Region rows carry no conversion data: say nothing about purchases by region. The test budget comes from the KT, never from past spend; if the KT states none, say so. If no ad data was collected, say so in the first line and base the strategy on the KT only.`;

// ShortsIntel covers ordinary commercial ads in any country (the official Ad Library API does not outside the EU/UK). 1 credit per ad, capped per competitor.
async function shortsIntel(body: Record<string, unknown>, path = "/ads/search"): Promise<{ items?: SiItem[]; result?: Record<string, unknown>; status: number; error?: string }> {
  const key = process.env.SHORTSINTEL_API_KEY, H = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  let r = await fetch(`https://www.shortsintel.com/v1${path}`, { method: "POST", headers: H, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  let j = await r.json().catch(() => ({}));
  for (let i = 0; r.status === 202 && j.poll_url && i < 40; i++) { // still working: poll (free) every 5s
    await new Promise((ok) => setTimeout(ok, 5000));
    r = await fetch(new URL(j.poll_url, "https://www.shortsintel.com").href, { headers: H, signal: AbortSignal.timeout(30_000) });
    j = await r.json().catch(() => ({}));
  }
  if (!r.ok) return { status: r.status, error: String(j.detail ?? j.title ?? j.code ?? r.status).slice(0, 160) };
  const res = j.result ?? j.run?.result;
  return res ? { items: res.items, result: res, status: r.status } : { status: r.status, error: "still running or empty reply" };
}

async function collectAds(plan: Plan, project: string): Promise<{ notes: string[]; breakdown?: Record<string, unknown> }> {
  if (process.env.SHORTSINTEL_API_KEY) {
    const notes: string[] = [], pages: string[] = [], base = { library: "meta", country: plan.countries[0], status: "all", kind: "commercial", order_by: "days_running", limit: Number(process.env.ADS_PER_COMPETITOR ?? 30), max_credits: 100 };
    for (const c of plan.competitors) {
      let r = await shortsIntel({ ...base, advertiser: c.name });
      if (r.status === 409) r = await shortsIntel({ ...base, query: c.searchTerm }); // ambiguous Page name: keyword search, then keep only this brand's Page
      if (!r.items) { notes.push(`${c.name}: ShortsIntel ${r.error}`); if (r.status === 402 || r.status === 401) break; continue; }
      const ads = fromShortsIntel(r.items, c.name);
      const pid = r.items.find((i) => i.advertiser?.id && ads.some((a) => a.extId === i.id))?.advertiser?.id;
      if (pid) pages.push(pid);
      if (ads.length) await ingestAds(c.name, "shortsintel", ads, { project });
      else notes.push(`${c.name}: no ads found in ${plan.countries[0]}.`);
    }
    // Audience / messaging analysis of their creatives (personas, pain points, desires, objections, hooks, offers, funnel): ~20 credits per analysed ad.
    const per = Number(process.env.ADS_BREAKDOWN_ADS ?? 10);
    if (pages.length && per > 0) {
      const b = await shortsIntel({ advertisers: pages.map((id) => ({ library: "meta", id })), intent: `${plan.sells}. Audience: ${plan.audience}`.slice(0, 900), window_days: 90, ads_per_advertiser: per, wait: 120, max_credits: 3000 }, "/ad-breakdowns");
      if (b.result) return { notes, breakdown: b.result };
      notes.push(`Audience analysis not run: ShortsIntel ${b.error}`);
    }
    return { notes };
  }
  const token = process.env.META_ADS_TOKEN, notes: string[] = [];
  if (!token) return { notes: ["Ad data not collected: META_ADS_TOKEN is not set."] };
  for (const c of plan.competitors) {
    const q = { access_token: token, search_terms: c.searchTerm, ad_reached_countries: JSON.stringify(plan.countries), ad_active_status: "ALL", ad_type: "ALL", limit: "50" };
    let r = await graphGet<{ data: AdLibRow[] }>("/ads_archive", { ...q, fields: ADLIB_FIELDS + ADLIB_TARGETING });
    if (!r.ok) r = await graphGet<{ data: AdLibRow[] }>("/ads_archive", { ...q, fields: ADLIB_FIELDS }); // targeting fields rejected: retry without them
    if (!r.ok) { notes.push(`Ad Library not available (${(r.error ?? "error").slice(0, 160)}). Ads were not collected for any competitor.`); break; } // one auth/permission failure applies to all: stop
    const ads = fromAdLib(r.data?.data ?? [], c.name);
    if (ads.length) await ingestAds(c.name, "meta-ad-library", ads, { project });
    else notes.push(`${c.name}: no ads found in the Ad Library for ${plan.countries.join("/")} (ordinary commercial ads are only listed for some countries, such as the EU and UK).`);
  }
  return { notes };
}

type OwnAd = { name: string; created_time: string; creative?: { title?: string; body?: string; object_type?: string; call_to_action_type?: string } };

// The client's own Meta numbers, for the ad account(s) whose name matches the project. A failure becomes a note, never fails the study.
async function ownAds(project: string, context: string): Promise<{ data: string; note?: string }> {
  const token = process.env.META_ADS_TOKEN;
  if (!token) return { data: "", note: "Own ad account not read: META_ADS_TOKEN is not set." };
  const list = await graphGet<{ data: { id: string; name: string; currency: string }[] }>("/me/adaccounts", { fields: "name,currency", limit: "100", access_token: token });
  if (!list.ok) return { data: "", note: `Own ad account not read: ${(list.error ?? "error").slice(0, 160)}` };
  const mine = (list.data?.data ?? []).filter((a) => isOwnAccount(a.name, project, context));
  if (!mine.length) return { data: "", note: `No Meta ad account name matches "${project}".` };
  const out: string[] = [], failed: string[] = [];
  const views: [string, Record<string, string>][] = [
    ["Account total", { level: "account", fields: "spend,impressions,reach,frequency,inline_link_clicks,actions,purchase_roas" }],
    ["Top ads by spend", { level: "ad", fields: "ad_name,spend,impressions,inline_link_clicks,actions,purchase_roas", sort: "spend_descending", limit: "10" }],
    ["By age and gender", { level: "account", fields: "spend,impressions,inline_link_clicks,actions,purchase_roas", breakdowns: "age,gender", sort: "spend_descending", limit: "10" }],
    ["By region", { level: "account", fields: "spend,impressions,inline_link_clicks,actions", breakdowns: "region", sort: "spend_descending", limit: "8" }],
  ];
  for (const a of mine) for (const [title, q] of views) {
    const r = await graphGet<{ data: OwnRow[] }>(`/${a.id}/insights`, { ...q, date_preset: "last_90d", access_token: token });
    if (!r.ok) failed.push(`${a.name} ${title}: ${(r.error ?? "error").slice(0, 100)}`);
    else if (r.data?.data.length) out.push(`### ${a.name.trim()} (${a.currency}): ${title}\n${r.data.data.map((x) => `- ${ownLine(x)}`).join("\n")}`);
  }
  // What our ads SAY (copy, format, CTA, days since created), so they can be set side by side with the rivals' creatives.
  for (const a of mine) {
    const r = await graphGet<{ data: OwnAd[] }>(`/${a.id}/ads`, { fields: "name,created_time,creative{title,body,object_type,call_to_action_type}", effective_status: '["ACTIVE"]', limit: "200", access_token: token });
    if (!r.ok) { failed.push(`${a.name} active ads: ${(r.error ?? "error").slice(0, 100)}`); continue; }
    const live = r.data?.data ?? [];
    out.push(`### OUR ADS, ${a.name.trim()}: ${live.length} active\n${live.slice(0, 12).map((x) => `- [${Math.round((Date.now() - Date.parse(x.created_time)) / 86400_000)}d, ${x.creative?.object_type ?? "?"}, CTA ${x.creative?.call_to_action_type ?? "none"}] ${x.name}: ${x.creative?.title ? `${x.creative.title}. ` : ""}${(x.creative?.body ?? "").slice(0, 220).replace(/\s+/g, " ")}`).join("\n")}`);
  }
  return { data: out.join("\n"), note: failed.join(" ") || (out.length ? undefined : "Own ad account had no delivery in the last 90 days.") };
}

async function digest(plan: Plan) {
  const { competitors, ads } = await db();
  const out: string[] = [];
  for (const c of plan.competitors) {
    const comp = await competitors.findOne({ nameLower: c.name.toLowerCase() });
    const mine = comp ? scoreAds(await ads.find({ competitorId: comp._id! }).limit(500).toArray()) : [];
    if (!mine.length) continue;
    out.push(`### ${c.name}: ${mine.filter((m) => m.ad.active).length} active of ${mine.length} ads seen; longest running ${Math.max(...mine.map((m) => m.days))} days`);
    for (const m of mine.slice(0, 6)) out.push(`- [score ${m.score}, ${m.days}d, ${m.variants} variant${m.variants > 1 ? "s" : ""}, ${m.ad.active ? "active" : "stopped"}${m.ad.reach ? `, TARGETING ${[m.ad.reach.ages && `ages ${m.ad.reach.ages}`, m.ad.reach.gender, m.ad.reach.locations?.slice(0, 6).join("/"), m.ad.reach.euReach && `EU reach ${m.ad.reach.euReach}`].filter(Boolean).join(", ")}` : ""}] ${m.ad.headline ? `${m.ad.headline}. ` : ""}${m.ad.copy.slice(0, 220).replace(/\s+/g, " ")}`);
  }
  return out.join("\n");
}

/** Runs one study end to end: plan competitors (AI) -> collect their ads (Ad Library API) -> strategy (AI). Claims it atomically first, so two triggers never run it twice. */
export async function runStudy(id: ObjectId) {
  const { studies } = await db();
  const s = await studies.findOneAndUpdate({ _id: id, $or: [{ status: "new" }, { status: "running", updatedAt: { $lt: new Date(Date.now() - STALE_MS) } }] }, { $set: { status: "running", updatedAt: new Date() }, $inc: { runs: 1 } }, { returnDocument: "after" });
  if (!s) return false;
  try {
    const plan = toPlan(parseJsonObject(await ask(PLAN_SYSTEM, `Project: ${s.project}\n\n${s.context.slice(0, 18000)}`, 1200)));
    if (!plan) throw new Error("The AI did not return a usable competitor list.");
    const { notes, breakdown } = await collectAds(plan, s.project);
    const data = await digest(plan);
    const own = await ownAds(s.project, s.context);
    if (own.note) notes.push(own.note);
    const write = (ktChars: number) => ask(STRATEGY_SYSTEM,
      `Client: ${s.project}. Sells: ${plan.sells}. Audience: ${plan.audience}. Markets: ${plan.countries.join(", ")}\n\nCompetitors:\n${plan.competitors.map((c) => `- ${c.name}${c.fromKT ? " (named in KT)" : ""}: ${c.why}`).join("\n")}\n\nAD DATA (the only [SEEN] source):\n${data || "None collected."}\n${own.data ? `\nOWN ACCOUNT DATA (the client's own Meta ads, last 90 days; tag [OWN]):\n${own.data}\n` : ""}${breakdown ? `\nAUDIENCE & MESSAGING ANALYSIS (ShortsIntel's analysis of the competitors' creatives, JSON; tag [ANALYSED]):\n${breakdownDigest(breakdown)}\n` : ""}${notes.length ? `\nCollection notes:\n${notes.join("\n")}\n` : ""}\nCLIENT CONTEXT:\n${s.context.slice(0, ktChars)}`, 4000);
    // A small-quota AI plan rejects a big request outright (413): send less of the KT rather than fail the study.
    let strategy = "";
    for (const [i, chars] of [14000, 8000, 4000].entries()) {
      try { strategy = await write(chars); if (i) notes.push(`Only the first ${chars} characters of the KT fit the AI's request limit.`); break; }
      catch (e) { if (i === 2 || !(e as Error).message.startsWith("AI 413")) throw e; }
    }
    // Who does what next (Shreya, Mayank). The team sync turns this section of the saved page into their tasks; if the AI is busy here, the sync writes the section itself.
    try { strategy = `${strategy.trim()}\n\n${actionMarkdown(await actionWork(s.project, strategy, new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10), 60_000))}`; }
    catch (e) { notes.push(`Action work not written yet (${(e as Error).message}): the next team sync adds it.`); }
    await studies.updateOne({ _id: id }, { $set: { status: "done", strategy: strategy.trim(), competitors: plan.competitors.map((c) => c.name), ...(breakdown && { breakdown }), note: notes.join(" ").slice(0, 500), updatedAt: new Date() } });
    // A Notion failure must not fail a finished study: it stays on the Competitors page with the reason in its note.
    try { await saveStudy(s.project, strategy.trim(), s.createdAt); }
    catch (e) { await studies.updateOne({ _id: id }, { $set: { note: [...notes, `Not saved to Notion: ${(e as Error).message}`].join(" ").slice(0, 500) } }); }
    await notify(`Competitor study ready: ${s.project}`);
  } catch (e) {
    await studies.updateOne({ _id: id }, { $set: { status: "failed", note: (e as Error).message.slice(0, 500), updatedAt: new Date() } });
    await notify(`Competitor study failed: ${s.project}`, (e as Error).message.slice(0, 300));
  }
  return true;
}
