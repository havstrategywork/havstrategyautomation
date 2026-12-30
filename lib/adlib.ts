import type { Reach } from "./adIntel.ts";
// Pure helpers for the competitor study: Meta Ad Library API rows -> our ad shape, tolerant JSON from the model, and the digest the strategy prompt is given.
export type AdLibRow = { id: string; page_name?: string; ad_creative_bodies?: string[]; ad_creative_link_titles?: string[]; ad_creative_link_captions?: string[]; ad_delivery_start_time?: string; ad_delivery_stop_time?: string; ad_snapshot_url?: string;
  target_ages?: string[]; target_gender?: string; target_locations?: { name?: string; type?: string; excluded?: boolean }[]; eu_total_reach?: number; age_country_gender_reach_breakdown?: unknown; beneficiary_payers?: { payer?: string }[] };
export const ADLIB_FIELDS = "id,page_name,ad_creative_bodies,ad_creative_link_titles,ad_creative_link_captions,ad_delivery_start_time,ad_delivery_stop_time,ad_snapshot_url";
// UK/EU transparency fields: who the ad was targeted/shown to. Empty for ads delivered elsewhere. Asked for separately so a field Meta renames can't break the basic pull.
export const ADLIB_TARGETING = ",target_ages,target_gender,target_locations,eu_total_reach,age_country_gender_reach_breakdown,beneficiary_payers";

// ShortsIntel /v1/ads/search items (https://www.shortsintel.com/docs). Targeting isn't published for commercial Meta ads, so only the countries an ad ran in are kept as reach.
export type SiItem = { id: string; media_type?: string; is_active?: boolean; advertiser?: { id?: string; name?: string };
  creative?: { versions?: { headline?: string; body?: string; cta?: string; link_url?: string }[] };
  delivery?: { first_shown?: string; is_active?: boolean; countries?: string[] } };
export function fromShortsIntel(items: SiItem[], competitor: string) {
  return items.filter((i) => i.id && isPageOf(i.advertiser?.name, competitor)).map((i) => {
    const v = i.creative?.versions?.[0], c = i.delivery?.countries;
    return { extId: i.id, copy: v?.body ?? "", headline: v?.headline, cta: v?.cta, landingUrl: v?.link_url, format: i.media_type, startedAt: i.delivery?.first_shown,
      active: i.delivery?.is_active ?? i.is_active ?? true, reach: c?.length ? { locations: c } : undefined };
  });
}

/** The parts of a ShortsIntel Ad Breakdown worth giving the strategist, each cut to `cap` chars of JSON so the prompt stays small. */
export function breakdownDigest(b: Record<string, unknown> | null | undefined, cap = 1800): string {
  if (!b) return "";
  const keys = ["snapshot", "messaging", "funnel", "hook_bank", "concepts", "creator_programme", "gaps", "warnings"];
  return keys.filter((k) => b[k] != null).map((k) => `### ${k}\n${JSON.stringify(b[k]).slice(0, cap)}`).join("\n");
}

const norm = (s = "") => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Search results are keyword matches: keep only ads whose Page name is the competitor's (either name contains the other), so "Acme" doesn't pull "Acme Plumbing". */
export const isPageOf = (pageName: string | undefined, competitor: string) => { const a = norm(pageName), b = norm(competitor); return !!a && !!b && (a.includes(b) || b.includes(a)); };

/** Is this ad account the project's own? By name, or by the legal entity the KT states (brand "Seore" runs ads from "Koal Cosmetics Ad Account"). */
export function isOwnAccount(account: string, project: string, context: string) {
  const first = norm(account.trim().split(/\s+/)[0]), legal = context.match(/legal (?:entity|name)\s*:(.*)/i)?.[1] ?? "";
  return isPageOf(account, project) || (first.length >= 4 && legal.toLowerCase().split(/[^a-z0-9]+/).includes(first));
}

