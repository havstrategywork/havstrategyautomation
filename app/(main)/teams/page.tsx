import { ObjectId } from "mongodb";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { roleOf } from "@/lib/roles";
import { currentUser } from "@/lib/session";
import { validateMemberName, validateNewLogin, validateTeamInput } from "@/lib/teams";
import { Avatar, Badge, Icon, PageHead, ago } from "@/components/ui";
import { AddMemberForm, AssignLoginControl } from "@/components/TeamMemberControls";

export const dynamic = "force-dynamic";

async function admin() {
  const me = await currentUser();
  if (me?.role !== "admin") redirect("/login");
  return me;
}

const back = (msg: string, ok = false) =>
  redirect(`/teams?${new URLSearchParams({ m: msg, ...(ok && { ok: "1" }) })}`);

async function createTeam(f: FormData) {
  "use server";
  const me = await admin();
  const parsed = validateTeamInput(f.get("name"), f.get("description"));
  if (!parsed.ok) return back(parsed.error);

  const { teams } = await db();
  if (await teams.findOne({ nameLower: parsed.nameLower })) {
    return back(`A team named "${parsed.name}" already exists.`);
  }
  const now = new Date();
  await teams.insertOne({
    name: parsed.name,
    nameLower: parsed.nameLower,
    ...(parsed.description && { description: parsed.description }),
    members: [],
    createdAt: now,
    updatedAt: now,
    createdBy: me.username,
  });
  revalidatePath("/teams");
  revalidatePath("/onboarding-responses");
  return back(`Created team "${parsed.name}".`, true);
}

async function deleteTeam(f: FormData) {
  "use server";
  await admin();
  const teamIdRaw = String(f.get("teamId") ?? "").trim();
  if (!ObjectId.isValid(teamIdRaw)) return back("Invalid team.");

  const tid = new ObjectId(teamIdRaw);
  const { teams, onboardingSubmissions } = await db();
  const team = await teams.findOne({ _id: tid });
  if (!team) return back("Team not found.");

  await teams.deleteOne({ _id: tid });
  await onboardingSubmissions.updateMany(
    { assignedTeamId: tid },
    { $unset: { assignedTeamId: "", assignedTeamName: "", assignedAt: "", assignedBy: "" } },
  );
  revalidatePath("/teams");
  revalidatePath("/onboarding-responses");
  revalidatePath("/my-team");
  return back(`Deleted team "${team.name}".`, true);
}

async function addMember(f: FormData) {
  "use server";
  await admin();
  const teamIdRaw = String(f.get("teamId") ?? "").trim();
  if (!ObjectId.isValid(teamIdRaw)) return back("Invalid team.");

  const memberCheck = validateMemberName(f.get("memberName"));
  if (!memberCheck.ok) return back(memberCheck.error);

  const tid = new ObjectId(teamIdRaw);
  const { teams, users } = await db();
  const team = await teams.findOne({ _id: tid });
  if (!team) return back("Team not found.");

  const mode = String(f.get("loginMode") ?? "create");
  let userId: ObjectId | undefined;
  let loginNote = "without a login";

  if (mode === "create") {
    const loginCheck = validateNewLogin({
      username: f.get("username"),
      password: f.get("password"),
      email: f.get("email"),
      role: f.get("role"),
    });
    if (!loginCheck.ok) return back(loginCheck.error);

    const dup = await users.findOne({
      $or: [
        { username: loginCheck.username },
        ...(loginCheck.email ? [{ email: loginCheck.email }, { username: loginCheck.email }] : []),
      ],
    });
    if (dup) return back(`Login "${dup.username}" already exists. Link the existing login instead.`);

    const res = await users.insertOne({
      username: loginCheck.username,
      name: memberCheck.name,
      ...(loginCheck.email && { email: loginCheck.email }),
      role: loginCheck.role,
      passwordHash: await hashPassword(loginCheck.password),
      createdAt: new Date(),
    });
    userId = res.insertedId;
    loginNote = `with new ${loginCheck.role} login "${loginCheck.username}"`;
  } else if (mode === "existing") {
    const uidRaw = String(f.get("userId") ?? "").trim();
    if (!ObjectId.isValid(uidRaw)) return back("Pick a valid existing login.");
    const uid = new ObjectId(uidRaw);
    const existing = await users.findOne({ _id: uid });
    if (!existing) return back("Selected login does not exist.");
    if (team.members.some((m) => m.userId && String(m.userId) === String(uid))) {
      return back(`${existing.username} is already in ${team.name}.`);
    }
    userId = uid;
    loginNote = `linked to login "${existing.username}"`;
  }

  await teams.updateOne(
    { _id: tid },
    {
      $push: {
        members: {
          id: new ObjectId().toHexString(),
          name: memberCheck.name,
          ...(userId && { userId }),
          addedAt: new Date(),
        },
      },
      $set: { updatedAt: new Date() },
    },
  );
  revalidatePath("/teams");
  revalidatePath("/users");
  revalidatePath("/my-team");
  return back(`Added ${memberCheck.name} to ${team.name} (${loginNote}).`, true);
}

