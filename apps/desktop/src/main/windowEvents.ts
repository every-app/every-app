// Which helper events the main window's page is sent. Electron-free (tested).

import type { HelperEvent } from "@shared/protocol";

/** What MainWindow.facts says of the window; undefined when there is none. */
type Facts = { visible: boolean; minimized: boolean } | undefined;

/**
 * Everything but the meters' levels while nobody can see them: they come ten a second and only the
 * latest counts, so the next one after the window is back is enough. The transcript is never skipped.
 */
export function reachesWindow(event: HelperEvent, facts: Facts): boolean {
  return event.event !== "levels" || (!!facts && facts.visible && !facts.minimized);
}
