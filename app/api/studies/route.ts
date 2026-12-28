import { logged } from "@/lib/logs";
import { unauthorized } from "@/lib/auth";
import { db } from "@/lib/db";
import { startStudy } from "@/lib/studies";

// GET ?status=new -> studies waiting for the worker (each carries `context`: the project's KT + MoM text). POST {project} starts one from Notion's Project Status.
async function GETHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const status = new URL(req.url).searchParams.get("status");
  return Response.json(await (await db()).studies.find(status ? { status: status as "new" } : {}).sort({ createdAt: 1 }).limit(50).toArray());
}
async function POSTHandler(req: Request) {
  const bad = unauthorized(req); if (bad) return bad;
  const project = String((await req.json().catch(() => null))?.project ?? "").trim();
  if (!project) return Response.json({ error: "project is required" }, { status: 400 });
  try { return Response.json({ id: await startStudy(project) }); }
  catch (e) { return Response.json({ error: (e as Error).message }, { status: 422 }); }
}
export const GET = logged(GETHandler);
export const POST = logged(POSTHandler);
