import { useMemo } from "react";
import type { LiveSource } from "@every-app/desktop-ui";
import type { RecordingSnapshot } from "@shared/ipc";
import { recordingElapsedSource } from "./recording";

/**
 * The recording's elapsed time, ticking once a second until Stop (then it holds), for the timer that
 * draws it: this hook itself never draws its caller again.
 */
export function useRecordingElapsed(rec: RecordingSnapshot | undefined): LiveSource<number> {
  const { state, startedAt, stoppingSince } = rec ?? {};
  return useMemo(() => recordingElapsedSource(state ? { state, startedAt, stoppingSince } : undefined), [state, startedAt, stoppingSince]);
}
