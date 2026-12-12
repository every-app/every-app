// Tap or hold, from the dictation key's down and up (the helper's `dictation.key` events). Pure,
// like pill.ts, so it's tested without a keyboard.
//
// - Press: recording starts at once (no words lost waiting to see which it is).
// - Released within TAP_MS: a tap. It keeps recording until the next press of the key.
// - Held longer: hold-to-talk, and the release finishes it.
// - Any other key within TAP_MS of the press cancels: it was a chord (⌘C with the right hand).
// - Esc cancels either.
// - While a tap's recording runs, a press then another key is a chord too: it keeps recording.

import { TAP_MS } from "@shared/dictation";

export type KeyState =
  | { phase: "idle" }
  /** Down, recording, not yet known to be a tap or a hold. */
  | { phase: "pressed"; at: number }
  /** Tapped: recording until the next press. */
  | { phase: "toggled" }
  /** The press that may stop a tapped recording. */
  | { phase: "stopPressed"; at: number };

export type KeyInput = "down" | "up" | "other" | "escape";
export type KeyOutcome = "start" | "finish" | "cancel";

export const IDLE: KeyState = { phase: "idle" };

export function nextKeyState(state: KeyState, input: KeyInput, now: number): { state: KeyState; outcome?: KeyOutcome; hold?: boolean } {
  if (input === "escape") return state.phase === "idle" ? { state } : { state: IDLE, outcome: "cancel" };
  switch (state.phase) {
    case "idle":
      return input === "down" ? { state: { phase: "pressed", at: now }, outcome: "start" } : { state };
    case "pressed":
      if (input === "up") return now - state.at < TAP_MS ? { state: { phase: "toggled" } } : { state: IDLE, outcome: "finish", hold: true };
      if (input === "other") return now - state.at < TAP_MS ? { state: IDLE, outcome: "cancel" } : { state };
      return { state };
    case "toggled":
      return input === "down" ? { state: { phase: "stopPressed", at: now } } : { state };
    case "stopPressed":
      if (input === "up") return { state: IDLE, outcome: "finish" };
      if (input === "other" && now - state.at < TAP_MS) return { state: { phase: "toggled" } };
      return { state };
  }
}

/** Held past TAP_MS without a release: the capsule can say "release to paste". */
export function isHolding(state: KeyState, now: number): boolean {
  return state.phase === "pressed" && now - state.at >= TAP_MS;
}
