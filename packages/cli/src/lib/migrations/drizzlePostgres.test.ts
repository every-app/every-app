import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asCommand, CLI } from "@/lib/output/command";
import {
  applyDrizzlePostgresMigrations,
  readDrizzleMigrations,
  readDrizzleConfig,
  type DrizzleMigrationsTable,
  type PostgresConnector,
} from "./drizzlePostgres";

const URL = "postgres://app:p%40ss%2Fword@db.example.net:5432/app";
const DRIZZLE_KIT_DEFAULT_TABLE: DrizzleMigrationsTable = { schema: "drizzle", table: "__drizzle_migrations" };

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-pg-migrations-"));
  fs.mkdirSync(path.join(dir, "meta"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

function write(files: Array<{ tag: string; when: number; sql: string }>, order = files) {
  for (const file of files) fs.writeFileSync(path.join(dir, `${file.tag}.sql`), file.sql);
  fs.writeFileSync(
    path.join(dir, "meta", "_journal.json"),
    JSON.stringify({
      version: "7",
      dialect: "postgresql",
      entries: order.map(({ tag, when }, idx) => ({ idx, version: "7", when, tag, breakpoints: true })),
    }),
  );
}

const INIT = {
  tag: "0000_init",
  when: 1_700_000_000_000,
  sql: 'CREATE TABLE "todos" (\n\t"id" text PRIMARY KEY NOT NULL\n);\n--> statement-breakpoint\nCREATE INDEX "todos_id" ON "todos" ("id");',
};
const TITLE = {
  tag: "0001_title",
  when: 1_700_000_100_000,
  sql: 'ALTER TABLE "todos" ADD COLUMN "title" text;',
};
const DONE = {
  tag: "0002_done",
  when: 1_700_000_200_000,
  sql: 'ALTER TABLE "todos" ADD COLUMN "done" boolean;--> statement-breakpoint\nUPDATE "todos" SET "done" = false;',
};

const DRIZZLE_KIT_HISTORY = '"drizzle"."__drizzle_migrations"';
const IDENTIFIER = '"(?:[^"]|"")*"\\."(?:[^"]|"")*"';

type HistoryRow = { hash: string; created_at: string };

function fakeDatabase(
  seeded: Record<string, HistoryRow[]> = {},
  { commit }: { commit?: () => void } = {},
) {
  const history = new Map(Object.entries(seeded).map(([table, rows]) => [table, [...rows]]));
  const applied: string[] = [];
  const urls: string[] = [];
  let ended = 0;
  let lock: Promise<void> = Promise.resolve();
  const table = (text: string, verb: string) => new RegExp(`${verb}\\s+(${IDENTIFIER})`, "i").exec(text)?.[1];
  const connect: PostgresConnector = async (url) => {
    urls.push(url);
    let open: { statements: string[]; rows: Array<[string, HistoryRow]>; tables: string[] } | null = null;
    let unlock: (() => void) | null = null;
    const finish = () => {
      open = null;
      unlock?.();
      unlock = null;
    };
    return {
      query: async (text, values) => {
        const sql = text.trim();
        if (/^begin\b/i.test(sql)) {
          open = { statements: [], rows: [], tables: [] };
          return { rows: [] };
        }
        if (/^commit\b/i.test(sql)) {
          try {
            commit?.();
            for (const name of open!.tables) if (!history.has(name)) history.set(name, []);
            for (const [name, row] of open!.rows) history.get(name)!.push(row);
            applied.push(...open!.statements);
          } finally {
            finish();
          }
          return { rows: [] };
        }
        if (/^rollback\b/i.test(sql)) {
          finish();
          return { rows: [] };
        }
        if (/pg_advisory_xact_lock/i.test(sql)) {
          const held = lock;
          lock = new Promise((resolve) => (unlock = resolve));
          await held;
          return { rows: [] };
        }
        if (/^(set|create schema)\b/i.test(sql)) return { rows: [] };
        const created = table(sql, "create table if not exists");
        if (created) {
          open!.tables.push(created);
          return { rows: [] };
        }
        const into = table(sql, "insert into");
        if (into) {
          const [hash, when] = values as [string, number];
          open!.rows.push([into, { hash, created_at: String(when) }]);
          return { rows: [] };
        }
        const from = table(sql, "from");
        if (from) {
          const rows = [...(history.get(from) ?? []), ...open!.rows.filter(([name]) => name === from).map(([, row]) => row)];
          const newest = rows.sort((x, y) => Number(y.created_at) - Number(x.created_at))[0];
          return { rows: newest ? [{ id: 1, ...newest }] : [] };
        }
        if (sql.includes("FAIL")) throw new Error(`syntax error at "FAIL" for ${URL}`);
        open!.statements.push(text);
        return { rows: [] };
      },
      end: async () => {
        ended += 1;
        finish();
      },
    };
  };
  return {
    connect,
    history: (name = DRIZZLE_KIT_HISTORY) => history.get(name) ?? [],
    applied,
    urls,
    ended: () => ended,
  };
}

async function apply(
  connect: PostgresConnector,
  databaseUrl = URL,
  now?: () => number,
  migrationsTable = DRIZZLE_KIT_DEFAULT_TABLE,
) {
  return applyDrizzlePostgresMigrations({
    migrations: await readDrizzleMigrations(dir),
    migrationsTable,
    databaseUrl,
    connect,
    ...(now ? { now } : {}),
  });
}

async function rejection(promise: Promise<unknown>) {
  return promise.then(
    () => { throw new Error("it succeeded"); },
    (caught: unknown) => caught as Error & { code: string; data: Record<string, unknown> },
  );
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe("readDrizzleMigrations", () => {
  it("reads the migrations as drizzle-orm's readMigrationFiles does: same statements, hash and time", async () => {
    write([INIT, TITLE, DONE]);
    const theirs = readMigrationFiles({ migrationsFolder: dir });
    const ours = await readDrizzleMigrations(dir);
    expect(ours.map(({ statements, hash, when }) => ({ sql: statements, hash, folderMillis: when }))).toEqual(
      theirs.map(({ sql, hash, folderMillis }) => ({ sql, hash, folderMillis })),
    );
  });

  it("keeps the journal's order, not the files' names", async () => {
    write([INIT, TITLE, DONE], [INIT, DONE, TITLE]);
    expect((await readDrizzleMigrations(dir)).map((migration) => migration.tag)).toEqual([
      "0000_init",
      "0002_done",
      "0001_title",
    ]);
  });

  it("takes any tag drizzle-kit writes (`--name \"add title\"`), and no path", async () => {
    write([{ ...TITLE, tag: "0001_add title" }]);
    expect((await readDrizzleMigrations(dir)).map((migration) => migration.tag)).toEqual(["0001_add title"]);

    for (const tag of ["../0001_title", "sub/0001_title", "sub\\0001_title", ""]) {
      fs.writeFileSync(
        path.join(dir, "meta", "_journal.json"),
        JSON.stringify({ entries: [{ tag, when: 1 }] }),
      );
      await expect(readDrizzleMigrations(dir), tag).rejects.toMatchObject({ code: "RELEASE_INVALID" });
    }
  });

  it("refuses a journal without an entries list, as drizzle-orm does", async () => {
    write([INIT]);
    for (const journal of ["{}", '{"entries":null}', '{"entries":{}}']) {
      fs.writeFileSync(path.join(dir, "meta", "_journal.json"), journal);
      await expect(readDrizzleMigrations(dir), journal).rejects.toMatchObject({
        code: "RELEASE_INVALID",
        message: expect.stringContaining("meta/_journal.json"),
      });
    }
  });

  it("refuses SQL with no journal, and a journal entry with no file", async () => {
    fs.rmSync(path.join(dir, "meta"), { recursive: true });
    fs.mkdirSync(path.join(dir, "20250101_init"));
    fs.writeFileSync(path.join(dir, "20250101_init", "migration.sql"), "CREATE TABLE t (id int);");
    await expect(readDrizzleMigrations(dir)).rejects.toMatchObject({
      code: "RELEASE_MIGRATIONS_UNSUPPORTED",
      message: expect.stringContaining("no meta/_journal.json"),
    });

    fs.mkdirSync(path.join(dir, "meta"));
    write([INIT]);
    fs.rmSync(path.join(dir, "0000_init.sql"));
    await expect(readDrizzleMigrations(dir)).rejects.toMatchObject({
      code: "RELEASE_INVALID",
      message: expect.stringContaining("has no 0000_init.sql"),
    });
  });
});

describe("readDrizzleConfig", () => {
  it("reads migrations.table and migrations.schema from the drizzle config, as drizzle-kit does", async () => {
    fs.writeFileSync(
      path.join(dir, "drizzle.config.ts"),
      'export default { dialect: "postgresql", migrations: { table: "ea_log", schema: "ops" } };\n',
    );
    expect((await readDrizzleConfig(dir, undefined)).migrationsTable).toEqual({ schema: "ops", table: "ea_log" });

    fs.writeFileSync(
      path.join(dir, "pg.config.ts"),
      'export default { dialect: "postgresql", migrations: { table: "only_table" } };\n',
    );
    expect((await readDrizzleConfig(dir, "pg.config.ts")).migrationsTable).toEqual({ schema: "drizzle", table: "only_table" });
  });

  it("leaves the environment as it found it after loading a config that changes it", async () => {
    vi.stubEnv("SCHEMA_ROOT", "src");
    fs.writeFileSync(
      path.join(dir, "drizzle.config.ts"),
      [
        'process.env.SCHEMA_ROOT = `${process.env.SCHEMA_ROOT}/db`;',
        'process.env.EVERYAPP_CONFIG_ADDED = "1";',
        'export default { dialect: "postgresql", schema: process.env.SCHEMA_ROOT };',
        "",
      ].join("\n"),
    );
    await readDrizzleConfig(dir, undefined);
    expect(process.env["SCHEMA_ROOT"]).toBe("src");
    expect(process.env).not.toHaveProperty("EVERYAPP_CONFIG_ADDED");
  });

  it("takes drizzle-kit's own table when the config names none", async () => {
    fs.writeFileSync(path.join(dir, "drizzle.config.js"), 'export default { dialect: "postgresql" };\n');
    expect((await readDrizzleConfig(dir, undefined)).migrationsTable).toEqual(DRIZZLE_KIT_DEFAULT_TABLE);
  });

  it("refuses an app with no drizzle config, and a setting that isn't a name", async () => {
    await expect(readDrizzleConfig(dir, undefined)).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      message: expect.stringContaining("drizzle.config.ts, drizzle.config.js, drizzle.config.json"),
    });
    await expect(readDrizzleConfig(dir, "pg.config.ts")).rejects.toMatchObject({ code: "RELEASE_PACK_FAILED" });

    fs.writeFileSync(path.join(dir, "drizzle.config.ts"), "export default { migrations: { schema: 7 } };\n");
    await expect(readDrizzleConfig(dir, undefined)).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      message: expect.stringContaining("migrations.schema in drizzle.config.ts"),
    });
  });

  it("says the app's drizzle config failed to load, naming the file and its error", async () => {
    fs.writeFileSync(path.join(dir, "pg.config.ts"), 'throw new Error("DATABASE_URL is not set");\n');
    await expect(readDrizzleConfig(dir, "pg.config.ts")).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      message: expect.stringMatching(/^pg\.config\.ts didn't load\n.*DATABASE_URL is not set/),
    });
  });

  it("says to run the same release command again, with its --out, --json and --publish, once the drizzle config loads", async () => {
    fs.writeFileSync(path.join(dir, "pg.config.ts"), 'throw new Error("DATABASE_URL is not set");\n');
    const argv = ["release", "--out", "dist/app.tar.gz", "--json", "--publish"];
    await expect(asCommand(argv, () => readDrizzleConfig(dir, "pg.config.ts"))).rejects.toMatchObject({
      code: "RELEASE_PACK_FAILED",
      rerun: `${CLI} release --out dist/app.tar.gz --json --publish`,
    });
  });
});

