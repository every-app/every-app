// `everyapp://scribe/record[?event=<calendarEventId>&title=<t>&start=<ISO 8601>&join=1]`
// (`everyapp-dev://` in dev builds), opened by the Scribe web app's Record buttons, and
// `everyapp://scribe`, which only brings the window up (the page Scribe shows after connecting
// Google Calendar). The first
// segment is the feature (src/shared/features.ts), so later features get their own links. Any web
// page can open one, so Scribe asks before recording or joining even for a known event.

import { flexibleDate, type CalendarEvent } from "@shared/api";
import { SCRIBE } from "@shared/features";

const MAX_TITLE = 200;

export interface DeepLink {
  eventId?: string;
  title?: string;
  start?: string;
  join: boolean;
}

/** The URL and its command (`scribe/record`, lowercase), or undefined when it isn't one of
 * `schemes`, the ones this build owns (a dev build owns `everyapp-dev`, so it never takes links
 * meant for the installed app). */
function command(raw: string, schemes: readonly string[]): { url: URL; command: string } | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (!schemes.includes(url.protocol.toLowerCase().replace(/:$/, ""))) return undefined;
  // `everyapp://scribe/record` puts the feature in the host; `everyapp:scribe/record` has it all in
  // the path.
  return { url, command: `${url.host}/${url.pathname}`.replace(/\/+/g, "/").replace(/^\/|\/$/g, "").toLowerCase() };
}

/** `everyapp://scribe`: show the window, nothing else. */
export function isOpenLink(raw: string, schemes: readonly string[] = ["everyapp"]): boolean {
  return command(raw, schemes)?.command === SCRIBE.id;
}

/** undefined for anything but an `everyapp://scribe/record` URL. */
export function parseDeepLink(raw: string, schemes: readonly string[] = ["everyapp"]): DeepLink | undefined {
  const link = command(raw, schemes);
  if (link?.command !== `${SCRIBE.id}/record`) return undefined;
  const { url } = link;
  const value = (name: string) => {
    const v = url.searchParams.get(name)?.trim();
    return v ? v : undefined;
  };
  // eslint-disable-next-line no-control-regex
  const title = value("title")?.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, MAX_TITLE);
  const join = ["1", "true", "yes"].includes((value("join") ?? "").toLowerCase());
  return { eventId: value("event"), title: title || undefined, start: flexibleDate(value("start"))?.toISOString(), join };
}

export type DeepLinkAction =
  /** For a known event, use only the calendar’s details. */
  | { kind: "confirm"; title: string; event: CalendarEvent; join: boolean }
  /** Anything else: ask the person first. Never opens a link from the URL. */
  | { kind: "confirm"; title: string; start?: string; eventId?: string };

export function resolveDeepLink(request: DeepLink, upcoming: CalendarEvent[], fallbackTitle: string): DeepLinkAction {
  const event = request.eventId ? upcoming.find((e) => e.id === request.eventId) : undefined;
  if (event) return { kind: "confirm", title: event.title, event, join: request.join && !!event.conferenceUrl?.startsWith("https://") };
  return { kind: "confirm", title: request.title ?? fallbackTitle, start: request.start, eventId: request.eventId };
}
