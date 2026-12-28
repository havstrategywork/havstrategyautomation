import Link from "next/link";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { db } from "@/lib/db";
import { currentUser } from "@/lib/session";
import { scoreAds } from "@/lib/adIntel";
import { listProjects } from "@/lib/projectNotion";
import { runStudy, startStudy } from "@/lib/studies";
import { Badge, PageHead, Pagination, Score, ago } from "@/components/ui";
import Select from "@/components/mui/Select";
import { Markdown, sections } from "@/components/Markdown";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // the study runs in after() on this request
const DAY = 864e5, LONG = 30, PAGE_SIZE = 12;
const TABS = [["strategy", "Strategy"], ["competitors", "Competitors"], ["ads", "Ads to study"]] as const;
type Sp = { err?: string; project?: string; page?: string; tab?: string; study?: string };

async function start(fd: FormData) {
  "use server";
  if (!(await currentUser())) return;
  const project = String(fd.get("project") ?? "");
  let err = "";
  if (!project) err = "Pick a project first.";
  else try { const id = await startStudy(project); after(() => runStudy(id)); } catch (e) { err = (e as Error).message; }
  redirect(err ? `/competitors?err=${encodeURIComponent(err)}` : "/competitors");
}

const url = (sp: Sp, o: Partial<Sp>) => { const q = new URLSearchParams(Object.entries({ ...sp, err: undefined, ...o }).filter(([, v]) => v) as [string, string][]); return `/competitors${q.size ? `?${q}` : ""}`; };

