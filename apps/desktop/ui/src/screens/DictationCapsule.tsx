import { cn } from "cn";
import { WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { meterLevel } from "../lib/levels";

/*
 * Dictation's indicator. Over other apps it's a wide capsule at the bottom middle of the screen
 * with the cursor (its own window that never takes focus; always dark, like the floating
 * recorder). With Every App's window in front, the same content is a bar at the bottom of the
 * window (`variant="bar"`). While you talk: only a waveform of your voice (Ben: no timer, no
 * hint text; screen readers still hear how to paste and cancel). Then "Processing" until the paste
 * lands. A note or an error stays a moment; an error offers Try again.
 */

/** Bars in the waveform, newest on the right. */
export const WAVE_BARS = 18;
/** How often the waveform moves one bar to the left. */
const WAVE_STEP_MS = 60;

/** The last `WAVE_BARS` mic levels (0–1, silence at 0), sampled every `WAVE_STEP_MS`. */
function useWave(level: number, animate: boolean): number[] {
  const target = useRef(level);
  target.current = level;
  const [wave, setWave] = useState<number[]>(() => Array(WAVE_BARS).fill(level));
  useEffect(() => {
    if (!animate) return;
    const timer = setInterval(() => setWave((w) => [...w.slice(1), target.current]), WAVE_STEP_MS);
    return () => clearInterval(timer);
  }, [animate]);
  return animate ? wave : Array(WAVE_BARS).fill(level);
}

/** A scrolling waveform in the text colour: flat dots when silent, taller as you speak. */
function Waveform({ level, animate = true, className }: { level: number; animate?: boolean; className?: string }) {
  const wave = useWave(meterLevel(level, 0), animate);
  return (
    <span aria-hidden data-testid="dictation-wave" className={cn("inline-flex h-5 items-center gap-[3px]", className)}>
      {wave.map((l, i) => (
        <span key={i} className="w-[3px] rounded-full bg-current transition-[height] duration-75 ease-out" style={{ height: 3 + Math.round(17 * l) }} />
      ))}
    </span>
  );
}

export type DictationSessionView =
  | { phase: "idle" }
  | { phase: "recording"; startedAt: string; hold: boolean }
  | { phase: "processing"; startedAt: string; durationMs: number }
  | { phase: "note"; message: string }
  | { phase: "error"; message: string; canRetry: boolean };

export interface DictationCapsuleProps {
  session: DictationSessionView;
  /** The key's name, e.g. "Right ⌘", for "press Right ⌘ to paste". */
  keyLabel: string;
  /** The mic, 0–1. */
  level: number;
  variant?: "capsule" | "bar";
  /** Fixed clock for the playground and tests. */
  now?: Date;
  onRetry?: () => void;
  onDismiss?: () => void;
  onCancel?: () => void;
  className?: string;
}

export function DictationCapsule({ session, keyLabel, level, variant = "capsule", now, onRetry, onDismiss, onCancel, className }: DictationCapsuleProps) {
  if (session.phase === "idle") return null;
  const bar = variant === "bar";
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex min-h-10 items-center gap-3 text-[13px] select-none",
        session.phase === "recording" && !bar ? "px-5" : "px-4",
        session.phase === "error" && "py-1.5 leading-[18px]",
        bar
          ? "w-full border-t border-border bg-background/95 text-foreground"
          : "dark mx-auto w-fit max-w-full rounded-[20px] border border-white/20 bg-neutral-800/95 text-neutral-100 shadow-lg",
        className,
      )}
    >
      {session.phase === "recording" && (
        <>
          <Waveform level={level} animate={!now} />
          <span className="sr-only">Listening. {session.hold ? "Release to paste" : `${keyLabel} to paste`}, esc to cancel.</span>
          {bar && onCancel && (
            <button type="button" onClick={onCancel} aria-label="Cancel dictation" className="ml-auto rounded-full p-1 hover:bg-muted">
              <XIcon className="size-3.5" />
            </button>
          )}
        </>
      )}
      {session.phase === "processing" && (
        <>
          <span className="o-spin o-xs" aria-hidden />
          <span>Processing</span>
        </>
      )}
      {session.phase === "note" && <span className="truncate">{session.message}</span>}
      {session.phase === "error" && (
        <>
          <WarningCircleIcon weight="bold" className={cn("size-4 shrink-0", bar ? "text-destructive" : "text-red-400")} aria-hidden />
          <span className="line-clamp-2 min-w-0" title={session.message}>
            {session.message}
          </span>
          {session.canRetry && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className={cn("shrink-0 rounded-full px-2.5 py-0.5 font-medium", bar ? "bg-primary text-primary-foreground" : "bg-white/15 hover:bg-white/25")}
            >
              Try again
            </button>
          )}
          {onDismiss && (
            <button type="button" onClick={onDismiss} aria-label="Close" className={cn("shrink-0 rounded-full p-1", bar ? "hover:bg-muted" : "hover:bg-white/15")}>
              <XIcon className="size-3.5" />
            </button>
          )}
        </>
      )}
    </div>
  );
}
