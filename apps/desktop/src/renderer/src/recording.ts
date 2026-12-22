// Reading the recording snapshot's transitions. Pure, for the tests.

import type { RecordingSnapshot } from "@shared/ipc";

/**
 * A stop while the recording was still starting: main goes back to idle without an error and
 * without the recording ever having started (no `startedAt`).
 */
export function wasCancelledStart(prev: RecordingSnapshot | undefined, next: RecordingSnapshot): boolean {
  if (!prev || next.state !== "idle" || next.error) return false;
  return (prev.state === "starting" || prev.state === "stopping") && !prev.startedAt;
}

/**
 * A recording someone started outside this window (app menu, Dock, tray, a calendar prompt):
 * the meeting id to open, or null. Not when the window started it (it navigates itself), not
 * when you're already on that meeting, not while you're writing on the same event's before-call
 * page, and not for a recording already running when the window opened.
 */
export function liveMeetingToOpen(
  prev: RecordingSnapshot | undefined,
  next: RecordingSnapshot,
  context: { pathname: string; ownStart: boolean },
): string | null {
  if (!prev || context.ownStart) return null;
  const id = next.meetingId;
  if (!id || id === prev.meetingId) return null;
  if (next.state !== "starting" && next.state !== "recording") return null;
  if (context.pathname === `/meetings/${id}`) return null;
  if (next.calendarEventId && context.pathname === `/upcoming/${next.calendarEventId}`) return null;
  return id;
}

/**
 * How long the recording ran: from `startedAt`, held at `stoppingSince` once Stop is pressed, so
 * the recorder bar shows the same time on every page while a Stop finishes.
 */
export function recordingElapsedMs(rec: RecordingSnapshot | undefined, nowMs: number): number {
  if (!rec || rec.state === "idle" || !rec.startedAt) return 0;
  const start = Date.parse(rec.startedAt);
  const end = rec.stoppingSince ? Date.parse(rec.stoppingSince) : nowMs;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : 0;
}

/**
 * The same, for the timer to follow: whole seconds, so it only changes when the clock on screen
 * does, looked at once a second while the recording runs.
 */
export function recordingElapsedSource(rec: RecordingSnapshot | undefined): { get: () => number; subscribe: (listener: () => void) => () => void } {
  const ticking = !!rec && rec.state !== "idle" && !!rec.startedAt && !rec.stoppingSince;
  return {
    get: () => Math.floor(recordingElapsedMs(rec, Date.now()) / 1000) * 1000,
    subscribe(listener) {
      if (!ticking) return () => {};
      const timer = setInterval(listener, 1000);
      return () => clearInterval(timer);
    },
  };
}

/** "/meetings/<id>" for the recording meeting: its own page draws the recorder bar and the transcript. */
export function onRecordingPage(pathname: string, meetingId: string | undefined): boolean {
  return !!meetingId && pathname === `/meetings/${meetingId}`;
}

// The recorder bar's Transcript button on another page: go to the recording meeting and open its
// live transcript there. The meeting page reads this as it mounts and clears it.
let transcriptWanted: string | null = null;

export function wantTranscript(meetingId: string | null): void {
  transcriptWanted = meetingId;
}

export function transcriptWantedFor(meetingId: string): boolean {
  return transcriptWanted === meetingId;
}
