// The live view of a recording, from the helper's events: levels (≤10 Hz), text still being
// spoken (`transcript.delta`, which carries the whole turn so far for its itemId) and committed
// turns (`transcript.segment`). The reducer (src/shared/transcript.ts) is pure for the tests; the
// store feeds React.

import { useSyncExternalStore } from "react";
import type { Segment } from "@shared/contract";
import type { HelperEvent, SelfTestReport, Speaker } from "@shared/protocol";
import { emptyTranscript, reduceTranscript, type LiveTranscript } from "@shared/transcript";

export { emptyTranscript, reduceTranscript, type LiveTranscript };

/** Text in flight per speaker, as the transcript view wants it. */
export function partialOf(state: LiveTranscript): { me: string; them: string } {
  const join = (speaker: Speaker) =>
    state.pending
      .filter((p) => p.speaker === speaker)
      .map((p) => p.text.trim())
      .filter(Boolean)
      .join(" ");
  return { me: join("me"), them: join("them") };
}

/** The API's segments plus the live ones the API hasn't caught up with, by seq. */
export function mergeSegments(saved: Segment[], live: Segment[]): Segment[] {
  const seen = new Set(saved.map((s) => s.seq));
  return [...saved, ...live.filter((s) => !seen.has(s.seq))].sort((a, b) => a.seq - b.seq);
}

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (next === value) return;
      value = next;
      for (const l of listeners) l();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const levels = store({ mic: 0, system: 0 });

/** Repeated levels (silence, mostly) are no change: nobody is told. */
function setLevels(mic: number, system: number): void {
  const now = levels.get();
  if (mic !== now.mic || system !== now.system) levels.set({ mic, system });
}

/** Clear the meters back to silence (e.g. when a recording stops or changes while hidden). */
export function clearLevels(): void {
  setLevels(0, 0);
}

const transcript = store<LiveTranscript>(emptyTranscript);
const selfTestProgress = store<SelfTestReport | undefined>(undefined);

/** Feed one helper event into the stores. */
export function applyHelperEvent(event: HelperEvent): void {
  if (event.event === "levels") setLevels(event.mic, event.system);
  else if (event.event === "selftest.progress") {
    const { event: _name, ...report } = event;
    selfTestProgress.set(report);
  } else {
    const prev = transcript.get();
    if (
      (event.event === "state" && (!event.recording || (event.meetingId !== undefined && event.meetingId !== prev.meetingId))) ||
      (event.event === "error" && event.fatal)
    ) {
      setLevels(0, 0);
    }
    transcript.set(reduceTranscript(prev, event));
  }
}

/** Forget the last audio check's progress (a new check starts clean). */
export function resetSelfTestProgress(): void {
  selfTestProgress.set(undefined);
  setLevels(0, 0);
}

/** The running audio check's report so far (the helper's `selftest.progress`). */
export function useSelfTestProgress(): SelfTestReport | undefined {
  return useSyncExternalStore(selfTestProgress.subscribe, selfTestProgress.get);
}

/**
 * The helper's levels, ten a second, to hand to the meter that draws them (desktop-ui's `LiveSource`). There is no hook for
 * them on purpose: a page that read them would be drawn again at every one.
 */
export const liveLevels = { get: levels.get, subscribe: levels.subscribe };

export function useLiveTranscript(): LiveTranscript {
  return useSyncExternalStore(transcript.subscribe, transcript.get);
}
