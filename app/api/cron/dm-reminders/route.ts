import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/access/api/cron-guard";
import { notify } from "@/lib/notify";
import { dmReminders } from "@/lib/dmReminders";

// cron-job.org, every 15 min, `Authorization: Bearer $CRON_SECRET`: reminds a manager (in their own Slack DM) about client DMs they haven't answered.
export const maxDuration = 60;

export async function GET(req: Request) {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const out = { sent: 0, errors: [] as string[] };
  try { await dmReminders(out); } catch (e) { out.errors.push((e as Error).message); }
  if (out.errors.length) await notify("DM reminders: some steps failed", out.errors.join("\n"));
  return NextResponse.json({ ok: !out.errors.length, ...out }, { status: out.errors.length ? 502 : 200 });
}
