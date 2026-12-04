import type { Client, Creator } from "./db";
import { STATUSES, TIERS, tierOf } from "./fields.ts";
import { parseMoney } from "./money.ts";
import { score } from "./score.ts";

export type QuerySort = "relevance" | "score" | "followers" | "engagement" | "recent" | "random";
export type MatchMode = "all" | "any";

export type ParsedCreatorQuery = {
  raw: string;
  terms: string[];
  excludeTerms: string[];
  tiers: string[];
  excludeTiers: string[];
  minFollowers?: number;
  maxFollowers?: number;
  minEngagement?: number;
  maxEngagement?: number;
  maxRate?: { amt: number; cur: string | null };
  requireEmail?: boolean;
  requirePhone?: boolean;
  requireIg?: boolean;
  contacted?: boolean;
  statuses: string[];
  excludeStatuses: string[];
};

const MULT: Record<string, number> = { k: 1e3, l: 1e5, lac: 1e5, lakh: 1e5, m: 1e6 };
const NUM_PART = "([\\d,]*\\.?\\d+)\\s*(k|lakh|lac|l|m)?";
const CUR_PAT = "(₹|rs\\.?|inr|aed|usd|\\$|€|eur|£|gbp)";
const STATUS_MAP = new Map<string, string>(STATUSES.map((s) => [s.toLowerCase(), s]));
const TIER_MAP = new Map<string, string>([
  ...TIERS.map((t) => [t.toLowerCase(), t] as const),
  ["midtier", "Mid-tier"],
  ["mid", "Mid-tier"],
]);

/** Parse compact follower/number strings like "10k", "1.5m", "2 lakh", "25,000". */
export function parseCompactNumber(raw: string): number | null {
  const m = new RegExp(`^\\s*${NUM_PART}\\s*$`, "i").exec(raw);
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(base)) return null;
  const factor = MULT[(m[2] ?? "").toLowerCase()] ?? 1;
  return Math.round(base * factor);
}

const hasScaleOrLarge = (raw: string, n: number | null) =>
  n !== null && (/[klm]|lac|lakh/i.test(raw) || n >= 500);

