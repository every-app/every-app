// The local copy of Scribe's data (meetings, folders, templates, each meeting's notes and
// transcript), so the window opens from disk and works offline: a SQLite file per Scribe, under
// userData/store. The window's TanStack DB collections read and write it through one bridge call
// ("store:persist", src/renderer/src/store); main only owns the file. Not encrypted by the app
// (the disk's FileVault aside). It belongs to one sign-in: it is deleted on sign-out, before every
// new sign-in, and at launch when nobody is signed in. Electron-free (tested).

import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  SingleProcessCoordinator,
  createSQLiteCorePersistenceAdapter,
  type PersistedCollectionPersistence,
} from "@tanstack/db-sqlite-persistence-core";
import { exposeElectronSQLitePersistence, type ElectronIpcMainLike } from "@tanstack/electron-db-sqlite-persistence/main";
import { NodeSqliteDriver } from "./sqliteDriver";
import type { StoreRequest } from "./request";

type Handle = Parameters<ElectronIpcMainLike["handle"]>[1];

interface Open {
  appUrl: string;
  driver: NodeSqliteDriver;
  handle: Handle;
  /** Each collection's table of deleted rows ("" when it has none), as the package named it. */
  deleted: Map<string, string>;
}

export class LocalStore {
  private open: Open | undefined;
  /** One at a time: an open, a close and a wipe never overlap. */
  private turn: Promise<unknown> = Promise.resolve();
  /** The last number given to a store in the window (`begin`). */
  private issued = 0;
  /** The window's store that reads and writes now: the newest that asked. */
  private session = 0;
  /** Stores up to this one are closed: the copy was deleted under them. */
  private closed = 0;
  /** A wipe failed: nothing opens until one succeeds. */
  private wipeOwed = false;
  /** The copy was wiped and no sign-in has been put in place since (`admit`): nothing is served. */
  private between = false;
  private quitting = false;

  constructor(
    private readonly dir: string,
    private readonly log: (...parts: unknown[]) => void = () => {},
  ) {}

  /**
   * A number for a new store in the window, larger than every one before it. Main counts them
   * (the window's clock can step back), and forgets the count only when the app quits.
   */
  begin(): number {
    return ++this.issued;
  }

  /** Is this store's sign-in still the one in use? Not once the copy was wiped under it. */
  serves(session: number): boolean {
    return !this.between && session <= this.issued && session > this.closed;
  }

  /**
   * A sign-in is in place (a new one, or the one that stays after a new one failed): the stores
   * the window begins from here on are its own. One begun between the wipe and this, by a window
   * that still showed the sign-in before, stays closed with the rest.
   */
  admit(): void {
    if (!this.between) return;
    this.closed = this.issued;
    this.between = false;
  }

  /**
   * One persistence request from the window, against the copy of the Scribe signed in to.
   * `session` names the window's store (`begin`). The newest one is served; one from before a
   * wipe, or that a newer one replaced, is refused, so an answer that arrives late for the last
   * person signed in is never written into the next person's copy.
   */
  async persist(appUrl: string | undefined, session: number, request: StoreRequest): Promise<unknown> {
    if (!appUrl) throw new Error("Refused: nobody is signed in.");
    const open = await this.inTurn(async () => {
      if (this.quitting) throw new Error("Refused: the app is quitting.");
      if (this.between || session > this.issued || session <= this.closed || session < this.session) throw new Error("Refused: this copy was closed.");
      this.session = session;
      return this.openFor(appUrl);
    });
    const answer = await open.handle(undefined, request as Parameters<Handle>[1]);
    if (request.method === "applyCommittedTx") await this.forgetDeleted(open, request.collectionId);
    return answer;
  }

  /**
   * The package keeps every deleted row whole in a table of its own, to tell other windows what was
   * deleted. There is one window, and a meeting that was deleted, or is no longer shared with this
   * person, must not stay on disk: after each write, that table is emptied.
   */
  private async forgetDeleted(open: Open, collectionId: string): Promise<void> {
    try {
      let table = open.deleted.get(collectionId);
      if (table === undefined) {
        const rows = await open.driver.query<{ name: string }>("SELECT tombstone_table_name AS name FROM collection_registry WHERE collection_id = ?", [collectionId]);
        // Not found yet (a write that was refused before the collection was set up): ask again next time.
        if (typeof rows[0]?.name !== "string") return;
        table = safeName(rows[0].name);
        open.deleted.set(collectionId, table);
      }
      if (table && (await emptyTable(open.driver, table))) await leaveNoTrace(open.driver);
    } catch (error) {
      if (this.open === open) this.log(`local store: couldn't clear deleted rows: ${message(error)}`);
    }
  }

  /**
   * The sign-in the copy was made under is over: the copy goes, whichever Scribe it was of. False
   * when the files couldn't be deleted: nothing opens until a later wipe deletes them.
   */
  wipe(): Promise<boolean> {
    // Every store there is now is closed, from this moment, and so is every one begun before the
    // next sign-in is in place (`admit`).
    this.closed = this.issued;
    this.between = true;
    return this.inTurn(async () => {
      await this.closeNow();
      return this.wipeNow();
    });
  }

