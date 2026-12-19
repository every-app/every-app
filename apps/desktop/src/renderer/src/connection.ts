// Connection, sign-in expiry and live-transcription state, as main reports them on the snapshot
// (AppSnapshot.connection, AuthSnapshot.expired, RecordingSnapshot.transcription in shared/ipc.ts).
// Main is the source of truth: the window's own failed calls never change these.

import type { AppSnapshot, Connection } from "@shared/ipc";

export type { Connection };
export type Snapshot = AppSnapshot;

export function connectionOf(state: Snapshot | undefined): Connection {
  return state?.connection ?? "online";
}

/**
 * Which window to show. An expired sign-in keeps the app (and whatever you were doing) with a
 * "Sign in again" prompt; only a plain sign-out, or never having signed in, shows the welcome.
 */
export type Gate = "loading" | "welcome" | "app";

export function gateOf(state: Snapshot | undefined, previous?: Gate): Gate {
  if (!state) return "loading";
  if (state.auth.status === "signedIn") return "app";
  if (state.auth.expired) return "app";
  // Signing back in from the app's prompt: stay put until it lands, and through a failed attempt
  // (which carries an error; a plain Sign out doesn't).
  if (previous === "app" && (state.auth.status === "signingIn" || state.auth.error)) return "app";
  return "welcome";
}

export type SignInAgain =
  | { kind: "oauth"; appUrl: string; signingIn: boolean; error?: string }
  | { kind: "token"; appUrl: string; error?: string }
  | { kind: "everyApp"; appUrl: string; signingIn: boolean; error?: string };

/** How to sign back in: Every App's sign-in, or a fresh token for a token sign-in. */
export function signInAgainOf(state: Snapshot | undefined): SignInAgain | null {
  if (!state) return null;
  // The library on this Mac has no sign-in; a Gateway's is asked for on its own page.
  if (state.auth.method === "local") return null;
  // Inside the app, any state short of signed in needs it, whatever `connection` says.
  if (connectionOf(state) !== "signin-needed" && state.auth.status === "signedIn") return null;
  const { auth } = state;
  const appUrl = auth.appUrl ?? "";
  const signingIn = auth.status === "signingIn";
  if (auth.needsEveryAppSignIn) return { kind: "everyApp", appUrl, signingIn, error: auth.error };
  if (auth.method === "token") return { kind: "token", appUrl, error: auth.error };
  return { kind: "oauth", appUrl, signingIn, error: auth.error };
}

/**
 * What the live view says about transcription: "local_down" while the speech model on this Mac
 * isn't answering (the helper keeps the audio and sends it again), else nothing.
 */
export function transcriptionNoteOf(state: Snapshot | undefined): "local_down" | null {
  return state?.recording.transcription === "reconnecting" ? "local_down" : null;
}

/** What that trouble is called on the meeting page: the same words go above the recording bar on
 * every other page (`AppFrame`'s recorder). */
export const LOCAL_DOWN = "The speech model on this Mac isn't answering. Audio is kept for up to 5 minutes.";

/**
 * What the recording bar says above itself away from the meeting's page: that the speech model
 * isn't answering, and the helper's words when audio was left untranscribed.
 */
export function recorderBarNotes(state: Snapshot | undefined): { status: string | null; warning: string | null } {
  const rec = state?.recording;
  if (!rec || rec.state === "idle") return { status: null, warning: null };
  return { status: rec.transcription === "reconnecting" ? LOCAL_DOWN : null, warning: rec.warning ?? null };
}

/** Offline or signed out, now online: time to refetch what failed (lists, calendar, unsaved notes). */
export function cameBackOnline(previous: Connection, next: Connection): boolean {
  return previous !== "online" && next === "online";
}