/** Extract structured filters (tiers, followers, engagement, rate, contact/status flags, negations) + remaining text terms. */
export function parseCreatorQuery(rawInput = ""): ParsedCreatorQuery {
  const raw = rawInput.trim();
  const out: ParsedCreatorQuery = {
    raw,
    terms: [],
    excludeTerms: [],
    tiers: [],
    excludeTiers: [],
    statuses: [],
    excludeStatuses: [],
  };
  if (!raw) return out;

  let rest = ` ${raw} `;
  const consume = (re: RegExp, fn: (m: string[]) => boolean | void) => {
    rest = rest.replace(re, (...args) => {
      const full = String(args[0]);
      const groups = args.slice(0, -2).map((v) => (v == null ? "" : String(v)));
      return fn(groups) === false ? full : " ";
    });
  };

  // 1. Explicit contact & outreach flags
  consume(/\b(?:with|has)\s+(?:an?\s+)?emails?\b|\bemail\s*:\s*(?:yes|true|1)\b/gi, () => { out.requireEmail = true; });
  consume(/\b(?:no|without|missing)\s+emails?\b|\bemail\s*:\s*(?:no|false|0)\b/gi, () => { out.requireEmail = false; });
  consume(/\b(?:with|has)\s+(?:a\s+)?(?:phone|whatsapp|number)\b|\bphone\s*:\s*(?:yes|true|1)\b/gi, () => { out.requirePhone = true; });
  consume(/\b(?:no|without|missing)\s+(?:phone|whatsapp)\b|\bphone\s*:\s*(?:no|false|0)\b/gi, () => { out.requirePhone = false; });
  consume(/\b(?:with|has)\s+(?:an?\s+)?(?:ig|instagram|handle)\b|\big\s*:\s*(?:yes|true|1)\b/gi, () => { out.requireIg = true; });
  consume(/\b(?:no|without|missing)\s+(?:ig|instagram|handle)\b|\big\s*:\s*(?:no|false|0)\b/gi, () => { out.requireIg = false; });

  consume(/\b(?:not\s+contacted|uncontacted|never\s+contacted)\b/gi, () => { out.contacted = false; });
  consume(/\b(?:already\s+contacted|contacted)\b/gi, () => { out.contacted = true; });
  consume(/\bnot\s+declined\b/gi, () => {
    if (!out.excludeStatuses.includes("Declined")) out.excludeStatuses.push("Declined");
  });

  // 2. Status operators: status:replied, -status:declined, status:"dm sent"
  consume(/(-?)status\s*:\s*(?:"([^"]+)"|([^\s]+))/gi, (m) => {
    const canon = STATUS_MAP.get((m[2] || m[3] || "").trim().toLowerCase());
    if (!canon) return false;
    const target = m[1] === "-" ? out.excludeStatuses : out.statuses;
    if (!target.includes(canon)) target.push(canon);
  });

  // 3. Budget / rate ceiling with currency, e.g. "under 15k INR", "<=800 USD", "max ₹20k"
  const moneyRe1 = new RegExp(`(?:under|below|max|<=|<)\\s*(${CUR_PAT}\\s*${NUM_PART}|${NUM_PART}\\s*${CUR_PAT})`, "gi");
  consume(moneyRe1, (m) => {
    const parsed = parseMoney(m[1]);
    if (!parsed) return false;
    out.maxRate = parsed;
  });
  const moneyRe2 = new RegExp(`(?:budget|rate)\\s*(?:<=|<|:)\\s*(${CUR_PAT}?\\s*${NUM_PART}\\s*${CUR_PAT}?)`, "gi");
  consume(moneyRe2, (m) => {
    const rawAmt = (m[1] ?? "").trim();
    const withCur = parseMoney(rawAmt);
    if (withCur) { out.maxRate = withCur; return; }
    const amt = parseCompactNumber(rawAmt);
    if (amt !== null) { out.maxRate = { amt, cur: null }; return; }
    return false;
  });

  // 4. Engagement rate: ">3%", ">=4.5%", "3%+", "er>3", "er 3-6%", "engagement >= 4"
  consume(/\b(?:er|engagement(?:\s+rate)?)\s*(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*%?/gi, (m) => {
    out.minEngagement = Number(m[1]);
    out.maxEngagement = Number(m[2]);
  });
  consume(/(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*%/gi, (m) => {
    out.minEngagement = Number(m[1]);
    out.maxEngagement = Number(m[2]);
  });
  consume(/\b(?:er|engagement(?:\s+rate)?)\s*(?:>=|>|min|\+)?\s*(\d+(?:\.\d+)?)\s*(?:%|\+)?/gi, (m) => {
    out.minEngagement = Number(m[1]);
  });
  consume(/\b(?:er|engagement(?:\s+rate)?)\s*(?:<=|<|max)\s*(\d+(?:\.\d+)?)\s*%?/gi, (m) => {
    out.maxEngagement = Number(m[1]);
  });
  consume(/(?:>=|>)\s*(\d+(?:\.\d+)?)\s*%|(\d+(?:\.\d+)?)\s*%\s*\+/gi, (m) => {
    out.minEngagement = Number(m[1] || m[2]);
  });
  consume(/(?:<=|<)\s*(\d+(?:\.\d+)?)\s*%/gi, (m) => {
    out.maxEngagement = Number(m[1]);
  });

  // 5. Follower ranges & bounds: "10k-50k", "10k to 50k", ">20k", "under 50k"
  const rangeRe = new RegExp(`(${NUM_PART})\\s*(?:-|–|\\.\\.|\\bto\\b)\\s*(${NUM_PART})`, "gi");
  consume(rangeRe, (m) => {
    const aRaw = m[1], bRaw = m[4];
    const a = parseCompactNumber(aRaw), b = parseCompactNumber(bRaw);
    if (!hasScaleOrLarge(aRaw, a) && !hasScaleOrLarge(bRaw, b)) return false;
    if (a === null || b === null) return false;
    out.minFollowers = Math.min(a, b);
    out.maxFollowers = Math.max(a, b);
  });
  const minFolRe = new RegExp(`(?:>=|>|above|over|min)\\s*(${NUM_PART})`, "gi");
  consume(minFolRe, (m) => {
    const n = parseCompactNumber(m[1]);
    if (!hasScaleOrLarge(m[1], n)) return false;
    out.minFollowers = Math.max(out.minFollowers ?? 0, n!);
  });
  const maxFolRe = new RegExp(`(?:<=|<|under|below|max)\\s*(${NUM_PART})`, "gi");
  consume(maxFolRe, (m) => {
    const n = parseCompactNumber(m[1]);
    if (!hasScaleOrLarge(m[1], n)) return false;
    out.maxFollowers = Math.min(out.maxFollowers ?? Infinity, n!);
  });

  // 6. Tokenize quoted phrases, -negations, tier words, and plain keywords
  const tokenRe = /(-?"[^"]+"|\S+)/g;
  for (const m of rest.matchAll(tokenRe)) {
    let tok = m[1].trim();
    if (!tok) continue;
    const neg = tok.startsWith("-");
    if (neg) tok = tok.slice(1);
    if (tok.startsWith('"') && tok.endsWith('"') && tok.length >= 2) tok = tok.slice(1, -1).trim();
    if (!tok) continue;

    const lower = tok.toLowerCase();
    const tierMatch = lower.match(/^tier:(.+)$/);
    const tierCanon = TIER_MAP.get(tierMatch ? tierMatch[1] : lower);
    if (tierCanon) {
      const target = neg ? out.excludeTiers : out.tiers;
      if (!target.includes(tierCanon)) target.push(tierCanon);
      continue;
    }

    if (neg) {
      const statusCanon = STATUS_MAP.get(lower);
      if (statusCanon) {
        if (!out.excludeStatuses.includes(statusCanon)) out.excludeStatuses.push(statusCanon);
        continue;
      }
      const cleanNeg = lower.replace(/^@/, "");
      if (cleanNeg && !out.excludeTerms.includes(cleanNeg)) out.excludeTerms.push(cleanNeg);
      continue;
    }

    const cleanTerm = lower.replace(/^@/, "");
    if (cleanTerm && !out.terms.includes(cleanTerm)) out.terms.push(cleanTerm);
  }

  return out;
}

type FieldEntry = { label: string; text: string; weight: number; tags?: string[] };

function creatorFields(c: Creator): FieldEntry[] {
  return [
    { label: "handle", text: (c.igHandle ?? "").toLowerCase(), weight: 10 },
    { label: "name", text: (c.name ?? "").toLowerCase(), weight: 8 },
    { label: "niches", text: (c.niches ?? []).join(" ").toLowerCase(), weight: 9, tags: (c.niches ?? []).map((n) => n.toLowerCase()) },
    { label: "location", text: (c.location ?? "").toLowerCase(), weight: 7 },
    { label: "category", text: (c.igCategory ?? "").toLowerCase(), weight: 6 },
    { label: "bio", text: (c.notes ?? "").toLowerCase(), weight: 5 },
    { label: "email", text: (c.email ?? "").toLowerCase(), weight: 4 },
    { label: "collab", text: (c.collab?.notes ?? "").toLowerCase(), weight: 3 },
    { label: "outreach", text: [c.outreachNotes ?? "", c.response ?? "", c.source ?? "", c.contactSource ?? ""].join(" ").toLowerCase(), weight: 2 },
  ];
}

export type CreatorMatch = {
  creator: Creator;
  relevance: number;
  matchedIn: string[];
  score: number | null;
};

/** Evaluates one creator against parsed query + optional external filters. Returns null if excluded. */
export function matchCreator(
  c: Creator,
  parsed: ParsedCreatorQuery,
  opts: { matchMode?: MatchMode; status?: string; tier?: string; niche?: string; client?: Client | null; minScore?: number } = {},
): CreatorMatch | null {
  const status = c.status ?? "New";
  const tier = tierOf(c.followers ?? 0);

  if (opts.status && status !== opts.status) return null;
  if (opts.tier && tier !== opts.tier) return null;
  if (opts.niche && !(c.niches ?? []).some((n) => n.toLowerCase() === opts.niche!.toLowerCase())) return null;

  if (parsed.statuses.length && !parsed.statuses.includes(status)) return null;
  if (parsed.excludeStatuses.includes(status)) return null;
  if (parsed.tiers.length && !parsed.tiers.includes(tier)) return null;
  if (parsed.excludeTiers.includes(tier)) return null;

  if (parsed.minFollowers !== undefined && (c.followers ?? 0) < parsed.minFollowers) return null;
  if (parsed.maxFollowers !== undefined && (c.followers ?? 0) > parsed.maxFollowers) return null;

  if (parsed.minEngagement !== undefined && (c.engagementRate == null || c.engagementRate < parsed.minEngagement)) return null;
  if (parsed.maxEngagement !== undefined && (c.engagementRate == null || c.engagementRate > parsed.maxEngagement)) return null;

  if (parsed.maxRate) {
    const quote = parseMoney(c.agreedRate ?? c.quotedRate);
    if (quote && (parsed.maxRate.cur === null || quote.cur === parsed.maxRate.cur) && quote.amt > parsed.maxRate.amt) {
      return null;
    }
  }

  if (parsed.requireEmail === true && !c.email) return null;
  if (parsed.requireEmail === false && !!c.email) return null;
  if (parsed.requirePhone === true && !c.phone) return null;
  if (parsed.requirePhone === false && !!c.phone) return null;
  if (parsed.requireIg === true && !c.igHandle) return null;
  if (parsed.requireIg === false && !!c.igHandle) return null;

  if (parsed.contacted === true && !c.dmSentAt) return null;
  if (parsed.contacted === false && (!!c.dmSentAt || status !== "New")) return null;

  const clientScore = opts.client ? score(c, opts.client) : null;
  if (opts.client && opts.minScore && (clientScore ?? 0) < opts.minScore) return null;

  const fields = creatorFields(c);
  if (parsed.excludeTerms.some((ex) => fields.some((f) => f.text.includes(ex)))) return null;

  const matchedIn = new Set<string>();
  let matchedCount = 0;
  let weightSum = 0;

  for (const term of parsed.terms) {
    let bestWeight = 0;
    for (const f of fields) {
      if (!f.text) continue;
      if (f.text.includes(term) || (term.length >= 5 && f.text.replace(/\s+/g, "").includes(term))) {
        matchedIn.add(f.label);
        const exact = f.label === "handle" ? f.text === term : f.tags ? f.tags.includes(term) : false;
        bestWeight = Math.max(bestWeight, exact ? f.weight * 1.25 : f.weight);
      }
    }
    if (bestWeight > 0) {
      matchedCount++;
      weightSum += bestWeight;
    } else if ((opts.matchMode ?? "all") === "all") {
      return null;
    }
  }

  if (parsed.terms.length > 0 && matchedCount === 0) return null;

  let relevance = 100;
  if (parsed.terms.length > 0) {
    const coverage = matchedCount / parsed.terms.length;
    const avgWeight = weightSum / parsed.terms.length; // ~2..12.5
    const strength = Math.min(1, avgWeight / 10);
    relevance = Math.round(coverage * 60 + strength * 40);
  }

  return { creator: c, relevance, matchedIn: [...matchedIn], score: clientScore };
}

function hashSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic Fisher-Yates shuffle for a given seed, so paginated random views stay stable. */
export function seededShuffle<T>(items: readonly T[], seed: string | number): T[] {
  const out = [...items];
  const rand = mulberry32(hashSeed(String(seed)));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function queryCreators(
  creators: readonly Creator[],
  opts: {
    q?: string;
    matchMode?: MatchMode;
    status?: string;
    tier?: string;
    niche?: string;
    client?: Client | null;
    minScore?: number;
    sort?: QuerySort;
    seed?: string | number;
  } = {},
) {
  const parsed = parseCreatorQuery(opts.q ?? "");
  const matches: CreatorMatch[] = [];
  for (const c of creators) {
    const m = matchCreator(c, parsed, opts);
    if (m) matches.push(m);
  }

  const sort: QuerySort = opts.sort ?? (opts.client ? "score" : parsed.terms.length ? "relevance" : "recent");
  let seed = opts.seed != null && String(opts.seed).trim() ? String(opts.seed).trim() : undefined;
  let ordered: CreatorMatch[];

  if (sort === "random") {
    seed ??= String(Math.floor(100000 + Math.random() * 900000));
    ordered = seededShuffle(matches, seed);
  } else {
    ordered = [...matches].sort((a, b) => {
      if (sort === "score" && opts.client) return (b.score ?? 0) - (a.score ?? 0) || b.relevance - a.relevance;
      if (sort === "followers") return (b.creator.followers ?? 0) - (a.creator.followers ?? 0);
      if (sort === "engagement") return (b.creator.engagementRate ?? -1) - (a.creator.engagementRate ?? -1);
      if (sort === "recent") return +new Date(b.creator.createdAt ?? 0) - +new Date(a.creator.createdAt ?? 0);
      return b.relevance - a.relevance || (b.creator.engagementRate ?? 0) - (a.creator.engagementRate ?? 0) || (b.creator.followers ?? 0) - (a.creator.followers ?? 0);
    });
  }

  return { parsed, sort, seed, matches: ordered };
}
