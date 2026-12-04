// Pure deterministic NLP / query-breakdown engine for the Dashboard Assistant.
// Zero LLM or external API calls: normalizes natural language, scores intents, extracts structured filters
// (using parseCreatorQuery), corrects small typos against live DB vocabulary, and supports multi-turn refinements.
import { parseCreatorQuery, type ParsedCreatorQuery, type QuerySort } from "./creatorQuery.ts";
import { STATUSES } from "./fields.ts";

export type ChatIntent =
  | "help"
  | "reset"
  | "needs_attention"
  | "metrics"
  | "briefs"
  | "clients"
  | "onboarding"
  | "creator_lookup"
  | "creators";

export type FilterChip = {
  id: string;
  key:
    | "term"
    | "excludeTerm"
    | "tier"
    | "excludeTier"
    | "status"
    | "excludeStatus"
    | "followers"
    | "engagement"
    | "maxRate"
    | "requireEmail"
    | "requirePhone"
    | "requireIg"
    | "contacted"
    | "sort";
  label: string;
  value?: string;
};

export type ChatContext = {
  lastIntent?: ChatIntent;
  creatorQuery?: ParsedCreatorQuery;
  sort?: QuerySort;
};

export type QueryVocabulary = {
  niches?: string[];
  locations?: string[];
  categories?: string[];
  clientNames?: string[];
};

export type QueryAnalysis = {
  raw: string;
  intent: ChatIntent;
  confidence: "high" | "medium" | "low";
  isRefinement: boolean;
  parsed: ParsedCreatorQuery;
  sort?: QuerySort;
  handleQuery?: string;
  briefStatus?: "new" | "shortlisting" | "awaiting_approval" | "approved" | "failed";
  onboardingFilter?: "all" | "unassigned" | "assigned";
  clientNameHint?: string;
  cleanTerms: string[];
  corrections: { from: string; to: string }[];
  chips: FilterChip[];
  alternatives?: { label: string; query: string }[];
};

const STOP_WORDS = new Set([
  "a", "an", "and", "any", "are", "as", "at", "be", "based", "being", "been", "by", "can", "check", "could", "creator", "creators",
  "did", "do", "does", "find", "for", "from", "get", "give", "had", "handle", "handles", "has", "have", "he",
  "her", "his", "how", "i", "im", "i'm", "in", "influencer", "influencers", "instead", "into", "is", "it", "its", "it's", "just", "list",
  "live", "locate", "look", "looking", "make", "many", "me", "more", "my", "near", "need", "needs", "of", "on", "only", "or",
  "order", "ordered", "our", "people", "person", "please", "pls", "profile", "profiles", "pull", "search",
  "see", "she", "should", "show", "so", "some", "sort", "sorted", "still", "tell", "than", "that", "that's", "the", "their", "them", "then", "they",
  "this", "to", "us", "want", "wants", "was", "we", "were", "what", "where", "which", "who", "whom", "whose", "with", "would", "you", "your",
  "accounts", "account", "also", "all", "about", "approx", "approximately", "around", "area", "below", "above", "under", "over", "between", "less",
  "brand", "brands", "budget", "campaign", "campaigns", "cap", "category", "categories", "city", "collab", "collabs", "collaboration", "collaborations",
  "company", "count", "country", "engagement", "er", "follower", "followers", "good", "great", "ideal", "ideally", "kind", "limit", "location",
  "maybe", "must", "nice", "niche", "niches", "number", "preferably", "product", "products", "promo", "promotion", "range", "rate", "really", "roughly",
  "send", "share", "status", "tier", "type", "using", "very",
  "highest", "lowest", "most", "least", "top", "best", "biggest", "largest", "newest", "latest", "recent", "random",
  "shuffle", "filter", "filters", "matching", "match",
]);

const CREATOR_INTENT_WORDS = ["creator", "creators", "influencer", "influencers", "profile", "profiles"];
const NOISE_TYPO_WORDS = ["creator", "creators", "influencer", "influencers", "profile", "profiles", "collab", "collabs", "follower", "followers"];

