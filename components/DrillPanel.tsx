"use client";

import Link from "next/link";
import { Icon } from "./ui";

// One row in a drill-down list: shared by the funnel and the quick-stat buttons.
export type FunnelItem = { id: string; title: string; meta?: string; right?: string; href?: string };

export function DrillPanel({
  title,
  count,
  items,
  emptyText,
  onClose,
}: {
  title: string;
  count: number;
  items: FunnelItem[];
  emptyText: string;
  onClose?: () => void;
}) {
  return (
    <div className="card funnel-panel">
      <div className="card-head" style={{ marginBottom: ".75rem" }}>
        <div className="row" style={{ gap: ".6rem" }}>
          <h2>{title}</h2>
          <span className="pill">{count.toLocaleString("en-IN")} total{items.length < count ? ` · showing ${items.length}` : ""}</span>
        </div>
        {onClose && (
          <button type="button" className="ghost small-btn" onClick={onClose} aria-label={`Close ${title} list`}>
            <Icon name="x" size={14} /> Close
          </button>
        )}
      </div>
      {items.length ? (
        <ul className="feed funnel-list">
          {items.map((it) => {
            const row = (
              <>
                <div className="two" style={{ minWidth: 0 }}>
                  <b>{it.title}</b>
                  {it.meta && <small>{it.meta}</small>}
                </div>
                {it.right && <span className="t">{it.right}</span>}
              </>
            );
            return (
              <li key={it.id}>
                {it.href ? (
                  <Link href={it.href} className="funnel-row-link">
                    {row}
                  </Link>
                ) : (
                  row
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="empty" style={{ padding: "1.75rem 1rem" }}>{emptyText}</div>
      )}
    </div>
  );
}
