// What the floating recorder says under its transcript. Pure, for the tests.

import type { PillView } from "@shared/ipc";

export function pillNotice(recording: PillView["recording"]): string | undefined {
  if (recording.state === "stopping") return "Finishing the transcript…";
  if (recording.state === "starting") return "Starting…";
  if (recording.transcription === "reconnecting") return "The speech model on this Mac isn't answering. Audio is kept for up to 5 minutes.";
  return undefined;
}

/** No `levels` for this long (the helper stopped, or is stopping): the meter goes flat. */
export const LEVELS_STALE_MS = 500;