const PHRASE_NORMALIZATIONS: [RegExp, string][] = [
  [/\bskin\s+care\b/gi, "skincare"],
  [/\bhair\s+care\b/gi, "haircare"],
  [/\bhealth\s+care\b/gi, "healthcare"],
  [/\bweight\s+loss\b/gi, "weightloss"],
  [/\bhome\s+decor\b/gi, "homedecor"],
  [/\bnew\s+delhi\b/gi, "delhi"],
];

function isFuzzyMatchIn(word: string, list: readonly string[]): boolean {
  if (word.length < 5) return false;
  const maxDist = word.length >= 7 ? 2 : 1;
  return list.some((target) => editDistance(word, target) <= maxDist);
}

function normalizePhrases(text: string): string {
  let out = text;
  for (const [re, rep] of PHRASE_NORMALIZATIONS) out = out.replace(re, rep);
  return out;
}

const TERM_SYNONYMS: Record<string, string> = {
  indian: "india",
  emirati: "uae",
  american: "usa",
  british: "uk",
  wellness: "wellness",
  workout: "fitness",
  gym: "fitness",
  cosmetics: "beauty",
  makeup: "beauty",
};

const SORT_PATTERNS: { re: RegExp; sort: QuerySort }[] = [
  { re: /\b(?:sort(?:ed)?|order(?:ed)?)\s+by\s+(?:er|engagement(?:\s+rate)?)\b|\b(?:highest|top|best)\s+(?:er|engagement(?:\s+rate)?)\b/gi, sort: "engagement" },
  { re: /\b(?:sort(?:ed)?|order(?:ed)?)\s+by\s+followers?\b|\b(?:most|highest|top|biggest|largest)\s+followers?\b/gi, sort: "followers" },
  { re: /\b(?:sort(?:ed)?|order(?:ed)?)\s+by\s+(?:recent|newest|latest|date)\b|\b(?:newest|latest|most\s+recent)\s+creators?\b/gi, sort: "recent" },
  { re: /\b(?:sort(?:ed)?|order(?:ed)?)\s+by\s+(?:score|fit|match)\b|\b(?:best|highest|top)\s+(?:score|fit|match)\b/gi, sort: "score" },
  { re: /\b(?:sort(?:ed)?\s+by\s+random|random(?:ize)?|shuffle)\b/gi, sort: "random" },
];

const NATURAL_STATUS_RULES: { re: RegExp; status: (typeof STATUSES)[number]; exclude?: boolean }[] = [
  { re: /\b(?:not|no|exclude|excluding|without)\s+declined\b/gi, status: "Declined", exclude: true },
  { re: /\b(?:not|no|exclude|excluding|without)\s+agreed\b/gi, status: "Agreed", exclude: true },
  { re: /\b(?:not|no|exclude|excluding|without)\s+replied\b/gi, status: "Replied", exclude: true },
  { re: /\b(?:not|no|exclude|excluding|without)\s+negotiating\b/gi, status: "Negotiating", exclude: true },
  { re: /\b(?:dm\s+sent|awaiting\s+reply)\b/gi, status: "DM Sent" },
  { re: /\b(?:in\s+)?negotiating\b|\bin\s+negotiation\b|\bnegotiations?\b/gi, status: "Negotiating" },
  { re: /\b(?:agreed|closed\s+deals?)\b/gi, status: "Agreed" },
  { re: /\b(?:replied|responded)\b/gi, status: "Replied" },
  { re: /\bdeclined\b/gi, status: "Declined" },
  { re: /\bnew\s+creators?\b/gi, status: "New" },
];

export const emptyCreatorQuery = (raw = ""): ParsedCreatorQuery => ({
  raw,
  terms: [],
  excludeTerms: [],
  tiers: [],
  excludeTiers: [],
  statuses: [],
  excludeStatuses: [],
});