async function assignMemberLogin(f: FormData) {
  "use server";
  await admin();
  const teamIdRaw = String(f.get("teamId") ?? "").trim();
  const memberId = String(f.get("memberId") ?? "").trim();
  if (!ObjectId.isValid(teamIdRaw) || !memberId) return back("Invalid member or team.");

  const tid = new ObjectId(teamIdRaw);
  const { teams, users } = await db();
  const team = await teams.findOne({ _id: tid });
  if (!team) return back("Team not found.");
  const member = team.members.find((m) => m.id === memberId);
  if (!member) return back("Member not found in this team.");

  const mode = String(f.get("loginMode") ?? "existing");
  let userId: ObjectId;
  let assignedLabel: string;

  if (mode === "create") {
    const loginCheck = validateNewLogin({
      username: f.get("username"),
      password: f.get("password"),
      email: f.get("email"),
      role: f.get("role"),
    });
    if (!loginCheck.ok) return back(loginCheck.error);

    const dup = await users.findOne({
      $or: [
        { username: loginCheck.username },
        ...(loginCheck.email ? [{ email: loginCheck.email }, { username: loginCheck.email }] : []),
      ],
    });
    if (dup) return back(`Login "${dup.username}" already exists. Choose "Link an existing login" instead.`);

    const res = await users.insertOne({
      username: loginCheck.username,
      name: member.name,
      ...(loginCheck.email && { email: loginCheck.email }),
      role: loginCheck.role,
      passwordHash: await hashPassword(loginCheck.password),
      createdAt: new Date(),
    });
    userId = res.insertedId;
    assignedLabel = `${loginCheck.username} (${loginCheck.role})`;
  } else {
    const uidRaw = String(f.get("userId") ?? "").trim();
    if (!ObjectId.isValid(uidRaw)) return back("Pick a valid login.");
    const uid = new ObjectId(uidRaw);
    const existing = await users.findOne({ _id: uid });
    if (!existing) return back("Selected login does not exist.");
    if (team.members.some((m) => m.id !== memberId && m.userId && String(m.userId) === String(uid))) {
      return back(`${existing.username} is already assigned to another member in ${team.name}.`);
    }
    userId = uid;
    assignedLabel = `${existing.username} (${roleOf(existing.role)})`;
  }

  await teams.updateOne(
    { _id: tid },
    {
      $set: {
        updatedAt: new Date(),
        members: team.members.map((m) => (m.id === memberId ? { ...m, userId } : m)),
      },
    },
  );
  revalidatePath("/teams");
  revalidatePath("/users");
  revalidatePath("/my-team");
  return back(`Assigned login ${assignedLabel} to ${member.name}.`, true);
}

async function removeMember(f: FormData) {
  "use server";
  await admin();
  const teamIdRaw = String(f.get("teamId") ?? "").trim();
  const memberId = String(f.get("memberId") ?? "").trim();
  if (!ObjectId.isValid(teamIdRaw) || !memberId) return back("Invalid member or team.");

  const tid = new ObjectId(teamIdRaw);
  const { teams } = await db();
  const team = await teams.findOne({ _id: tid });
  if (!team) return back("Team not found.");
  const target = team.members.find((m) => m.id === memberId);

  await teams.updateOne(
    { _id: tid },
    { $pull: { members: { id: memberId } }, $set: { updatedAt: new Date() } },
  );
  revalidatePath("/teams");
  revalidatePath("/my-team");
  return back(`Removed ${target?.name ?? "member"} from ${team.name}.`, true);
}

