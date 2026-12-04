"use client";
// The dashboard's outreach funnel. Each stage is a button: click it to drill into the list behind that number.
import { useState } from "react";
import { Icon, type IconName } from "./ui";
import { DrillPanel, type FunnelItem } from "./DrillPanel";

export type { FunnelItem };
export type FunnelStage = { key: string; label: string; icon: IconName; count: number; items: FunnelItem[]; emptyText: string };

export default function Funnel({ stages }: { stages: FunnelStage[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const active = stages.find((s) => s.key === open) ?? null;

  return (
    <section className="dash-sec" aria-label="Outreach funnel">
      <div className="dash-sec-head">
        <h2>Outreach funnel</h2>
        <span className="small muted">Click any stage to inspect records</span>
      </div>
      <div className="funnel-grid">
        {stages.map((s, i) => {
          const isOpen = open === s.key;
          return (
            <button
              type="button"
              key={s.key}
              className={`dash-tile${isOpen ? " active" : ""}`}
              aria-pressed={isOpen}
              onClick={() => setOpen(isOpen ? null : s.key)}
            >
              <div className="dash-tile-top">
                <span className="ico"><Icon name={s.icon} /></span>
                <span className="dash-step-num">{String(i + 1).padStart(2, "0")}</span>
              </div>
              <div className="dash-tile-num">{s.count.toLocaleString("en-IN")}</div>
              <div className="dash-tile-label">{s.label}</div>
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
