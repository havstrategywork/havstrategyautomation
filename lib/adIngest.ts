import { db } from "./db";
import { adHash, day, toFormat, type AdIn } from "./adIntel";

/** Records what a source observed for ONE competitor: upserts each ad, writes today's snapshot, and (complete) marks its other ads from this source inactive.
 *  Used by POST /api/ads/ingest and by the study runner, so both write identically. */
export async function ingestAds(name: string, source: string, list: AdIn[], opts: { project?: string; complete?: boolean } = {}) {
  const { competitors, ads, adSnapshots } = await db();
  const lower = name.toLowerCase(), now = new Date(), today = day(now), project = (opts.project ?? "").trim();
  await competitors.updateOne({ nameLower: lower }, { $setOnInsert: { name, nameLower: lower, createdAt: now }, ...(project && { $addToSet: { projects: project } }) }, { upsert: true });
  const comp = (await competitors.findOne({ nameLower: lower }))!;
  let added = 0, updated = 0, skipped = 0;
  const seen: string[] = [];
  for (const a of list) {
    const extId = String(a?.extId ?? "").trim();
    if (!extId) { skipped++; continue; }
    seen.push(extId);
    const active = a.active !== false, started = a.startedAt ? new Date(a.startedAt) : undefined;
    const fields = {
      copy: a.copy ?? "", headline: a.headline, cta: a.cta, format: toFormat(a.format), mediaUrl: a.mediaUrl, landingUrl: a.landingUrl,
      hash: adHash(a.copy, a.headline), ...(started && !isNaN(+started) && { startedAt: started }), active, lastSeen: now, ...(a.engagement && { engagement: a.engagement }), ...(a.reach && { reach: a.reach }),
    };
    const r = await ads.findOneAndUpdate({ competitorId: comp._id!, source, extId }, { $set: fields, $setOnInsert: { competitorId: comp._id!, source, extId, firstSeen: now } }, { upsert: true, returnDocument: "before", projection: { _id: 1 } });
    r ? updated++ : added++;
    const id = r?._id ?? (await ads.findOne({ competitorId: comp._id!, source, extId }, { projection: { _id: 1 } }))!._id;
    await adSnapshots.updateOne({ adId: id, day: today }, { $set: { at: now, active, engagement: a.engagement } }, { upsert: true });
  }
  let closed = 0;
  if (opts.complete) closed = (await ads.updateMany({ competitorId: comp._id!, source, active: true, extId: { $nin: seen } }, { $set: { active: false } })).modifiedCount;
  return { competitor: comp.name, added, updated, skipped, markedInactive: closed };
}
