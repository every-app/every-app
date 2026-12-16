// Coordinating Home's initial load so Notes does not paint at a speculative Y coordinate while
// Coming up is still syncing from Google Calendar, then jump when Coming up settles.
// Bridge- and React-free so tests can exercise every timing order directly.

import type { Loadable } from "./loadable";

/** Cap on how long Notes waits for Coming up on launch, so a slow calendar never blocks Notes. */
export const HOME_HYDRATION_TIMEOUT_MS = 1500;

/**
 * Start released when Coming up is already settled OR Notes already has cached query data
 * (e.g., returning to Home during an expired sign-in or slow calendar fetch) so cached Notes
 * are never blanked on remount.
 */
export function shouldStartReleased(
  comingUpStatus: Loadable<unknown>["status"],
  hasRecentData: boolean,
): boolean {
  return comingUpStatus !== "loading" || hasRecentData;
}

/**
 * When Home mounts with cached Notes while Coming up is still loading, reserve Coming up's
 * skeleton height so Notes stays pinned when the calendar answer lands.
 */
export function shouldStartReserved(
  comingUpStatus: Loadable<unknown>["status"],
  hasRecentData: boolean,
): boolean {
  return comingUpStatus === "loading" && hasRecentData;
}

/**
 * Holds `recent` in its loading state while `comingUp` is still on its initial fetch (until
 * `comingUp` settles or the safety timeout fires). Once `released`, `recent` passes straight
 * through for the rest of the mount.
 */
export function coordinatedRecent<T>(
  comingUpStatus: Loadable<unknown>["status"],
  recent: Loadable<T>,
  released: boolean,
): Loadable<T> {
  if (released || comingUpStatus !== "loading") return recent;
  return { status: "loading" };
}
