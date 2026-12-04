"use client";
// DMs today / reply rate / needs you: uniform click-to-drill-in KPI cards.
import { useState } from "react";
import { Icon, type IconName } from "./ui";
import { DrillPanel, type FunnelItem } from "./DrillPanel";

export type QuickStat = {
  key: string; label: string; icon: IconName; iconClass?: string;
  value: React.ReactNode; sub: React.ReactNode; warn?: boolean; barPct?: number;
  count: number; items: FunnelItem[]; emptyText: string;
};

export default function QuickStats({ stats }: { stats: QuickStat[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const active = stats.find((s) => s.key === open) ?? null;

  return (
    <section className="dash-sec" aria-label="Today's pulse">
      <div className="stats-grid">
        {stats.map((s) => {
          const isOpen = open === s.key;
          return (
            <button
              type="button"
              key={s.key}
              className={`dash-tile dash-kpi-tile${isOpen ? " active" : ""}`}
              aria-pressed={isOpen}
              onClick={() => setOpen(isOpen ? null : s.key)}
            >
              <div className="dash-tile-top">
                <div className="row" style={{ gap: ".55rem" }}>
                  <span className={`ico${s.iconClass ? ` ${s.iconClass}` : ""}`}><Icon name={s.icon} /></span>
                  <span className="dash-kpi-name">{s.label}</span>
                </div>
                <span className="dash-tile-hint">{isOpen ? "Close" : "View →"}</span>
              </div>
              <div className="dash-tile-num lg" style={s.warn ? { color: "var(--warn)" } : undefined}>{s.value}</div>
              {s.barPct !== undefined && (
                <div className="bar" role="progressbar" aria-valuenow={s.barPct} aria-valuemax={100}>
                  <i style={{ width: `${Math.min(100, s.barPct)}%` }} />
                </div>
              )}
              <div className="dash-tile-sub">{s.sub}</div>
            </button>
          );
        })}
      </div>

      {active && (
        <DrillPanel
          title={active.label}
          count={active.count}
          items={active.items}
          emptyText={active.emptyText}
          onClose={() => setOpen(null)}
        />
      )}
    </section>
  );
}
