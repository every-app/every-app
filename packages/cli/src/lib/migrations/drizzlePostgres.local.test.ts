import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyDrizzlePostgresMigrations, postgresConnectionUrl, type DrizzleMigration } from "./drizzlePostgres";

const databaseUrl = process.env["EVERYAPP_TEST_POSTGRES_URL"];

describe.skipIf(!databaseUrl)("release migrations against local Postgres", () => {
  let client: pg.Client;
  let schema: string;

  beforeEach(async () => {
    const { params, ...origin } = postgresConnectionUrl(databaseUrl!);
    if (!["localhost", "127.0.0.1", "::1"].includes(origin.host)) {
      throw new Error("EVERYAPP_TEST_POSTGRES_URL must point to local Postgres");
    }
    const mode = params.get("sslmode");
    client = new pg.Client({ ...origin, ssl: mode === "disable" ? false : { rejectUnauthorized: mode !== "no-verify" } });
    await client.connect();
    schema = "ea_" + randomUUID().replaceAll("-", "");
    await client.query(`CREATE SCHEMA ${schema}`);
  });

  afterEach(async () => {
    if (!client) return;
    try {
      if (schema) await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  });

  function apply(...files: string[][]) {
    const migrations: DrizzleMigration[] = files.map((statements, index) => ({
      tag: `migration_${index}`,
      when: 1000 * (index + 1),
      statements,
      hash: createHash("sha256").update(statements.join("--> statement-breakpoint")).digest("hex"),
    }));
    return applyDrizzlePostgresMigrations({
      databaseUrl: databaseUrl!,
      migrationsTable: { schema, table: "history" },
      migrations,
    });
  }

  it("applies two files in one transaction and skips both on repeat", async () => {
    const insert = `INSERT INTO ${schema}.events VALUES (txid_current())`;
    const files = [[`CREATE TABLE ${schema}.events (xid bigint)`, insert], [insert]];
    expect(await apply(...files)).toEqual({ applied: ["migration_0", "migration_1"] });
    expect(await apply(...files)).toEqual({ applied: [] });
    expect((await client.query(`SELECT count(*)::int AS n, count(DISTINCT xid)::int AS transactions FROM ${schema}.events`)).rows)
      .toEqual([{ n: 2, transactions: 1 }]);
    expect((await client.query(`SELECT * FROM ${schema}.history`)).rowCount).toBe(2);
    expect(await apply(...files, [insert])).toEqual({ applied: ["migration_2"] });
    expect((await client.query(`SELECT * FROM ${schema}.events`)).rowCount).toBe(3);
  });

  it("confirms rollback after a statement fails in the original transaction", async () => {
    await expect(apply([`CREATE TABLE ${schema}.a (id int); SELECT 1/0;`])).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      message: expect.stringContaining("rolled back: no migration was applied"),
      data: { failed: "migration_0", applied: [] },
    });
    expect((await client.query(`SELECT to_regclass('${schema}.a') AS name`)).rows).toEqual([{ name: null }]);
  });

  it.each(["", " BEGIN; SELECT 1/0;"])("reports an unknown outcome after ROLLBACK and a separate commit%s", async (tail) => {
    const result = apply([`ROLLBACK; BEGIN; CREATE TABLE ${schema}.events (id int); COMMIT;${tail}`]);
    await expect(result).rejects.toMatchObject({ code: "MIGRATION_FAILED" });
    expect((await client.query(`SELECT * FROM ${schema}.events`)).rowCount).toBe(0);
    await expect(result).rejects.toMatchObject({
      message: expect.stringContaining("ended its own transaction"),
      data: { failed: "migration_0", outcome: "unknown" },
    });
    await expect(result).rejects.not.toHaveProperty("data.applied");
    await expect(result).rejects.not.toThrow(/rolled back|no(thing| migration) was applied/i);
  });

  it("rolls back the schema changes and history on statement failure", async () => {
    await expect(apply([`CREATE TABLE ${schema}.events (id int)`], ["SELECT 1/0"])).rejects.toMatchObject({
      code: "MIGRATION_FAILED", data: { failed: "migration_1", applied: [] },
      message: expect.stringContaining("no migration was applied"),
    });
    expect((await client.query("SELECT tablename FROM pg_tables WHERE schemaname = $1", [schema])).rows).toEqual([]);
  });

  it("reports a surviving table after COMMIT; BEGIN and a statement error", async () => {
    const result = apply([`CREATE TABLE ${schema}.events (id int)`, "COMMIT; BEGIN", "SELECT 1/0"]);
    await expect(result).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      message: expect.stringContaining("database may be partly changed"),
      data: { failed: "migration_0", outcome: "unknown" },
    });
    await expect(result).rejects.not.toHaveProperty("data.applied");
    expect((await client.query(`SELECT * FROM ${schema}.events`)).rowCount).toBe(0);
    expect((await client.query(`SELECT * FROM ${schema}.history`)).rowCount).toBe(0);
  });

  it("refuses a re-timestamped migration even when the hash matches", async () => {
    const first = [`CREATE TABLE ${schema}.events (id int)`];
    await apply(first);
    await client.query(`UPDATE ${schema}.history SET created_at = 3000`);
    await expect(apply(first, [`INSERT INTO ${schema}.events VALUES (1)`])).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      message: expect.stringContaining("re-timestamped"),
    });
    expect((await client.query(`SELECT * FROM ${schema}.events`)).rowCount).toBe(0);
    expect((await client.query(`SELECT created_at FROM ${schema}.history`)).rows).toEqual([{ created_at: "3000" }]);
  });

  it.each(["COMMIT", "ROLLBACK; BEGIN"])("detects a file ending its transaction with %s", async (sql) => {
    const result = apply([`CREATE TABLE ${schema}.events (id int)`, sql]);
    await expect(result).rejects.toMatchObject({
      code: "MIGRATION_FAILED",
      message: expect.stringContaining("ended its own transaction"),
      data: { outcome: "unknown" },
    });
    if (sql === "COMMIT") {
      expect((await client.query(`SELECT * FROM ${schema}.events`)).rowCount).toBe(0);
      expect((await client.query(`SELECT * FROM ${schema}.history`)).rowCount).toBe(0);
    } else {
      expect((await client.query("SELECT tablename FROM pg_tables WHERE schemaname = $1", [schema])).rows).toEqual([]);
    }
  });
});