export default async function TeamsPage({
  searchParams,
}: {
  searchParams: Promise<{ m?: string; ok?: string }>;
}) {
  const [{ m, ok }, , { teams, users, onboardingSubmissions }] = await Promise.all([
    searchParams,
    admin(),
    db(),
  ]);

  const [teamList, userList, assignedCounts] = await Promise.all([
    teams.find().sort({ createdAt: -1 }).toArray(),
    users.find().sort({ username: 1 }).toArray(),
    onboardingSubmissions
      .aggregate<{ _id: ObjectId; n: number }>([
        { $match: { assignedTeamId: { $exists: true } } },
        { $group: { _id: "$assignedTeamId", n: { $sum: 1 } } },
      ])
      .toArray(),
  ]);

  const userMap = new Map(userList.map((u) => [String(u._id), u]));
  const countMap = new Map(assignedCounts.map((c) => [String(c._id), c.n]));
  const userOptions = userList.map((u) => ({
    value: String(u._id),
    label: `${u.username} (${roleOf(u.role)})${u.email ? ` · ${u.email}` : ""}`,
  }));

  return (
    <>
      <PageHead
        title="Teams"
        sub="Create agency teams, add members, and assign dashboard logins. Admins can assign submitted onboarding forms to any team."
      >
        <Link className="btn ghost" href="/onboarding-responses"><Icon name="inbox" size={16} /> Onboarding submissions</Link>
        <Link className="btn ghost" href="/users"><Icon name="users" size={16} /> All logins</Link>
      </PageHead>

      {m && <div className="notice" role="status" style={{ borderLeftColor: ok ? "var(--good)" : "var(--bad)" }}>{m}</div>}

      <form action={createTeam} className="card form">
        <h2 style={{ margin: 0 }}>Create a team</h2>
        <div className="f2">
          <label>
            Team name
            <input name="name" required minLength={2} maxLength={60} placeholder="e.g. Creator Ops, Performance Ads" autoComplete="off" />
          </label>
          <label>
            Description (optional)
            <input name="description" maxLength={200} placeholder="What this team handles" autoComplete="off" />
          </label>
        </div>
        <div><button>Create team</button></div>
      </form>

      {teamList.length ? (
        <div className="grid" style={{ marginTop: "1rem", gap: "1rem" }}>
          {teamList.map((team) => {
            const tid = String(team._id);
            const assignedCount = countMap.get(tid) ?? 0;
            return (
              <section key={tid} className="card form">
                <div className="row spread" style={{ alignItems: "flex-start" }}>
                  <div>
                    <div className="row">
                      <h2 style={{ margin: 0 }}>{team.name}</h2>
                      <span className="pill">{team.members.length} member{team.members.length === 1 ? "" : "s"}</span>
                      <span className="pill info">{assignedCount} assigned form{assignedCount === 1 ? "" : "s"}</span>
                    </div>
                    {team.description && <p className="small muted" style={{ margin: ".35rem 0 0" }}>{team.description}</p>}
                  </div>
                  <form action={deleteTeam}>
                    <input type="hidden" name="teamId" value={tid} />
                    <button className="ghost small-btn" style={{ color: "var(--bad)" }}>Delete team</button>
                  </form>
                </div>

                {team.members.length > 0 ? (
                  <div className="tablewrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Member</th>
                          <th>Assigned login</th>
                          <th>Added</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {team.members.map((member) => {
                          const linked = member.userId ? userMap.get(String(member.userId)) : undefined;
                          const linkedRole = linked ? roleOf(linked.role) : null;
                          return (
                            <tr key={member.id}>
                              <td>
                                <div className="who">
                                  <Avatar name={member.name} />
                                  <div className="two">
                                    <b>{member.name}</b>
                                    {linked?.email && <small>{linked.email}</small>}
                                  </div>
                                </div>
                              </td>
                              <td>
                                {linked ? (
                                  <div className="row" style={{ gap: ".5rem" }}>
                                    <code>{linked.username}</code>
                                    <Badge s={linkedRole!}>{linkedRole}</Badge>
                                  </div>
                                ) : (
                                  <span className="pill warn">No login assigned</span>
                                )}
                                <AssignLoginControl
                                  teamId={tid}
                                  memberId={member.id}
                                  hasLogin={!!linked}
                                  users={userOptions}
                                  action={assignMemberLogin}
                                />
                              </td>
                              <td className="muted" style={{ whiteSpace: "nowrap" }}>{ago(member.addedAt)}</td>
                              <td style={{ textAlign: "right" }}>
                                <form action={removeMember}>
                                  <input type="hidden" name="teamId" value={tid} />
                                  <input type="hidden" name="memberId" value={member.id} />
                                  <button className="ghost small-btn" style={{ color: "var(--bad)" }}>Remove</button>
                                </form>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="small muted" style={{ margin: 0 }}>No members in this team yet. Add one below.</p>
                )}

                <AddMemberForm teamId={tid} users={userOptions} action={addMember} />
              </section>
            );
          })}
        </div>
      ) : (
        <div className="card empty" style={{ marginTop: "1rem" }}>
          No teams created yet. Create your first team above to start adding members and assigning onboarding forms.
        </div>
      )}
    </>
  );
}