describe("applyDrizzlePostgresMigrations", () => {
  const row = (migration: { sql: string; when: number }) => ({ hash: sha256(migration.sql), created_at: String(migration.when) });
  const statements = (...migrations: Array<{ sql: string }>) =>
    migrations.flatMap((migration) => migration.sql.split("--> statement-breakpoint"));

  it("reads and writes the history in the app's own migrations.schema and migrations.table", async () => {
    write([INIT, TITLE]);
    const own = '"ops"."ea ""log"""';
    const db = fakeDatabase({ [own]: [row(INIT)] });
    const result = await apply(db.connect, URL, undefined, { schema: "ops", table: 'ea "log"' });

    expect(result.applied).toEqual(["0001_title"]);
    expect(db.history(own)).toEqual([row(INIT), row(TITLE)]);
    expect(db.history()).toEqual([]);
    expect(db.applied).toEqual(statements(TITLE));
  });

  it("applies the pending files in journal order and records them as drizzle-kit does", async () => {
    write([INIT, TITLE, DONE]);
    const db = fakeDatabase();
    const result = await apply(db.connect);

    expect(result.applied).toEqual(["0000_init", "0001_title", "0002_done"]);
    expect(db.history()).toEqual([row(INIT), row(TITLE), row(DONE)]);
    expect(db.applied).toEqual(statements(INIT, TITLE, DONE));
    expect(db.ended()).toBe(1);
  });

  it("skips what drizzle-kit already applied: every entry no newer than the newest row", async () => {
    write([INIT, TITLE, DONE]);
    const db = fakeDatabase({ [DRIZZLE_KIT_HISTORY]: [row(INIT), row(TITLE)] });
    const result = await apply(db.connect);
    expect(result.applied).toEqual(["0002_done"]);
    expect(db.applied).toEqual(statements(DONE));

    const again = await apply(db.connect);
    expect(again.applied).toEqual([]);
    expect(db.history()).toHaveLength(3);
  });

  it("rolls back every pending file when one fails, and says so without the URL", async () => {
    const broken = { tag: "0001_broken", when: TITLE.when, sql: 'ALTER TABLE "todos" ADD COLUMN "x" text;--> statement-breakpoint\nFAIL;' };
    write([INIT, broken, DONE]);
    const db = fakeDatabase();
    const error = await rejection(apply(db.connect));

    expect(error).toMatchObject({
      code: "MIGRATION_FAILED",
      data: { applied: [], failed: "0001_broken" },
    });
    expect(error.message).toContain('Couldn\'t apply the migration 0001_broken: syntax error at "FAIL" for ***');
    expect(error.message).toContain("It was rolled back with 0000_init: nothing was applied.");
    expect(error.message).not.toMatch(/p@ss|p%40ss|db\.example\.net/);
    expect(db.applied).toEqual([]);
    expect(db.history()).toEqual([]);
    expect(db.ended()).toBe(1);
  });

  it("applies on the next run every file a failed run left, whatever the journal's times", async () => {
    const late = { tag: "0001_late", when: INIT.when - 1, sql: "FAIL;" };
    write([INIT, late]);
    const db = fakeDatabase();
    await expect(apply(db.connect)).rejects.toMatchObject({ code: "MIGRATION_FAILED" });

    write([INIT, { ...late, sql: 'ALTER TABLE "todos" ADD COLUMN "late" text;' }]);
    expect((await apply(db.connect)).applied).toEqual(["0000_init", "0001_late"]);
    expect(db.applied).toContain('ALTER TABLE "todos" ADD COLUMN "late" text;');
  });

  it("stops the whole run after the source path's 10 minutes, and applies nothing", async () => {
    write([INIT, TITLE, DONE]);
    const db = fakeDatabase();
    let clock = 0;
    const connect: PostgresConnector = async (url) => {
      const session = await db.connect(url);
      return {
        ...session,
        query: async (text, values) => {
          clock += 60_000;
          return session.query(text, values);
        },
      };
    };
    const error = await rejection(apply(connect, URL, () => clock));

    expect(error).toMatchObject({ code: "MIGRATION_FAILED", data: { applied: [] } });
    expect(error.message).toContain("the migrations took longer than 10 minutes");
    expect(error.message).toContain("nothing was applied");
    expect(db.applied).toEqual([]);
    expect(db.history()).toEqual([]);
  });

  it("lets one installer at a time read and write the history: the next one finds it applied", async () => {
    write([INIT, TITLE]);
    const db = fakeDatabase();
    let connected = 0;
    let both!: () => void;
    const together = new Promise<void>((resolve) => (both = resolve));
    const connect: PostgresConnector = async (url) => {
      const session = await db.connect(url);
      if (++connected === 2) both();
      await together;
      return session;
    };
    const [first, second] = await Promise.all([apply(connect), apply(connect)]);

    expect([first.applied, second.applied].sort((a, b) => b.length - a.length)).toEqual([["0000_init", "0001_title"], []]);
    expect(db.history()).toHaveLength(2);
    expect(db.applied).toEqual(statements(INIT, TITLE));
  });

  it.each([
    ["the connection fails", new Error("Connection terminated unexpectedly")],
    ["Postgres refuses it", Object.assign(new Error("could not serialize access"), { code: "40001", severity: "ERROR" })],
    ["Postgres can't tell", Object.assign(new Error("transaction resolution unknown"), { code: "08007", severity: "FATAL" })],
  ])("says to run the install again when the commit fails because %s", async (_, failure) => {
    write([INIT, TITLE]);
    const db = fakeDatabase({}, {
      commit: () => {
        throw failure;
      },
    });
    const error = await rejection(apply(db.connect));

    expect(error).toMatchObject({ code: "MIGRATION_FAILED" });
    expect(error.data).not.toHaveProperty("failed");
    expect(error.message).toContain(`Postgres didn't confirm the commit of 0000_init, 0001_title: ${failure.message}`);
    expect(error.message).toContain("Run the install again: it applies only what drizzle.__drizzle_migrations doesn't have.");
    expect(error.message).not.toContain("Couldn't apply the migration");
  });

  it("connects pg to the endpoint Hyperdrive takes from the URL, whatever PGPORT says", async () => {
    write([INIT]);
    vi.stubEnv("PGPORT", "5544");
    const db = fakeDatabase();
    await apply(db.connect, "postgres://app:secret@db.example.net/app?sslmode=require");

    const client = new pg.Client({ connectionString: db.urls[0] });
    expect([client.host, client.port, client.user, client.database]).toEqual(["db.example.net", 5432, "app", "app"]);
    expect(db.urls[0]).toContain("sslmode=require");
  });

  it("connects with a PlanetScale URL's sslrootcert=system as verify-full on the system's CAs", async () => {
    write([INIT]);
    const db = fakeDatabase();
    await apply(db.connect, "postgresql://app.x1:pscale_pw_secret@aws.connect.psdb.cloud:5432/postgres?sslmode=verify-full&sslrootcert=system");

    expect(db.urls).toEqual(["postgresql://app.x1:pscale_pw_secret@aws.connect.psdb.cloud:5432/postgres?sslmode=verify-full"]);
    const client = new pg.Client({ connectionString: db.urls[0] });
    expect(client.ssl).toEqual({});
  });

  it("refuses a URL that isn't Postgres, or whose query moves pg to an endpoint Hyperdrive wouldn't use", async () => {
    write([INIT]);
    for (const url of [
      ...["host=other.example.net", "port=6543", "user=admin", "password=other"].map(
        (query) => `postgres://app:secret@db.example.net:5432/app?${query}`,
      ),
      "mysql://app:secret@db.example.net:3306/app",
    ]) {
      const db = fakeDatabase();
      await expect(apply(db.connect, url), url).rejects.toMatchObject({
        code: "DATABASE_URL_INVALID",
      });
      expect(db.urls).toEqual([]);
    }
  });

  it("reports a connection that fails without the URL or the password", async () => {
    write([INIT]);
    const error = await rejection(
      apply(async () => {
        throw new Error("password authentication failed for p@ss/word");
      }),
    );
    expect(error).toMatchObject({ code: "MIGRATION_FAILED" });
    expect(error.message).toContain("Couldn't connect to the Postgres database: password authentication failed for ***");
  });

  it("names the SQLSTATE Postgres refused the connection with", async () => {
    write([INIT]);
    const error = await rejection(
      apply(async () => {
        throw Object.assign(new Error('password authentication failed for user "app"'), {
          code: "28P01",
          severity: "FATAL",
        });
      }),
    );
    expect(error).toMatchObject({ code: "MIGRATION_FAILED" });
    expect(error.message).toContain(
      `Couldn't connect to the Postgres database: password authentication failed for user "app" (SQLSTATE 28P01)`,
    );
  });
});

describe("loading the Postgres driver", () => {
  afterEach(() => {
    vi.doUnmock("pg");
    vi.resetModules();
  });

  it("deploy, install and a release's migrations load no driver until a release migrates", async () => {
    write([INIT]);
    const loaded: string[] = [];
    vi.resetModules();
    vi.doMock("pg", () => {
      loaded.push("pg");
      throw new Error("Cannot find module 'pg-native'");
    });
    await import("@/commands/deploy/deployApp");
    await import("@/commands/install/index");
    const { readDrizzleMigrations: read } = await import("./drizzlePostgres");
    expect((await read(dir)).map((migration) => migration.tag)).toEqual(["0000_init"]);
    expect(loaded).toEqual([]);
  });
});