/** Bounded Levenshtein edit distance for lightweight typo correction against DB vocabulary. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 2) return 3;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length];
}

function correctTerm(term: string, vocabList: string[]): string | null {
  if (term.length < 4) return null;
  if (vocabList.includes(term)) return null;
  const maxDist = term.length >= 6 ? 2 : 1;
  let best: { word: string; dist: number } | null = null;
  for (const cand of vocabList) {
    if (cand.length < 3 || cand.includes(" ")) continue;
    const d = editDistance(term, cand);
    if (d > 0 && d <= maxDist && (!best || d < best.dist)) {
      best = { word: cand, dist: d };
    }
  }
  return best?.word ?? null;
}

function compactNum(n: number): string {
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${+(n / 1e3).toFixed(1)}k`;
  return String(n);
}

/** Build removable UI chips representing every parsed filter and sort option. */
export function chipsForQuery(parsed: ParsedCreatorQuery, sort?: QuerySort): FilterChip[] {
  const chips: FilterChip[] = [];
  for (const t of parsed.terms) chips.push({ id: `term:${t}`, key: "term", label: `Keyword: ${t}`, value: t });
  for (const t of parsed.excludeTerms) chips.push({ id: `exTerm:${t}`, key: "excludeTerm", label: `Exclude: ${t}`, value: t });
  for (const t of parsed.tiers) chips.push({ id: `tier:${t}`, key: "tier", label: `Tier: ${t}`, value: t });
  for (const t of parsed.excludeTiers) chips.push({ id: `exTier:${t}`, key: "excludeTier", label: `Exclude tier: ${t}`, value: t });
  for (const s of parsed.statuses) chips.push({ id: `status:${s}`, key: "status", label: `Status: ${s}`, value: s });
  for (const s of parsed.excludeStatuses) chips.push({ id: `exStatus:${s}`, key: "excludeStatus", label: `Not ${s}`, value: s });

  if (parsed.minFollowers !== undefined || parsed.maxFollowers !== undefined) {
    const lo = parsed.minFollowers !== undefined ? compactNum(parsed.minFollowers) : "0";
    const hi = parsed.maxFollowers !== undefined ? compactNum(parsed.maxFollowers) : "∞";
    chips.push({ id: "followers", key: "followers", label: `Followers: ${lo}–${hi}` });
  }
  if (parsed.minEngagement !== undefined || parsed.maxEngagement !== undefined) {
    const lo = parsed.minEngagement !== undefined ? `${parsed.minEngagement}%` : "0%";
    const hi = parsed.maxEngagement !== undefined ? `${parsed.maxEngagement}%` : "∞";
    chips.push({ id: "engagement", key: "engagement", label: `ER: ${lo}–${hi}` });
  }
  if (parsed.maxRate) {
    chips.push({
      id: "maxRate",
      key: "maxRate",
      label: `Max rate: ${compactNum(parsed.maxRate.amt)}${parsed.maxRate.cur ? ` ${parsed.maxRate.cur}` : ""}`,
    });
  }
  if (parsed.requireEmail !== undefined) chips.push({ id: "requireEmail", key: "requireEmail", label: parsed.requireEmail ? "Has email" : "No email" });
  if (parsed.requirePhone !== undefined) chips.push({ id: "requirePhone", key: "requirePhone", label: parsed.requirePhone ? "Has phone" : "No phone" });
  if (parsed.requireIg !== undefined) chips.push({ id: "requireIg", key: "requireIg", label: parsed.requireIg ? "Has IG" : "No IG" });
  if (parsed.contacted !== undefined) chips.push({ id: "contacted", key: "contacted", label: parsed.contacted ? "Already contacted" : "Uncontacted only" });
  if (sort) chips.push({ id: `sort:${sort}`, key: "sort", label: `Sort: ${sort}`, value: sort });
  return chips;
}

