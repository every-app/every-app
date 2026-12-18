// The window's local copy of Scribe: TanStack DB collections the pages read, kept on disk by main
// (src/main/localStore) and brought up to date in the background (sync.ts). A page never waits for
// the network to draw what is already here. Bridge-free and React-free, for the tests.

import { createLiveQueryCollection, createTransaction, deepEquals, type Collection, type PendingMutation } from "@tanstack/react-db";
import type { Folder, Jottings, MeetingDetail, MeetingRow, Template } from "@shared/contract";

export interface TableUtils {
  /** Makes a transaction's changes to this table the stored truth (and writes them to disk). */
  acceptMutations: (transaction: { mutations: Array<PendingMutation<Record<string, unknown>>> }) => Promise<void> | void;
  [name: string]: unknown;
}

export type Table<T extends object> = Collection<T, string, TableUtils>;

/** Builds one table: on disk through main in the app, in memory in the tests. */
export type MakeTable = <T extends object>(id: string, getKey: (row: T) => string) => Table<T>;

/** A meeting as the lists show it. `version` is the server's stamp for its page (absent from an
 * older Scribe, and on a row this window made itself). */
export type StoredMeeting = MeetingRow & { folderIds: string[]; version?: string };
/** `position`: the server's order. Counts come from the meetings, so filing shows at once. */
export type StoredFolder = Folder & { position: number };
export type StoredTemplate = Template & { position: number };
/** A meeting's page (notes, transcript, notepad), with the row version it was fetched for. */
export interface StoredDetail {
  id: string;
  meeting: MeetingDetail;
  version?: string;
  fetchedAt: number;
}
export interface StoredMeta {
  key: MetaKey;
  value: string;
}
/** `viewerId`: whose copy this is. `syncedAt`: a whole copy has landed at least once. */
export type MetaKey = "viewerId" | "defaultTemplateId" | "syncedAt";

export class Store {
  readonly meetings: Table<StoredMeeting>;
  readonly folders: Table<StoredFolder>;
  readonly templates: Table<StoredTemplate>;
  readonly details: Table<StoredDetail>;
  readonly meta: Table<StoredMeta>;
  /** Every meeting, newest first: one sorted view for all the lists. */
  readonly newestFirst;

  /** Changes on every edit made here. An answer fetched across one may predate it: it is dropped. */
  epoch = 0;
  /** Edits still waiting for the server. */
  pending = 0;
  /** The snapshot this copy equals, while no edit has been made since. */
  have: { version: string; epoch: number } | undefined;
  /** Counts the syncs asked for, and the number of the newest one whose answer the copy took. */
  asked = 0;
  answered = 0;
  /**
   * The notepad text Scribe last took, by meeting (edits.ts `rememberJottings`). Known at once, in
   * memory: before its write to the page has had its turn, and before the page is there at all
   * (the notes written before a call are saved as its recording starts). A page stored or read
   * meanwhile gets it (sync.ts `setDetail`, `withNotepad`).
   */
  readonly notepads = new Map<string, Jottings>();
  /** The last answer came from a Scribe without GET /sync: a pass costs many requests. */
  legacy = false;
  disposed = false;
  /** Set by the app: ask for a sync soon (after an edit, a recording). */
  kick: () => void = () => {};
  private idle: (() => void)[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  /** Changes having their turn or waiting for it. */
  private turns = 0;

  constructor(make: MakeTable) {
    this.meetings = make<StoredMeeting>("meetings", (row) => row.id);
    this.folders = make<StoredFolder>("folders", (row) => row.id);
    this.templates = make<StoredTemplate>("templates", (row) => row.id);
    this.meta = make<StoredMeta>("meta", (row) => row.key);
    // Last: a table starts reading its file as it is made, and the pages are the bulk (tens of
    // megabytes for a few hundred long meetings). The lists are not kept waiting behind them.
    this.details = make<StoredDetail>("details", (row) => row.id);
    this.newestFirst = createLiveQueryCollection({
      startSync: true,
      query: (q) =>
        q
          .from({ m: this.meetings })
          .orderBy(({ m }) => m.startsAt, "desc")
          .orderBy(({ m }) => m.id, "desc"),
    });
  }

  private get tables(): Table<any>[] {
    return [this.meetings, this.folders, this.templates, this.details, this.meta];
  }

  /** The lists are in memory. The meeting pages follow on their own (see the constructor). */
  async ready(): Promise<void> {
    await Promise.all([this.meetings, this.folders, this.templates, this.meta].map((table) => table.preload()));
  }

  /**
   * The meeting pages are read after the lists, so the lists never wait for them. True when that
   * read failed: TanStack DB reads a table once per store and takes no write that names a table it
   * couldn't read, so no sync could be stored again and the lists would stay as they were. The
   * store is of no use then, and the run carries on in memory, as when the lists can't be read
   * (open.ts). False for a store that was closed meanwhile.
   */
  pagesUnreadable(): Promise<boolean> {
    return this.details.preload().then(
      () => false,
      () => !this.disposed,
    );
  }

  metaOf(key: MetaKey): string | undefined {
    return this.meta.get(key)?.value;
  }

  /**
   * One change to the tables at a time (`write` and `optimistic` take a turn each). TanStack DB
   * stores a changed row whole, as it looked when it was changed, so two changes to one row that
   * overlapped would each store the other's: an edit the server then refused would stay stored
   * under the accepted one, and an edit that took a while would undo what landed meanwhile. An
   * edit keeps its turn until the server has answered, so the next one shows after that.
   */
  turn<T>(work: () => Promise<T>): Promise<T> {
    // At once when nothing else is having its turn, so an edit shows in the same tick it is made.
    const run = this.turns++ === 0 ? startNow(work) : this.queue.then(work);
    this.queue = run.then(
      () => void this.turns--,
      () => void this.turns--,
    );
    return run;
  }

  /** An edit made here: answers fetched across it are stale, and a sync follows it. */
  async edit<T>(work: () => Promise<T>): Promise<T> {
    this.pending++;
    this.epoch++;
    try {
      return await work();
    } finally {
      this.pending--;
      this.epoch++;
      if (this.pending === 0) for (const done of this.idle.splice(0)) done();
      this.kick();
    }
  }

  /** Something changed on the server that this window didn't do (main started a recording). */
  touch(): void {
    this.epoch++;
    this.kick();
  }

  /** Resolves once no edit is waiting for the server. */
  settled(): Promise<void> {
    return this.pending === 0 ? Promise.resolve() : new Promise((resolve) => this.idle.push(resolve));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await Promise.allSettled([this.newestFirst, ...this.tables].map((table) => table.cleanup()));
  }
}

function startNow<T>(work: () => Promise<T>): Promise<T> {
  try {
    return work();
  } catch (error) {
    return Promise.reject(error);
  }
}

/** A row as it was written: without TanStack DB's `$…` props and without undefined fields. */
export function plain<T extends object>(row: T): T {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(row)) if (!name.startsWith("$") && value !== undefined) out[name] = value;
  return out as T;
}