export function reachOf(r: AdLibRow): Reach | undefined {
  const loc = (r.target_locations ?? []).filter((l) => l.name && !l.excluded).map((l) => l.name!);
  const reach: Reach = { ages: r.target_ages?.length ? `${r.target_ages[0]}-${r.target_ages[r.target_ages.length - 1]}` : undefined, gender: r.target_gender, locations: loc.length ? loc : undefined, euReach: r.eu_total_reach, byAgeGenderCountry: r.age_country_gender_reach_breakdown, payer: r.beneficiary_payers?.[0]?.payer };
  return Object.values(reach).some((v) => v !== undefined) ? reach : undefined;
}

export function fromAdLib(rows: AdLibRow[], competitor: string) {
  return rows.filter((r) => r.id && isPageOf(r.page_name, competitor)).map((r) => ({
    extId: r.id, copy: r.ad_creative_bodies?.[0] ?? "", headline: r.ad_creative_link_titles?.[0], mediaUrl: r.ad_snapshot_url,
    startedAt: r.ad_delivery_start_time, active: !r.ad_delivery_stop_time, reach: reachOf(r), // the library doesn't say video/image for these fields: format stays "other", not guessed
  }));
}

// The client's OWN ad account (Marketing API insights). Meta gives these only for accounts the token can access, never for competitors.
export type OwnRow = { ad_name?: string; age?: string; gender?: string; region?: string; spend?: string; impressions?: string; reach?: string; frequency?: string; inline_link_clicks?: string;
  actions?: { action_type: string; value: string }[]; purchase_roas?: { value: string }[] };
/** One compact line per insight row; CTR and CPC are link-click based. */
export function ownLine(r: OwnRow): string {
  const n = (v?: string) => Number(v ?? 0), spend = n(r.spend), impr = n(r.impressions), clicks = n(r.inline_link_clicks);
  const act = (t: string) => n(r.actions?.find((a) => a.action_type === t)?.value);
  return [[r.ad_name, r.age, r.gender, r.region].filter(Boolean).join(" ") || "total", `spend ${spend.toFixed(0)}`, `impressions ${impr}`, r.reach && `reach ${r.reach}`,
    r.frequency && `frequency ${n(r.frequency).toFixed(2)}`, impr && `link CTR ${(clicks / impr * 100).toFixed(2)}%`, clicks && `CPC ${(spend / clicks).toFixed(2)}`,
    !r.region && `add to cart ${act("add_to_cart")}`, !r.region && `purchases ${act("purchase")}`, // Meta gives no website conversions by region: printing 0 would be false
    r.purchase_roas?.[0] && `ROAS ${n(r.purchase_roas[0].value).toFixed(2)}`].filter(Boolean).join(", ");
}

/** The first {...} in a model reply (it may wrap JSON in prose or a code fence). null if there is none or it doesn't parse. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { const v = JSON.parse(text.slice(a, b + 1)); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}

export type Plan = { brand: string; sells: string; audience: string; countries: string[]; competitors: { name: string; why: string; searchTerm: string; fromKT: boolean }[] };
/** Validates the model's plan: at most 5 competitors, deduped, 2-letter country codes (default IN). Anything unusable gives null. */
export function toPlan(o: Record<string, unknown> | null): Plan | null {
  if (!o || !Array.isArray(o.competitors)) return null;
  const seen = new Set<string>();
  const competitors = (o.competitors as Record<string, unknown>[]).flatMap((c) => {
    const name = String(c?.name ?? "").trim();
    if (!name || seen.has(name.toLowerCase())) return [];
    seen.add(name.toLowerCase());
    return [{ name, why: String(c.why ?? "").slice(0, 200), searchTerm: String(c.searchTerm ?? name).trim() || name, fromKT: c.fromKT === true }];
  }).slice(0, 5);
  if (!competitors.length) return null;
  const countries = (Array.isArray(o.countries) ? o.countries : []).map((c) => String(c).toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)).slice(0, 5);
  return { brand: String(o.brand ?? ""), sells: String(o.sells ?? "").slice(0, 300), audience: String(o.audience ?? "").slice(0, 300), countries: countries.length ? countries : ["IN"], competitors };
}
