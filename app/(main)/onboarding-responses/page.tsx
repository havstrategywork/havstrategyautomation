import Link from "next/link";
import { ObjectId } from "mongodb";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { SERVICES } from "@/lib/onboarding";
import { sheetTarget } from "@/lib/onboardingSheet";
import { briefTarget } from "@/lib/notionBrief";
import { currentUser } from "@/lib/session";
import { isFormAdmin } from "@/lib/roles";
import { Icon, PageHead, Pagination, ago } from "@/components/ui";
import Select from "@/components/mui/Select";

export const dynamic = "force-dynamic";

async function admin() {
  const me = await currentUser();
  if (me?.role !== "admin") redirect("/login");
  return me;
}

const back = (msg: string, ok = false) =>
  redirect(`/onboarding-responses?${new URLSearchParams({ m: msg, ...(ok && { ok: "1" }) })}`);

async function assignTeam(f: FormData) {
  "use server";
  const me = await admin();
  const submissionId = String(f.get("submissionId") ?? "").trim();
  const teamIdRaw = String(f.get("teamId") ?? "").trim();
  if (!ObjectId.isValid(submissionId)) return back("Invalid submission.");

  const { onboardingSubmissions, teams } = await db();
  const sid = new ObjectId(submissionId);
  const sub = await onboardingSubmissions.findOne({ _id: sid });
  if (!sub) return back("Submission not found.");

  if (!teamIdRaw) {
    await onboardingSubmissions.updateOne(
      { _id: sid },
      { $unset: { assignedTeamId: "", assignedTeamName: "", assignedAt: "", assignedBy: "" } },
    );
    revalidatePath("/onboarding-responses");
    revalidatePath("/my-team");
    return back(`Unassigned ${sub.company || sub.name}.`, true);
  }

  if (!ObjectId.isValid(teamIdRaw)) return back("Invalid team selected.");
  const team = await teams.findOne({ _id: new ObjectId(teamIdRaw) });
  if (!team) return back("Selected team no longer exists.");

  await onboardingSubmissions.updateOne(
    { _id: sid },
    { $set: { assignedTeamId: team._id!, assignedTeamName: team.name, assignedAt: new Date(), assignedBy: me.username } },
  );
  revalidatePath("/onboarding-responses");
  revalidatePath("/my-team");
  return back(`Assigned ${sub.company || sub.name} to ${team.name}.`, true);
}

const serviceLabel = (id: string) => SERVICES.find((s) => s.id === id)?.label ?? id;

