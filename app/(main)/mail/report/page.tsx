import Link from "next/link";
import { db } from "@/lib/db";
import { PageHead } from "@/components/ui";
import DayEvents from "@/components/DayEvents";

export const dynamic = "force-dynamic";

// Same layout as the Instagram daily report (/report), fed by the email agent's own records (mailThreads, mailRuns).
const TZ = "Asia/Kolkata";
const dayKey = (d: Date | string) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(d)); // YYYY-MM-DD in IST
const hhmm = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: TZ });

const COLS = [
  ["fresh", "New conversations", "Conversations the agent started tracking that day"],
  ["followUps", "Follow-ups sent", "Threads whose latest follow-up went out that day"],
  ["negotiating", "Negotiating", "Threads now in negotiation, last touched that day"],
  ["closed", "Deals closed", "Threads now closed (price agreed), last touched that day"],
  ["founder", "Founder review", "Threads handed to the founder, last touched that day"],
  ["bd", "BD forwards", "Forward drafts for the BD team (drafted, never sent)"],
  ["hr", "HR forwards", "Forward drafts for HR (drafted, never sent)"],
  ["lost", "Lost", "Threads marked lost / no deal, last touched that day"],
] as const;
type Num = (typeof COLS)[number][0] | "runsOk" | "runsBad";
type Day = Record<Num, number> & { log: string[] };
const blank = (): Day => ({ fresh: 0, followUps: 0, negotiating: 0, closed: 0, founder: 0, bd: 0, hr: 0, lost: 0, runsOk: 0, runsBad: 0, log: [] });

export default async function MailReport({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const span = [7, 14, 30].includes(Number(sp.days)) ? Number(sp.days) : 14;
  const keys = Array.from({ length: span }, (_, i) => dayKey(new Date(Date.now() - i * 864e5))); // newest first
  const since = new Date(`${keys[span - 1]}T00:00:00+05:30`);
  const by = new Map(keys.map((k) => [k, blank()]));
  const at = (d?: Date | string) => (d ? by.get(dayKey(d)) : undefined);

  const { mailThreads, mailRuns } = await db();
  const [ts, rs] = await Promise.all([
    mailThreads.find({ $or: [{ createdAt: { $gte: since } }, { updatedAt: { $gte: since } }, { lastFollowUpAt: { $gte: since } }] }).toArray(),
    mailRuns.find({ at: { $gte: since } }).sort({ at: 1 }).toArray(),
  ]);

  for (const t of ts) {
    const who = t.name ?? t.email, box = `${t.mailbox}@`;
    const n = at(t.createdAt); if (n) { n.fresh++; n.log.push(`${hhmm(t.createdAt)} new conversation with ${who} (${box}): ${t.subject.slice(0, 60)}`); }
    const f = at(t.lastFollowUpAt); if (f && t.lastFollowUpAt) { f.followUps++; f.log.push(`${hhmm(t.lastFollowUpAt)} follow-up sent to ${who}`); }
    const u = at(t.updatedAt); if (!u) continue;
    const line = (s: string) => u.log.push(`${hhmm(t.updatedAt)} ${s}`);
    if (t.status === "negotiating") { u.negotiating++; line(`negotiating with ${who}${t.price ? ` (${t.price})` : ""}`); }
    else if (t.status === "closed") { u.closed++; line(`deal agreed with ${who}${t.price ? ` at ${t.price}` : ""}`); }
    else if (t.status === "founder_review") { u.founder++; line(`escalated ${who} to the founder${t.note ? `: ${t.note.slice(0, 100)}` : ""}`); }
    else if (t.status === "forward_draft" && (t.team === "bd" || t.team === "hr")) { u[t.team]++; line(`forward drafted for ${t.team.toUpperCase()}: ${who}`); }
    else if (t.status === "lost") { u.lost++; line(`${who} declined, no deal`); }
  }
  for (const r of rs) {
    const d = at(r.at); if (!d) continue;
    r.ok ? d.runsOk++ : d.runsBad++;
    d.log.push(`${hhmm(r.at)} email run ${r.ok ? "ok" : "FAILED"}${r.note ? `: ${r.note.slice(0, 200)}` : ""}`);
  }
  for (const d of by.values()) d.log.sort();

  const total = blank();
  for (const d of by.values()) for (const k of Object.keys(total) as (keyof Day)[]) if (k !== "log") total[k] += d[k];
  const label = (k: string) => new Date(`${k}T12:00:00+05:30`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });
  const tab = (n: number) => <Link key={n} className={`btn ${n === span ? "" : "ghost"}`} href={`/mail/report?days=${n}`}>{n} days</Link>;
  const runs = (d: Day) => <>{d.runsOk}{d.runsBad ? <span style={{ color: "var(--bad)" }}> / {d.runsBad} failed</span> : ""}</>;

  return (
    <>
      <PageHead title="Email daily report" sub={`What the email agent did each day (India time) · last ${span} days`}>
        <Link className="btn ghost" href="/mail">Email agent</Link>
      </PageHead>
      <div className="row" style={{ marginBottom: "1rem" }}>{[7, 14, 30].map(tab)}</div>
      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Day</th>
              {COLS.map(([k, h, tip]) => <th key={k} title={tip}>{h}</th>)}
              <th title="Agent runs that reported (ok / failed)">Runs</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {keys.map((k, i) => {
              const d = by.get(k)!;
              return (
                <tr key={k}>
                  <td style={{ whiteSpace: "nowrap" }}><b>{i === 0 ? "Today" : label(k)}</b>{i === 0 && <div className="small muted">{label(k)}</div>}</td>
                  {COLS.map(([c]) => <td key={c} className={d[c] ? "" : "muted"}>{d[c]}</td>)}
                  <td className={d.runsBad ? "" : "muted"}>{runs(d)}</td>
                  <td><DayEvents day={i === 0 ? `Today · ${label(k)}` : label(k)} log={d.log} /></td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td><b>Total</b></td>
              {COLS.map(([c]) => <td key={c}><b>{total[c]}</b></td>)}
              <td><b>{runs(total)}</b></td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="small muted" style={{ marginTop: ".75rem" }}>Each conversation is stored once, with its latest status and time. A thread is counted on the day it was last updated, so it moves to a later day if it changes again, and only a thread&apos;s most recent follow-up is dated.</p>
    </>
  );
}
