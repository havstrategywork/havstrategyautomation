import Link from "next/link";
import { ObjectId } from "mongodb";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cleanMoney } from "@/lib/money";
import { db } from "@/lib/db";
import { STATUSES, tierOf } from "@/lib/fields";
import { Avatar, Badge, Icon, ago } from "@/components/ui";
import { DateField } from "@/components/mui/DateField";
import Select from "@/components/mui/Select";

export const dynamic = "force-dynamic";

const day = (d?: Date | null) => (d ? new Date(d).toISOString().slice(0, 10) : "");
const fmtDateTime = (d?: Date | null) =>
  d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";

export default async function Creator({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ saved?: string; err?: string }>;
}) {
  const [{ id }, { saved, err }, { creators, outreach, messages, clients }] = await Promise.all([
    params,
    searchParams,
    db(),
  ]);
  const c = ObjectId.isValid(id) ? await creators.findOne({ _id: new ObjectId(id) }) : null;
  if (!c) notFound();

  const [history, chatTurns, clientList] = await Promise.all([
    outreach.find({ creatorId: c._id }).sort({ createdAt: -1 }).toArray(),
    messages.find({ creatorId: c._id }).sort({ at: 1 }).limit(30).toArray(),
    clients.find().sort({ name: 1 }).toArray(),
  ]);
  const suggested = new Set((c.suggestedVia ?? []).map(String));
  const dealClient = c.dealClientId ? clientList.find((cl) => String(cl._id) === String(c.dealClientId)) : undefined;
  const fallbackName = c.igHandle || "Creator";

  async function save(f: FormData) {
    "use server";
    const { creators } = await db();
    const s = (k: string) => String(f.get(k) ?? "").trim();
    const set: Record<string, unknown> = {}, unset: Record<string, ""> = {};
    // empty optional field = remove it, so nothing is ever stored as null
    const opt = (k: string, v: unknown) =>
      v === undefined || v === "" || (typeof v === "number" && isNaN(v)) ? (unset[k] = "") : (set[k] = v);

    set.name = s("name") || fallbackName;
    set.niches = s("niches").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
    set.followers = Number(s("followers")) || 0;
    set.status = (STATUSES as readonly string[]).includes(s("status")) ? s("status") : "New";
    set.suggestedVia = f.getAll("suggestedVia").map((i) => new ObjectId(String(i)));
    set.notes = s("notes");
    set.collab = { count: Number(s("collabCount")) || 0, rating: Number(s("collabRating")) || 0, notes: s("collabNotes") };
    for (const k of ["igCategory", "location", "phone", "contactSource", "response", "outreachNotes"]) opt(k, s(k));
    opt("email", s("email").toLowerCase());
    opt("engagementRate", s("engagementRate") === "" ? "" : Number(s("engagementRate")));
    try {
      for (const k of ["quotedRate", "agreedRate"]) opt(k, s(k) === "" ? "" : cleanMoney(s(k), k));
    } catch (e) {
      redirect(`/creators/${id}?err=${encodeURIComponent((e as Error).message)}`);
    }
    for (const k of ["dmSentAt", "lastChecked", "followUpSentAt"]) opt(k, s(k) ? new Date(s(k)) : "");

    await creators.updateOne({ _id: new ObjectId(id) }, { $set: set, ...(Object.keys(unset).length && { $unset: unset }) });
    revalidatePath(`/creators/${id}`);
    redirect(`/creators/${id}?saved=1`);
  }

  const status = c.status ?? "New";
  const tier = tierOf(c.followers);
  const hasMilestones = !!(
    dealClient ||
    c.clientDecision ||
    c.agreedAt ||
    c.declinedAt ||
    c.m1EmailAt ||
    c.guidelinesSentAt ||
    c.scriptReminderSentAt ||
    c.deadlineEmailAt ||
    c.guidance
  );

  return (
    <div className="cd-page">
      <div className="cd-crumb">
        <Link href="/creators" className="btn ghost small-btn">
          <Icon name="left" size={15} /> All creators
        </Link>
        <div className="row">
          {(c.needsHuman || chatTurns.length > 0) && (
            <Link href="/inbox" className="btn ghost small-btn">
              <Icon name="inbox" size={15} /> Open in Inbox
            </Link>
          )}
          {c.igHandle && (
            <a
              href={`https://instagram.com/${c.igHandle}`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn ghost small-btn"
            >
              Instagram @{c.igHandle} <Icon name="external" size={14} />
            </a>
          )}
        </div>
      </div>

      {saved && (
        <div className="notice" role="status" style={{ borderLeftColor: "var(--good)" }}>
          Creator profile updated.
        </div>
      )}
      {err && (
        <div className="notice" role="alert" style={{ borderLeftColor: "var(--bad)" }}>
          {err}
        </div>
      )}

      {c.needsHuman && (
        <div className="notice" role="alert" style={{ borderLeftColor: "var(--warn)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
          <div>
            <b>Escalated for human review</b> · {c.needsHuman.reason} <span className="muted">({ago(c.needsHuman.at)})</span>
          </div>
          <Link href="/inbox" className="btn ghost small-btn">Resolve in Inbox →</Link>
        </div>
      )}

      {c.undeliverable && (
        <div className="notice" role="alert" style={{ borderLeftColor: "var(--bad)" }}>
          <b>DM undeliverable</b> · {c.undeliverable.reason} <span className="muted">({ago(c.undeliverable.at)})</span>
        </div>
      )}

      {/* Hero Profile Header */}
      <section className="card cd-hero">
        <div className="cd-hero-main">
          <Avatar name={c.name} large />
          <div className="cd-hero-id">
            <div className="row" style={{ gap: ".6rem" }}>
              <h1>{c.name}</h1>
              <Badge s={status}>{status}</Badge>
              <Badge s="tier">{tier}</Badge>
            </div>
            <div className="cd-hero-sub">
              {c.igHandle && (
                <a href={`https://instagram.com/${c.igHandle}`} target="_blank" rel="noopener noreferrer">
                  @{c.igHandle} ↗
                </a>
              )}
              {c.location && <span>{c.location}</span>}
              {c.igCategory && <span>{c.igCategory}</span>}
              <span>Source: {c.source || "manual"}</span>
              <span>Checked {ago(c.lastChecked)}</span>
            </div>
            {c.niches.length > 0 && (
              <div className="chips" style={{ marginTop: ".6rem" }}>
                {c.niches.map((n) => (
                  <span key={n} className="chip">{n}</span>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="cd-kpis">
          <div className="cd-kpi">
            <span>Followers</span>
            <b>{c.followers ? c.followers.toLocaleString("en-IN") : "—"}</b>
            <small>{tier} tier</small>
          </div>
          <div className="cd-kpi">
            <span>Engagement</span>
            <b>{c.engagementRate != null ? `${c.engagementRate}%` : "—"}</b>
            <small>{c.engagementRate != null ? "Avg ER" : "Not logged"}</small>
          </div>
          <div className="cd-kpi">
            <span>Commercials</span>
            <b>{c.agreedRate || c.quotedRate || "—"}</b>
            <small>{c.agreedRate ? "Agreed rate" : c.quotedRate ? "Quoted rate" : "No quote yet"}</small>
          </div>
          <div className="cd-kpi">
            <span>Past collabs</span>
            <b>{c.collab.count}</b>
            <small>{c.collab.rating ? `${c.collab.rating} / 5 rating` : `Suggested to ${suggested.size}`}</small>
          </div>
        </div>
      </section>

      <div className="cd-layout">
        {/* Left: Structured Edit Form */}
        <form action={save} className="form">
          <section className="card cd-sec">
            <div className="cd-sec-head">
              <span className="ico"><Icon name="users" size={16} /></span>
              <div>
                <h2>Profile &amp; bio</h2>
                <p>Core identity, audience size, and bio summary.</p>
              </div>
            </div>
            <div className="f2">
              <label>Name<input name="name" defaultValue={c.name} /></label>
              <label>Followers<input name="followers" type="number" min={0} defaultValue={c.followers} /></label>
              <label>IG category<input name="igCategory" defaultValue={c.igCategory ?? ""} placeholder="e.g. Digital creator" /></label>
              <label>Location (per bio)<input name="location" defaultValue={c.location ?? ""} placeholder="e.g. Mumbai, Dubai" /></label>
            </div>
            <label>Notes (from bio)<textarea name="notes" rows={3} defaultValue={c.notes} placeholder="Bio highlights, aesthetic, brand fit…" /></label>
          </section>

          <section className="card cd-sec">
            <div className="cd-sec-head">
              <span className="ico info"><Icon name="mail" size={16} /></span>
              <div>
                <h2>Contact details</h2>
                <p>Public email, phone, and where contact info was found.</p>
              </div>
            </div>
            <div className="f2">
              <label>Public email<input name="email" type="email" defaultValue={c.email ?? ""} placeholder="creator@domain.com" /></label>
              <label>Phone / WhatsApp<input name="phone" defaultValue={c.phone ?? ""} placeholder="+91…" /></label>
              <label>Contact source<input name="contactSource" defaultValue={c.contactSource ?? ""} placeholder="IG bio, Linktree, website…" /></label>
            </div>
          </section>

          <section className="card cd-sec">
            <div className="cd-sec-head">
              <span className="ico good"><Icon name="handshake" size={16} /></span>
              <div>
                <h2>Outreach &amp; deal</h2>
                <p>Pipeline status, outreach timestamps, rates, and brand assignments.</p>
              </div>
            </div>
            <div className="f2">
              <Select label="Status" name="status" defaultValue={status} options={[...STATUSES]} />
              <DateField label="DM sent" name="dmSentAt" defaultValue={day(c.dmSentAt)} />
              <DateField label="Follow-up sent" name="followUpSentAt" defaultValue={day(c.followUpSentAt)} />
              <DateField label="Last checked" name="lastChecked" defaultValue={day(c.lastChecked)} />
              <label>Quoted rate (amount + currency)<input name="quotedRate" placeholder="10k INR" defaultValue={c.quotedRate ?? ""} /></label>
              <label>Agreed rate (amount + currency)<input name="agreedRate" placeholder="10k INR" defaultValue={c.agreedRate ?? ""} /></label>
            </div>
            <label>Creator response<textarea name="response" rows={2} defaultValue={c.response ?? ""} placeholder="Latest summary of creator reply…" /></label>
            <label>Outreach notes<textarea name="outreachNotes" rows={3} defaultValue={c.outreachNotes ?? ""} placeholder="Internal negotiation or deliverable notes…" /></label>
            <div>
              <div className="lbl" style={{ marginBottom: ".45rem" }}><span>Suggested to clients ({suggested.size})</span></div>
              {clientList.length ? (
                <div className="pick-grid">
                  {clientList.map((cl) => (
                    <label key={String(cl._id)} className="pick">
                      <input type="checkbox" name="suggestedVia" value={String(cl._id)} defaultChecked={suggested.has(String(cl._id))} />
                      <div className="two">
                        <b>{cl.name}</b>
                        {cl.maxRate && <small>Max {cl.maxRate}</small>}
                      </div>
                    </label>
                  ))}
                </div>
              ) : (
                <span className="muted small">No clients yet.</span>
              )}
            </div>
          </section>

          <section className="card cd-sec">
            <div className="cd-sec-head">
              <span className="ico violet"><Icon name="chart" size={16} /></span>
              <div>
                <h2>Scoring &amp; past collabs</h2>
                <p>Niches, engagement rate, and agency history used for ranking.</p>
              </div>
            </div>
            <div className="f2">
              <label>Niches (comma separated)<input name="niches" defaultValue={c.niches.join(", ")} placeholder="skincare, beauty, lifestyle" /></label>
              <label>Engagement %<input name="engagementRate" type="number" step="0.1" min={0} defaultValue={c.engagementRate ?? ""} /></label>
              <label>Past collabs (count)<input name="collabCount" type="number" min={0} defaultValue={c.collab.count} /></label>
              <label>Past collab rating (0–5)<input name="collabRating" type="number" step="0.5" min={0} max={5} defaultValue={c.collab.rating} /></label>
            </div>
            <label>Past collab notes<textarea name="collabNotes" rows={3} defaultValue={c.collab.notes} placeholder="Reliability, turnaround, content quality…" /></label>
          </section>

          <div className="savebar">
            <button>Save changes</button>
          </div>
        </form>

        {/* Right: Milestones, DM Thread & Outreach Timeline */}
        <aside className="cd-rail">
          {hasMilestones && (
            <section className="card">
              <div className="card-head" style={{ marginBottom: ".75rem" }}>
                <h2>Deal &amp; email milestones</h2>
                {c.clientDecision && (
                  <span className={`pill ${c.clientDecision === "yes" ? "good" : "bad"}`}>
                    Client: {c.clientDecision === "yes" ? "Approved" : "Rejected"}
                  </span>
                )}
              </div>
              <dl className="kv">
                {dealClient && <><dt>Deal client</dt><dd>{dealClient.name}</dd></>}
                {c.agreedAt && <><dt>Agreed on</dt><dd>{fmtDateTime(c.agreedAt)}</dd></>}
                {c.declinedAt && <><dt>Declined on</dt><dd>{fmtDateTime(c.declinedAt)}</dd></>}
                {c.m1EmailAt && <><dt>M1 email</dt><dd>{fmtDateTime(c.m1EmailAt)}</dd></>}
                {c.guidelinesSentAt && <><dt>Guidelines sent</dt><dd>{fmtDateTime(c.guidelinesSentAt)}</dd></>}
                {c.scriptReminderSentAt && <><dt>Script reminder</dt><dd>{fmtDateTime(c.scriptReminderSentAt)}</dd></>}
                {c.deadlineEmailAt && <><dt>Deadline email</dt><dd>{fmtDateTime(c.deadlineEmailAt)}</dd></>}
              </dl>
              {c.clientNote && <p className="small muted" style={{ margin: ".7rem 0 0" }}><b>Client note:</b> {c.clientNote}</p>}
              {c.guidance && <p className="small" style={{ margin: ".6rem 0 0" }}><b>Human guidance:</b> {c.guidance}</p>}
            </section>
          )}

          <section className="card">
            <div className="card-head" style={{ marginBottom: ".75rem" }}>
              <h2>Conversation</h2>
              <span className="small muted">{chatTurns.length} message{chatTurns.length === 1 ? "" : "s"}</span>
            </div>
            {chatTurns.length ? (
              <div className="cd-thread">
                {chatTurns.map((m) => (
                  <div key={String(m._id)} className={`cd-msg ${m.direction}`}>
                    <div className="cd-msg-bubble">
                      <div>{m.text}</div>
                      <div className="cd-msg-meta">
                        <span>{m.direction === "in" ? "Creator" : m.by === "human" ? "Human" : "Claude"}</span>
                        {m.price && <span>· {m.price}</span>}
                        {m.status && m.status !== "sent" && <span>· {m.status}</span>}
                        <span>· {ago(m.at)}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty small" style={{ padding: "1.4rem .5rem" }}>No synced IG messages yet.</div>
            )}
          </section>

          <section className="card">
            <div className="card-head" style={{ marginBottom: ".75rem" }}>
              <h2>Outreach log</h2>
              <span className="small muted">{history.length} item{history.length === 1 ? "" : "s"}</span>
            </div>
            {history.length ? (
              <div className="hist">
                {history.map((o) => (
                  <div key={String(o._id)} className="cd-hist-item">
                    <div className="row" style={{ gap: ".4rem" }}>
                      <Badge s={o.channel}>{o.channel === "ig" ? "IG" : "Email"}</Badge>
                      {o.kind && <span className="chip soft">{o.kind}</span>}
                      <Badge s={o.status} />
                      <span className="muted small" style={{ marginLeft: "auto" }}>{ago(o.sentAt ?? o.createdAt)}</span>
                    </div>
                    {o.subject && <div className="small" style={{ fontWeight: 600, marginTop: ".35rem" }}>{o.subject}</div>}
                    <details style={{ marginTop: ".3rem" }}>
                      <summary className="small">View message</summary>
                      <div className="small">{o.message}</div>
                    </details>
                    {o.error && <div className="small" style={{ color: "var(--bad)", marginTop: ".25rem" }}>{o.error}</div>}
                  </div>
                ))}
              </div>
            ) : (
              <div className="empty small" style={{ padding: "1.4rem .5rem" }}>No outreach queued or sent yet.</div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
