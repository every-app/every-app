import { cn } from "cn";
import { UsersIcon, WarningCircleIcon } from "@phosphor-icons/react";
import type { ComponentType, ReactNode } from "react";
import { DataGrid, type GridColumn } from "../components/optic/DataGrid";
import { Panel, SectionMessage } from "../components/optic/Panel";
import { PageHead } from "../components/optic/PageFrame";
import { Button } from "../components/ui/button";
import { dayLabel, timeOfDay } from "../lib/dates";
import type { MeetingRow } from "../types";

/**
 * A screen in the window's canvas: Optic's page frame. The head scrolls with the content; the
 * content is one column of panels, as wide as the canvas less its gutter, so a page's left edge
 * doesn't move as you go from one screen to the next. `width="doc"` keeps a reading measure for
 * text a person reads top to bottom (a meeting's notes, a template).
 */
export function ScreenBody({
  children,
  head,
  className,
  width = "full",
}: {
  children: ReactNode;
  head?: ReactNode;
  className?: string;
  /** "centered": the title and the content share one centred column (Settings). */
  width?: "full" | "doc" | "centered";
}) {
  return (
    <div className="o-page">
      <div className={cn("o-scroll", width === "centered" && "o-mac-centered")}>
        {head}
        <div
          className={cn("o-content", width === "doc" && "o-mac-doc", className)}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** A screen's title row: Optic's page head. */
export function ScreenTitle({
  children,
  subtitle,
  actions,
}: {
  children: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <PageHead title={children} description={subtitle} actions={actions} />
  );
}

/** A heading over a group of rows, outside a panel (Settings). */
export function SectionLabel({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <h2 className={cn("o-mac-section-label", className)}>{children}</h2>;
}

/**
 * A message in a section's place (empty, waiting, gone): Optic's section message, left-aligned
 * where the content would be, the icon on the title's line and the one action under the words.
 * `panel` puts it on its own panel, for a screen with nothing else on it.
 */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
  panel = false,
}: {
  icon?: ComponentType<{ "aria-hidden"?: boolean }>;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  panel?: boolean;
}) {
  const message = (
    <SectionMessage icon={Icon} title={title} actions={action}>
      {children}
    </SectionMessage>
  );
  return panel ? <Panel>{message}</Panel> : message;
}

/**
 * An empty list in its panel: what will show up here and how, in one muted paragraph, with no
 * icon, bold line or second button.
 */
export function QuietEmpty({ children }: { children: ReactNode }) {
  return <p className="o-mac-empty">{children}</p>;
}

/** Something failed to load: what, in its own words, and Try again. */
export function ErrorState({
  message,
  onRetry,
  panel = false,
}: {
  message: string;
  onRetry?: () => void;
  panel?: boolean;
}) {
  const body = (
    <SectionMessage
      compact
      tone="bad"
      icon={WarningCircleIcon}
      title={message}
      actions={
        onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        )
      }
    />
  );
  return panel ? <Panel>{body}</Panel> : body;
}

/** A meeting that isn't done says so, as a dot and a word; a done one says nothing. */
const statusLabel: Partial<Record<MeetingRow["status"], string>> = {
  recording: "Recording",
  processing: "Writing notes",
  failed: "Notes failed",
};

export function ownerLabel(meeting: Pick<MeetingRow, "ownerEmail">): string {
  return meeting.ownerEmail?.split("@")[0] ?? "a teammate";
}

function columns(
  showOwner: boolean,
  now: Date | undefined,
): GridColumn<MeetingRow>[] {
  return [
    {
      id: "title",
      header: "Meeting",
      width: "minmax(160px, 1fr)",
      cell: (meeting) => (
        <span className="o-mt">
          <span className="o-mt-link" title={meeting.title}>
            {meeting.title}
          </span>
          {/* A word, not the people icon alone: Coming up uses that icon for a
              guest count. */}
          {meeting.visibility === "team" ? (
            <span className="o-mt-team" title="Shared with the team">
              <UsersIcon aria-hidden />
              Team
            </span>
          ) : null}
          {(showOwner && !meeting.mine) || statusLabel[meeting.status] ? (
            <span className="o-mt-sub">
              {showOwner && !meeting.mine ? (
                <span className="o-mt-by">{ownerLabel(meeting)}</span>
              ) : null}
              {statusLabel[meeting.status] ? (
                <span
                  className={cn("o-mt-status", `o-mt-${meeting.status}`)}
                >
                  {statusLabel[meeting.status]}
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      ),
      ghost: (row) => (
        <span className="o-ghost" style={{ width: `${56 - (row % 4) * 7}%` }} />
      ),
    },
    {
      id: "when",
      header: "When",
      width: "176px",
      align: "end",
      cell: (meeting) => (
        <span className="o-mt-muted">
          {dayLabel(new Date(meeting.startsAt), now)},{" "}
          {timeOfDay(meeting.startsAt)}
        </span>
      ),
    },
  ];
}

/** Meetings, newest first: Optic's table, each row opening its notes. */
export function MeetingList({
  label,
  meetings,
  onOpen,
  now,
  showOwner = false,
  loading,
}: {
  label: string;
  meetings: MeetingRow[];
  onOpen: (id: string) => void;
  now?: Date;
  showOwner?: boolean;
  /** Ghost rows in the table's own tracks: how many. */
  loading?: number;
}) {
  // The header row only names the columns, so it is there for screen readers only.
  return (
    <div className="o-mac-meetings">
      <DataGrid
        label={label}
        columns={columns(showOwner, now)}
        rows={meetings}
        getRowId={(meeting) => meeting.id}
        onRowOpen={(meeting) => onOpen(meeting.id)}
        loading={loading ?? false}
      />
    </div>
  );
}

/** "12:04" or "1:02:09" from milliseconds. */
export function clock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/**
 * A settings row's leading column: Optic's lead box (20px, then a 12px gap), so the titles in
 * every section start at one edge whether a row leads with the avatar or an icon.
 */
export const ROW_LEAD = "o-mac-lead";

/* First run and the setups started from Settings share these (Optic's onboarding classes): one
 * job per screen. */
export const SETUP_H2 = "o-ob-h";
export const SETUP_LEAD = "o-ob-lead";
export const SETUP_PRIMARY = "";
export const SETUP_LIST = "o-mac-ob-perms";
export const SETUP_ROW = "o-mac-ob-perm";
export const SETUP_LINK = "o-auth-link o-auth-link-quiet";
