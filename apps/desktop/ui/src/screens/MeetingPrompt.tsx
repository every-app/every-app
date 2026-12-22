import { cn } from "cn";
import { XIcon } from "@phosphor-icons/react";
import type { CSSProperties } from "react";

/*
 * "This meeting is about to start": a card in the top-right corner of the screen, over other apps
 * (its own window that never takes focus; always dark, like the floating recorder and the
 * dictation capsule). It stays until it's answered, so it also says how late you are.
 */

/** "Starts in 5 min", "Starting now", "Started 2 min ago". */
export function startsLabel(start: string, now: Date): string {
  const ms = Date.parse(start) - now.getTime();
  if (ms > 60_000) return `Starts in ${Math.ceil(ms / 60_000)} min`;
  if (ms > 0) return "Starts in less than a minute";
  const late = Math.floor(-ms / 60_000);
  return late === 0 ? "Starting now" : `Started ${late} min ago`;
}

export interface MeetingPromptProps {
  title: string;
  start: string;
  canJoin: boolean;
  /** Notes were asked for and didn't start: why. */
  error?: string;
  now: Date;
  onAct: (action: "join" | "notes" | "dismiss") => void;
  style?: CSSProperties;
}

const button = "h-7 rounded-full px-3 text-[13px] font-medium";
const primary = "bg-neutral-100 text-neutral-900 hover:bg-white";
const secondary = "bg-white/15 hover:bg-white/25";

export function MeetingPrompt({ title, start, canJoin, error, now, onAct, style }: MeetingPromptProps) {
  const time = new Date(start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const join = canJoin && !error;
  return (
    <div
      role="alert"
      style={style}
      className="dark flex flex-col justify-between rounded-[16px] border border-white/20 bg-neutral-800/95 p-3 text-neutral-100 shadow-lg select-none"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold" title={title}>
            {title}
          </div>
          {error ? (
            <div className="line-clamp-2 text-[12px] leading-4 text-red-300" title={error}>
              Notes didn&apos;t start. {error}
            </div>
          ) : (
            <div className="text-[12px] leading-4 text-neutral-300">
              {time} · {startsLabel(start, now)}
            </div>
          )}
        </div>
        <button type="button" aria-label="Close" onClick={() => onAct("dismiss")} className="shrink-0 rounded-full p-1 hover:bg-white/15">
          <XIcon className="size-3.5" />
        </button>
      </div>
      <div className="flex gap-2">
        {join && (
          <button type="button" onClick={() => onAct("join")} className={cn(button, primary)}>
            Join &amp; take notes
          </button>
        )}
        <button type="button" onClick={() => onAct("notes")} className={cn(button, join ? secondary : primary)}>
          {error ? "Try again" : "Take notes"}
        </button>
      </div>
    </div>
  );
}
