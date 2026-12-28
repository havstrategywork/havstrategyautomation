import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/access/api/cron-guard";
import { db } from "@/lib/db";
import { runStudy, STALE_MS } from "@/lib/studies";

// Safety net for studies the page's own run didn't finish (function timed out): cron-job.org hits this every few minutes with `Authorization: Bearer $CRON_SECRET`.
// Runs ONE waiting (or stalled) study per call.
export const maxDuration = 300;
export async function GET(req: Request) {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const s = await (await db()).studies.findOne({ $or: [{ status: "new" }, { status: "running", updatedAt: { $lt: new Date(Date.now() - STALE_MS) } }] }, { sort: { createdAt: 1 }, projection: { _id: 1, project: 1 } });
  if (!s) return NextResponse.json({ ran: null });
  await runStudy(s._id!);
  return NextResponse.json({ ran: s.project });
}
