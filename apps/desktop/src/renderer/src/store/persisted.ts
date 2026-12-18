// Where the tables live: on disk, through main's SQLite file (one bridge call per request), or in
// memory when that file can't be used (the app still works, it only starts empty). Bridge-free.

import { createCollection, localOnlyCollectionOptions } from "@tanstack/react-db";
import { persistedCollectionOptions } from "@tanstack/db-sqlite-persistence-core";
import { createElectronSQLitePersistence } from "@tanstack/electron-db-sqlite-persistence/renderer";
import type { MakeTable, Table } from "./tables";

/** Raise it when a stored row's shape changes: the copy is thrown away and fetched again. */
export const SCHEMA_VERSION = 1;

type Invoke = NonNullable<Parameters<typeof createElectronSQLitePersistence>[0]["invoke"]>;

/** Tables kept in main's file. `send` carries one request to main ("store:persist"). */
export function persistedTables(send: (request: unknown) => Promise<unknown>): MakeTable {
  // The package gives a request 5 s; a first copy of a large organization on a busy disk may need more.
  const persistence = createElectronSQLitePersistence({ invoke: ((_channel, request) => send(request)) as Invoke, timeoutMs: 30_000 });
  return <T extends object>(id: string, getKey: (row: T) => string) =>
    createCollection(persistedCollectionOptions<T, string>({ id, getKey, persistence, schemaVersion: SCHEMA_VERSION })) as unknown as Table<T>;
}

export const memoryTables: MakeTable = <T extends object>(id: string, getKey: (row: T) => string) =>
  createCollection(localOnlyCollectionOptions<T, string>({ id, getKey })) as unknown as Table<T>;
