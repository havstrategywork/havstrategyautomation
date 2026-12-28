import { createHash } from "node:crypto";
import type { ObjectId } from "mongodb";

// Competitor ad intelligence. Provider-agnostic: any source (licensed provider API, a worker, a manual export) pushes normalized ads to /api/ads/ingest.
// We only store what a source actually observed. Spend, impressions, CTR, CPC and ROAS of competitors are NOT knowable, so nothing here estimates them.
export type Format = "video" | "image" | "carousel" | "other";
// What the Ad Library itself reports about who an ad was shown to. Only UK/EU-delivered ads carry it; elsewhere it stays empty (never guessed).
export type Reach = { ages?: string; gender?: string; locations?: string[]; euReach?: number; byAgeGenderCountry?: unknown; payer?: string };
export type Engagement = { likes?: number; comments?: number; shares?: number };
export type Study = {
  _id?: ObjectId; project: string; context: string; hasMom: boolean;      // context = KT + MoM text read from Notion when the study was started
  status: "new" | "running" | "done" | "failed"; createdAt: Date; updatedAt: Date; runs: number;
  competitors?: string[]; strategy?: string; note?: string; breakdown?: unknown; // breakdown = ShortsIntel's analysis of the competitors' creatives (personas, pain points, hooks, offers, funnel)
};
export type Competitor = { _id?: ObjectId; name: string; nameLower: string; projects?: string[]; pageIds?: string[]; website?: string; industry?: string; countries?: string[]; createdAt: Date };
export type Ad = {
  _id?: ObjectId; competitorId: ObjectId; source: string; extId: string;
  copy: string; headline?: string; cta?: string; format: Format; mediaUrl?: string; landingUrl?: string;
  hash: string;              // normalized copy+headline: same hash = the same creative re-run or lightly varied
  reach?: Reach;
  startedAt?: Date;          // start date as reported by the source
  firstSeen: Date; lastSeen: Date; active: boolean; engagement?: Engagement;
};
export type AdSnapshot = { _id?: ObjectId; adId: ObjectId; day: string; at: Date; active: boolean; engagement?: Engagement };
export type AdIn = { extId: string; copy?: string; headline?: string; cta?: string; format?: string; mediaUrl?: string; landingUrl?: string; startedAt?: string; active?: boolean; engagement?: Engagement; reach?: Reach };

const FORMATS: Format[] = ["video", "image", "carousel"];
export const toFormat = (f?: string): Format => (FORMATS as string[]).includes((f ?? "").toLowerCase()) ? (f!.toLowerCase() as Format) : "other";
export const day = (d = new Date()) => d.toISOString().slice(0, 10);
export const adHash = (copy = "", headline = "") => createHash("sha1").update(`${copy} ${headline}`.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()).digest("hex").slice(0, 16);
const DAY = 86400_000;
/** Days the ad has been observed running: from the source's start date (else our first sighting) to the last sighting. */
export const longevityDays = (a: Pick<Ad, "startedAt" | "firstSeen" | "lastSeen">) => Math.max(0, Math.round((+a.lastSeen - +(a.startedAt ?? a.firstSeen)) / DAY));
const eng = (e?: Engagement) => (e?.likes ?? 0) + 2 * (e?.comments ?? 0) + 3 * (e?.shares ?? 0);

/**
 * Creative Intelligence Score, 0-100. A ranking for "which ads to study first", NOT performance: a 90-day ad is not necessarily profitable.
 * Weights from the brief: longevity 25, repetition 20, engagement 20 (landing page 20 and offer strength 15 arrive with the AI/landing phase).
 * Missing signals are left out and the rest re-weighted, and `basis` says which were used.
 */
export function scoreAds(ads: Ad[]) {
  const reps = new Map<string, number>(), key = (a: Ad) => `${a.competitorId}:${a.hash}`;
  for (const a of ads) reps.set(key(a), (reps.get(key(a)) ?? 0) + 1);
  const withEng = ads.filter((a) => a.engagement).map((a) => eng(a.engagement)).sort((x, y) => x - y);
  return ads.map((a) => {
    const parts: [string, number, number][] = [["longevity", 25, Math.min(1, longevityDays(a) / 60)], ["repetition", 20, Math.min(1, ((reps.get(key(a)) ?? 1) - 1) / 4)]];
    if (a.engagement && withEng.length > 1) parts.push(["engagement", 20, withEng.filter((v) => v <= eng(a.engagement)).length / withEng.length]);
    const w = parts.reduce((s, p) => s + p[1], 0);
    return { ad: a, variants: reps.get(key(a)) ?? 1, days: longevityDays(a), score: Math.round(parts.reduce((s, p) => s + p[1] * p[2], 0) / w * 100), basis: parts.map((p) => p[0]) };
  }).sort((x, y) => y.score - x.score);
}
