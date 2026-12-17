import { NextResponse } from "next/server";
import { requireCronSecret } from "@/lib/access/api/cron-guard";
import { notify } from "@/lib/notify";
import { parseConfig } from "@/lib/teamSync";
import { newReport, syncMoms, syncSlack, weeklyChecklists } from "@/lib/teamSyncRun";

// cron-job.org hits this with `Authorization: Bearer $CRON_SECRET`.
//   ?job=sync    (default; every 15-30 min) Slack channels -> brand logs + "todo:" tasks, new MoM action items -> tasks
//   ?only=<project name> limits a sync to one project (for testing)
//   ?job=backfill  one-off: whole Slack history into the brand logs; repeat until no "out of time" in skipped
//   ?job=weekly  (Mondays 9:00 IST)         the weekly checklist for every team member
export const maxDuration = 60; // seconds; the sync stops itself at ~50s and the next run carries on (per-message cursors)

export async function GET(req: Request) {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  let cfg;
  try { cfg = parseConfig(process.env.TEAM_SYNC_CONFIG); } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 503 }); }
  const out = newReport(), t0 = Date.now();
  try { // an uncaught throw was an opaque 500 in cron-job.org; now the cause is in the response body
    if (new URL(req.url).searchParams.get("job") === "weekly") await weeklyChecklists(cfg, out);
    else if (new URL(req.url).searchParams.get("job") === "backfill") await syncSlack(cfg, out, new URL(req.url).searchParams.get("only") ?? undefined, undefined, true);
    else { const only = new URL(req.url).searchParams.get("only") ?? undefined; // ?only=Veda%20Luxe: test one project
      await syncSlack(cfg, out, only, t0 + 35_000); await syncMoms(cfg, out, only, t0 + 55_000); } // Slack leaves MoMs 20s of the 60s
  } catch (e) { out.errors.push((e as Error).message); }
  if (out.errors.length) await notify("Team sync: some steps failed", out.errors.join("\n"));
  if (out.unassigned.length) await notify("Team sync: tasks with no owner", out.unassigned.join("\n"));
  return NextResponse.json({ ok: !out.errors.length, ...out }, { status: out.errors.length ? 502 : 200 });
}
