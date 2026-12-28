import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";

// Competitor registry. POST upserts by name (case-insensitive) and changes only the fields you send:
// { name, pageIds?: string[], website?, industry?, countries?: string[] }
async function GETHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  return Response.json(await (await db()).competitors.find().sort({ nameLower: 1 }).toArray());
}
async function POSTHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const b = await req.json().catch(() => null);
  const name = String(b?.name ?? "").trim();
  if (!name) return Response.json({ error: "name is required" }, { status: 400 });
  const set: Record<string, unknown> = {};
  for (const k of ["website", "industry"]) if (typeof b[k] === "string") set[k] = b[k].trim();
  for (const k of ["pageIds", "countries"]) if (Array.isArray(b[k])) set[k] = b[k].map(String);
  const { competitors } = await db();
  await competitors.updateOne({ nameLower: name.toLowerCase() }, { $set: set, $setOnInsert: { name, nameLower: name.toLowerCase(), createdAt: new Date() } }, { upsert: true });
  return Response.json(await competitors.findOne({ nameLower: name.toLowerCase() }));
}
export const GET = logged(GETHandler);
export const POST = logged(POSTHandler);
