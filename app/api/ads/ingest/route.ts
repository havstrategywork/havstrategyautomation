import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { ingestAds } from "@/lib/adIngest";

// Any source (licensed provider, script, manual export) pushes what it observed for ONE competitor:
//   { competitor: "Brand A" (auto-created), project?: "Michri" (our client it competes with), source: "bigspy", complete?: true, ads: [{ extId, copy, headline?, cta?, format?, mediaUrl?, landingUrl?, startedAt?, active?, engagement? }] }
// Each call records a daily snapshot per ad (the history that makes longevity/repetition real). `complete: true` = the list is everything active
// right now, so this competitor's other ads from this source are marked inactive; leave it off for partial pulls.
async function POSTHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const b = await req.json().catch(() => null);
  const name = String(b?.competitor ?? "").trim(), source = String(b?.source ?? "").trim();
  if (!name || !source || !Array.isArray(b?.ads)) return Response.json({ error: "competitor, source and ads[] are required" }, { status: 400 });
  return Response.json(await ingestAds(name, source, b.ads, { project: b.project, complete: b.complete === true }));
}
export const POST = logged(POSTHandler);