/** Remove one chip from a ParsedCreatorQuery + sort state (called when user clicks × on a pill). */
export function removeChipFromState(
  parsed: ParsedCreatorQuery,
  sort: QuerySort | undefined,
  chip: Pick<FilterChip, "key" | "value">,
): { parsed: ParsedCreatorQuery; sort?: QuerySort } {
  const next: ParsedCreatorQuery = {
    ...parsed,
    terms: [...parsed.terms],
    excludeTerms: [...parsed.excludeTerms],
    tiers: [...parsed.tiers],
    excludeTiers: [...parsed.excludeTiers],
    statuses: [...parsed.statuses],
    excludeStatuses: [...parsed.excludeStatuses],
  };
  let nextSort = sort;
  switch (chip.key) {
    case "term":
      next.terms = next.terms.filter((x) => x !== chip.value);
      break;
    case "excludeTerm":
      next.excludeTerms = next.excludeTerms.filter((x) => x !== chip.value);
      break;
    case "tier":
      next.tiers = next.tiers.filter((x) => x !== chip.value);
      break;
    case "excludeTier":
      next.excludeTiers = next.excludeTiers.filter((x) => x !== chip.value);
      break;
    case "status":
      next.statuses = next.statuses.filter((x) => x !== chip.value);
      break;
    case "excludeStatus":
      next.excludeStatuses = next.excludeStatuses.filter((x) => x !== chip.value);
      break;
    case "followers":
      delete next.minFollowers;
      delete next.maxFollowers;
      break;
    case "engagement":
      delete next.minEngagement;
      delete next.maxEngagement;
      break;
    case "maxRate":
      delete next.maxRate;
      break;
    case "requireEmail":
      delete next.requireEmail;
      break;
    case "requirePhone":
      delete next.requirePhone;
      break;
    case "requireIg":
      delete next.requireIg;
      break;
    case "contacted":
      delete next.contacted;
      break;
    case "sort":
      nextSort = undefined;
      break;
  }
  return { parsed: next, sort: nextSort };
}

function mergeCreatorQueries(prev: ParsedCreatorQuery, add: ParsedCreatorQuery, addToTerms: boolean): ParsedCreatorQuery {
  const uniq = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  return {
    raw: add.raw,
    terms: addToTerms ? uniq(prev.terms, add.terms) : add.terms.length ? add.terms : [...prev.terms],
    excludeTerms: uniq(prev.excludeTerms, add.excludeTerms),
    tiers: add.tiers.length ? [...add.tiers] : [...prev.tiers],
    excludeTiers: uniq(prev.excludeTiers, add.excludeTiers),
    statuses: add.statuses.length ? [...add.statuses] : [...prev.statuses],
    excludeStatuses: uniq(prev.excludeStatuses, add.excludeStatuses),
    minFollowers: add.minFollowers ?? prev.minFollowers,
    maxFollowers: add.maxFollowers ?? prev.maxFollowers,
    minEngagement: add.minEngagement ?? prev.minEngagement,
    maxEngagement: add.maxEngagement ?? prev.maxEngagement,
    maxRate: add.maxRate ?? prev.maxRate,
    requireEmail: add.requireEmail ?? prev.requireEmail,
    requirePhone: add.requirePhone ?? prev.requirePhone,
    requireIg: add.requireIg ?? prev.requireIg,
    contacted: add.contacted ?? prev.contacted,
  };
}

function extractSort(text: string): { rest: string; sort?: QuerySort } {
  let rest = text;
  let sort: QuerySort | undefined;
  for (const p of SORT_PATTERNS) {
    rest = rest.replace(p.re, () => {
      sort = p.sort;
      return " ";
    });
  }
  return { rest, sort };
}

function extractNaturalStatuses(text: string): { rest: string; statuses: string[]; excludeStatuses: string[] } {
  let rest = text;
  const statuses: string[] = [];
  const excludeStatuses: string[] = [];
  for (const rule of NATURAL_STATUS_RULES) {
    rest = rest.replace(rule.re, () => {
      const target = rule.exclude ? excludeStatuses : statuses;
      if (!target.includes(rule.status)) target.push(rule.status);
      return " ";
    });
  }
  return { rest, statuses, excludeStatuses };
}

