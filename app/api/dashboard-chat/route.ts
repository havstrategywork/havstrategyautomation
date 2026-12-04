import { NextResponse } from "next/server";
import { db, IG_CAP, sentToday, startOfToday } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { controlState } from "@/lib/control";
import { tierOf } from "@/lib/fields";
import { SERVICES } from "@/lib/onboarding";
import { matchCreator, seededShuffle, type CreatorMatch, type MatchMode, type ParsedCreatorQuery, type QuerySort } from "@/lib/creatorQuery";
import type { Client, Creator } from "@/lib/db";
import { analyzeQuery, chipsForQuery, type ChatContext, type QueryVocabulary } from "@/lib/chatEngine";
import type { DashboardChatResponse } from "@/lib/chatTypes";

const serviceLabel = (id: string) => SERVICES.find((s) => s.id === id)?.label ?? id;

function buildCreatorSuggestions(parsed: ParsedCreatorQuery, sort?: QuerySort): string[] {
  const s: string[] = [];
  if (parsed.requireEmail === undefined) s.push("Only with email");
  if (parsed.contacted === undefined) s.push("Not contacted");
  if (!parsed.excludeStatuses.includes("Declined") && !parsed.statuses.includes("Declined")) s.push("Exclude declined");
  if (sort !== "engagement") s.push("Sort by engagement");
  else s.push("Sort by followers");
  return s.slice(0, 4);
}

