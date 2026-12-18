import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import {
  APP_SECRETS_FILE,
  parseOriginUrl,
  POSTGRES_URL_VARIABLE,
  redactSecrets,
} from "@/lib/app/deploySecrets";
import { errorMessage, EveryAppError } from "@/lib/errors";
import { isNotFoundError } from "@/lib/file-operations";
import { thisCommand } from "@/lib/output/command";
import { MIGRATE_TIMEOUT_MS } from "./localCli";

const DRIZZLE_KIT_DEFAULT_MIGRATIONS_SCHEMA = "drizzle";
const DRIZZLE_KIT_DEFAULT_MIGRATIONS_TABLE = "__drizzle_migrations";
const DRIZZLE_KIT_DEFAULT_CONFIG_FILES = ["drizzle.config.ts", "drizzle.config.js", "drizzle.config.json"];
const DRIZZLE_KIT_DEFAULT_OUT = "drizzle";

export interface DrizzleMigrationsTable {
  schema: string;
  table: string;
}

interface DrizzleConfig {
  file: string;
  out: string | undefined;
  outDir: string;
  migrationsTable: DrizzleMigrationsTable;
}

export async function readDrizzleConfig(cwd: string, configFile: string | undefined): Promise<DrizzleConfig> {
  const candidates = configFile ? [configFile] : DRIZZLE_KIT_DEFAULT_CONFIG_FILES;
  let found: string | null = null;
  for (const candidate of candidates) {
    const file = path.resolve(cwd, candidate);
    if (await fs.access(file).then(() => true, () => false)) {
      found = file;
      break;
    }
  }
  if (!found) {
    throw new EveryAppError(
      "RELEASE_PACK_FAILED",
      `The app has no drizzle config (${candidates.join(", ")})\nA release records the config's migrations.table and migrations.schema, so install uses the table drizzle-kit uses.`,
      { fix: "set migrations.config in the manifest to the app's drizzle config" },
    );
  }
  const envBefore = { ...process.env };
  const config = (await createJiti(pathToFileURL(found).href)
    .import(found, { default: true })
    .catch((error: unknown) => {
      throw new EveryAppError("RELEASE_PACK_FAILED", `${path.relative(cwd, found)} didn't load\n${errorMessage(error)}`, {
        rerun: thisCommand(),
        rerunNote: `after fixing ${path.relative(cwd, found)}`,
      });
    })
    .finally(() => {
      for (const name of Object.keys(process.env)) {
        if (!Object.hasOwn(envBefore, name)) delete process.env[name];
      }
      Object.assign(process.env, envBefore);
    })) as {
    out?: unknown;
    migrations?: { table?: unknown; schema?: unknown };
  } | null;
  const out = config?.out;
  if (out !== undefined && (typeof out !== "string" || out === "")) {
    throw new EveryAppError("RELEASE_PACK_FAILED", `out in ${path.relative(cwd, found)} isn't a folder: ${JSON.stringify(out)}`);
  }
  const setting = (name: "table" | "schema", drizzleKitDefault: string): string => {
    const value = config?.migrations?.[name];
    if (value === undefined) return drizzleKitDefault;
    if (typeof value !== "string" || value === "") {
      throw new EveryAppError(
        "RELEASE_PACK_FAILED",
        `migrations.${name} in ${path.relative(cwd, found)} isn't a table or schema name: ${JSON.stringify(value)}`,
      );
    }
    return value;
  };
  return {
    file: path.relative(cwd, found),
    out,
    outDir: path.resolve(cwd, out ?? DRIZZLE_KIT_DEFAULT_OUT),
    migrationsTable: {
      schema: setting("schema", DRIZZLE_KIT_DEFAULT_MIGRATIONS_SCHEMA),
      table: setting("table", DRIZZLE_KIT_DEFAULT_MIGRATIONS_TABLE),
    },
  };
}

const quoteIdentifier = (name: string) => `"${name.replace(/"/g, '""')}"`;
const STATEMENT_BREAKPOINT = "--> statement-breakpoint";

const MIGRATIONS_LOCK = 0x45_76_65_72_79_41;

export interface DrizzleMigration {
  tag: string;
  statements: string[];
  hash: string;
  when: number;
}

interface PostgresSession {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
}

export type PostgresConnector = (databaseUrl: string) => Promise<PostgresSession>;

const leaveDroppedConnectionToWaitingQuery = () => undefined;

