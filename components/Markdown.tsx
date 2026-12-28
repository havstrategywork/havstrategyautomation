import type { ReactNode } from "react";

// Tiny markdown renderer for the AI study (headings, tables, lists, quotes, **bold**, *italic*, `code`, [SEEN]/[ANALYSED]/[INFERRED] tags).
// Builds React nodes only, so model output can never inject HTML. ponytail: no nested lists / links / code fences; use a real parser if the prompts need them.
const TAG = /\[(SEEN|ANALYSED|INFERRED)\]/g;
const inline = (s: string): ReactNode[] =>
  s.split(/(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|\[(?:SEEN|ANALYSED|INFERRED)\])/g).map((p, i) => {
    if (p.startsWith("**") && p.endsWith("**") && p.length > 4) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (p.startsWith("`") && p.endsWith("`") && p.length > 2) return <code key={i}>{p.slice(1, -1)}</code>;
    if (p.startsWith("*") && p.endsWith("*") && p.length > 2) return <em key={i}>{p.slice(1, -1)}</em>;
    const t = p.match(new RegExp(TAG.source)); if (t && t[0] === p) return <span key={i} className={`md-tag ${t[1].toLowerCase()}`}>{t[1]}</span>;
    return p;
  });
const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n"), out: ReactNode[] = [];
  for (let i = 0; i < lines.length; ) {
    const l = lines[i], k = out.length;
    if (!l.trim()) { i++; continue; }
    const h = l.match(/^(#{1,6})\s+(.*)/);
    if (h) { out.push(h[1].length <= 3 ? <h4 key={k}>{inline(h[2])}</h4> : <h5 key={k}>{inline(h[2])}</h5>); i++; continue; }
    if (l.trim().startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) { if (!/^[\s|:-]+$/.test(lines[i])) rows.push(cells(lines[i])); i++; }
      const [head, ...body] = rows;
      out.push(<div key={k} className="tablewrap md-table"><table><thead><tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead><tbody>{body.map((r, j) => <tr key={j}>{r.map((c, n) => <td key={n}>{inline(c)}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    if (l.startsWith(">")) { const q: string[] = []; while (i < lines.length && lines[i].startsWith(">")) q.push(lines[i++].replace(/^>\s?/, "")); out.push(<blockquote key={k}>{inline(q.join(" "))}</blockquote>); continue; }
    const li = /^\s*([-*]|\d+\.)\s+/;
    if (li.test(l)) {
      const ol = /^\s*\d+\./.test(l), items: string[] = [];
      while (i < lines.length && (li.test(lines[i]) || (lines[i].startsWith("  ") && lines[i].trim() && items.length))) { if (li.test(lines[i])) items.push(lines[i].replace(li, "")); else items[items.length - 1] += " " + lines[i].trim(); i++; }
      const L = items.map((x, j) => <li key={j}>{inline(x)}</li>);
      out.push(ol ? <ol key={k}>{L}</ol> : <ul key={k}>{L}</ul>); continue;
    }
    const p: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#|\||>|\s*([-*]|\d+\.)\s)/.test(lines[i])) p.push(lines[i++]);
    out.push(<p key={k}>{inline(p.join(" "))}</p>);
  }
  return <div className="md">{out}</div>;
}

/** Splits a study into [title, body] sections at "## " headings; text before the first one comes back with title "". */
export function sections(md: string): [string, string][] {
  const out: [string, string][] = []; let cur: [string, string[]] = ["", []];
  for (const l of md.replace(/\r/g, "").split("\n")) {
    const h = l.match(/^##\s+(.*)/);
    if (h) { out.push([cur[0], cur[1].join("\n")]); cur = [h[1].replace(/^\d+\.\s*/, ""), []]; } else cur[1].push(l);
  }
  out.push([cur[0], cur[1].join("\n")]);
  return out.filter(([t, b]) => t || b.trim());
}