// Competitor ad intelligence (lib/adIntel.ts). Only what sources observed: ad counts, age, repeats, public engagement. No competitor spend/CTR/ROAS exists here.
export default async function Competitors({ searchParams }: { searchParams: Promise<Sp> }) {
  const sp = await searchParams, tab = TABS.some(([k]) => k === sp.tab) ? sp.tab! : "strategy";
  const { competitors, ads, studies } = await db();
  const [projects, listErr] = await listProjects().then((p) => [p, ""] as const, (e: Error) => [[] as string[], e.message] as const);
  const [allComps, allAds, runs] = await Promise.all([competitors.find().toArray(), ads.find().sort({ lastSeen: -1 }).limit(5000).toArray(), studies.find({}, { projection: { context: 0, breakdown: 0 } }).sort({ createdAt: -1 }).limit(30).toArray()]);
  const comps = sp.project ? allComps.filter((c) => c.projects?.includes(sp.project!)) : allComps, ids = new Set(comps.map((c) => String(c._id)));
  const all = sp.project ? allAds.filter((a) => ids.has(String(a.competitorId))) : allAds;
  const ranked = scoreAds(all), active = ranked.filter((r) => r.ad.active), since = Date.now() - 30 * DAY;
  const name = new Map(comps.map((c) => [String(c._id), c.name]));
  const cards = comps.map((c) => {
    const mine = active.filter((r) => String(r.ad.competitorId) === String(c._id)), fm = (["video", "image", "carousel"] as const).map((f) => [f, mine.filter((r) => r.ad.format === f).length] as const).filter(([, n]) => n);
    return { c, n: mine.length, long: mine.filter((r) => r.days >= LONG).length, top: mine[0]?.score, fm, newest: Math.min(...mine.map((r) => r.days), Infinity) };
  }).sort((a, b) => b.n - a.n);
  const pages = Math.max(1, Math.ceil(active.length / PAGE_SIZE)), currentPage = Math.min(Math.max(1, Number(sp.page) || 1), pages);
  const run = runs.find((r) => String(r._id) === sp.study) ?? runs[0];
  const kpis: [number, string][] = [[active.length, "Active ads tracked"], [cards.filter((x) => x.n).length, "Competitors advertising"], [all.filter((a) => +a.firstSeen >= since).length, "New creatives, 30 days"], [active.filter((r) => r.days >= LONG).length, `Running ${LONG}+ days`]];

  return (
    <>
      <PageHead title="Competitor ads" sub="What competitors are running, from ads our sources observed. Longevity is a signal to study an ad, not proof it makes money. Spend, CTR and ROAS aren't public and aren't estimated here.">
        <form method="get" className="row"><input type="hidden" name="tab" value={tab} /><Select name="project" compact ariaLabel="Show ads for" defaultValue={sp.project ?? ""} options={[{ value: "", label: "All projects" }, ...projects]} /><button className="ghost small-btn">Filter</button></form>
      </PageHead>
      {(sp.err || listErr) && <p className="callout bad">{sp.err || listErr}</p>}
      <div className="cstats">{kpis.map(([n, l]) => <div key={l}><b>{n}</b><span>{l}</span></div>)}</div>
      <nav className="ctabs">{TABS.map(([k, l]) => <Link key={k} href={url(sp, { tab: k, page: undefined })} className={k === tab ? "on" : ""}>{l}{k === "ads" && <i>{active.length}</i>}{k === "competitors" && <i>{cards.length}</i>}{k === "strategy" && <i>{runs.length}</i>}</Link>)}</nav>

      {tab === "strategy" && (
        <div className="cstudy">
          <aside>
            <form action={start} className="analyse-box">
              <b>New analysis</b>
              <p className="small muted">Reads the project's KT and meeting notes from Notion, finds its competitors, pulls their ads and writes a strategy. Takes a minute or two.</p>
              <Select name="project" compact ariaLabel="Project" options={[{ value: "", label: "Choose a project" }, ...projects]} />
              <button className="small-btn">Analyse</button>
            </form>
            <div className="slist">{runs.map((r) => (
              <Link key={String(r._id)} href={url(sp, { tab: "strategy", study: String(r._id) })} className={run && String(run._id) === String(r._id) ? "on" : ""}>
                <span>{r.project}</span><Badge s={r.status === "done" ? "Agreed" : r.status === "failed" ? "failed" : "queued"}>{r.status === "new" ? "running" : r.status}</Badge><small>{ago(r.updatedAt)}</small>
              </Link>
            ))}{!runs.length && <p className="small muted">No studies yet.</p>}</div>
          </aside>
          <section>
            {run ? <>
              <div className="rhead"><h2>{run.project}</h2><Badge s={run.status === "done" ? "Agreed" : run.status === "failed" ? "failed" : "queued"}>{run.status === "new" ? "running" : run.status}</Badge><span className="small muted">{ago(run.updatedAt)}</span></div>
              {!!run.competitors?.length && <div className="chips">{run.competitors.map((c) => <span key={c} className="chip">{c}</span>)}</div>}
              {run.note && <div className={`callout${run.status === "failed" ? " bad" : ""}`}>{run.note}</div>}
              {run.strategy ? sections(run.strategy).map(([t, body], i) => <section key={i} className="sec">{t && <h3>{t}</h3>}<Markdown text={body} /></section>) : run.status !== "failed" && <p className="small muted">Working on it. Refresh in a minute.</p>}
            </> : <p className="small muted">Pick a project and press Analyse to write the first strategy.</p>}
          </section>
        </div>
      )}

      {tab === "competitors" && (
        <div className="cgrid">{cards.map(({ c, n, long, top, fm, newest }) => (
          <article key={String(c._id)} className="ccard">
            <header><h3>{c.name}</h3>{top !== undefined && <Score n={top} />}</header>
            <div className="small muted">{[c.industry, c.countries?.join("/")].filter(Boolean).join(" · ") || "—"}{c.website && <> · <a href={c.website} target="_blank" rel="noreferrer">site</a></>}</div>
            <dl><div><dt>Active</dt><dd>{n}</dd></div><div><dt>{LONG}+ days</dt><dd>{long}</dd></div><div><dt>Newest</dt><dd>{newest === Infinity ? "—" : `${newest}d`}</dd></div></dl>
            {n > 0 && <div className="fbar">{fm.map(([f, k]) => <i key={f} className={f} style={{ flex: k }} title={`${f} ${k}`} />)}</div>}
            <div className="small muted">{fm.map(([f, k]) => `${f} ${k}`).join(" · ") || "No active ads"}</div>
          </article>
        ))}{!cards.length && <p className="small muted">No competitors yet. Run a strategy analysis to add some.</p>}</div>
      )}

      {tab === "ads" && (
        <>
          <div className="agrid">{active.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map((r) => (
            <article key={String(r.ad._id)} className="acard">
              <header><Score n={r.score} /><b>{name.get(String(r.ad.competitorId))}</b><span className={`fmt ${r.ad.format}`}>{r.ad.format}</span></header>
              <p>{r.ad.headline && <strong>{r.ad.headline}. </strong>}{r.ad.copy.slice(0, 220)}{r.ad.copy.length > 220 && "…"}</p>
              <footer>
                <span>{r.days}d running</span><span>{r.variants} variant{r.variants > 1 ? "s" : ""}</span>
                {r.ad.reach && <span title="As published by the Ad Library">{[r.ad.reach.ages, r.ad.reach.gender, r.ad.reach.locations?.slice(0, 3).join(", ")].filter(Boolean).join(" · ")}</span>}
                {r.ad.landingUrl && <a href={r.ad.landingUrl} target="_blank" rel="noreferrer">landing page ↗</a>}
              </footer>
              <small className="muted">Scored on {r.basis.join(", ")}</small>
            </article>
          ))}{!active.length && <p className="small muted">No ads yet. Register competitors with POST /api/competitors and push observations to POST /api/ads/ingest (see lib/adIntel.ts).</p>}</div>
          <Pagination page={currentPage} total={active.length} pageSize={PAGE_SIZE} basePath="/competitors" params={{ tab: "ads", ...(sp.project && { project: sp.project }) }} itemLabel="ads" />
        </>
      )}
    </>
  );
}