const connectPostgres: PostgresConnector = async (databaseUrl) => {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: databaseUrl });
  client.on("error", leaveDroppedConnectionToWaitingQuery);
  await client.connect();
  return {
    query: async (text, values) => {
      const result = await client.query(values ? { text, values } : text);
      return { rows: result.rows as Array<Record<string, unknown>> };
    },
    end: () => client.end(),
  };
};

function isFileName(tag: string): boolean {
  return tag !== "" && tag !== "." && tag !== ".." && !/[/\\\0]/.test(tag);
}

export async function readDrizzleMigrations(dir: string): Promise<DrizzleMigration[]> {
  let journalText: string;
  try {
    journalText = await fs.readFile(path.join(dir, "meta", "_journal.json"), "utf8");
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
    const entries = await fs.readdir(dir, { recursive: true }).catch(() => []);
    if (entries.some((entry) => String(entry).endsWith(".sql"))) {
      throw new EveryAppError(
        "RELEASE_MIGRATIONS_UNSUPPORTED",
        `The release's Postgres migrations have no meta/_journal.json\nA release applies drizzle-kit's journal layout (drizzle-kit 0.x), in the journal's order. Nothing was migrated or uploaded.`,
        { fix: "deploy from a clone of the app with everyapp deploy, after pnpm install in it" },
      );
    }
    return [];
  }
  let entries: Array<{ tag: string; when: number }>;
  try {
    const journal = JSON.parse(journalText) as { entries?: unknown } | null;
    if (!Array.isArray(journal?.entries)) throw new Error("it has no entries list");
    entries = (journal.entries as Array<{ tag?: unknown; when?: unknown }>).map((entry) => {
      if (typeof entry?.tag !== "string" || !isFileName(entry.tag) || typeof entry.when !== "number") {
        throw new Error(`entry ${JSON.stringify(entry)}`);
      }
      return { tag: entry.tag, when: entry.when };
    });
  } catch (error) {
    throw new EveryAppError(
      "RELEASE_INVALID",
      `The release's meta/_journal.json can't be read: ${errorMessage(error)}`,
    );
  }
  const migrations: DrizzleMigration[] = [];
  for (const { tag, when } of entries) {
    let text: string;
    try {
      text = (await fs.readFile(path.join(dir, `${tag}.sql`))).toString();
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      throw new EveryAppError(
        "RELEASE_INVALID",
        `The release's migration journal names ${tag}, but the release has no ${tag}.sql\nNothing was migrated or uploaded.`,
      );
    }
    migrations.push({
      tag,
      statements: text.split(STATEMENT_BREAKPOINT),
      hash: createHash("sha256").update(text).digest("hex"),
      when,
    });
  }
  return migrations;
}

export function postgresConnectionUrl(databaseUrl: string): string {
  const { port, scheme } = parseOriginUrl(databaseUrl, POSTGRES_URL_VARIABLE);
  if (scheme === "mysql") {
    throw new EveryAppError("DATABASE_URL_INVALID", `${POSTGRES_URL_VARIABLE} in ${APP_SECRETS_FILE} isn't a postgres:// URL`, {
      fix: "write it as postgres://<user>:<password>@<host>:<port>/<database>",
    });
  }
  const url = new URL(databaseUrl);
  for (const key of ["host", "port", "user", "password"]) {
    if (url.searchParams.has(key)) {
      throw new EveryAppError(
        "DATABASE_URL_INVALID",
        `${POSTGRES_URL_VARIABLE} in ${APP_SECRETS_FILE} sets ${key} in its query, which Hyperdrive doesn't read`,
        { fix: `write the ${key} in the URL itself: postgres://<user>:<password>@<host>:<port>/<database>` },
      );
    }
  }
  url.port = String(port);
  return nodePostgresUrl(url.toString());
}

function nodePostgresUrl(url: string): string {
  const parsed = URL.parse(url);
  if (parsed?.searchParams.getAll("sslrootcert").at(-1) !== "system") return url;
  parsed.searchParams.delete("sslrootcert");
  parsed.searchParams.set("sslmode", "verify-full");
  return parsed.toString();
}

function sentByPostgres(error: unknown): boolean {
  const { code, severity } = (error ?? {}) as { code?: unknown; severity?: unknown };
  return typeof severity === "string" && typeof code === "string" && /^[0-9A-Z]{5}$/.test(code);
}