  private wipeNow(): boolean {
    try {
      rmSync(this.dir, { recursive: true, force: true });
      this.wipeOwed = false;
      this.log("local store: deleted");
    } catch (error) {
      this.wipeOwed = true;
      this.log(`local store: couldn't delete it: ${message(error)}`);
    }
    return !this.wipeOwed;
  }

  /** On quit: the file is closed, and a request that arrives late doesn't open it again. */
  close(): Promise<void> {
    this.quitting = true;
    return this.inTurn(() => this.closeNow());
  }

  private file(appUrl: string): string {
    return join(this.dir, `${createHash("sha256").update(appUrl).digest("hex").slice(0, 16)}.sqlite`);
  }

  private async openFor(appUrl: string): Promise<Open> {
    if (this.open?.appUrl === appUrl) return this.open;
    await this.closeNow();
    // A copy that should be gone is never opened: the window keeps this run's in memory instead.
    if (this.wipeOwed && !this.wipeNow()) throw new Error("Refused: the last copy couldn't be deleted.");
    mkdirSync(this.dir, { recursive: true });
    const file = this.file(appUrl);
    const startAgain = () => {
      for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
      return new NodeSqliteDriver(file);
    };
    let driver: NodeSqliteDriver;
    try {
      driver = new NodeSqliteDriver(file);
    } catch (error) {
      // A file SQLite can't read is only a copy: start it again.
      this.log(`local store: couldn't open it (${message(error)}); starting a new one`);
      driver = startAgain();
    }
    try {
      await forgetLeftovers(driver);
    } catch (error) {
      // Deleted rows that can't be cleared don't stay either: the copy is started again.
      this.log(`local store: couldn't clear deleted rows (${message(error)}); starting a new one`);
      await driver.close().catch(() => {});
      driver = startAgain();
    }
    // The package registers its handler on ipcMain; here it is handed back instead, so the call
    // goes through the app's own checked bridge (ipc.ts).
    let handle: Handle | undefined;
    exposeElectronSQLitePersistence({ ipcMain: { handle: (_channel, listener) => (handle = listener) }, persistence: persistenceOn(driver) });
    this.open = { appUrl, driver, handle: handle!, deleted: new Map() };
    return this.open;
  }

  private async closeNow(): Promise<void> {
    const open = this.open;
    this.open = undefined;
    await open?.driver.close();
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.turn.then(work, work);
    this.turn = result.catch(() => {});
    return result;
  }
}

/** What @tanstack/node-db-sqlite-persistence builds, on our driver: one adapter per collection
 * mode and schema version. A collection whose stored rows have an older shape starts empty
 * ("reset"): every row here is a copy the next sync brings back. */
function persistenceOn(driver: NodeSqliteDriver): PersistedCollectionPersistence {
  const coordinator = new SingleProcessCoordinator();
  const adapters = new Map<string, ReturnType<typeof createSQLiteCorePersistenceAdapter>>();
  const forCollection = (mode: "sync-present" | "sync-absent", schemaVersion: number | undefined): PersistedCollectionPersistence => {
    const schemaMismatchPolicy = mode === "sync-present" ? "sync-present-reset" : "reset";
    const key = `${mode}|${schemaVersion ?? ""}`;
    let adapter = adapters.get(key);
    if (!adapter) {
      adapter = createSQLiteCorePersistenceAdapter({
        driver,
        schemaMismatchPolicy,
        // The package logs each write a second time, to replay it to other windows. There is one
        // window: keep the last write only (the fewest it allows), so a transcript isn't stored
        // twice and a deleted one doesn't stay in the log.
        appliedTxPruneMaxRows: 1,
        appliedTxPruneMaxAgeSeconds: 60,
        ...(schemaVersion === undefined ? {} : { schemaVersion }),
      });
      adapters.set(key, adapter);
    }
    return { adapter, coordinator };
  };
  return {
    ...forCollection("sync-absent", undefined),
    resolvePersistenceForCollection: ({ mode, schemaVersion }) => forCollection(mode, schemaVersion),
    resolvePersistenceForMode: (mode) => forCollection(mode, undefined),
  };
}

/** A table name as the package made it, or "" for anything that couldn't go into a statement. */
const safeName = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : "");

/** True when it held rows. */
async function emptyTable(driver: NodeSqliteDriver, table: string): Promise<boolean> {
  if ((await driver.query(`SELECT 1 FROM "${table}" LIMIT 1`)).length === 0) return false;
  await driver.run(`DELETE FROM "${table}"`);
  return true;
}

/**
 * SQLite writes to a log beside the file first (`-wal`), and a row deleted from the file stays
 * readable in that log until the log is folded into the file: fold it now and empty it.
 */
async function leaveNoTrace(driver: NodeSqliteDriver): Promise<void> {
  await driver.query("PRAGMA wal_checkpoint(TRUNCATE)");
}

/** A run that ended badly (a crash, a force quit) can leave deleted rows behind: clear them on open. */
async function forgetLeftovers(driver: NodeSqliteDriver): Promise<void> {
  const known = await driver.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'collection_registry'");
  if (known.length > 0) {
    const tables = await driver.query<{ name: unknown }>("SELECT tombstone_table_name AS name FROM collection_registry");
    for (const { name } of tables) {
      const table = typeof name === "string" ? safeName(name) : "";
      if (table) await emptyTable(driver, table);
    }
  }
  await leaveNoTrace(driver);
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