async function loadVocabulary(): Promise<QueryVocabulary> {
  const { creators, clients } = await db();
  const [niches, locations, categories, clientDocs] = await Promise.all([
    creators.distinct("niches"),
    creators.distinct("location"),
    creators.distinct("igCategory"),
    clients.find({}, { projection: { name: 1 } }).toArray(),
  ]);
  return {
    niches: niches.filter((x): x is string => typeof x === "string" && x.trim().length > 0),
    locations: locations.filter((x): x is string => typeof x === "string" && x.trim().length > 0),
    categories: categories.filter((x): x is string => typeof x === "string" && x.trim().length > 0),
    clientNames: clientDocs.map((c) => c.name).filter(Boolean),
  };
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user || (user.role !== "admin" && user.role !== "outreach")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: { query?: unknown; context?: ChatContext; override?: { creatorQuery: ParsedCreatorQuery; sort?: QuerySort } };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const rawQuery = typeof body.query === "string" ? body.query.trim().slice(0, 500) : "";
  const prevContext = body.context ?? {};

  // Handle direct filter-chip removal override without re-parsing text
  if (body.override?.creatorQuery) {
    const parsed = body.override.creatorQuery;
    const sort = body.override.sort;
    const { creators } = await db();
    const allCreators = await creators.find().toArray();
    const res = executeParsedCreatorSearch(allCreators, parsed, sort, null);
    const chips = chipsForQuery(parsed, sort);
    const resp: DashboardChatResponse = {
      intent: "creators",
      confidence: "high",
      answer: res.total
        ? `Updated filters — found ${res.total} creator${res.total === 1 ? "" : "s"}${res.total > 12 ? " (showing top 12)" : ""}.`
        : "No creators match the remaining filters.",
      nearMiss: res.nearMiss,
      note: res.note,
      total: res.total,
      chips,
      creators: res.items,
      suggestions: buildCreatorSuggestions(parsed, sort),
      context: { lastIntent: "creators", creatorQuery: parsed, sort },
    };
    return NextResponse.json(resp);
  }

  if (!rawQuery) {
    return NextResponse.json({ error: "Enter a question or search query." }, { status: 400 });
  }

  const vocab = await loadVocabulary();
  const analysis = analyzeQuery(rawQuery, prevContext, vocab);

  if (analysis.intent === "reset") {
    const resp: DashboardChatResponse = {
      intent: "reset",
      confidence: "high",
      answer: "Cleared your active search filters and conversation context. Ask anything when you're ready.",
      suggestions: [
        "Find fitness creators in Dubai >3% er with email",
        "Who needs human attention?",
        "DMs sent today & reply rate",
        "Pending briefs awaiting approval",
      ],
      context: {},
    };
    return NextResponse.json(resp);
  }

  if (analysis.intent === "help") {
    const resp: DashboardChatResponse = {
      intent: "help",
      confidence: "high",
      answer:
        "I break down plain-English queries directly against your live database — no external LLM needed. Try searching creators by niche, location, tier, follower count, engagement rate, rate ceiling, email/phone availability, or ask for metrics, escalated threads, clients, and briefs.",
      suggestions: [
        "Find fitness creators in Dubai >3% er with email",
        "Micro beauty influencers not contacted",
        "Who needs human attention?",
        "DMs sent today & reply rate",
        ...(user.role === "admin" ? ["Unassigned onboarding forms"] : []),
      ],
      context: prevContext,
    };
    return NextResponse.json(resp);
  }

  const { creators, clients, briefs, outreach, messages, onboardingSubmissions } = await db();

  if (analysis.intent === "needs_attention") {
    const [ctl, escalated, awaiting] = await Promise.all([
      controlState(),
      creators.find({ needsHuman: { $exists: true } }).sort({ "needsHuman.at": -1 }).limit(10).toArray(),
      briefs.find({ status: "awaiting_approval" }).sort({ updatedAt: -1 }).limit(10).toArray(),
    ]);
    const attention = [
      ...(ctl.paused
        ? [{ kind: "paused" as const, title: "Automation is paused", detail: ctl.paused.reason, href: "/" }]
        : []),
      ...awaiting.map((b) => ({
        kind: "brief" as const,
        title: `Approve shortlist: ${b.client}`,
        detail: `${b.shortlist.length} shortlisted creator${b.shortlist.length === 1 ? "" : "s"} awaiting approval`,
        href: "/campaigns",
      })),
      ...escalated.map((c) => ({
        kind: "escalated" as const,
        title: `${c.name}${c.igHandle ? ` (@${c.igHandle})` : ""}`,
        detail: c.needsHuman?.reason ?? "Needs human reply",
        href: "/inbox",
      })),
    ];

    const resp: DashboardChatResponse = {
      intent: "needs_attention",
      confidence: analysis.confidence,
      answer: attention.length
        ? `There ${attention.length === 1 ? "is 1 item" : `are ${attention.length} items`} needing attention right now.`
        : "All clear — no paused alerts, escalated threads, or briefs awaiting approval.",
      attention,
      suggestions: ["DMs sent today & reply rate", "Pending briefs awaiting approval", "Show creators who replied"],
      context: { ...prevContext, lastIntent: "needs_attention" },
    };
    return NextResponse.json(resp);
  }

  if (analysis.intent === "metrics") {
    const startToday = startOfToday();
    const [ctl, igToday, igQueued, followupsToday, needsHuman, byStatus] = await Promise.all([
      controlState(),
      sentToday("ig"),
      outreach.countDocuments({ channel: "ig", status: "queued" }),
      outreach.countDocuments({ channel: "ig", kind: "followup", status: "sent", sentAt: { $gte: startToday } }),
      creators.countDocuments({ needsHuman: { $exists: true } }),
      creators.aggregate<{ _id: string; n: number }>([{ $group: { _id: { $ifNull: ["$status", "New"] }, n: { $sum: 1 } } }]).toArray(),
    ]);

    const countMap = new Map(byStatus.map((s) => [s._id, s.n]));
    const c = (s: string) => countMap.get(s) ?? 0;
    const responded = c("Replied") + c("Negotiating") + c("Agreed") + c("Declined");
    const contacted = responded + c("DM Sent");
    const replyRate = contacted ? Math.round((responded / contacted) * 100) : 0;
    const totalCreators = byStatus.reduce((sum, s) => sum + s.n, 0);
    const workerTone = ctl.paused ? "bad" : ctl.run ? "info" : "good";
    const workerLabel = ctl.paused ? "Paused" : ctl.run ? `Running (${ctl.run.kind})` : ctl.lastRun ? "Healthy" : "Idle";

    const resp: DashboardChatResponse = {
      intent: "metrics",
      confidence: analysis.confidence,
      answer: `Today: ${igToday}/${IG_CAP} IG DMs sent (${igQueued} queued), ${followupsToday} follow-ups, ${replyRate}% reply rate across ${contacted} contacted creators, and ${c("Agreed")} deals agreed.`,
      metrics: [
        { label: "DMs today", value: `${igToday} / ${IG_CAP}`, sub: `${igQueued} queued`, tone: igToday >= IG_CAP ? "warn" : "info" },
        { label: "Follow-ups today", value: String(followupsToday), sub: "IG follow-up DMs" },
        { label: "Reply rate", value: `${replyRate}%`, sub: `${responded} of ${contacted} replied`, tone: "good" },
        { label: "Deals agreed", value: String(c("Agreed")), sub: `${c("Negotiating")} negotiating · ${totalCreators} total` },
        { label: "Needs human", value: String(needsHuman), sub: "Escalated threads", tone: needsHuman > 0 ? "warn" : "good" },
        { label: "Automation", value: workerLabel, sub: ctl.paused?.reason ?? (ctl.lastRun ? `Last: ${ctl.lastRun.kind}` : "No runs yet"), tone: workerTone },
      ],
      suggestions: ["Who needs human attention?", "Show creators who agreed", "Show negotiating creators"],
      context: { ...prevContext, lastIntent: "metrics" },
    };
    return NextResponse.json(resp);
  }

  if (analysis.intent === "briefs") {
    const query: Record<string, unknown> = analysis.briefStatus
      ? { status: analysis.briefStatus }
      : { status: { $ne: "archived" } };
    const docs = await briefs.find(query).sort({ updatedAt: -1 }).limit(20).toArray();
    const filtered = analysis.cleanTerms.length
      ? docs.filter((b) => {
          const hay = `${b.client} ${b.products.map((p) => p.name).join(" ")} ${b.other}`.toLowerCase();
          return analysis.cleanTerms.every((t) => hay.includes(t));
        })
      : docs;

    const resp: DashboardChatResponse = {
      intent: "briefs",
      confidence: analysis.confidence,
      answer: filtered.length
        ? `Found ${filtered.length} campaign brief${filtered.length === 1 ? "" : "s"}${analysis.briefStatus ? ` with status "${analysis.briefStatus.replace("_", " ")}"` : ""}.`
        : "No matching campaign briefs found.",
      briefs: filtered.slice(0, 10).map((b) => ({
        id: String(b._id),
        client: b.client,
        status: b.status,
        products: b.products.map((p) => p.name).filter(Boolean),
        shortlistCount: b.shortlist.length,
        updatedAt: b.updatedAt.toISOString(),
      })),
      suggestions: ["Pending briefs awaiting approval", "Active clients", "Who needs human attention?"],
      context: { ...prevContext, lastIntent: "briefs" },
    };
    return NextResponse.json(resp);
  }

  if (analysis.intent === "clients") {
    const allClients = await clients.find().sort({ name: 1 }).toArray();
    const terms = analysis.clientNameHint ? [analysis.clientNameHint] : analysis.cleanTerms;
    const matched = terms.length
      ? allClients.filter((c) => {
          const hay = `${c.name} ${c.niches.join(" ")} ${(c.related ?? []).join(" ")} ${(c.locations ?? []).join(" ")} ${c.notes}`.toLowerCase();
          return terms.every((t) => hay.includes(t));
        })
      : allClients;

    const resp: DashboardChatResponse = {
      intent: "clients",
      confidence: analysis.confidence,
      answer: matched.length
        ? `Found ${matched.length} client requirement${matched.length === 1 ? "" : "s"}.`
        : "No clients matched that query.",
      clients: matched.slice(0, 10).map((c) => ({
        id: String(c._id),
        name: c.name,
        niches: c.niches,
        locations: c.locations ?? [],
        minFollowers: c.minFollowers,
        maxFollowers: c.maxFollowers,
        maxRate: c.maxRate,
        priority: c.priority,
        notes: c.notes ? c.notes.slice(0, 140) : undefined,
      })),
      suggestions: matched[0]
        ? [`Find creators for ${matched[0].name}`, "Pending briefs awaiting approval", "DMs sent today & reply rate"]
        : ["Active clients", "Find fitness creators"],
      context: { ...prevContext, lastIntent: "clients" },
    };
    return NextResponse.json(resp);
  }

  if (analysis.intent === "onboarding") {
    if (user.role !== "admin") {
      const resp: DashboardChatResponse = {
        intent: "onboarding",
        confidence: "high",
        answer: "Onboarding submissions and team assignments are restricted to admin accounts. Ask an admin to check or assign submissions on /onboarding-responses.",
        suggestions: ["Find fitness creators", "Who needs human attention?", "DMs sent today & reply rate"],
        context: prevContext,
      };
      return NextResponse.json(resp);
    }

    const filterQuery =
      analysis.onboardingFilter === "unassigned"
        ? { assignedTeamId: { $exists: false } }
        : analysis.onboardingFilter === "assigned"
          ? { assignedTeamId: { $exists: true } }
          : {};
    const docs = await onboardingSubmissions.find(filterQuery).sort({ at: -1 }).limit(25).toArray();
    const filtered = analysis.cleanTerms.length
      ? docs.filter((s) => {
          const hay = `${s.company} ${s.name} ${s.email} ${s.assignedTeamName ?? ""} ${s.services.join(" ")}`.toLowerCase();
          return analysis.cleanTerms.every((t) => hay.includes(t));
        })
      : docs;

    const resp: DashboardChatResponse = {
      intent: "onboarding",
      confidence: analysis.confidence,
      answer: filtered.length
        ? `Found ${filtered.length} ${analysis.onboardingFilter && analysis.onboardingFilter !== "all" ? `${analysis.onboardingFilter} ` : ""}onboarding submission${filtered.length === 1 ? "" : "s"}.`
        : `No ${analysis.onboardingFilter === "unassigned" ? "unassigned " : ""}onboarding submissions found.`,
      submissions: filtered.slice(0, 10).map((s) => ({
        id: String(s._id),
        company: s.company,
        name: s.name,
        email: s.email,
        services: s.services.map(serviceLabel),
        assignedTeamName: s.assignedTeamName,
        sheetUrl: s.sheetUrl,
        notionUrl: s.notionUrl,
        at: s.at.toISOString(),
      })),
      suggestions: ["Unassigned onboarding forms", "Who needs human attention?", "DMs sent today & reply rate"],
      context: { ...prevContext, lastIntent: "onboarding" },
    };
    return NextResponse.json(resp);
  }

  if (analysis.intent === "creator_lookup" && analysis.handleQuery) {
    const creator = await creators.findOne({ igHandle: analysis.handleQuery });
    if (!creator) {
      const resp: DashboardChatResponse = {
        intent: "creator_lookup",
        confidence: "high",
        answer: `No creator found with handle @${analysis.handleQuery}.`,
        suggestions: [`Search ${analysis.handleQuery}`, "Find creators with email", "Show creators who replied"],
        context: { ...prevContext, lastIntent: "creator_lookup" },
      };
      return NextResponse.json(resp);
    }

    const recentMsgs = await messages.find({ creatorId: creator._id! }).sort({ at: -1 }).limit(5).toArray();
    const resp: DashboardChatResponse = {
      intent: "creator_lookup",
      confidence: "high",
      answer: `${creator.name} (@${creator.igHandle}) · ${creator.status ?? "New"} · ${creator.followers.toLocaleString("en-IN")} followers (${tierOf(creator.followers)}).`,
      creators: [
        {
          id: String(creator._id),
          name: creator.name,
          igHandle: creator.igHandle,
          followers: creator.followers,
          tier: tierOf(creator.followers),
          engagementRate: creator.engagementRate,
          location: creator.location,
          niches: creator.niches,
          status: creator.status ?? "New",
          email: creator.email,
          quotedRate: creator.quotedRate,
          agreedRate: creator.agreedRate,
          score: null,
          relevance: 100,
          matchedIn: ["handle"],
        },
      ],
      recentMessages: recentMsgs.reverse().map((m) => ({
        direction: m.direction,
        text: m.text,
        at: m.at.toISOString(),
      })),
      suggestions: ["Show creators who replied", "Who needs human attention?"],
      context: { ...prevContext, lastIntent: "creator_lookup" },
    };
    return NextResponse.json(resp);
  }

  // Default: Creator Search & Breakdown
  const [allCreators, clientDoc] = await Promise.all([
    creators.find().toArray(),
    analysis.clientNameHint
      ? clients.findOne({ name: new RegExp(`^${analysis.clientNameHint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })
      : null,
  ]);

  const res = executeParsedCreatorSearch(allCreators, analysis.parsed, analysis.sort, clientDoc);
  const resp: DashboardChatResponse = {
    intent: "creators",
    confidence: analysis.confidence,
    answer: res.total
      ? `${analysis.isRefinement ? "Refined search — f" : "F"}ound ${res.total} creator${res.total === 1 ? "" : "s"}${clientDoc ? ` scored for ${clientDoc.name}` : ""}${res.total > 12 ? " (showing top 12)" : ""}.`
      : "No creators matched those filters.",
    nearMiss: res.nearMiss,
    note: res.note,
    total: res.total,
    corrections: analysis.corrections.length ? analysis.corrections : undefined,
    chips: analysis.chips,
    creators: res.items,
    alternatives: analysis.alternatives,
    suggestions: buildCreatorSuggestions(analysis.parsed, analysis.sort),
    context: { lastIntent: "creators", creatorQuery: analysis.parsed, sort: analysis.sort },
  };
  return NextResponse.json(resp);
}

function executeParsedCreatorSearch(
  allCreators: readonly Creator[],
  parsed: ParsedCreatorQuery,
  sort: QuerySort | undefined,
  clientDoc: Client | null,
) {
  const run = (p: ParsedCreatorQuery, mode: MatchMode) => {
    const matches: CreatorMatch[] = [];
    for (const c of allCreators) {
      const m = matchCreator(c, p, { matchMode: mode, client: clientDoc });
      if (m) matches.push(m);
    }
    return matches;
  };

  let matches = run(parsed, "all");
  let nearMiss = false;
  let note: string | undefined;

  // Automatic near-miss fallback if strict match returned 0
  if (matches.length === 0 && parsed.terms.length > 1) {
    matches = run(parsed, "any");
    if (matches.length > 0) {
      nearMiss = true;
      note = "No creator matched every keyword together — showing closest partial keyword matches.";
    }
  }
  if (matches.length === 0 && (parsed.maxRate || parsed.minEngagement !== undefined || parsed.requireEmail !== undefined)) {
    const relaxed: ParsedCreatorQuery = { ...parsed, maxRate: undefined, minEngagement: undefined, requireEmail: undefined };
    matches = run(relaxed, "any");
    if (matches.length > 0) {
      nearMiss = true;
      note = "No exact match — relaxed rate/engagement/email constraints to show near misses.";
    }
  }
  if (matches.length === 0 && parsed.terms.length > 0 && (parsed.minFollowers !== undefined || parsed.maxFollowers !== undefined || parsed.tiers.length > 0)) {
    const relaxedBounds: ParsedCreatorQuery = {
      ...parsed,
      minFollowers: undefined,
      maxFollowers: undefined,
      tiers: [],
      maxRate: undefined,
      minEngagement: undefined,
      requireEmail: undefined,
    };
    matches = run(relaxedBounds, "any");
    if (matches.length > 0) {
      nearMiss = true;
      note = "No creators matched those follower limits — showing closest keyword matches across all follower tiers.";
    }
  }

  const resolvedSort: QuerySort = sort ?? (clientDoc ? "score" : parsed.terms.length ? "relevance" : "recent");
  const ordered =
    resolvedSort === "random"
      ? seededShuffle(matches, String(Date.now()))
      : [...matches].sort((a, b) => {
          if (resolvedSort === "score" && clientDoc) return (b.score ?? 0) - (a.score ?? 0) || b.relevance - a.relevance;
          if (resolvedSort === "followers") return (b.creator.followers ?? 0) - (a.creator.followers ?? 0);
          if (resolvedSort === "engagement") return (b.creator.engagementRate ?? -1) - (a.creator.engagementRate ?? -1);
          if (resolvedSort === "recent") return +new Date(b.creator.createdAt ?? 0) - +new Date(a.creator.createdAt ?? 0);
          return b.relevance - a.relevance || (b.creator.engagementRate ?? 0) - (a.creator.engagementRate ?? 0) || (b.creator.followers ?? 0) - (a.creator.followers ?? 0);
        });

  return {
    total: ordered.length,
    nearMiss,
    note,
    items: ordered.slice(0, 12).map((m) => ({
      id: String(m.creator._id),
      name: m.creator.name,
      igHandle: m.creator.igHandle,
      followers: m.creator.followers,
      tier: tierOf(m.creator.followers),
      engagementRate: m.creator.engagementRate,
      location: m.creator.location,
      niches: m.creator.niches,
      status: m.creator.status ?? "New",
      email: m.creator.email,
      quotedRate: m.creator.quotedRate,
      agreedRate: m.creator.agreedRate,
      score: m.score,
      relevance: m.relevance,
      matchedIn: m.matchedIn,
    })),
  };
}