export async function applyDrizzlePostgresMigrations({
  migrations,
  migrationsTable,
  databaseUrl,
  connect = connectPostgres,
  now = Date.now,
}: {
  migrations: readonly DrizzleMigration[];
  migrationsTable: DrizzleMigrationsTable;
  databaseUrl: string;
  connect?: PostgresConnector;
  now?: () => number;
}): Promise<{ applied: string[] }> {
  const deadline = now() + MIGRATE_TIMEOUT_MS;
  const historyTable = `${quoteIdentifier(migrationsTable.schema)}.${quoteIdentifier(migrationsTable.table)}`;
  const tableName = `${migrationsTable.schema}.${migrationsTable.table}`;
  const { password } = parseOriginUrl(databaseUrl, POSTGRES_URL_VARIABLE);
  const url = postgresConnectionUrl(databaseUrl);
  const redact = (text: string) =>
    redactSecrets(text, [databaseUrl, url, password, encodeURIComponent(password)]);
  const failed = (lines: string[], data: Record<string, unknown> = {}) =>
    new EveryAppError(
      "MIGRATION_FAILED",
      [...lines, "Nothing was uploaded; the version that's serving keeps running."].join("\n"),
      {
        fix: `check ${POSTGRES_URL_VARIABLE} in ${APP_SECRETS_FILE} and the migration`,
        data: { applied: [], ...data },
      },
    );

  let session: PostgresSession;
  try {
    session = await connect(url);
  } catch (error) {
    const sqlstate = sentByPostgres(error) ? ` (SQLSTATE ${(error as { code: string }).code})` : "";
    throw failed([`Couldn't connect to the Postgres database: ${redact(errorMessage(error))}${sqlstate}`]);
  }
  let current: DrizzleMigration | null = null;
  let pending: readonly DrizzleMigration[] | null = null;
  let committing = false;
  const runWithTimeLeft = async (text: string, values?: unknown[]) => {
    const left = Math.ceil(deadline - now());
    if (left <= 0) throw new Error(`the migrations took longer than ${MIGRATE_TIMEOUT_MS / 60_000} minutes`);
    await session.query(`SET LOCAL statement_timeout = ${left}`);
    return session.query(text, values);
  };
  try {
    await session.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await runWithTimeLeft(`SELECT pg_advisory_xact_lock(${MIGRATIONS_LOCK})`);
    await runWithTimeLeft(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(migrationsTable.schema)}`);
    await runWithTimeLeft(
      `CREATE TABLE IF NOT EXISTS ${historyTable} (\n\tid SERIAL PRIMARY KEY,\n\thash text NOT NULL,\n\tcreated_at bigint\n)`,
    );
    const { rows } = await runWithTimeLeft(
      `select id, hash, created_at from ${historyTable} order by created_at desc limit 1`,
    );
    const newest = rows[0] ? Number(rows[0]["created_at"]) : null;
    pending = migrations.filter((migration) => newest === null || newest < migration.when);
    for (const migration of pending) {
      current = migration;
      for (const statement of migration.statements) await runWithTimeLeft(statement);
      await runWithTimeLeft(`insert into ${historyTable} ("hash", "created_at") values($1, $2)`, [
        migration.hash,
        migration.when,
      ]);
    }
    committing = true;
    await session.query("COMMIT");
    return { applied: pending.map((migration) => migration.tag) };
  } catch (error) {
    const why = redact(errorMessage(error));
    await session.query("ROLLBACK").catch(() => undefined);
    if (committing) {
      const tags = (pending ?? []).map((migration) => migration.tag);
      throw failed([
        `Postgres didn't confirm the commit${tags.length > 0 ? ` of ${tags.join(", ")}` : ""}: ${why}`,
        `Run the install again: it applies only what ${tableName} doesn't have.`,
      ]);
    }
    if (!current || !pending) throw failed([`Couldn't lock or read ${tableName}: ${why}`]);
    const ranBefore = pending.slice(0, pending.indexOf(current)).map((migration) => migration.tag);
    throw failed(
      [
        `Couldn't apply the migration ${current.tag}: ${why}`,
        `It was rolled back${ranBefore.length > 0 ? ` with ${ranBefore.join(", ")}` : ""}: nothing was applied.`,
      ],
      { failed: current.tag },
    );
  } finally {
    await session.end().catch(() => undefined);
  }
}