/** Insert the row, or make the stored one equal it. Inside a `write` or `optimistic` only. */
export function put<T extends object>(table: Table<T>, row: NoInfer<T>): void {
  const next = plain(row);
  const key = table.getKeyFromItem(next);
  const have = table.get(key);
  if (!have) {
    table.insert(next as Parameters<Table<T>["insert"]>[0]);
    return;
  }
  if (deepEquals(plain(have), next)) return;
  table.update(key, (draft) => {
    const fields = draft as Record<string, unknown>;
    for (const name of Object.keys(fields)) if (!name.startsWith("$") && !(name in next)) delete fields[name];
    Object.assign(fields, next);
  });
}

/** Change fields of a stored row, if it is there. Inside `write` or `optimistic` only. */
export function change<T extends object>(table: Table<T>, key: string, edit: (row: T) => void): void {
  if (table.has(key)) table.update(key, (draft) => edit(draft as T));
}

/** Make the table hold exactly these rows. Inside `write` only. */
export function reconcile<T extends object>(table: Table<T>, rows: NoInfer<T>[]): void {
  const seen = new Set<string>();
  for (const row of rows) {
    seen.add(table.getKeyFromItem(row));
    put(table, row);
  }
  for (const key of [...table.keys()]) if (!seen.has(key)) table.delete(key);
}

async function accept(tables: Table<any>[], transaction: { mutations: Array<PendingMutation<any>> }): Promise<void> {
  await Promise.all(tables.map((table) => table.utils.acceptMutations(transaction)));
}

/**
 * Changes that are already true (the server said so): stored as one transaction, in their turn.
 * Nothing is stored in a copy that was closed meanwhile.
 */
export function write(store: Store, tables: Table<any>[], mutate: () => void): Promise<void> {
  return store.turn(async () => {
    if (!store.disposed) await writeNow(tables, mutate);
  });
}

/** `write` for work that already has the turn (`store.turn`): it never waits for one. */
export async function writeNow(tables: Table<any>[], mutate: () => void): Promise<void> {
  const tx = createTransaction({ autoCommit: false, mutationFn: ({ transaction }) => accept(tables, transaction) });
  tx.mutate(mutate);
  if (tx.mutations.length === 0) {
    tx.rollback();
    return;
  }
  await tx.commit();
}

const closed = () => new Error("The local copy was closed.");

/**
 * An edit shown before the server answers: `apply` changes the tables, `send` asks the server,
 * and a refusal puts everything back (and throws what the server said). It shows at once unless
 * another change is still having its turn. `land` stores what the server answered, in the same
 * turn: stored later, the answer would undo an edit that was made (and answered) in between.
 * An edit still waiting when the copy is closed (signed out) is never sent.
 */
export function optimistic<T>(store: Store, tables: Table<any>[], apply: () => void, send: () => Promise<T>, land?: (answer: T) => void): Promise<T> {
  return store.edit(() =>
    store.turn(async () => {
      if (store.disposed) throw closed();
      const answer = await optimisticNow(tables, apply, send);
      if (land && !store.disposed) await writeNow(tables, () => land(answer));
      return answer;
    }),
  );
}

/**
 * An edit whose result only the server knows (a new id, new notes): asked in its turn, and `land`
 * stores the answer in that same turn.
 */
export function awaited<T>(store: Store, tables: Table<any>[], send: () => Promise<T>, land: (answer: T) => void): Promise<T> {
  return store.edit(() =>
    store.turn(async () => {
      if (store.disposed) throw closed();
      const answer = await send();
      if (!store.disposed) await writeNow(tables, () => land(answer));
      return answer;
    }),
  );
}

async function optimisticNow<T>(tables: Table<any>[], apply: () => void, send: () => Promise<T>): Promise<T> {
  let answer: { value: T } | undefined;
  const tx = createTransaction({
    autoCommit: false,
    mutationFn: async ({ transaction }) => {
      answer = { value: await send() };
      // The server has it. If the disk can't take it, the next sync brings it back.
      await accept(tables, transaction).catch(() => {});
    },
  });
  tx.mutate(apply);
  // Nothing to show here (the row isn't in the copy): the server still gets the edit.
  if (tx.mutations.length === 0) {
    tx.rollback();
    return send();
  }
  // A refusal rejects here, with the tables put back.
  await tx.commit();
  return answer!.value;
}
