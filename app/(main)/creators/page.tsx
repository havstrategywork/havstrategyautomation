import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { searchCreators, upsertCreator } from "@/lib/queries";
import { parseCsv } from "@/lib/csv";
import { STATUSES, TIERS, tierOf } from "@/lib/fields";
import { makePageUrl } from "@/lib/pagination";
import type { ParsedCreatorQuery, QuerySort } from "@/lib/creatorQuery";
import { Avatar, Badge, PageHead, Pagination, Score } from "@/components/ui";

import Select from "@/components/mui/Select";
export const dynamic = "force-dynamic";

async function importCsv(f: FormData) {
  "use server";
  const file = f.get("file") as File;
  if (!file?.size) redirect("/creators?msg=" + encodeURIComponent("Choose a CSV file first"));
  const { clients } = await db();
  const byName = new Map((await clients.find().toArray()).map((c) => [c.name.toLowerCase(), c._id]));
  let ok = 0;
  const notes: string[] = [];
  try {
    for (const [i, r] of parseCsv(await file.text()).entries()) {
      notes.push(...r.warnings);
      const ids = r.suggestedNames.flatMap((n) => byName.get(n.toLowerCase()) ?? (notes.push(`row ${i + 2}: no client named "${n}"`), []));
      try { await upsertCreator({ ...r.payload, ...(ids.length && { suggestedVia: ids }) }); ok++; }
      catch (e) { notes.push(`row ${i + 2}: ${(e as Error).message}`); }
    }
  } catch (e) { notes.push((e as Error).message); }
  redirect("/creators?msg=" + encodeURIComponent(`Imported ${ok}. ${notes.length ? `${notes.length} issue(s): ` + notes.slice(0, 6).join("; ") : ""}`));
}

const Yes = ({ on, label }: { on: boolean; label: string }) => <span className={on ? "ok" : "no"} title={on ? `${label} available` : `No ${label}`}>{on ? "●" : "○"} {label}</span>;

const SORTS = new Set<QuerySort>(["relevance", "score", "followers", "engagement", "recent", "random"]);

function queryPills(p: ParsedCreatorQuery) {
  const pills: string[] = [];
  if (p.terms.length) pills.push(`Terms: ${p.terms.join(", ")}`);
  if (p.excludeTerms.length) pills.push(`Exclude: ${p.excludeTerms.join(", ")}`);
  if (p.tiers.length) pills.push(`Tier: ${p.tiers.join(", ")}`);
  if (p.excludeTiers.length) pills.push(`Exclude tier: ${p.excludeTiers.join(", ")}`);
  if (p.minFollowers !== undefined || p.maxFollowers !== undefined) {
    const lo = p.minFollowers !== undefined ? p.minFollowers.toLocaleString() : "0";
    const hi = p.maxFollowers !== undefined ? p.maxFollowers.toLocaleString() : "∞";
    pills.push(`Followers: ${lo}–${hi}`);
  }
  if (p.minEngagement !== undefined || p.maxEngagement !== undefined) {
    pills.push(`ER: ${p.minEngagement ?? 0}%–${p.maxEngagement ?? "∞"}%`);
  }
  if (p.maxRate) pills.push(`Max rate: ${p.maxRate.amt.toLocaleString()}${p.maxRate.cur ? ` ${p.maxRate.cur}` : ""}`);
  if (p.requireEmail === true) pills.push("Email: required");
  if (p.requireEmail === false) pills.push("Email: none");
  if (p.requirePhone === true) pills.push("Phone: required");
  if (p.requireIg === true) pills.push("IG: required");
  if (p.contacted === false) pills.push("Not contacted");
  if (p.contacted === true) pills.push("Already contacted");
  if (p.statuses.length) pills.push(`Status: ${p.statuses.join(", ")}`);
  if (p.excludeStatuses.length) pills.push(`Exclude status: ${p.excludeStatuses.join(", ")}`);
  return pills;
}

