// Dictation (voice typing): press a key, talk, and the words are pasted into the app you're typing
// in. The key is read by the helper's event tap (mac/Sources/HelperRecording/KeyTap.swift); main
// decides tap or hold (src/main/dictation/keyMachine.ts), records through the helper, transcribes
// with the engine the person chose and pastes. Shapes shared by main and the windows; no Electron
// import.

/** The dictation key. "custom": a modifier chord plus one key, recorded in Settings. */
export type DictationKeyChoice = "rightCommand" | "rightOption" | "fn" | "custom";

export type KeyModifier = "cmd" | "ctrl" | "alt" | "shift";

/** A recorded chord, e.g. ⌥Space: `{ keyCode: 49, modifiers: ["alt"], label: "⌥Space" }`. */
export interface CustomDictationKey {
  /** A macOS virtual key code (0–255). */
  keyCode: number;
  /** At least one of ⌘ ⌃ ⌥ (a plain key or ⇧ alone would type). */
  modifiers: KeyModifier[];
  /** What Settings shows. */
  label: string;
}

/** What transcribes a dictation: the same choice as meetings (`Settings.transcriber`, Settings →
 * Speech to text), named for dictation: "local" (On this Mac), "ownServer" (My own server),
 * "openai" (OpenAI through the Gateway, Scribe's `/api/v1/dictation/audio/transcriptions`). */
export type DictationEngineId = "local" | "ownServer" | "openai";

export const DICTATION_KEY_LABELS: Record<Exclude<DictationKeyChoice, "custom">, string> = {
  rightCommand: "Right ⌘",
  rightOption: "Right ⌥",
  fn: "Fn (🌐)",
};

export const ENGINE_LABELS: Record<DictationEngineId, string> = {
  local: "On this Mac",
  ownServer: "My own server",
  openai: "OpenAI through your Gateway",
};

/** Released sooner than this, the press was a tap (dictation stays on until the next press);
 * held longer, it's hold-to-talk. Any other key within it cancels, so ⌘C still copies. */
export const TAP_MS = 400;
/** A dictation stops itself after this long. */
export const MAX_DICTATION_MS = 5 * 60_000;
/** Shorter than this, nothing was said: the clip is dropped without a word. */
export const MIN_DICTATION_MS = 250;
/** A clip whose loudest sample is below this (about -46 dBFS) is silence: nothing is sent, since a
 * model given silence may make words up (Cohere Transcribe 2 Nano answered "I'm not sure."). */
export const SILENT_PEAK = 0.005;

/** What the capsule (and the window's bar) shows. */
export type DictationSession =
  | { phase: "idle" }
  | { phase: "recording"; startedAt: string; hold: boolean }
  | { phase: "processing"; startedAt: string; durationMs: number }
  /** Something to say for a moment (refused during a meeting, left on the clipboard, nothing heard). */
  | { phase: "note"; message: string }
  /** It didn't transcribe. The clip is kept in memory for "Try again" until quit. */
  | { phase: "error"; message: string; canRetry: boolean };

export interface DictationSnapshot {
  /** Settings → Dictation is on. */
  enabled: boolean;
  /** The key tap: "noAccess" means Accessibility is off for Every App. */
  tap: "off" | "live" | "noAccess" | "failed";
  /** The engine a dictation would use now, or why there is none. */
  engine: {
    id?: DictationEngineId;
    label?: string;
    problem?: string;
    /** The last dictation with this engine failed, in words for a person; cleared by one that
     * works or by choosing another engine. */
    failed?: string;
  };
  session: DictationSession;
  /** There's a last dictation to copy (Copy last dictation). */
  hasLast: boolean;
  /** The history: how many, and a number that changes with it (read it with dictation:history). */
  history: { count: number; revision: number };
}

/** The capsule window's view (src/main/dictation/capsuleWindow.ts). */
export interface DictationView {
  session: DictationSession;
  /** How to stop: "esc to cancel" plus what ends it ("release to paste" while held). */
  keyLabel: string;
}

