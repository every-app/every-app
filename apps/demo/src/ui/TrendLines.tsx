// Adapted from OpenSEO dashboard/TrendLines.tsx. See licenses/OpenSEO.txt.
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cssVars, fmtInt } from "@/client/components/optic";

type Series = {
  key: string;
  label: string;
  /** A colour token, e.g. "var(--o-bar-on)". */
  color: string;
  format?: (value: number) => string;
};

type Point = { date: string } & Record<string, string | number | null>;

const H = 100;

function day(date: string, withYear = false) {
  // Local time: "2026-08-01" parsed as a date-only string is UTC midnight,
  // which would print as the previous day west of Greenwich.
  const [year, month, dayOfMonth] = date.split("-").map(Number);
  return new Date(year, month - 1, dayOfMonth).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: withYear ? "numeric" : undefined,
  });
}

function value(point: Point | undefined, key: string) {
  const raw = point?.[key];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
}

/**
 * Daily lines, one per series, each on its own scale so a small series stays
 * readable beside a large one. Hover or arrow keys show the day's exact values
 * in a glass tooltip; a hairline marks the day.
 */
export function TrendLines({
  series,
  data,
  label,
  sharedScale = false,
}: {
  series: Series[];
  data: Point[];
  label: string;
  sharedScale?: boolean;
}) {
  const id = useId();
  const [active, setActive] = useState(-1);
  const [tipAt, setTipAt] = useState<{ x: number; y: number } | null>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const count = data.length;
  const max = Object.fromEntries(
    series.map((s) => [
      s.key,
      Math.max(1, ...data.map((point) => value(point, s.key))),
    ]),
  );
  const ceiling = Math.max(...Object.values(max));
  const x = (index: number) => (count <= 1 ? 50 : (index / (count - 1)) * 100);
  // Lines use the top 88%, so a peak never touches the panel's edge.
  const y = (key: string, index: number) =>
    H -
    (value(data[index], key) / (sharedScale ? ceiling : max[key])) * H * 0.88;

  const place = (index: number) => {
    const plot = plotRef.current?.getBoundingClientRect();
    if (!plot || index < 0) return;
    setActive(index);
    const width = 202;
    const left = plot.left + (x(index) / 100) * plot.width;
    // Beside the hairline, flipping to the left near the right edge.
    const tipX =
      left + 12 + width > plot.right + 12 ? left - 12 - width : left + 12;
    setTipAt({
      x: Math.max(8, Math.min(window.innerWidth - width - 8, tipX)),
      y: plot.top + 4,
    });
  };
  const clear = () => {
    setActive(-1);
    setTipAt(null);
  };

  if (count === 0) return null;
  const point = active >= 0 ? data[active] : undefined;
  const first = data[0];
  const last = data[count - 1];

  return (
    <div
      className="o-dash-chart"
      tabIndex={0}
      role="img"
      aria-label={`${label}, ${day(first.date)} to ${day(last.date)}.`}
      onKeyDown={(event) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const next = active < 0 ? (step > 0 ? 0 : count - 1) : active + step;
        place(Math.max(0, Math.min(count - 1, next)));
      }}
      onBlur={clear}
      onPointerDown={(event) => {
        const box = plotRef.current?.getBoundingClientRect();
        if (box)
          place(
            Math.max(
              0,
              Math.min(
                count - 1,
                Math.round(
                  ((event.clientX - box.left) / box.width) * (count - 1),
                ),
              ),
            ),
          );
      }}
    >
      <div
        ref={plotRef}
        className="o-dash-plot"
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const fraction = (event.clientX - box.left) / box.width;
          place(Math.round(Math.max(0, Math.min(1, fraction)) * (count - 1)));
        }}
        onPointerLeave={clear}
      >
        {sharedScale && (
          <div className="demo-plot-axis" aria-hidden>
            {[1, 0.75, 0.5, 0.25, 0].map((p) => (
              <span key={p} style={{ bottom: 88 * p + "%" }}>
                <span>{(series[0].format ?? fmtInt)(ceiling * p)}</span>
              </span>
            ))}
          </div>
        )}
        <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" aria-hidden>
          <defs>
            {series.map((s) => (
              <linearGradient
                key={s.key}
                id={`dash-fill-${id}-${s.key}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0" stopColor={s.color} stopOpacity="0.22" />
                <stop offset="1" stopColor={s.color} stopOpacity="0" />
              </linearGradient>
            ))}
          </defs>
          {/* Only the first series gets a fill, so two lines never muddy. */}
          <path
            d={`M0 ${H} ${data.map((_, i) => `L${x(i)} ${y(series[0].key, i)}`).join(" ")} L100 ${H} Z`}
            fill={`url(#dash-fill-${id}-${series[0].key})`}
          />
          {series.map((s) => (
            <path
              key={s.key}
              d={data
                .map((_, i) => `${i === 0 ? "M" : "L"}${x(i)} ${y(s.key, i)}`)
                .join(" ")}
              fill="none"
              stroke={s.color}
              strokeDasharray={
                sharedScale && s !== series[0] ? "4 4" : undefined
              }
              strokeWidth={sharedScale && s === series[0] ? 2 : 1.75}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {point ? (
          <>
            <i className="o-dash-hair" style={{ left: `${x(active)}%` }} />
            {series.map((s) => (
              <i
                key={s.key}
                className="o-dash-dot"
                style={{
                  left: `${x(active)}%`,
                  top: `${y(s.key, active)}%`,
                  ...cssVars({ "--c": s.color }),
                }}
              />
            ))}
          </>
        ) : null}
      </div>
      <div className="o-dash-xaxis" aria-hidden>
        <span>{day(first.date)}</span>
        {sharedScale &&
          (count < 10 ? [0.5] : [0.25, 0.5, 0.75]).map((p) => {
            const index = Math.round(p * (count - 1));
            return (
              <span
                className="demo-axis-tick"
                key={p}
                data-quarter={p === 0.5 ? undefined : ""}
                style={{ left: x(index) + "%" }}
              >
                {day(data[index].date)}
              </span>
            );
          })}
        <span>{day(last.date)}</span>
      </div>
      <span className="sr-only" aria-live="polite">
        {point
          ? [
              day(point.date, true),
              ...series.map(
                (s) =>
                  s.label + " " + (s.format ?? fmtInt)(value(point, s.key)),
              ),
            ].join(", ")
          : null}
      </span>
      {typeof document !== "undefined"
        ? createPortal(
            <div
              className="o-tip o-lens o-dash-tip"
              data-on={point && tipAt ? "" : undefined}
              aria-hidden
              style={
                tipAt
                  ? { transform: `translate(${tipAt.x}px, ${tipAt.y}px)` }
                  : undefined
              }
            >
              {point ? (
                <>
                  <span className="o-t-m">{day(point.date, true)}</span>
                  {series.map((s) => (
                    <span key={s.key} className="o-dash-tip-row">
                      <i
                        className="o-dot"
                        style={cssVars({ "--c": s.color })}
                      />
                      <span>{s.label}</span>
                      <b>{(s.format ?? fmtInt)(value(point, s.key))}</b>
                    </span>
                  ))}
                </>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/** The legend over a chart: a dot per series, in the series' colour. */
export function Legend({ series }: { series: Series[] }) {
  return (
    <span className="o-dash-legend">
      {series.map((s) => (
        <span key={s.key}>
          <i className="o-dot" style={cssVars({ "--c": s.color })} />
          {s.label}
        </span>
      ))}
    </span>
  );
}
