import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { upsertClient } from "@/lib/clients";

async function GETHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const u = new URL(req.url).searchParams;
  const page = u.get("page") ? Number(u.get("page")) : undefined;
  const limit = u.get("limit") ? Number(u.get("limit")) : undefined;
  const query = (await db()).clients.find();
  if (page && limit) {
    return Response.json(await query.skip((page - 1) * limit).limit(limit).toArray());
  }
  return Response.json(await query.toArray());
}

// Upserts by name (case-insensitive), changing only the fields you send. Safe to call for every new requirement.
// Fields: niches, related, locations, minFollowers, maxFollowers, maxRate, tierRates, notes, offer, dmTemplate, followUpTemplate, weights.
async function POSTHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  try { return Response.json(await upsertClient(await req.json())); }
  catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
}
export const GET = logged(GETHandler);
export const POST = logged(POSTHandler);
