import { cn } from "cn";
import type { ReactNode } from "react";
import {
  CalendarBlankIcon,
  CalendarCheckIcon,
  UsersIcon,
  VideoCameraIcon,
  WarningIcon,
} from "@phosphor-icons/react";
import {
  actionLabel,
  disconnectedCopy,
  unavailableCopy,
  type CalendarCopy,
} from "../lib/calendar-copy";
import { Panel, PanelHead, SectionMessage } from "../components/optic/Panel";
import { Button } from "../components/ui/button";
import { dayLabel, groupByDay, timeOfDay } from "../lib/dates";
import type { CalendarEvent, ComingUp, Loadable, MeetingRow } from "../types";
import { ErrorState, MeetingList, QuietEmpty, ScreenBody, ScreenTitle } from "./parts";

/** "Join & take notes" from this long before a meeting until it ends. */
const SOON_MS = 10 * 60_000;
const DAYS_SHOWN = 3;

export interface HomeScreenProps {
  comingUp: Loadable<ComingUp>;
  recent: Loadable<MeetingRow[]>;
  onTakeNotes: (event: CalendarEvent, options: { join: boolean }) => void;
  onOpenMeeting: (id: string) => void;
  onConnectCalendar?: () => void;
  /** For an admin: open the Gateway page where Google is added. */
  onOpenCalendarSetup?: () => void;
  /** No Gateway is connected to this Mac: where to connect one. */
  onConnectGateway?: () => void;
  onNewNote?: () => void;
  onRetry?: () => void;
  /** Fixed "now" for stable rendering in tests and the playground. */
  now?: Date;
  /** A one-time card above everything (dictation's, for people past onboarding). */
  notice?: ReactNode;
  /**
   * Preserve the loading skeleton's height on Coming up after a slow-calendar timeout released
   * Notes early, so a late empty or single-event response does not pull Notes upward.
   */
  reserveComingUpHeight?: boolean;
}

export function HomeScreen(props: HomeScreenProps) {
  // While both panels are on their initial cold load, wait for Coming up to settle before mounting
  // Notes below it so Notes lands directly at its final Y coordinate instead of jumping.
  const showRecent =
    props.comingUp.status !== "loading" ||
    props.recent.status !== "loading" ||
    props.reserveComingUpHeight === true;
  return (
    <ScreenBody head={<ScreenTitle>Home</ScreenTitle>}>
      {props.notice}
      <Panel
        className={cn("o-cu", props.reserveComingUpHeight && "o-cu-reserved")}
        labelledBy="home-coming-up"
      >
        <PanelHead id="home-coming-up" title="Coming up" />
        <ComingUpBody {...props} />
      </Panel>
      {showRecent && <Recent {...props} />}
    </ScreenBody>
  );
}

function isSoon(event: CalendarEvent, now: Date) {
  const at = now.getTime();
  return (
    new Date(event.start).getTime() - at <= SOON_MS &&
    at < new Date(event.end).getTime()
  );
}

function ComingUpBody(props: HomeScreenProps) {
  const { comingUp } = props;
  if (comingUp.status === "loading") {
    return (
      <ol className="o-cu-days" aria-busy aria-label="Loading">
        <li className="o-cu-day">
          <span className="o-cu-date">
            <span className="o-ghost" style={{ width: 64 }} />
          </span>
          <ul className="o-cu-events">
            {[0, 1].map((j) => (
              <li key={j} className="o-cu-ev">
                <span className="o-cu-time">
                  <span className="o-ghost" style={{ width: 120 }} />
                </span>
                <span className="o-cu-name">
                  <span className="o-ghost" style={{ width: 180 - j * 40 }} />
                </span>
              </li>
            ))}
          </ul>
        </li>
      </ol>
    );
  }
  if (comingUp.status === "error") {
    return <Problem message={comingUp.message} onRetry={props.onRetry} />;
  }
  const data = comingUp.data;
  if (data.state === "unavailable") {
    return (
      <CalendarMessage
        copy={unavailableCopy(data.reason, data.help)}
        {...props}
      />
    );
  }
  if (data.state === "disconnected") {
    return (
      <CalendarMessage
        copy={disconnectedCopy(
          data,
          "See upcoming meetings here and take notes in one click.",
        )}
        {...props}
      />
    );
  }
  if (data.state === "error") {
    return <Problem message={data.message} onRetry={props.onRetry} />;
  }
  const now = props.now ?? new Date();
  const days = groupByDay(data.events, (event) => event.start).slice(
    0,
    DAYS_SHOWN,
  );
  if (days.length === 0) {
    return (
      <SectionMessage
        compact
        divider
        icon={CalendarCheckIcon}
        title="Nothing on your calendar for the next few days."
      />
    );
  }
  // One primary button: on the first meeting about to start that has no notes yet.
  const startNow = data.events.find(
    (event) => !event.meetingId && isSoon(event, now),
  )?.id;
  return (
    <ol className="o-cu-days">
      {days.map((day) => (
        <li key={day.day} className="o-cu-day">
          <h3 className="o-cu-date">
            <span className="o-cu-dnum">{day.date.getDate()}</span>
            <span className="o-cu-dname">
              {day.date.toLocaleDateString(undefined, { month: "long" })}
              <span>{weekday(day.date, now)}</span>
            </span>
          </h3>
          <ul className="o-cu-events">
            {day.items.map((event) => (
              <EventRow
                key={event.id}
                event={event}
                now={now}
                primary={event.id === startNow}
                onTakeNotes={props.onTakeNotes}
                onOpenMeeting={props.onOpenMeeting}
              />
            ))}
          </ul>
        </li>
      ))}
    </ol>
  );
}

