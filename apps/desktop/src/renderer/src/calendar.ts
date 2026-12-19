// Home's "Coming up", from main's calendar snapshot. Bridge- and React-free (the tests run it);
// the types are @every-app/desktop-ui's, written out structurally.

import type { CalendarSnapshot } from "@shared/ipc";
import type { Loadable } from "./loadable";

interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  attendees: { email: string | null; name: string | null; self: boolean }[];
  conferenceUrl: string | null;
  location: string | null;
  meetingId: string | null;
}

interface CalendarHelp {
  admin?: boolean;
  orgName?: string;
  detail?: string;
  canOpenSetup?: boolean;
}

type CalendarUnavailable = { state: "unavailable"; reason?: "not_configured" | "not_listed" | "no_gateway" | "this_mac" | "api_disabled"; help?: CalendarHelp };
type CalendarDisconnected = { state: "disconnected"; reconnect: boolean; attempt?: "waiting" | "unfinished"; scope?: boolean; help?: CalendarHelp };

type ComingUp = CalendarUnavailable | CalendarDisconnected | { state: "error"; message: string } | { state: "ok"; events: CalendarEvent[] };

type CalendarConnection = { state: "connected"; email: string | null } | CalendarDisconnected | CalendarUnavailable;

/**
 * What stands between the person and their calendar, from main's snapshot: nothing to connect
 * (`unavailable`, with why and who fixes it) or not connected (`disconnected`, with how a connect
 * in the browser is going). Undefined when the calendar is connected as far as the person can
 * make it. Home's card and Settings' row both draw this, so they never disagree.
 */
export function calendarTrouble(calendar: CalendarSnapshot, orgName?: string): CalendarUnavailable | CalendarDisconnected | undefined {
  const issue = calendar.issue;
  const help: CalendarHelp = { admin: calendar.admin, orgName, detail: issue?.detail, canOpenSetup: calendar.canOpenSetup };
  const attempt = calendar.connect?.state;
  switch (issue?.reason) {
    case "not_configured":
    case "not_listed":
    case "no_gateway":
    case "this_mac":
    case "api_disabled":
      return { state: "unavailable", reason: issue.reason, help };
    case "unavailable":
      return { state: "unavailable", help };
    case "reconnect":
    case "scope":
      return { state: "disconnected", reconnect: true, scope: issue.reason === "scope", attempt, help };
  }
  if (!calendar.connected) return { state: "disconnected", reconnect: !!calendar.reconnect, attempt, help };
  return undefined;
}

/** Settings' Google Calendar row from main's snapshot; undefined until main has asked Scribe once. */
export function calendarConnectionOf(calendar: CalendarSnapshot | undefined, email: string | undefined, orgName?: string): CalendarConnection | undefined {
  if (!calendar?.lastRefresh) return undefined;
  return calendarTrouble(calendar, orgName) ?? { state: "connected", email: email ?? null };
}

/** What to say when "Connect Google Calendar" opened nothing (main's reason). */
export function connectRefusal(reason: "unavailable" | "connected" | "no_link" | "browser" | "signed_out"): { text: string; tone: "info" | "error" } {
  switch (reason) {
    case "unavailable":
      return { text: "There's no Google to connect on this workspace yet.", tone: "error" };
    case "connected":
      return { text: "Google Calendar is already connected.", tone: "info" };
    case "no_link":
      return { text: "Scribe didn't give a link to connect Google. Check your connection and try again.", tone: "error" };
    case "browser":
      return { text: "Couldn't open your browser to connect Google. Try again.", tone: "error" };
    case "signed_out":
      return { text: "Sign in to Every App first, then connect Google Calendar.", tone: "error" };
  }
}

const HALF_HOUR = 30 * 60_000;

/**
 * Main polls the calendar (24 hours ahead); the Home card draws that. Events main already has
 * stay on screen when a refresh fails (offline): the error shows only when there's nothing else.
 */
export function comingUpFrom(
  calendar: CalendarSnapshot | undefined,
  recordingEventId?: string,
  recordingMeetingId?: string,
  orgName?: string,
): Loadable<ComingUp> {
  if (!calendar) return { status: "loading" };
  const trouble = calendarTrouble(calendar, orgName);
  if (trouble) return { status: "ready", data: trouble };
  if (calendar.issue?.reason === "unreachable" && calendar.events.length === 0) {
    return { status: "ready", data: { state: "error", message: "Couldn't read your Google Calendar just now." } };
  }
  if (calendar.error && calendar.events.length === 0) return { status: "ready", data: { state: "error", message: calendar.error } };
  if (!calendar.lastRefresh && calendar.events.length === 0) return { status: "loading" };
  const events: CalendarEvent[] = calendar.events.map((e) => ({
    id: e.id,
    title: e.title,
    start: e.start,
    end: e.end ?? new Date(new Date(e.start).getTime() + HALF_HOUR).toISOString(),
    attendees: e.attendees.map((a) => ({ email: a.email ?? null, name: a.name ?? null, self: a.self ?? false })),
    conferenceUrl: e.conferenceUrl ?? null,
    location: e.location ?? null,
    meetingId: recordingEventId === e.id ? (recordingMeetingId ?? null) : null,
  }));
  return { status: "ready", data: { state: "ok", events } };
}