export function keyLabel(choice: DictationKeyChoice, custom: CustomDictationKey | null): string {
  if (choice === "custom") return custom?.label ?? "your key";
  return DICTATION_KEY_LABELS[choice];
}

const MODIFIERS: readonly KeyModifier[] = ["cmd", "ctrl", "alt", "shift"];

/** A recorded chord as Settings may store it, or null. */
export function parseCustomKey(value: unknown): CustomDictationKey | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "keyCode" && k !== "modifiers" && k !== "label")) return null;
  if (!Number.isInteger(o.keyCode) || (o.keyCode as number) < 0 || (o.keyCode as number) > 255) return null;
  if (!Array.isArray(o.modifiers) || o.modifiers.length > 4 || !o.modifiers.every((m) => MODIFIERS.includes(m as KeyModifier))) return null;
  const mods = o.modifiers as KeyModifier[];
  if (new Set(mods).size !== mods.length) return null;
  if (!mods.some((m) => m !== "shift")) return null;
  if (typeof o.label !== "string" || !o.label || o.label.length > 40) return null;
  // ⌃⌥⌘R is the record shortcut.
  if (o.keyCode === 15 && ["cmd", "ctrl", "alt"].every((m) => mods.includes(m as KeyModifier)) && mods.length === 3) return null;
  return { keyCode: o.keyCode as number, modifiers: mods, label: o.label };
}

/** One dictation in the history (text only, on this Mac, encrypted; src/main/dictation/history.ts). */
export interface DictationRecord {
  v: 1;
  id: string;
  /** ISO. */
  createdAt: string;
  durationMs: number;
  /** The raw transcript, no clean-up. */
  text: string;
  /** Timed pieces, ms from the start. One for the whole clip when the engine gives no timing. */
  segments: { t0: number; t1: number; text: string }[];
  engine: DictationEngineId;
  /** The app in front when the key went down. */
  target: { bundleId: string; app: string };
  /** "pasted": ⌘V posted; "clipboard": left on the clipboard (no Accessibility); "failed": it
   * didn't transcribe. */
  delivered: "pasted" | "clipboard" | "failed";
  attachments: [];
}

export type DictationFix = "accessibility" | "mic" | "speech";

export interface DictationStatus {
  /** Accessibility is on, the mic is allowed, an engine can transcribe and the key is heard. */
  ready: boolean;
  /** Accessibility, the mic and an engine are in place (what the setup's last step waits for). */
  prerequisites: boolean;
  /** While dictation is on and doesn't work: what's wrong, in one line, and the one fix. */
  problem?: { message: string; fix?: DictationFix };
}

/** Whether dictation works and, when it's on and doesn't, the first thing to fix. */
export function dictationStatus(
  snapshot: Pick<DictationSnapshot, "enabled" | "tap" | "engine">,
  accessibility: "granted" | "denied" | "unknown",
  mic: "granted" | "needed",
): DictationStatus {
  const granted = accessibility === "granted";
  const prerequisites = granted && mic === "granted" && !!snapshot.engine.id;
  const ready = prerequisites && snapshot.enabled && snapshot.tap === "live" && !snapshot.engine.failed;
  if (ready || !snapshot.enabled) return { ready, prerequisites };
  const problem: DictationStatus["problem"] = !granted
    ? { message: "Accessibility is off, so Every App can't hear the key.", fix: "accessibility" }
    : mic !== "granted"
      ? { message: "Microphone access is off.", fix: "mic" }
      : !snapshot.engine.id
        ? { message: snapshot.engine.problem ?? "Nothing can write it down yet.", fix: "speech" }
        : snapshot.engine.failed
          ? { message: snapshot.engine.failed, fix: "speech" }
          : snapshot.tap === "failed"
          ? { message: "macOS didn't let Every App watch the key. Quit and reopen Every App." }
          : { message: "Waiting for macOS to let Every App hear the key…" };
  return { ready, prerequisites, problem };
}
