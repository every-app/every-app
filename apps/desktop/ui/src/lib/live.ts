import { useCallback, useSyncExternalStore } from "react";

/**
 * A value that moves many times a second (the recorder's levels, its timer). It is handed down as
 * a source and read by the smallest component that draws it (`useLive`), so the page around that
 * component isn't drawn again at every tick. `get` answers the same value until it changes.
 */
export interface LiveSource<T> {
  get: () => T;
  /** Returns the unsubscribe. */
  subscribe: (listener: () => void) => () => void;
}

/** A fixed value (tests, the playground) or a source. */
export type Live<T> = T | LiveSource<T>;

const isSource = <T>(live: Live<T>): live is LiveSource<T> =>
  typeof live === "object" && live !== null && "subscribe" in live;

const never = () => () => {};

export function useLive<T>(live: Live<T>): T {
  const source = isSource(live) ? live : null;
  const get = useCallback(() => (isSource(live) ? live.get() : live), [live]);
  return useSyncExternalStore(source?.subscribe ?? never, get);
}
