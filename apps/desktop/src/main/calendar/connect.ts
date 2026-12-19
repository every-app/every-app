// "Connect Google Calendar" (docs/scribe.md "Meeting reminders"): where a click goes, and what the
// app says while the browser has the answer. The connect itself happens on the Gateway's pages, which
// never call back here, so the app waits, asks Scribe every few seconds, and says so when the person
// is back without a connection. Electron-free: the tests run it.

import type { CalendarIssueReason } from "@shared/api";
import type { CalendarConnectProgress, CalendarConnectResult, CalendarSnapshot } from "@shared/ipc";

/** While a connect is out in the browser, ask Scribe this often. */
export const CONNECT_POLL_MS = 4_000;
/** Stop waiting after this long: the person closed the tab, or the browser showed an error. */
export const CONNECT_GIVE_UP_MS = 5 * 60_000;
/** The window getting focus this soon after the browser opened isn't the person coming back. */
export const CONNECT_SETTLE_MS = 5_000;

const NOTHING_TO_CONNECT: readonly CalendarIssueReason[] = ["not_configured", "not_listed", "no_gateway", "this_mac", "unavailable"];
const CONNECT_AGAIN: readonly CalendarIssueReason[] = ["reconnect", "scope"];

/** There is no Google to connect on this workspace: only an admin changes that. */
export const nothingToConnect = (s: Pick<CalendarSnapshot, "issue">): boolean => !!s.issue && NOTHING_TO_CONNECT.includes(s.issue.reason);

/** Connected as far as the person can make it: a trip through the connect link changes nothing. */
export const connectDone = (s: Pick<CalendarSnapshot, "connected" | "issue">): boolean =>
  s.connected && !(s.issue && CONNECT_AGAIN.includes(s.issue.reason));

type Refusal = Extract<CalendarConnectResult, { opened: false }>["reason"];

/** The link a click opens, or why it opens nothing. `usable`: https (or a local dev address). */
export function connectTarget(
  snapshot: CalendarSnapshot,
  usable: (url: string) => boolean,
  fallbackUrl?: string,
): { url: string } | { refused: Refusal } {
  if (nothingToConnect(snapshot)) return { refused: "unavailable" };
  if (connectDone(snapshot)) return { refused: "connected" };
  const url = [snapshot.connectUrl, fallbackUrl].find((u): u is string => !!u && usable(u));
  return url ? { url } : { refused: "no_link" };
}

/**
 * The connect's progress after Scribe was asked again. Gone once Google is connected, or once Scribe
 * says there is nothing to connect (the card says why). `cameBack`: the window just got focus.
 */
export function nextProgress(
  progress: CalendarConnectProgress | undefined,
  snapshot: CalendarSnapshot,
  at: { now: number; cameBack: boolean },
): CalendarConnectProgress | undefined {
  if (!progress || connectDone(snapshot) || nothingToConnect(snapshot)) return undefined;
  if (progress.state === "unfinished") return progress;
  const age = at.now - Date.parse(progress.since);
  if (age >= CONNECT_GIVE_UP_MS || (at.cameBack && age >= CONNECT_SETTLE_MS)) return { state: "unfinished" };
  return progress;
}
