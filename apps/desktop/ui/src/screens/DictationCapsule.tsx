import { cn } from "cn";
import { WarningCircleIcon, XIcon } from "@phosphor-icons/react";
import { LiveBars } from "./FloatingRecorder";
import { Elapsed, useElapsed } from "./recording";

/*
 * Dictation's indicator. Over other apps it's a wide capsule at the bottom middle of the screen
 * with the cursor (its own window that never takes focus; always dark, like the floating
 * recorder). With Every App's window in front, the same content is a bar at the bottom of the
 * window (`variant="bar"`). While you talk: the meter, a timer and "esc to cancel"; then
 * "Processing" until the paste lands. A note or an error stays a moment; an error offers Try again.
 */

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
  const elapsed = useElapsed(session.phase === "recording" ? session.startedAt : null, now);
  if (session.phase === "idle") return null;
  const bar = variant === "bar";
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "flex min-h-10 items-center gap-3 px-4 text-[13px] select-none",
        session.phase === "error" && "py-1.5 leading-[18px]",
        bar
          ? "w-full border-t border-border bg-background/95 text-foreground"
          : "dark mx-auto w-fit max-w-full rounded-[20px] border border-white/20 bg-neutral-800/95 text-neutral-100 shadow-lg",
        className,
      )}
    >
      {session.phase === "recording" && (
        <>
          <LiveBars level={level} animate={!now} />
          <Elapsed ms={elapsed} className="w-9 font-medium" />
          <span className={cn("truncate", bar ? "text-muted-foreground" : "text-neutral-400")}>
            {session.hold ? "release to paste" : `${keyLabel} to paste`} · esc to cancel
          </span>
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
