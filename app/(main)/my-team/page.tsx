import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { SERVICES } from "@/lib/onboarding";
import { sheetTarget } from "@/lib/onboardingSheet";
import { currentUser } from "@/lib/session";
import { Avatar, Icon, PageHead, Pagination, ago } from "@/components/ui";

export const dynamic = "force-dynamic";

const serviceLabel = (id: string) => SERVICES.find((s) => s.id === id)?.label ?? id;

export default async function MyTeamPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const me = await currentUser();
  if (!me) redirect("/login");

  const [{ page: pageParam }, target, { teams, onboardingSubmissions }] = await Promise.all([
    searchParams,
    sheetTarget(),
    db(),
  ]);

  const myTeams = await teams.find({ "members.userId": me.id }).sort({ nameLower: 1 }).toArray();
  const teamIds = myTeams.map((t) => t._id!);
  const teamMap = new Map(myTeams.map((t) => [String(t._id), t]));

  const PAGE_SIZE = 20;
  const query = { assignedTeamId: { $in: teamIds } };
  const total = teamIds.length ? await onboardingSubmissions.countDocuments(query) : 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, Number(pageParam) || 1), totalPages);

  const submissions = teamIds.length
    ? await onboardingSubmissions
        .find(query)
        .sort({ at: -1 })
        .skip((currentPage - 1) * PAGE_SIZE)
        .limit(PAGE_SIZE)
        .toArray()
    : [];

  return (
    <>
      <PageHead
        title="My team"
        sub={
          myTeams.length
            ? `Onboarding submissions assigned to ${myTeams.map((t) => t.name).join(", ")}.`
            : "Onboarding submissions assigned to your team appear here."
        }
      >
        {me.role === "admin" && (
          <>
            <Link className="btn ghost" href="/teams"><Icon name="usercog" size={16} /> Manage teams</Link>
            <Link className="btn ghost" href="/onboarding-responses"><Icon name="inbox" size={16} /> Assign submissions</Link>
          </>
        )}
      </PageHead>

      {myTeams.length === 0 ? (
        <div className="card empty">
          You aren&apos;t assigned to any team yet. Ask an admin to add your login to a team on{" "}
          {me.role === "admin" ? <Link href="/teams">Teams</Link> : "the admin dashboard"}.
        </div>
      ) : (
        <>
          <div className="grid cols" style={{ marginBottom: "1rem" }}>
            {myTeams.map((team) => (
              <div key={String(team._id)} className="card">
                <div className="row spread">
                  <h2 style={{ margin: 0 }}>{team.name}</h2>
                  <span className="pill">{team.members.length} member{team.members.length === 1 ? "" : "s"}</span>
                </div>
                {team.description && <p className="small muted" style={{ margin: ".35rem 0 0" }}>{team.description}</p>}
                <div className="row" style={{ marginTop: ".75rem" }}>
                  {team.members.map((m) => (
                    <span key={m.id} className="chip soft" style={{ display: "inline-flex", alignItems: "center", gap: ".35rem" }}>
                      <Avatar name={m.name} />
                      <span>{m.name}</span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {submissions.length > 0 ? (
            <>
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>Submitted</th>
                      <th>Client</th>
                      <th>Services</th>
                      <th>Team</th>
                      <th>Links</th>
                    </tr>
                  </thead>
                  <tbody>
                    {submissions.map((s) => {
                      const team = s.assignedTeamId ? teamMap.get(String(s.assignedTeamId)) : undefined;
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
                          <td>
                            <div className="two">
                              <span className="pill good">{team?.name ?? s.assignedTeamName ?? "Team"}</span>
                              {s.assignedAt && <small>Assigned {ago(s.assignedAt)}{s.assignedBy ? ` by ${s.assignedBy}` : ""}</small>}
                            </div>
                          </td>
                          <td style={{ whiteSpace: "nowrap" }}>
                            <div className="row">
                              {sheetLink && <a className="btn ghost small-btn" href={sheetLink} target="_blank" rel="noopener noreferrer">Sheet ↗</a>}
                              {s.notionUrl && <a className="btn ghost small-btn" href={s.notionUrl} target="_blank" rel="noopener noreferrer">Notion brief ↗</a>}
                              {!sheetLink && !s.notionUrl && <span className="muted small">—</span>}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <Pagination
                page={currentPage}
                total={total}
                pageSize={PAGE_SIZE}
                basePath="/my-team"
                itemLabel="assigned submissions"
              />
            </>
          ) : (
            <div className="card empty">
              No onboarding submissions have been assigned to your team yet.
            </div>
          )}
        </>
      )}
    </>
  );
}
