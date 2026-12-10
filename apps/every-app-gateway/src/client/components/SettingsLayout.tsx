import { useId, useMemo, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Panel } from "@/client/components/optic/Panel";
import {
  SectionContext,
  useInSection,
} from "@/client/components/sectionContext";
import { Skeleton } from "@/client/components/ui/skeleton";

// The parts every Manage workspace tab is built from: Optic's settings
// sections. Each section is one panel with its title, a line of hint
// and its actions in the head, and its table, list or message flush under it.

/** One tab: its sections, 16px apart, the frame's gap. */
export function SettingsTab({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-(--o-gap)">{children}</div>;
}

/**
 * One section: a panel with a head (title, hint, actions) and a body. A
 * `DataTable` in the body puts its search in the head, before the actions.
 * `level` 3 is a section that follows another on the same subject ("By app"
 * under "Usage"): the same panel, an h3.
 */
export function SettingsSection({
  title,
  hint,
  action,
  level = 2,
  padded = false,
  children,
}: {
  title: ReactNode;
  /** One plain sentence on what this does, only for what's specific to the Gateway; a link in it is underlined. */
  hint?: ReactNode;
  action?: ReactNode;
  /** 2 for a section of the page, 3 for one that follows another on the same subject. */
  level?: 2 | 3;
  /** The body is not a table or a list: give it the panel's padding. */
  padded?: boolean;
  children?: ReactNode;
}) {
  const titleId = useId();
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const slots = useMemo(() => ({ toolbar }), [toolbar]);
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section className="o-ws-sec-wrap">
      <Panel as="div" className="o-ws-sec" labelledBy={titleId}>
        <header className="o-ws-sec-head">
          <div className="o-ws-sec-title">
            <Heading className="o-panel-title" id={titleId}>
              {title}
            </Heading>
            {hint ? <p className="o-gw-hint">{hint}</p> : null}
          </div>
          <div className="o-ws-sec-actions">
            <div ref={setToolbar} className="o-gw-slot" />
            {action}
          </div>
        </header>
        {children ? (
          <div
            className={cn("o-ws-sec-body", padded ? "o-gw-pad" : "o-ws-flush")}
          >
            <SectionContext.Provider value={slots}>
              {children}
            </SectionContext.Provider>
          </div>
        ) : null}
      </Panel>
    </section>
  );
}

/** Rows: on the section's panel, or on a panel of their own outside one. Children are `SettingsRow`s. */
export function SettingsList({
  label,
  children,
}: {
  /** The accessible name of the list. */
  label: string;
  children: ReactNode;
}) {
  const inSection = useInSection();
  return (
    <ul
      aria-label={label}
      className={cn(
        "divide-y divide-(--o-line)",
        !inSection && "o-panel o-thick o-cast overflow-clip",
      )}
    >
      {children}
    </ul>
  );
}

/**
 * One row: a name with its detail on the left, a status and an action on the
 * right. The action's slot is kept even when empty, so the statuses line up
 * down a list, and across the lists on a page. On a phone the status follows
 * the name, so the action keeps the right edge without squeezing the name.
 */
export function SettingsRow({
  name,
  detail,
  status,
  action,
}: {
  name: ReactNode;
  detail?: ReactNode;
  status?: ReactNode;
  action?: ReactNode;
}) {
  // The status and the action span the name's line and the detail's, so
  // they center on both; with no detail there is one line to span. From
  // `sm` the text keeps 16px to what follows it and the status 12px to the
  // action; a row without a status has no column for one.
  return (
    <li
      className={cn(
        "grid min-h-14 grid-cols-[minmax(0,1fr)_auto] content-center items-center gap-x-3 px-(--o-pad) py-2.5",
        status ? "sm:grid-cols-[minmax(0,1fr)_auto_auto]" : undefined,
      )}
    >
      {/* On a phone the status follows the name; from `sm` it is a column. */}
      <div className="col-start-1 row-start-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 sm:contents">
        <p className="font-medium sm:col-start-1 sm:row-start-1 sm:mr-1">
          {name}
        </p>
        {status ? (
          <div
            className={cn(
              "sm:col-start-2 sm:row-start-1",
              detail ? "sm:row-span-2" : undefined,
            )}
          >
            {status}
          </div>
        ) : null}
      </div>
      {detail ? (
        <p className="col-start-1 row-start-2 text-(--o-ink-2) sm:mr-1">
          {detail}
        </p>
      ) : null}
      <div
        className={cn(
          "col-start-2 row-start-1 flex justify-end empty:hidden sm:min-w-18 sm:empty:block",
          status ? "sm:col-start-3" : undefined,
          detail ? "row-span-2" : undefined,
        )}
      >
        {action}
      </div>
    </li>
  );
}

/** A `SettingsList` while it loads: the same rows. */
export function SettingsListSkeleton({ rows }: { rows: number }) {
  const inSection = useInSection();
  return (
    <ul
      aria-busy
      className={cn(
        "divide-y divide-(--o-line)",
        !inSection && "o-panel o-thick o-cast overflow-clip",
      )}
    >
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="flex min-h-14 items-center px-(--o-pad)">
          <Skeleton className="h-4 w-1/3" />
        </li>
      ))}
    </ul>
  );
}

/** One setting at a glance: a label, its value, a line of detail, and the action that changes it. */
export function SettingsSummary({
  label,
  value,
  detail,
  action,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  action: ReactNode;
}) {
  const inSection = useInSection();
  return (
    <div
      className={cn(
        "flex items-start justify-between gap-4 p-(--o-pad)",
        !inSection && "o-panel o-thick o-cast",
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-(--o-ink-2)">{label}</p>
        <div className="flex flex-wrap items-center gap-2 text-(length:--o-t-md) leading-[22px] font-semibold tabular-nums">
          {value}
        </div>
        {detail ? <div className="text-(--o-ink-2)">{detail}</div> : null}
      </div>
      {action}
    </div>
  );
}