/** "Today" and "Tomorrow" by name, other days by their weekday. */
function weekday(date: Date, now: Date) {
  const label = dayLabel(date, now);
  return label === "Today" || label === "Tomorrow"
    ? label
    : date.toLocaleDateString(undefined, { weekday: "short" });
}

/** Google didn't answer: its words, and Try again. */
function Problem({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <SectionMessage
      compact
      divider
      tone="warn"
      icon={WarningIcon}
      title={<span role="status">{message}</span>}
      actions={
        onRetry && (
          <Button size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        )
      }
    />
  );
}

/** Waiting on the browser: Optic's spinner in the message's icon box. */
function Waiting() {
  return <span className="o-spin" aria-hidden />;
}

/** The calendar can't be used: what happened, who does what next, and the one button for it. */
function CalendarMessage({
  copy,
  onConnectCalendar,
  onOpenCalendarSetup,
  onConnectGateway,
}: HomeScreenProps & { copy: CalendarCopy }) {
  const run = copy.action === "setup" ? onOpenCalendarSetup : copy.action === "gateway" ? onConnectGateway : onConnectCalendar;
  // The status holds the reason and its detail together (not the button), so both are read
  // when it changes.
  return (
    <SectionMessage
      compact
      divider
      icon={copy.waiting ? Waiting : CalendarBlankIcon}
      title={
        <span role="status" className="o-cu-text">
          {copy.text}
          {copy.detail && <span className="o-cu-detail">{copy.detail}</span>}
        </span>
      }
      actions={
        copy.action &&
        run && (
          <Button
            size="sm"
            // Connecting a Gateway is optional: never the page's one loud button.
            variant={copy.waiting || copy.action === "gateway" ? "outline" : "default"}
            onClick={run}
          >
            {actionLabel(copy.action)}
          </Button>
        )
      }
    />
  );
}

function EventRow({
  event,
  now,
  primary,
  onTakeNotes,
  onOpenMeeting,
}: Pick<HomeScreenProps, "onTakeNotes" | "onOpenMeeting"> & {
  event: CalendarEvent;
  now: Date;
  primary: boolean;
}) {
  const at = now.getTime();
  const live =
    at >= new Date(event.start).getTime() && at < new Date(event.end).getTime();
  const soon = isSoon(event, now);
  const guests = event.attendees.length;
  const join = soon && Boolean(event.conferenceUrl);
  return (
    <li className="o-cu-ev">
      <span className="o-cu-time">
        {live ? <span className="o-cu-now">Now</span> : null}
        {timeOfDay(event.start)} – {timeOfDay(event.end)}
      </span>
      <span className="o-cu-name" title={event.title}>
        {event.title}
      </span>
      <span className="o-cu-guests">
        {guests > 1 ? (
          <span
            className="o-cu-guest-count"
            aria-label={`${guests} guests`}
            role="img"
          >
            <UsersIcon aria-hidden />
            {guests}
          </span>
        ) : null}
        {event.conferenceUrl ? (
          <VideoCameraIcon role="img" aria-label="Video call" />
        ) : null}
      </span>
      <span className="o-cu-acts">
        {event.meetingId ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenMeeting(event.meetingId!)}
          >
            Open notes
          </Button>
        ) : (
          <Button
            variant={primary ? "default" : "outline"}
            size="sm"
            className={cn(!soon && "o-cu-reveal")}
            onClick={() => onTakeNotes(event, { join })}
          >
            {join ? "Join & take notes" : "Take notes"}
          </Button>
        )}
      </span>
    </li>
  );
}

function Recent(props: HomeScreenProps) {
  const { recent } = props;
  const count =
    recent.status === "ready" && recent.data.length > 0
      ? recent.data.length
      : undefined;
  return (
    <Panel className="o-notes" labelledBy="home-notes">
      <PanelHead id="home-notes" title="Notes" count={count} />
      {recent.status === "loading" ? (
        <MeetingList
          label="Notes"
          meetings={[]}
          onOpen={props.onOpenMeeting}
          loading={5}
        />
      ) : recent.status === "error" ? (
        <div className="o-msg-divider">
          <ErrorState message={recent.message} onRetry={props.onRetry} />
        </div>
      ) : recent.data.length === 0 ? (
        <div className="o-msg-divider">
          <QuietEmpty>
            No notes yet. Start a note from a calendar event above, or press ⌘N
            when a call begins. Every App writes the notes when it ends.
          </QuietEmpty>
        </div>
      ) : (
        <MeetingList
          label="Notes"
          meetings={recent.data}
          onOpen={props.onOpenMeeting}
          now={props.now}
        />
      )}
    </Panel>
  );
}
