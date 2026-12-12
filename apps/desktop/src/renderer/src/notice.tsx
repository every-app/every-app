// A quiet message at the bottom of the window ("Couldn't save the notes."), gone after a few
// seconds (longer for a long message). Any code can call notify().

import { WarningCircleIcon } from "@phosphor-icons/react";
import { useEffect, useSyncExternalStore } from "react";

let current: { id: number; text: string; tone: "info" | "error" } | null = null;
const listeners = new Set<() => void>();
let next = 0;

function emit() {
  for (const l of listeners) l();
}

export function notify(text: string, tone: "info" | "error" = "info"): void {
  current = { id: ++next, text, tone };
  emit();
}

/** How long a notice stays: 4 s, longer for a long one (about 70 ms a character, 12 s at most). */
export function noticeMs(text: string): number {
  return Math.min(12_000, Math.max(4_000, text.length * 70));
}

export function Notice() {
  const notice = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      if (current?.id === notice.id) {
        current = null;
        emit();
      }
    }, noticeMs(notice.text));
    return () => clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  return (
    <div role="status" className="animate-in fade-in-0 slide-in-from-bottom-2 o-mac-notice" data-tone={notice.tone}>
      {notice.tone === "error" && <WarningCircleIcon aria-hidden />}
      <span>{notice.text}</span>
    </div>
  );
}
