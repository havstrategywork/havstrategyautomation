"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { removeChipFromState, type ChatContext, type FilterChip } from "@/lib/chatEngine";
import type { DashboardChatResponse } from "@/lib/chatTypes";

type Turn =
  | { id: string; role: "user"; text: string }
  | { id: string; role: "assistant"; data: DashboardChatResponse }
  | { id: string; role: "error"; text: string };

const STORAGE_KEY = "hav-dchat-v1";

const STARTERS = (isAdmin: boolean) => [
  "Find skincare creators below 15k",
  "Who needs human attention?",
  "DMs sent today & reply rate",
  "Pending briefs awaiting approval",
  ...(isAdmin ? ["Unassigned onboarding forms"] : ["Active clients & budgets"]),
];

const fmtNum = (n: number) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}k` : String(n));

const hue = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
const initialsOf = (name: string) =>
  name.replace(/[^\p{L}\p{N} ]/gu, "").split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";

const SparkIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />
  </svg>
);

const SendIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 19V5M5 12l7-7 7 7" />
  </svg>
);

const ResetIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);

const CloseIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

export default function DashboardChat({ isAdmin }: { isAdmin: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [closing, setClosing] = useState(false);
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [ctx, setCtx] = useState<ChatContext>({});
  const [busy, setBusy] = useState(false);

  const threadEndRef = useRef<HTMLDivElement>(null);
  const barInputRef = useRef<HTMLTextAreaElement>(null);
  const panelInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as { turns?: Turn[]; ctx?: ChatContext };
        if (Array.isArray(parsed.turns) && parsed.turns.length > 0) {
          setTurns(parsed.turns);
          setCtx(parsed.ctx ?? {});
        }
      }
    } catch {}
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ turns: turns.slice(-24), ctx }));
    } catch {}
  }, [turns, ctx]);

  useEffect(() => {
    if (expanded) threadEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns, busy, expanded]);

  const closeOverlay = useCallback(() => {
    if (!expanded || closing) return;
    setClosing(true);
    setTimeout(() => {
      setExpanded(false);
      setClosing(false);
    }, 200);
  }, [expanded, closing]);

  useEffect(() => {
    if (!expanded) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeOverlay();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [expanded, closeOverlay]);

  function autoResize(el: HTMLTextAreaElement | null) {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }

  async function sendQuery(raw: string) {
    const q = raw.trim();
    if (!q || busy) return;

    setClosing(false);
    setExpanded(true);
    setInput("");
    if (barInputRef.current) barInputRef.current.style.height = "auto";
    if (panelInputRef.current) panelInputRef.current.style.height = "auto";

    const userTurn: Turn = { id: `${Date.now()}-u`, role: "user", text: q };
    setTurns((t) => [...t, userTurn]);
    setBusy(true);

    try {
      const res = await fetch("/api/dashboard-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, context: ctx }),
      });
      const json = await res.json();
      if (!res.ok) {
        setTurns((t) => [...t, { id: `${Date.now()}-e`, role: "error", text: json?.error ?? "Something went wrong." }]);
      } else {
        const data = json as DashboardChatResponse;
        setCtx(data.context ?? {});
        setTurns((t) => [...t, { id: `${Date.now()}-a`, role: "assistant", data }]);
      }
    } catch {
      setTurns((t) => [...t, { id: `${Date.now()}-e`, role: "error", text: "Network error reaching the dashboard assistant." }]);
    } finally {
      setBusy(false);
      setTimeout(() => panelInputRef.current?.focus(), 60);
    }
  }

  async function removeChip(turnData: DashboardChatResponse, chip: FilterChip) {
    if (busy || !turnData.context?.creatorQuery) return;
    const updated = removeChipFromState(turnData.context.creatorQuery, turnData.context.sort, chip);

    setTurns((t) => [...t, { id: `${Date.now()}-u`, role: "user", text: `Remove filter: ${chip.label}` }]);
    setBusy(true);

    try {
      const res = await fetch("/api/dashboard-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ override: { creatorQuery: updated.parsed, sort: updated.sort }, context: ctx }),
      });
      const json = await res.json();
      if (!res.ok) {
        setTurns((t) => [...t, { id: `${Date.now()}-e`, role: "error", text: json?.error ?? "Could not update filters." }]);
      } else {
        const data = json as DashboardChatResponse;
        setCtx(data.context ?? {});
        setTurns((t) => [...t, { id: `${Date.now()}-a`, role: "assistant", data }]);
      }
    } catch {
      setTurns((t) => [...t, { id: `${Date.now()}-e`, role: "error", text: "Network error updating filters." }]);
    } finally {
      setBusy(false);
    }
  }

  function resetChat() {
    setTurns([]);
    setCtx({});
    setInput("");
    try { sessionStorage.removeItem(STORAGE_KEY); } catch {}
    setTimeout(() => panelInputRef.current?.focus(), 40);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void sendQuery(input);
    }
  }

  const activeChipsCount =
    ctx.lastIntent === "creators" && ctx.creatorQuery
      ? (ctx.creatorQuery.terms.length +
          ctx.creatorQuery.tiers.length +
          ctx.creatorQuery.statuses.length +
          (ctx.creatorQuery.requireEmail !== undefined ? 1 : 0) +
          (ctx.creatorQuery.contacted !== undefined ? 1 : 0) +
          (ctx.creatorQuery.maxRate ? 1 : 0) +
          (ctx.creatorQuery.minEngagement !== undefined ? 1 : 0) +
          (ctx.creatorQuery.minFollowers !== undefined || ctx.creatorQuery.maxFollowers !== undefined ? 1 : 0))
      : 0;

  return (
    <>
      <section className="dchat-launcher card" aria-label="Dashboard assistant">
        <div className="dchat-launcher-top">
          <div className="row" style={{ gap: ".5rem" }}>
            <span className="dchat-spark sm" aria-hidden="true"><SparkIcon size={13} /></span>
            <span className="dchat-launcher-title">Ask your workspace</span>
            <span className="dchat-live-pill">Instant query · Live DB</span>
          </div>
          {turns.length > 0 && (
            <button
              type="button"
              className="ghost small-btn"
              onClick={() => { setClosing(false); setExpanded(true); setTimeout(() => panelInputRef.current?.focus(), 60); }}
            >
              Resume chat ({Math.ceil(turns.length / 2)})
            </button>
          )}
        </div>

        <div className="dchat-bar">
          <textarea
            ref={barInputRef}
            rows={1}
            value={expanded ? "" : input}
            placeholder="Ask anything — e.g. “skincare creators below 15k”, “who needs attention?”, “dms today”…"
            aria-label="Ask the dashboard assistant"
            onChange={(e) => { setInput(e.target.value); autoResize(e.target); }}
            onKeyDown={onKeyDown}
          />
          <button
            type="button"
            className="dchat-send"
            disabled={!input.trim() || busy}
            aria-label="Send query"
            onClick={() => void sendQuery(input)}
          >
            <SendIcon />
          </button>
        </div>

        <div className="dchat-starters">
          {STARTERS(isAdmin).map((prompt) => (
            <button key={prompt} type="button" className="dchat-chip-btn" onClick={() => void sendQuery(prompt)}>
              {prompt}
            </button>
          ))}
        </div>
      </section>

      {expanded && (
        <section
          className={`dchat-screen${closing ? " closing" : ""}`}
          role="dialog"
          aria-modal="true"
          aria-label="Dashboard assistant"
        >
          <header className="dchat-head">
            <div className="dchat-head-inner">
              <div className="row" style={{ gap: ".7rem" }}>
                <span className="dchat-spark" aria-hidden="true"><SparkIcon /></span>
                <div>
                  <div className="row" style={{ gap: ".45rem" }}>
                    <b>Dashboard Assistant</b>
                    <span className="dchat-live-pill">Live DB</span>
                  </div>
                  <small>Structured query breakdown across creators, clients, briefs &amp; metrics</small>
                </div>
              </div>
              <div className="row" style={{ gap: ".5rem" }}>
                <button type="button" className="ghost small-btn" onClick={resetChat}>
                  <ResetIcon /> New chat
                </button>
                <button type="button" className="ghost small-btn" onClick={closeOverlay}>
                  <CloseIcon /> Back to dashboard <kbd className="dchat-kbd">Esc</kbd>
                </button>
              </div>
            </div>
          </header>

          <div className="dchat-thread-wrap">
            <div className="dchat-thread">
              {turns.length === 0 && (
                <div className="dchat-empty">
                  <span className="dchat-spark lg" aria-hidden="true"><SparkIcon size={22} /></span>
                  <h2>What can I help you find?</h2>
                  <p className="muted">Ask in plain English — filter creators by niche, follower count, engagement, or budget, check escalations, or pull today&apos;s outreach stats.</p>
                  <div className="dchat-starters" style={{ justifyContent: "center", marginTop: ".4rem" }}>
                    {STARTERS(isAdmin).map((prompt) => (
                      <button key={prompt} type="button" className="dchat-chip-btn" onClick={() => void sendQuery(prompt)}>
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {turns.map((turn) => {
                if (turn.role === "user") {
                  return (
                    <div key={turn.id} className="dchat-msg me">
                      <div className="dchat-bubble me">{turn.text}</div>
                    </div>
                  );
                }
                if (turn.role === "error") {
                  return (
                    <div key={turn.id} className="dchat-msg bot">
                      <span className="dchat-spark sm" aria-hidden="true"><SparkIcon size={13} /></span>
                      <div className="dchat-bubble bot bad">{turn.text}</div>
                    </div>
                  );
                }

                const d = turn.data;
                return (
                  <div key={turn.id} className="dchat-msg bot">
                    <span className="dchat-spark sm" aria-hidden="true"><SparkIcon size={13} /></span>
                    <div className="dchat-bot-col">
                      <p className="dchat-answer">{d.answer}</p>

                      {d.corrections && d.corrections.length > 0 && (
                        <p className="small muted" style={{ margin: ".3rem 0 0" }}>
                          Typo matched: {d.corrections.map((c) => `“${c.from}” → “${c.to}”`).join(", ")}
                        </p>
                      )}

                      {d.note && <div className="dchat-note">{d.note}</div>}

                      {d.chips && d.chips.length > 0 && (
                        <div className="dchat-understood">
                          <span className="small muted">Filters:</span>
                          {d.chips.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              className="dchat-filter-pill"
                              title={`Remove ${c.label}`}
                              onClick={() => void removeChip(d, c)}
                            >
                              <span>{c.label}</span>
                              <span className="dchat-pill-x" aria-hidden="true">×</span>
                            </button>
                          ))}
                        </div>
                      )}

                      {d.metrics && d.metrics.length > 0 && (
                        <div className="dchat-metrics">
                          {d.metrics.map((m) => (
                            <div key={m.label} className={`dchat-metric${m.tone ? ` ${m.tone}` : ""}`}>
                              <span className="small muted">{m.label}</span>
                              <b>{m.value}</b>
                              {m.sub && <small className="muted">{m.sub}</small>}
                            </div>
                          ))}
                        </div>
                      )}

                      {d.attention && d.attention.length > 0 && (
                        <div className="dchat-list">
                          {d.attention.map((a, i) => (
                            <Link key={i} href={a.href} className="dchat-row-card">
                              <div>
                                <b>{a.title}</b>
                                <small className="muted" style={{ display: "block" }}>{a.detail}</small>
                              </div>
                              <div className="row" style={{ gap: ".5rem" }}>
                                <span className="pill warn">{a.kind}</span>
                                <span className="small muted">Open →</span>
                              </div>
                            </Link>
                          ))}
                        </div>
                      )}

                      {d.creators && d.creators.length > 0 && (
                        <div className="dchat-list">
                          {d.creators.map((c) => {
                            const h = hue(c.name);
                            return (
                              <div key={c.id} className="dchat-row-card creator">
                                <span
                                  className="dchat-av"
                                  style={{ background: `linear-gradient(135deg, hsl(${h} 62% 52%), hsl(${(h + 40) % 360} 62% 42%))` }}
                                  aria-hidden="true"
                                >
                                  {initialsOf(c.name)}
                                </span>
                                <div className="dchat-card-body">
                                  <div className="row spread" style={{ gap: ".5rem" }}>
                                    <div className="row" style={{ gap: ".45rem" }}>
                                      <Link href={`/creators/${c.id}`}><b>{c.name}</b></Link>
                                      {c.igHandle && (
                                        <a className="small muted" href={`https://www.instagram.com/${c.igHandle}/`} target="_blank" rel="noopener noreferrer">
                                          @{c.igHandle} ↗
                                        </a>
                                      )}
                                      <span className="badge" data-s={c.status}>{c.status}</span>
                                      {c.score !== null && <span className="pill good">Score {c.score}</span>}
                                    </div>
                                    <Link href={`/creators/${c.id}`} className="small dchat-card-go">Profile →</Link>
                                  </div>
                                  <div className="dchat-meta-line">
                                    <span><b>{fmtNum(c.followers)}</b> ({c.tier})</span>
                                    {c.engagementRate != null && <span><b>{c.engagementRate}%</b> ER</span>}
                                    {c.location && <span>{c.location}</span>}
                                    {c.agreedRate ? <span>Agreed <b>{c.agreedRate}</b></span> : c.quotedRate ? <span>Quoted <b>{c.quotedRate}</b></span> : null}
                                    {c.email && <span>{c.email}</span>}
                                  </div>
                                  {c.niches.length > 0 && (
                                    <div className="chips" style={{ marginTop: ".4rem" }}>
                                      {c.niches.slice(0, 5).map((n) => <span key={n} className="chip soft">{n}</span>)}
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                          {d.total && d.total > 12 && (
                            <div className="small muted" style={{ paddingLeft: ".2rem" }}>
                              Showing top 12 of {d.total} matching creators. Add a refinement below (e.g. “only with email” or “sort by engagement”).
                            </div>
                          )}
                        </div>
                      )}

                      {d.recentMessages && d.recentMessages.length > 0 && (
                        <div className="dchat-list" style={{ marginTop: ".6rem" }}>
                          <span className="small muted">Recent messages:</span>
                          {d.recentMessages.map((m, idx) => (
                            <div key={idx} className="dchat-row-card" style={{ padding: ".5rem .75rem" }}>
                              <span className="small">
                                <b>{m.direction === "in" ? "Creator" : "Team"}:</b> {m.text}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {d.clients && d.clients.length > 0 && (
                        <div className="dchat-list">
                          {d.clients.map((cl) => (
                            <Link key={cl.id} href={`/creators?clientId=${cl.id}`} className="dchat-row-card">
                              <div>
                                <b>{cl.name}</b>
                                <small className="muted" style={{ display: "block", marginTop: ".15rem" }}>
                                  {[cl.niches.slice(0, 3).join(", "), cl.locations.slice(0, 2).join(", "), cl.maxRate ? `Max ${cl.maxRate}` : ""].filter(Boolean).join(" · ") || "No filters set"}
                                </small>
                              </div>
                              <span className="small">Ranked creators →</span>
                            </Link>
                          ))}
                        </div>
                      )}

                      {d.briefs && d.briefs.length > 0 && (
                        <div className="dchat-list">
                          {d.briefs.map((b) => (
                            <Link key={b.id} href="/campaigns" className="dchat-row-card">
                              <div>
                                <b>{b.client}</b>
                                <small className="muted" style={{ display: "block", marginTop: ".15rem" }}>
                                  {b.products.join(", ") || "Campaign brief"} · {b.shortlistCount} shortlisted
                                </small>
                              </div>
                              <span className="badge" data-s={b.status}>{b.status.replace("_", " ")}</span>
                            </Link>
                          ))}
                        </div>
                      )}

                      {d.submissions && d.submissions.length > 0 && (
                        <div className="dchat-list">
                          {d.submissions.map((s) => (
                            <div key={s.id} className="dchat-row-card">
                              <div>
                                <div className="row" style={{ gap: ".45rem" }}>
                                  <b>{s.company}</b>
                                  {s.assignedTeamName ? (
                                    <span className="pill good">{s.assignedTeamName}</span>
                                  ) : (
                                    <span className="pill warn">Unassigned</span>
                                  )}
                                </div>
                                <small className="muted" style={{ display: "block", marginTop: ".15rem" }}>
                                  {s.name} ({s.email}) · {s.services.join(", ")}
                                </small>
                              </div>
                              <div className="row" style={{ gap: ".55rem" }}>
                                {s.sheetUrl && <a className="small" href={s.sheetUrl} target="_blank" rel="noopener noreferrer">Sheet ↗</a>}
                                <Link className="small" href="/onboarding-responses">Assign →</Link>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {d.alternatives && d.alternatives.length > 0 && (
                        <div className="dchat-followups">
                          <span className="small muted">Did you mean:</span>
                          {d.alternatives.map((alt) => (
                            <button key={alt.query} type="button" className="dchat-chip-btn" onClick={() => void sendQuery(alt.query)}>
                              {alt.label}
                            </button>
                          ))}
                        </div>
                      )}

                      {d.suggestions && d.suggestions.length > 0 && (
                        <div className="dchat-followups">
                          <span className="small muted">Try next:</span>
                          {d.suggestions.map((sug) => (
                            <button key={sug} type="button" className="dchat-chip-btn" onClick={() => void sendQuery(sug)}>
                              {sug}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {busy && (
                <div className="dchat-msg bot">
                  <span className="dchat-spark sm" aria-hidden="true"><SparkIcon size={13} /></span>
                  <div className="dchat-bot-col">
                    <div className="dchat-typing">
                      <span className="dchat-dots" aria-hidden="true"><i /><i /><i /></span>
                      <span className="small muted">Breaking down query &amp; searching workspace…</span>
                    </div>
                  </div>
                </div>
              )}
              <div ref={threadEndRef} />
            </div>
          </div>

          <footer className="dchat-foot">
            <div className="dchat-foot-inner">
              {activeChipsCount > 0 && (
                <div className="row spread" style={{ marginBottom: ".45rem", padding: "0 .25rem" }}>
                  <span className="small muted">{activeChipsCount} active filter{activeChipsCount === 1 ? "" : "s"} in context</span>
                  <button type="button" className="link-btn small" onClick={() => void sendQuery("reset")}>Clear filters</button>
                </div>
              )}
              <div className="dchat-bar compact">
                <textarea
                  ref={panelInputRef}
                  rows={1}
                  value={input}
                  placeholder="Ask a follow-up (e.g. “only with email”, “sort by engagement”) or start a new query…"
                  aria-label="Follow-up query"
                  onChange={(e) => { setInput(e.target.value); autoResize(e.target); }}
                  onKeyDown={onKeyDown}
                />
                <button
                  type="button"
                  className="dchat-send"
                  disabled={!input.trim() || busy}
                  aria-label="Send query"
                  onClick={() => void sendQuery(input)}
                >
                  <SendIcon />
                </button>
              </div>
              <div className="dchat-foot-hint">
                <span>Press <kbd className="dchat-kbd">Enter</kbd> to send · <kbd className="dchat-kbd">Shift+Enter</kbd> for new line</span>
              </div>
            </div>
          </footer>
        </section>
      )}
    </>
  );
}
