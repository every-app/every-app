// Presentation components from OpenSEO dashboard/parts.tsx. See licenses/OpenSEO.txt.
import type { ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { fmtInt } from "@/client/components/optic";

/**
 * An overview panel: a glass slab whose head carries the source, its period
 * and the one action that opens the full report. The body fills the height
 * the grid row gives it, so side-by-side panels stay level.
 */
export function DashPanel({
  id,
  title,
  icon,
  meta,
  action,
  children,
  className,
  wide = false,
}: {
  id: string;
  title: string;
  icon?: ReactNode;
  /** Period or freshness, quiet, beside the title. */
  meta?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Spans both columns of the overview grid. */
  wide?: boolean;
}) {
  return (
    <section
      id={id}
      className={cn(
        "o-panel o-thick o-cast o-dash-panel",
        wide && "o-wide",
        className,
      )}
      aria-labelledby={`${id}-title`}
    >
      <header className="o-dash-head">
        {icon ? <span className="o-dash-src">{icon}</span> : null}
        <h2 className="o-panel-title" id={`${id}-title`}>
          {title}
        </h2>
        {meta ? <span className="o-dash-meta">{meta}</span> : null}
        <span className="o-grow" />
        {action}
      </header>
      {children}
    </section>
  );
}

/**
 * A change against the previous period: up and green when it improved, down
 * and red when it got worse. `lowerIsBetter` is for positions, where a smaller
 * number is a better ranking. Null means there is nothing to compare with.
 */
export function Delta({
  change,
  unit = "%",
  lowerIsBetter = false,
  label,
}: {
  change: number | null;
  unit?: string;
  lowerIsBetter?: boolean;
  /** What the change is measured against, for screen readers and the tooltip. */
  label?: string;
}) {
  if (change == null)
    return <span className="o-delta o-flat">No earlier data</span>;
  if (change === 0)
    return (
      <span className="o-delta o-flat" title={label}>
        No change
      </span>
    );
  const better = lowerIsBetter ? change < 0 : change > 0;
  // Positions point the way the ranking moved: a lower number is "up".
  const Icon = better ? ArrowUpIcon : ArrowDownIcon;
  return (
    <span className={cn("o-delta", better ? "o-up" : "o-down")} title={label}>
      <Icon aria-hidden />
      <span className="o-sr">{better ? "Improved" : "Worse"} by </span>
      {fmtDelta(Math.abs(change))}
      {unit}
    </span>
  );
}

function fmtDelta(value: number) {
  return Number.isInteger(value) ? fmtInt(value) : value.toFixed(1);
}

/** One headline number: label, value and its change. */
export function Stat({
  label,
  value,
  children,
  nil = false,
}: {
  label: string;
  value: ReactNode;
  /** The change, under the value. */
  children?: ReactNode;
  nil?: boolean;
}) {
  return (
    <div className="o-stat">
      <dt>{label}</dt>
      <dd className={cn("o-v", nil && "o-nil")}>{value}</dd>
      {children ? <dd className="o-d">{children}</dd> : null}
    </div>
  );
}