function applySlotRemovals(text: string, prev: ParsedCreatorQuery, prevSort?: QuerySort) {
  let next = {
    ...prev,
    terms: [...prev.terms],
    excludeTerms: [...prev.excludeTerms],
    tiers: [...prev.tiers],
    excludeTiers: [...prev.excludeTiers],
    statuses: [...prev.statuses],
    excludeStatuses: [...prev.excludeStatuses],
  };
  let sort = prevSort;
  let touched = false;

  const rest = text.replace(/\b(?:remove|drop|clear|without)\s+([a-z0-9@._-]+)/gi, (full, word: string) => {
    const w = word.toLowerCase();
    if (w === "email") { delete next.requireEmail; touched = true; return " "; }
    if (w === "phone") { delete next.requirePhone; touched = true; return " "; }
    if (w === "budget" || w === "rate" || w === "price") { delete next.maxRate; touched = true; return " "; }
    if (w === "followers" || w === "follower") { delete next.minFollowers; delete next.maxFollowers; touched = true; return " "; }
    if (w === "er" || w === "engagement") { delete next.minEngagement; delete next.maxEngagement; touched = true; return " "; }
    if (w === "status") { next.statuses = []; next.excludeStatuses = []; touched = true; return " "; }
    if (w === "tier" || w === "tiers") { next.tiers = []; next.excludeTiers = []; touched = true; return " "; }
    if (w === "sort") { sort = undefined; touched = true; return " "; }
    if (next.terms.includes(w)) { next.terms = next.terms.filter((t) => t !== w); touched = true; return " "; }
    return full;
  });

  if (!touched) return null;
  return { rest: rest.trim(), parsed: next, sort };
}

function scoreIntent(
  rawLower: string,
  hasCreatorSignals: boolean,
  hasHandleLookup: boolean,
  hasClientMatch: boolean,
  hasPreviousCreators: boolean,
): { intent: ChatIntent; confidence: "high" | "medium" | "low"; alternatives?: { label: string; query: string }[] } {
  if (/^(?:reset|clear(?:\s+all)?|start\s+over|new\s+chat|new\s+search)$/.test(rawLower)) {
    return { intent: "reset", confidence: "high" };
  }
  if (/^(?:hi|hello|hey|help|\?|examples|commands)$/.test(rawLower) || /\b(?:what can you do|how do i use|show examples)\b/.test(rawLower)) {
    return { intent: "help", confidence: "high" };
  }

  const scores: Record<Exclude<ChatIntent, "help" | "reset">, number> = {
    needs_attention: 0,
    metrics: 0,
    briefs: 0,
    clients: 0,
    onboarding: 0,
    creator_lookup: 0,
    creators: 0,
  };

  const hasFuzzyCreatorWord = rawLower
    .split(/[^a-z0-9]+/)
    .some((w) => CREATOR_INTENT_WORDS.includes(w) || isFuzzyMatchIn(w, CREATOR_INTENT_WORDS));

  if (/\b(?:needs?\s+(?:attention|me|human)|escalat|paused|alerts?|stuck|urgent|issues?|problems?)\b/.test(rawLower)) scores.needs_attention += 10;
  if (/\b(?:dms?\s+today|sent\s+today|how\s+many\s+dms?|daily\s+cap|ig\s+cap|reply\s+rate|stats|kpi|metrics|pipeline|summary|automation\s+status|last\s+run|follow[\s-]?ups?\s+today)\b/.test(rawLower)) {
    scores.metrics += 10;
  }
  if (/\b(?:briefs?|campaigns?|shortlists?|awaiting\s+approval|pending\s+approval|cowork)\b/.test(rawLower)) scores.briefs += 9;
  if (/\b(?:onboarding|submitted\s+forms?|form\s+submissions?|unassigned\s+forms?|unassigned\s+submissions?|team\s+assignments?|which\s+team|teams)\b/.test(rawLower)) {
    scores.onboarding += 10;
  }
  if (/\b(?:clients?|brands?|requirements?|offer\s+brief|tier\s*rates?)\b/.test(rawLower)) {
    // Asking for creators/influencers "for a skincare brand" or with follower/budget filters is a creator search, not a client lookup
    if (hasFuzzyCreatorWord || hasCreatorSignals) scores.creators += 6;
    else scores.clients += 9;
  }
  if (hasClientMatch && !hasFuzzyCreatorWord && !/\b(?:shortlist|brief)\b/.test(rawLower)) scores.clients += 4;
  if (hasHandleLookup) scores.creator_lookup += 11;
  if (hasFuzzyCreatorWord || /\b(?:niche|niches|nano|micro|mid-?tier|macro|mega|uncontacted|not\s+contacted)\b/.test(rawLower)) {
    scores.creators += 9;
  }
  if (hasCreatorSignals) scores.creators += 6;
  if (hasPreviousCreators && /^(?:only|also|and|without|exclude|not|make\s+it|sort|order|under|above|over|<|>|-)/.test(rawLower)) {
    scores.creators += 7;
  }

  const ranked = (Object.entries(scores) as [Exclude<ChatIntent, "help" | "reset">, number][]).sort((a, b) => b[1] - a[1]);
  const [topIntent, topScore] = ranked[0];
  const secondScore = ranked[1]?.[1] ?? 0;

  if (topScore === 0) {
    // Fall back to creator keyword search if user typed words like "fitness dubai"
    return {
      intent: "creators",
      confidence: "low",
      alternatives: [
        { label: "Search creators", query: `find creators ${rawLower}` },
        { label: "Check attention items", query: "who needs attention?" },
        { label: "Today's stats", query: "dms today & reply rate" },
      ],
    };
  }
  if (topScore - secondScore <= 1 && secondScore >= 6) {
    return { intent: topIntent, confidence: "medium" };
  }
  return { intent: topIntent, confidence: "high" };
}

