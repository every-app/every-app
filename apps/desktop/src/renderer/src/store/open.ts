// The app's store: the tables in main's SQLite file, or in memory if that file can't be used.

import { bridge } from "../bridge";
import { memoryTables, persistedTables } from "./persisted";
import { Store } from "./tables";

/** Long enough for a large copy to load; past it something is wrong with the file. */
const OPEN_TIMEOUT_MS = 10_000;

/**
 * The store, and main's number for it: the window's calls to Scribe carry it too (`apiFor`).
 * `inMemoryFor`: the file was tried in this run and its pages couldn't be read
 * (`Store.pagesUnreadable`). The run goes on in memory under the number that store had: it is the
 * same sign-in, and what it still has to send (a notepad's unsaved text) stays its own.
 */
export async function openStore(inMemoryFor?: Promise<number>): Promise<{ store: Store; session: Promise<number> }> {
  if (inMemoryFor) {
    const store = new Store(memoryTables);
    await store.ready();
    return { store, session: inMemoryFor };
  }
  // Main numbers the stores and serves the newest only: one it has closed (a sign-out, a new
  // sign-in) stays closed.
  const session = bridge["store:begin"]();
  const onDisk = new Store(persistedTables(async (request) => bridge["store:persist"](await session, request)));
  try {
    await Promise.race([
      onDisk.ready(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("The local copy took too long to open.")), OPEN_TIMEOUT_MS)),
    ]);
    return { store: onDisk, session };
  } catch (error) {
    // Nothing is lost: the copy is only a copy. This run fetches it again and keeps it in memory.
    console.warn("The local copy can't be used; keeping this run's in memory.", error);
    await onDisk.dispose();
    const inMemory = new Store(memoryTables);
    await inMemory.ready();
    return { store: inMemory, session };
  }
}
