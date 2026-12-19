// With no Gateway connected the app keeps everything on this Mac (`AuthSnapshot.method` "local").
// "Connect a Gateway" is then a page opened from Settings and Home's calendar card; this is
// whether it is open.

import { useSyncExternalStore } from "react";
import type { AppSnapshot } from "@shared/ipc";

/** No Gateway: no team, calendar, sharing or notes written from the transcript. */
export const onThisMac = (state: AppSnapshot | undefined): boolean => state?.auth.method === "local";

let open = false;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (open === next) return;
  open = next;
  for (const l of listeners) l();
}

export const openGateway = (): void => set(true);
export const closeGateway = (): void => set(false);

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useGatewayOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open);
}