/**
 * Breaks down a natural-language query into an intent, structured filters, typo corrections,
 * and UI filter chips, optionally merging with multi-turn context.
 */
export function analyzeQuery(
  rawInput: string,
  context: ChatContext = {},
  vocab: QueryVocabulary = {},
): QueryAnalysis {
  const raw = rawInput.trim();
  const rawLower = raw.toLowerCase();

  // Handle explicit handle lookup: "@handle" or "status of @handle" / "check @handle"
  const handleMatch = raw.match(/(?:^|\s)@([a-z0-9._]{2,40})\b/i);
  const handleOnly = !!handleMatch && raw.replace(/@[a-z0-9._]+/gi, "").replace(/\b(?:status|of|check|find|show|info|about|creator|profile|lookup)\b/gi, "").trim() === "";

  // Check if user wants creators for a specific client by name
  const knownClients = (vocab.clientNames ?? []).map((c) => c.toLowerCase());
  const matchedClient = knownClients.find((c) => c.length >= 2 && new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(rawLower));

  // Pre-extract sort & natural statuses on a working string for creator filter parsing
  const { rest: afterSort, sort: detectedSort } = extractSort(normalizePhrases(raw));
  let working = afterSort;

  // Handle explicit removal in follow-up mode ("remove email", "drop dubai", "clear budget")
  let removedBase: { parsed: ParsedCreatorQuery; sort?: QuerySort } | null = null;
  if (context.lastIntent === "creators" && context.creatorQuery) {
    const r = applySlotRemovals(working, context.creatorQuery, context.sort);
    if (r) {
      removedBase = { parsed: r.parsed, sort: r.sort };
      working = r.rest;
    }
  }

  const { rest: afterStatus, statuses: natStatuses, excludeStatuses: natExcludeStatuses } = extractNaturalStatuses(working);
  const parsedRaw = parseCreatorQuery(afterStatus);

  // Merge natural statuses into parsedRaw
  for (const s of natStatuses) if (!parsedRaw.statuses.includes(s)) parsedRaw.statuses.push(s);
  for (const s of natExcludeStatuses) if (!parsedRaw.excludeStatuses.includes(s)) parsedRaw.excludeStatuses.push(s);

  // Clean conversational stop words out of parsedRaw.terms, apply synonyms & fuzzy DB vocabulary correction
  const vocabWords = [
    ...new Set([...(vocab.niches ?? []), ...(vocab.locations ?? []), ...(vocab.categories ?? [])].map((w) => w.toLowerCase().trim()).filter(Boolean)),
  ];
  const corrections: { from: string; to: string }[] = [];
  const cleanedTerms: string[] = [];

  for (const rawTerm of parsedRaw.terms) {
    const clean = rawTerm.replace(/^[,.;:!?]+|[,.;:!?]+$/g, "");
    if (!clean || STOP_WORDS.has(clean) || isFuzzyMatchIn(clean, NOISE_TYPO_WORDS)) continue;
    const syn = TERM_SYNONYMS[clean] ?? clean;
    const corrected = vocabWords.length ? correctTerm(syn, vocabWords) : null;
    const finalTerm = corrected ?? syn;
    if (corrected && corrected !== clean) corrections.push({ from: clean, to: corrected });
    if (!cleanedTerms.includes(finalTerm)) cleanedTerms.push(finalTerm);
  }
  parsedRaw.terms = cleanedTerms;

  const hasCreatorSignals =
    parsedRaw.tiers.length > 0 ||
    parsedRaw.excludeTiers.length > 0 ||
    parsedRaw.statuses.length > 0 ||
    parsedRaw.excludeStatuses.length > 0 ||
    parsedRaw.minFollowers !== undefined ||
    parsedRaw.maxFollowers !== undefined ||
    parsedRaw.minEngagement !== undefined ||
    parsedRaw.maxEngagement !== undefined ||
    parsedRaw.maxRate !== undefined ||
    parsedRaw.requireEmail !== undefined ||
    parsedRaw.requirePhone !== undefined ||
    parsedRaw.requireIg !== undefined ||
    parsedRaw.contacted !== undefined ||
    detectedSort !== undefined;

  const { intent, confidence, alternatives } = scoreIntent(
    rawLower,
    hasCreatorSignals,
    handleOnly,
    !!matchedClient,
    context.lastIntent === "creators",
  );

  const isRefinement =
    intent === "creators" &&
    context.lastIntent === "creators" &&
    !!context.creatorQuery &&
    (!!removedBase ||
      /^(?:only|also|and|without|exclude|not|make\s+it|add|sort|order|under|above|over|<|>|-)/.test(rawLower) ||
      /\binstead\b|\bonly\b/.test(rawLower) ||
      (hasCreatorSignals && parsedRaw.terms.length === 0));

  let finalParsed = parsedRaw;
  let finalSort = detectedSort;

  if (isRefinement) {
    const base = removedBase ? removedBase.parsed : context.creatorQuery!;
    const baseSort = removedBase ? removedBase.sort : context.sort;
    const addTerms = /^(?:also|and|add)\b/.test(rawLower);
    finalParsed = mergeCreatorQueries(base, parsedRaw, addTerms);
    finalSort = detectedSort ?? baseSort;
  }

  // Brief status extraction
  let briefStatus: QueryAnalysis["briefStatus"];
  if (intent === "briefs") {
    if (/awaiting|pending|approval/.test(rawLower)) briefStatus = "awaiting_approval";
    else if (/shortlisting|finding|active|running/.test(rawLower)) briefStatus = "shortlisting";
    else if (/\bnew\b|waiting/.test(rawLower)) briefStatus = "new";
    else if (/approved|sending/.test(rawLower)) briefStatus = "approved";
    else if (/failed|error/.test(rawLower)) briefStatus = "failed";
  }

  // Onboarding filter extraction
  let onboardingFilter: QueryAnalysis["onboardingFilter"];
  if (intent === "onboarding") {
    if (/\bunassigned\b/.test(rawLower)) onboardingFilter = "unassigned";
    else if (/\bassigned\b/.test(rawLower)) onboardingFilter = "assigned";
    else onboardingFilter = "all";
  }

  const chips = intent === "creators" ? chipsForQuery(finalParsed, finalSort) : [];

  return {
    raw,
    intent,
    confidence,
    isRefinement,
    parsed: finalParsed,
    sort: finalSort,
    handleQuery: handleMatch?.[1]?.toLowerCase(),
    briefStatus,
    onboardingFilter,
    clientNameHint: matchedClient,
    cleanTerms: finalParsed.terms,
    corrections,
    chips,
    alternatives,
  };
}
