// TanStack DB's SQLite persistence on the SQLite that ships in Electron's Node (`node:sqlite`),
// so the app needs no native add-on. It mirrors the driver of
// @tanstack/node-db-sqlite-persistence (which is written for better-sqlite3): statements run one at
// a time, a transaction holds the queue, and a nested one is a savepoint. Electron-free (tested).

import { AsyncLocalStorage } from "node:async_hooks";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { SQLiteDriver } from "@tanstack/db-sqlite-persistence-core";

// secure_delete: a deleted row (a meeting that was deleted or unshared) is overwritten, not left in
// the file's free pages.
const PRAGMAS = ["journal_mode = WAL", "synchronous = NORMAL", "foreign_keys = ON", "secure_delete = ON"];

export class NodeSqliteDriver implements SQLiteDriver {
  readonly database: DatabaseSync;
  /** Set while a transaction's callback runs: its statements skip the queue. */
  private readonly inTransaction = new AsyncLocalStorage<true>();
  private queue: Promise<unknown> = Promise.resolve();
  private savepoints = 0;

  constructor(filename: string) {
    this.database = new DatabaseSync(filename);
    try {
      for (const pragma of PRAGMAS) this.database.exec(`PRAGMA ${pragma}`);
    } catch (error) {
      // Not a database (the first statement says so): let go of the file before the caller replaces it.
      this.database.close();
      throw error;
    }
  }

  async exec(sql: string): Promise<void> {
    await this.one(() => this.database.exec(sql));
  }

  async query<T>(sql: string, params: ReadonlyArray<unknown> = []): Promise<ReadonlyArray<T>> {
    return this.one(() => this.database.prepare(sql).all(...(params as SQLInputValue[])) as T[]);
  }

  async run(sql: string, params: ReadonlyArray<unknown> = []): Promise<void> {
    await this.one(() => void this.database.prepare(sql).run(...(params as SQLInputValue[])));
  }

  async transaction<T>(fn: (driver: SQLiteDriver) => Promise<T>): Promise<T> {
    if (this.inTransaction.getStore()) {
      const name = `everyapp_sp_${++this.savepoints}`;
      this.database.exec(`SAVEPOINT ${name}`);
      try {
        const result = await fn(this);
        this.database.exec(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (error) {
        this.database.exec(`ROLLBACK TO SAVEPOINT ${name}`);
        this.database.exec(`RELEASE SAVEPOINT ${name}`);
        throw error;
      }
    }
    return this.enqueue(async () => {
      this.database.exec("BEGIN IMMEDIATE");
      try {
        const result = await this.inTransaction.run(true, () => fn(this));
        this.database.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          this.database.exec("ROLLBACK");
        } catch {
          // The transaction's own error is the one to report.
        }
        throw error;
      }
    });
  }

  transactionWithDriver<T>(fn: (driver: SQLiteDriver) => Promise<T>): Promise<T> {
    return this.transaction(fn);
  }

  /** After what's queued: nothing is cut off mid-write. */
  async close(): Promise<void> {
    await this.enqueue(() => this.database.close()).catch(() => {});
  }

  private one<T>(statement: () => T): Promise<T> {
    return this.inTransaction.getStore() ? Promise.resolve().then(statement) : this.enqueue(statement);
  }

  private enqueue<T>(work: () => T | Promise<T>): Promise<T> {
    const result = this.queue.then(work, work);
    this.queue = result.catch(() => {});
    return result;
  }
}