export default async function Creators({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const sp = await searchParams;
  const { clients } = await db();
  const sortParam = SORTS.has(sp.sort as QuerySort) ? (sp.sort as QuerySort) : undefined;
  const [clientList, res] = await Promise.all([
    clients.find().toArray(),
    searchCreators({
      clientId: sp.clientId,
      niche: sp.niche,
      q: sp.q,
      minScore: Number(sp.minScore || 0),
      status: sp.status,
      tier: sp.tier,
      sort: sortParam,
      seed: sp.seed,
    }),
  ]);
  const rows = res.items;
  const clientName = new Map(clientList.map((c) => [String(c._id), c.name]));
  const withClient = rows.length > 0 && rows[0].score !== null;
  const activeClient = clientList.find((c) => String(c._id) === sp.clientId);
  const pills = sp.q ? queryPills(res.parsed) : [];
  const hasQuery = Boolean(sp.q?.trim());
  const hasFilters = Boolean(sp.q || sp.clientId || sp.niche || sp.status || sp.tier || sp.minScore || sp.sort);

  const PAGE_SIZE = 15;
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(Math.max(1, Number(sp.page) || 1), totalPages);
  const pagedRows = rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  const pageParams = { ...sp, ...(res.sort === "random" && res.seed ? { sort: "random", seed: res.seed } : {}) };
  const nextSeed = String(Math.floor(100000 + Math.random() * 900000));
  const shuffleHref = makePageUrl("/creators", { ...sp, sort: "random", seed: nextSeed }, 1);
  const exportHref = hasFilters ? makePageUrl("/creators/export", pageParams, 1) : "/creators/export";

  return (
    <>
      <PageHead title="Creators" sub={`${total} creator${total === 1 ? "" : "s"}${activeClient ? ` · ranked for ${activeClient.name}` : ""}${res.sort === "random" ? " · shuffled" : ""}${totalPages > 1 ? ` · Page ${currentPage} of ${totalPages}` : ""}`}>
        <a className="btn ghost" href={exportHref}>{hasFilters ? "Export filtered CSV" : "Export CSV"}</a>
      </PageHead>
      {sp.msg && <div className="notice">{sp.msg}</div>}

      <form className="card filters">
        <label style={{ gridColumn: "1 / -1" }}>
          Smart query
          <input name="q" defaultValue={sp.q} placeholder='Try: mumbai skincare 10k-50k >3% with email not contacted -declined' />
        </label>
        <Select label="Rank for client" name="clientId" defaultValue={sp.clientId ?? ""} options={[{ value: "", label: "No client" }, ...clientList.map((c) => ({ value: String(c._id), label: c.name }))]} />
        <Select label="Status" name="status" defaultValue={sp.status ?? ""} options={[{ value: "", label: "Any" }, ...STATUSES]} />
        <Select label="Tier" name="tier" defaultValue={sp.tier ?? ""} options={[{ value: "", label: "Any" }, ...TIERS]} />
        <label>Niche<input name="niche" defaultValue={sp.niche} placeholder="fitness" /></label>
        <label>Min score<input name="minScore" type="number" defaultValue={sp.minScore} /></label>
        <Select
          label="Sort"
          name="sort"
          defaultValue={sp.sort ?? ""}
          options={[
            { value: "", label: activeClient ? "Client fit" : hasQuery ? "Best match" : "Newest" },
            { value: "relevance", label: "Best match" },
            { value: "random", label: "Random shuffle" },
            { value: "followers", label: "Most followers" },
            { value: "engagement", label: "Highest engagement" },
            { value: "recent", label: "Newest" },
          ]}
        />
        <div className="row">
          <button>Apply</button>
          <Link href={shuffleHref} className="btn ghost" title="Return a random sample of matching creators">Shuffle</Link>
          <Link href="/creators" className="btn ghost">Reset</Link>
        </div>
      </form>

      {pills.length > 0 && (
        <div className="chips" style={{ marginTop: ".75rem" }}>
          {pills.map((p) => <span key={p} className="chip soft">{p}</span>)}
          {res.sort === "random" && res.seed && <span className="chip soft">Seed: {res.seed}</span>}
        </div>
      )}

      <details className="card" style={{ marginTop: "1rem" }}>
        <summary>Import creators from CSV</summary>
        <form action={importCsv} className="row end" style={{ marginTop: ".75rem" }}>
          <label style={{ flex: "1 1 260px" }}>CSV file (same columns as the sheet; re-importing updates existing creators)<input name="file" type="file" accept=".csv,text/csv" /></label>
          <button>Import</button>
        </form>
      </details>

      <div className="tablewrap" style={{ marginTop: "1rem" }}>
        <table>
          <thead><tr>{withClient && <th>Fit</th>}<th>Creator</th><th className="num">Followers</th><th>Category / location</th><th>Reach</th><th>Status</th><th>DM sent</th><th className="num">Suggested</th><th className="num">Quoted / agreed</th></tr></thead>
          <tbody>
            {pagedRows.map((c) => (
              <tr key={String(c._id)}>
                {withClient && <td><Score n={c.score!} /></td>}
                <td>
                  <div className="who">
                    <Avatar name={c.name} />
                    <div className="two">
                      <Link href={`/creators/${c._id}`}><b>{c.name}</b></Link>
                      <small>{c.igHandle ? `@${c.igHandle}` : "no handle"}{hasQuery && c.matchedIn.length > 0 ? ` · matched ${c.matchedIn.join(", ")}` : ""}</small>
                    </div>
                  </div>
                </td>
                <td className="num">
                  {c.followers ? c.followers.toLocaleString() : "—"} <Badge s="tier">{tierOf(c.followers)}</Badge>
                  {c.engagementRate != null && <div className="small muted">{c.engagementRate}% ER</div>}
                </td>
                <td><div className="two">{c.igCategory ?? <span className="muted">—</span>}<small>{c.location}</small></div></td>
                <td><div className="two"><Yes on={!!c.igHandle} label="IG" /><small><Yes on={!!c.email} label="Email" /></small></div></td>
                <td><Badge s={c.status ?? "New"} /></td>
                <td className="muted">{c.dmSentAt ? new Date(c.dmSentAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "—"}</td>
                <td className="num" title={(c.suggestedVia ?? []).map((i) => clientName.get(String(i))).join(", ")}>{c.suggestedVia?.length ?? 0}×</td>
                <td className="num">{c.quotedRate ?? "—"} / {c.agreedRate ?? "—"}</td>
              </tr>
            ))}
            {!total && <tr><td colSpan={withClient ? 10 : 9}><div className="empty">No creators match these filters.</div></td></tr>}
          </tbody>
        </table>
      </div>

      <Pagination page={currentPage} total={total} pageSize={PAGE_SIZE} basePath="/creators" params={pageParams} itemLabel="creators" />
    </>
  );
}
