import Link from "next/link";
import { notFound } from "next/navigation";
import { ObjectId } from "mongodb";
import { db } from "@/lib/db";
import { tierOf } from "@/lib/fields";
import { Avatar, Badge, PageHead, ago } from "@/components/ui";
import Select from "@/components/mui/Select";
import { M1_VARS, isEngaged, m1Vars } from "@/lib/m1rules";
import { splitSubject } from "@/lib/dealrules";
import { render } from "@/lib/template";
import { addCreatorAction, saveM1Action, sendM1Action } from "../actions";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export default async function CampaignCreators({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string; add?: string; ok?: string; err?: string }> }) {
  const { id } = await params;
  const { q = "", add = "", ok, err } = await searchParams;
  if (!ObjectId.isValid(id)) notFound();
  const { briefs, clients, creators, outreach } = await db();
  const b = await briefs.findOne({ _id: new ObjectId(id) });
  if (!b) notFound();
  const cl = b.clientId ? await clients.findOne({ _id: b.clientId }) : null;

  const ids = b.shortlist.map((s) => s.creatorId);
  const [people, contacted, found] = await Promise.all([
    creators.find({ _id: { $in: ids } }).toArray(),
    outreach.find({ creatorId: { $in: ids }, kind: { $ne: "followup" }, status: { $in: ["queued", "sent"] } }).toArray(),
    add.trim() ? creators.find({ _id: { $nin: ids }, $or: [{ igHandle: new RegExp(esc(add.trim().replace(/^@/, "")), "i") }, { name: new RegExp(esc(add.trim()), "i") }] }).limit(10).toArray() : [],
  ]);
  const byId = new Map(people.map((c) => [String(c._id), c]));
  const dmd = new Set(contacted.map((o) => String(o.creatorId)));

  const needle = q.trim().toLowerCase();
  const rows = b.shortlist.flatMap((s) => {
    const c = byId.get(String(s.creatorId));
    if (!c) return [];
    if (needle && ![c.name, c.igHandle, c.location, ...(c.niches ?? [])].some((x) => x?.toLowerCase().includes(needle))) return [];
    const state = c.m1EmailAt ? `M1 emailed ${ago(c.m1EmailAt)}` : c.status === "Declined" ? "Declined" : dmd.has(String(c._id)) && !isEngaged(c.status) ? "Already contacted" : !c.igHandle ? "No handle" : !c.email ? "No email on file" : "";
    return [{ s, c, state }];
  });
  const ready = rows.filter((r) => !r.state);

  const product = b.products[0]?.name ?? "";
  let preview = "";
  if (cl?.m1Template && ready[0]) {
    try { const { subject, body } = splitSubject(render(cl.m1Template, m1Vars(ready[0].c, cl.name, product))); preview = `Subject: ${subject}\n\n${body}`; }
    catch (e) { preview = `Can't render: ${(e as Error).message}`; }
  }

  return (
    <>
      <PageHead title={b.client} sub={`${b.products.map((p) => p.name).join(" · ")} · ${b.shortlist.length} creators on this campaign · M1 sent to ${people.filter((c) => c.m1EmailAt).length}`}>
        <Link className="btn ghost" href="/campaigns">← Campaigns</Link>
      </PageHead>
      {err && <div className="notice" role="alert" style={{ borderLeftColor: "var(--bad)" }}>{err}</div>}
      {ok && <div className="notice" role="status">{ok}</div>}

      <section className="card campaign">
        <form className="form" action={saveM1Action}>
          <input type="hidden" name="id" value={id} />
          <label>M1 message (email). First line: Subject: ... ; use {M1_VARS.map((k) => `{{${k}}}`).join(" ")}. {"{{handle}}"} has no @, so write @{"{{handle}}"}. **bold** and lines starting with - work.
            <textarea name="m1Template" rows={14} required defaultValue={cl?.m1Template ?? ""} placeholder={"Subject: Gifted collaboration with {{brand}}\n\nHi {{name}},\n\nWe've been following @{{handle}}...\n- **Product:** {{product_name}}"} />
          </label>
          <div className="row spread">
            <span className="small muted">Sent from the server by email (Gmail). Nothing goes out until you tick creators below and click Send.</span>
            <button className="ghost">Save message</button>
          </div>
        </form>
        {preview && <pre className="small" style={{ whiteSpace: "pre-wrap", marginTop: "1rem" }}><b>Preview for @{ready[0].c.igHandle}:</b>{"\n\n"}{preview}</pre>}
      </section>

      <section className="card campaign">
        <div className="row spread">
          <form className="row" method="get">
            <input type="search" name="q" defaultValue={q} placeholder="Search this campaign: handle, name, niche, location" aria-label="Search creators" style={{ minWidth: 320 }} />
            <button className="ghost small-btn">Search</button>
            {q && <Link className="btn ghost small-btn" href={`/campaigns/${id}`}>Clear</Link>}
          </form>
          <form className="row" method="get">
            <input type="search" name="add" defaultValue={add} placeholder="Add a creator from the database: handle or name" aria-label="Find a creator to add" style={{ minWidth: 320 }} />
            <button className="ghost small-btn">Find</button>
          </form>
        </div>

        {found.length > 0 && (
          <div className="tablewrap" style={{ marginTop: "1rem" }}>
            <table>
              <thead><tr><th>Found</th><th className="num">Followers</th><th>Email</th><th /></tr></thead>
              <tbody>{found.map((c) => (
                <tr key={String(c._id)}>
                  <td><b>{c.igHandle ? `@${c.igHandle}` : c.name}</b> <span className="small muted">{c.name}</span></td>
                  <td className="num">{c.followers ? c.followers.toLocaleString("en-US") : "—"}</td>
                  <td className="small">{c.email ? "yes" : "no"}</td>
                  <td><form action={addCreatorAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="creatorId" value={String(c._id)} /><button className="small-btn">Add to campaign</button></form></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {add.trim() && !found.length && <p className="small muted">No creator in the database matches &quot;{add}&quot; (or they are already on this campaign).</p>}

        <form action={sendM1Action} className="form" style={{ marginTop: "1rem" }}>
          <input type="hidden" name="id" value={id} />
          <div className="tablewrap">
            <table>
              <thead><tr><th style={{ width: 40 }} /><th>Creator</th><th className="num">Followers</th><th>Type</th><th>Location</th><th>Email</th><th>State</th></tr></thead>
              <tbody>{rows.map(({ s, c, state }) => (
                <tr key={String(c._id)}>
                  <td><input type="checkbox" name="pick" value={String(c._id)} disabled={!!state} defaultChecked={!state} aria-label={`Send M1 to ${c.name}`} /></td>
                  <td><div className="who"><Avatar name={c.name} /><div className="two"><Link href={`/creators/${c._id}`}><b>{c.name}</b></Link>{c.igHandle && <small><a href={`https://www.instagram.com/${c.igHandle}/`} target="_blank" rel="noreferrer noopener">@{c.igHandle} ↗</a></small>}</div></div></td>
                  <td className="num">{c.followers ? c.followers.toLocaleString("en-US") : "—"}</td>
                  <td><span className="badge tier">{s.tier || tierOf(c.followers ?? 0)}</span></td>
                  <td className="small">{c.location ?? "—"}</td>
                  <td className="small">{c.email ?? "—"}</td>
                  <td className="small">{c.m1EmailAt ? <span title={c.m1EmailAt.toLocaleString("en-GB", { timeZone: "Asia/Kolkata" })}><Badge s="m1">✓ M1 sent {ago(c.m1EmailAt)}</Badge></span> : state || "Ready"}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {!rows.length && <p className="small muted">{needle ? "No creator on this campaign matches your search." : "No creators on this campaign yet. Use \"Add a creator\" above, or wait for Cowork's shortlist."}</p>}
          <div className="row spread">
            <div className="row">
              <span className="small muted">Product for {"{{product_name}}"}:</span>
              <Select name="product" compact ariaLabel="Product" defaultValue={product} options={b.products.map((p) => p.name)} />
            </div>
            <button disabled={!cl?.m1Template || !ready.length} title={!cl?.m1Template ? "Save the M1 message first" : !ready.length ? "No creator is ready (needs an email and no earlier contact)" : undefined}>Send M1 to ticked creators</button>
          </div>
        </form>
      </section>
    </>
  );
}