export default async function OnboardingResponses({
  searchParams,
}: {
  searchParams: Promise<{ m?: string; ok?: string; filter?: string; page?: string }>;
}) {
  const [{ m, ok, filter, page: pageParam }, me, target, notion, { onboardingSubmissions, teams }] = await Promise.all([
    searchParams,
    admin(),
    sheetTarget(),
    briefTarget(),
    db(),
  ]);
  const canEdit = isFormAdmin(me);

  const query =
    filter === "unassigned"
      ? { assignedTeamId: { $exists: false } }
      : filter === "assigned"
        ? { assignedTeamId: { $exists: true } }
        : {};

  const PAGE_SIZE = 20;
  const [totalAll, totalUnassigned, totalFiltered, teamList] = await Promise.all([
    onboardingSubmissions.countDocuments({}),
    onboardingSubmissions.countDocuments({ assignedTeamId: { $exists: false } }),
    onboardingSubmissions.countDocuments(query),
    teams.find().sort({ nameLower: 1 }).toArray(),
  ]);

  const totalPages = Math.max(1, Math.ceil(totalFiltered / PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, Number(pageParam) || 1), totalPages);
  const submissions = await onboardingSubmissions
    .find(query)
    .sort({ at: -1 })
    .skip((currentPage - 1) * PAGE_SIZE)
    .limit(PAGE_SIZE)
    .toArray();

  const teamMap = new Map(teamList.map((t) => [String(t._id), t]));
  const teamOptions = [
    { value: "", label: "Unassigned" },
    ...teamList.map((t) => ({ value: String(t._id), label: `${t.name} (${t.members.length})` })),
  ];

  const totalAssigned = totalAll - totalUnassigned;

  return (
    <>
      <PageHead
        title="Onboarding"
        sub="Full answers are stored in your Google Sheet and Notion brief. Assign submitted clients to a team from here (admin only)."
      >
        <a className="btn ghost" href="/onboarding" target="_blank" rel="noopener noreferrer">Open the form</a>
        {canEdit && <Link className="btn ghost" href="/onboarding-form"><Icon name="settings" size={16} /> Edit questions</Link>}
        <Link className="btn ghost" href="/teams"><Icon name="users" size={16} /> Manage teams</Link>
        {target && <a className="btn" href={target.url} target="_blank" rel="noopener noreferrer"><Icon name="arrow" size={16} /> Open the answers sheet</a>}
      </PageHead>

      {m && <div className="notice" role="status" style={{ borderLeftColor: ok ? "var(--good)" : "var(--bad)" }}>{m}</div>}

      {!target && (
        <div className="notice" role="alert" style={{ borderLeftColor: "var(--bad)" }}>
          <b>The form can&apos;t accept answers right now.</b> Connect your Google Sheet on <Link href="/settings">Settings</Link> and make sure <code>GOOGLE_SA_JSON</code> is set.
        </div>
      )}

      {teamList.length === 0 && (
        <div className="notice" style={{ borderLeftColor: "var(--warn)" }}>
          <b>No teams created yet.</b> <Link href="/teams">Create a team and add members</Link> before assigning incoming form submissions.
        </div>
      )}

      <div className="row spread" style={{ marginBottom: ".9rem" }}>
        <div className="row">
          <Link className={`btn small-btn${!filter ? "" : " ghost"}`} href="/onboarding-responses">All ({totalAll})</Link>
          <Link className={`btn small-btn${filter === "unassigned" ? "" : " ghost"}`} href="/onboarding-responses?filter=unassigned">Unassigned ({totalUnassigned})</Link>
          <Link className={`btn small-btn${filter === "assigned" ? "" : " ghost"}`} href="/onboarding-responses?filter=assigned">Assigned ({totalAssigned})</Link>
        </div>
        {target && (
          <span className="small muted">
            Sheet tab: <b>{target.tab}</b>{notion ? ` · Notion: ${notion.title ?? "Connected"}` : ""}
          </span>
        )}
      </div>

      {submissions.length ? (
        <>
          <div className="tablewrap">
            <table>
              <thead>
                <tr>
                  <th>Submitted</th>
                  <th>Client</th>
                  <th>Services</th>
                  <th>Links</th>
                  <th>Assigned team</th>
                  <th>Assign team</th>
                </tr>
              </thead>
              <tbody>
                {submissions.map((s) => {
                  const currentTeamId = s.assignedTeamId ? String(s.assignedTeamId) : "";
                  const activeTeam = currentTeamId ? teamMap.get(currentTeamId) : undefined;
                  const displayTeam = activeTeam?.name ?? s.assignedTeamName;
                  const sheetLink = s.sheetUrl ?? target?.url;
                  return (
                    <tr key={String(s._id)}>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <div className="two">
                          <b>{ago(s.at)}</b>
                          <small>{new Date(s.at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</small>
                        </div>
                      </td>
                      <td>
                        <div className="two">
                          <b>{s.company}</b>
                          <small>{s.name} · {s.email}</small>
                        </div>
                      </td>
                      <td>
                        <div className="chips">
                          {s.services.map((sv) => (
                            <span key={sv} className="chip soft">{serviceLabel(sv)}</span>
                          ))}
                        </div>
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <div className="row">
                          {sheetLink && <a className="small" href={sheetLink} target="_blank" rel="noopener noreferrer">Sheet ↗</a>}
                          {s.notionUrl && <a className="small" href={s.notionUrl} target="_blank" rel="noopener noreferrer">Notion ↗</a>}
                          {!sheetLink && !s.notionUrl && <span className="muted small">—</span>}
                        </div>
                      </td>
                      <td>
                        {displayTeam ? (
                          <div className="two">
                            <span className="pill good">{displayTeam}</span>
                            {s.assignedAt && <small>{ago(s.assignedAt)}{s.assignedBy ? ` by ${s.assignedBy}` : ""}</small>}
                          </div>
                        ) : (
                          <span className="pill warn">Unassigned</span>
                        )}
                      </td>
                      <td>
                        <form action={assignTeam} className="row" style={{ flexWrap: "nowrap" }}>
                          <input type="hidden" name="submissionId" value={String(s._id)} />
                          <Select
                            name="teamId"
                            defaultValue={activeTeam ? currentTeamId : ""}
                            options={teamOptions}
                            compact
                            ariaLabel={`Assign team for ${s.company}`}
                          />
                          <button className="ghost small-btn" disabled={teamList.length === 0 && !currentTeamId}>Save</button>
                        </form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Pagination
            page={currentPage}
            total={totalFiltered}
            pageSize={PAGE_SIZE}
            basePath="/onboarding-responses"
            params={filter ? { filter } : {}}
            itemLabel="submissions"
          />
        </>
      ) : (
        <div className="card empty">
          {filter === "unassigned"
            ? "No unassigned onboarding submissions."
            : filter === "assigned"
              ? "No submissions have been assigned to a team yet."
              : "No onboarding form submissions recorded yet. New submissions from /onboarding will appear here."}
        </div>
      )}
    </>
  );
}
