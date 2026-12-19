import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { checkServerIdentity, type ConnectionOptions } from "node:tls";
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

export type PostgresConnector = (config: ReturnType<typeof postgresConnectionUrl>, signal?: AbortSignal) => Promise<PostgresSession>;

const leaveDroppedConnectionToWaitingQuery = () => undefined;

const connectPostgres: PostgresConnector = async ({ params, ...origin }, signal) => {
  const { default: pg } = await import("pg");
  const mode = params.get("sslmode");
  const ssl: ConnectionOptions | false = mode === "disable" ? false : {
    rejectUnauthorized: mode !== "no-verify",
    checkServerIdentity: (_, cert) => checkServerIdentity(origin.host, cert),
  };
  if (ssl) {
    for (const [param, key] of [["sslrootcert", "ca"], ["sslcert", "cert"], ["sslkey", "key"]] as const) {
      const file = params.get(param);
      if (file) ssl[key] = await fs.readFile(file, "utf8");
    }
  }
  signal?.throwIfAborted();
  const client = new pg.Client({ ...origin, ssl });
  client.on("error", leaveDroppedConnectionToWaitingQuery);
  // pg replaces the stream during TLS negotiation. Destroy the current one even
  // if startup has not finished and client.end() would wait for a reply.
  signal?.addEventListener("abort", () => client.connection.stream.destroy(), { once: true });
  try {
    await client.connect();
  } catch (error) {
    client.connection.stream.destroy();
    throw error;
  }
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

export async function readDrizzleMigrations(dir: string, action: "release" | "install" = "install"): Promise<DrizzleMigration[]> {
  const fix = action === "release"
    ? "fix the migration files and meta/_journal.json before publishing the release"
    : "ask the maintainer to publish a release with supported migrations";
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
        { fix },
      );
    }
    return [];
  }
  let entries: Array<{ tag: string; when: number }>;
  try {
    const journal = JSON.parse(journalText) as { entries?: unknown } | null;
    if (!Array.isArray(journal?.entries)) throw new Error("it has no entries list");
    const tags = new Set<string>();
    let previous = -Infinity;
    entries = (journal.entries as Array<{ tag?: unknown; when?: unknown }>).map((entry) => {
      if (typeof entry?.tag !== "string" || !isFileName(entry.tag) || typeof entry.when !== "number") {
        throw new Error(`entry ${JSON.stringify(entry)}`);
      }
      if (tags.has(entry.tag)) throw new Error(`duplicate tag ${entry.tag}`);
      if (entry.when <= previous) throw new Error(`timestamps must increase at ${entry.tag}`);
      tags.add(entry.tag);
      previous = entry.when;
      return { tag: entry.tag, when: entry.when };
    });
  } catch (error) {
    throw new EveryAppError(
      "RELEASE_INVALID",
      `Invalid meta/_journal.json: ${errorMessage(error)}`,
      { fix },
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
        { fix },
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

export function postgresConnectionUrl(databaseUrl: string) {
  const { scheme, ...origin } = parseOriginUrl(databaseUrl, POSTGRES_URL_VARIABLE);
  if (scheme === "mysql") {
    throw new EveryAppError("DATABASE_URL_INVALID", `${POSTGRES_URL_VARIABLE} in ${APP_SECRETS_FILE} isn't a postgres:// URL`, {
      fix: "write it as postgres://<user>:<password>@<host>:<port>/<database>",
    });
  }
  // Only Hyperdrive's parser decodes the origin, including the database path.
  const [beforeFragment] = databaseUrl.split("#", 1);
  const query = beforeFragment!.indexOf("?");
  const params = new URLSearchParams(query < 0 ? "" : beforeFragment!.slice(query + 1));
  for (const key of ["host", "port", "user", "password"]) {
    if (params.has(key)) {
      throw new EveryAppError(
        "DATABASE_URL_INVALID",
        `${POSTGRES_URL_VARIABLE} in ${APP_SECRETS_FILE} sets ${key} in its query, which Hyperdrive doesn't read`,
        { fix: `write the ${key} in the URL itself: postgres://<user>:<password>@<host>:<port>/<database>` },
      );
    }
  }
  const host = origin.host.replace(/^\[(.*)\]$/, "$1");
  return { ...origin, host, params: nodePostgresUrl(params, host) };
}

function nodePostgresUrl(params: URLSearchParams, host: string): URLSearchParams {
  const local = ["localhost", "127.0.0.1", "::1"].includes(host.toLowerCase());
  const system = params.getAll("sslrootcert").at(-1) === "system";
  if (system) params.delete("sslrootcert");
  const mode = params.getAll("sslmode").at(-1) ?? (local && !system ? "disable" : "verify-full");
  params.set("sslmode", ["require", "prefer", "verify-ca"].includes(mode) ? "verify-full" : mode);
  return params;
}

function sentByPostgres(error: unknown): error is { code: string; severity: string } {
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
  const config = postgresConnectionUrl(databaseUrl);
  const { password } = config;
  const redact = (text: string) =>
    redactSecrets(text, [databaseUrl, password, encodeURIComponent(password)]);
  const failed = (
    lines: string[],
    data: Record<string, unknown> = {},
    fix = "report the migration error to the app maintainer",
  ) =>
    new EveryAppError(
      "MIGRATION_FAILED",
      [...lines, "Nothing was uploaded; the version that's serving keeps running."].join("\n"),
      {
        fix,
        data: data["outcome"] === "unknown" ? data : { applied: [], ...data },
      },
    );

  const controller = new AbortController();
  const timeout = () => {
    controller.abort();
    return new Error(`the migrations took longer than ${MIGRATE_TIMEOUT_MS / 60_000} minutes`);
  };
  // statement_timeout only bounds work on the server. Bound every round trip,
  // including startup and cleanup, by the same client-side deadline.
  const withinDeadline = async <T>(run: (left: number) => Promise<T>): Promise<T> => {
    const left = Math.ceil(deadline - now());
    if (controller.signal.aborted || left <= 0) throw timeout();
    const expired = Promise.withResolvers<never>();
    const timer = setTimeout(() => expired.reject(timeout()), left);
    try {
      return await Promise.race([run(left), expired.promise]);
    } finally {
      clearTimeout(timer);
    }
  };

  let session: PostgresSession;
  try {
    session = await withinDeadline(() => connect(config, controller.signal));
  } catch (error) {
    const sqlstate = sentByPostgres(error) ? ` (SQLSTATE ${error.code})` : "";
    const reason = redact(errorMessage(error));
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const certificate = !sqlstate && /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/i.test(`${code} ${reason}`);
    throw failed([`Couldn't connect to the Postgres database: ${reason}${sqlstate}`], {}, certificate
      ? `check the hostname and certificate. Add sslmode=no-verify to ${POSTGRES_URL_VARIABLE} only if the provider's certificate isn't from a public authority`
      : `check ${POSTGRES_URL_VARIABLE} in ${APP_SECRETS_FILE} and TLS, then report the error to the maintainer if it persists`);
  }
  let current: DrizzleMigration | null = null;
  let pending: readonly DrizzleMigration[] | null = null;
  let committing = false;
  const runWithTimeLeft = async (text: string, values?: unknown[]) => {
    await withinDeadline((left) => session.query(`SET LOCAL statement_timeout = ${left}`));
    return withinDeadline(() => session.query(text, values));
  };
  const savepoint = `ea_migration_${randomUUID().replaceAll("-", "")}`;
  let xid: string | undefined;
  let statusSql = "SELECT pg_xact_status($1::xid8) AS status";
  try {
    await withinDeadline(() => session.query("BEGIN ISOLATION LEVEL READ COMMITTED"));
    await runWithTimeLeft(`SELECT pg_advisory_xact_lock(${MIGRATIONS_LOCK})`);
    const { rows: [original] } = await runWithTimeLeft(
      "SELECT txid_current()::text AS xid, current_setting('server_version_num')::int AS version",
    );
    if (typeof original?.["xid"] !== "string") throw new Error("Postgres returned no transaction ID");
    xid = original["xid"];
    if (Number(original["version"]) < 130000) statusSql = "SELECT txid_status($1::bigint) AS status";
    await withinDeadline(() => session.query(`SAVEPOINT ${savepoint}`));
    const checkTransaction = async () => {
      const { rows } = await runWithTimeLeft("SELECT txid_current()::text AS xid");
      if (rows[0]?.["xid"] !== xid) throw new Error("the migration ended its own transaction");
    };
    await runWithTimeLeft(`CREATE SCHEMA IF NOT EXISTS ${quoteIdentifier(migrationsTable.schema)}`);
    await runWithTimeLeft(
      `CREATE TABLE IF NOT EXISTS ${historyTable} (\n\tid SERIAL PRIMARY KEY,\n\thash text NOT NULL,\n\tcreated_at bigint\n)`,
    );
    const { rows } = await runWithTimeLeft(
      `select hash, created_at from ${historyTable} order by id asc`,
    );
    for (const [index, row] of rows.entries()) {
      const migration = migrations[index];
      if (!migration) {
        throw failed([
          "The database is ahead of this release. A newer release or a deploy from source applied migrations this release lacks.",
        ], {}, "install a release that includes all applied migrations");
      }
      if (migration.hash !== row["hash"] || String(migration.when) !== String(row["created_at"])) {
        throw failed([
          `Migration ${migration.tag} doesn't match ${tableName}. An applied migration was edited or re-timestamped, or another app uses this history table.`,
        ], {}, "check the database and migrations.table with the app maintainer");
      }
    }
    pending = migrations.slice(rows.length);
    for (const migration of pending) {
      current = migration;
      for (const statement of migration.statements) await runWithTimeLeft(statement);
      await checkTransaction();
      await runWithTimeLeft(`insert into ${historyTable} ("hash", "created_at") values($1, $2)`, [
        migration.hash,
        migration.when,
      ]);
    }
    await checkTransaction();
    committing = true;
    await withinDeadline(() => session.query("COMMIT"));
    return { applied: pending.map((migration) => migration.tag) };
  } catch (error) {
    const why = redact(errorMessage(error));
    // A file can roll back our transaction and commit another. Recover from
    // a failed statement without SET LOCAL, then verify the original ID.
    let stillOriginal = false;
    if (!committing && xid !== undefined) {
      try {
        await withinDeadline(() => session.query(`ROLLBACK TO SAVEPOINT ${savepoint}`));
        const { rows } = await withinDeadline(() => session.query("SELECT txid_current()::text AS xid"));
        stillOriginal = rows[0]?.["xid"] === xid;
      } catch {
        // Without the savepoint and matching ID, an aborted status isn't enough.
      }
    }
    await withinDeadline(() => session.query("ROLLBACK")).catch(() => undefined);
    const status = xid === undefined ? undefined : await withinDeadline(() => session.query(statusSql, [xid]))
      .then(({ rows }) => rows[0]?.["status"])
      .catch(() => undefined);
    if (committing) {
      const tags = (pending ?? []).map((migration) => migration.tag);
      const commit = `the commit${tags.length > 0 ? ` of ${tags.join(", ")}` : ""}`;
      if (status === "aborted" && sentByPostgres(error)
        && error.severity !== "FATAL" && error.severity !== "PANIC" && !/^(08|57)/.test(error.code)) {
        throw failed([`Postgres rejected ${commit}: ${why}`]);
      }
      throw failed([
        `Postgres didn't confirm ${commit}: ${why}`,
        `Run the install again: it applies only what ${tableName} doesn't have.`,
      ], { outcome: "unknown" }, "run the install again");
    }
    if (current && (status === "committed" || (status === "aborted" && !stillOriginal))) {
      throw failed([
        `Migration ${current.tag} ended its own transaction. The database may be partly changed.`,
      ], { outcome: "unknown", failed: current.tag }, "check the database and contact the app maintainer before retrying");
    }
    if (xid !== undefined && (!stillOriginal || status !== "aborted")) {
      throw failed([
        current ? `Couldn't apply the migration ${current.tag}: ${why}` : why,
        "The transaction outcome is unknown. The database may be partly changed.",
      ], { outcome: "unknown", ...(current ? { failed: current.tag } : {}) },
      "check the database and contact the app maintainer before retrying");
    }
    if (error instanceof EveryAppError) throw error;
    if (!current || !pending) throw failed([`Couldn't lock or read ${tableName}: ${why}`]);
    const ranBefore = pending.slice(0, pending.indexOf(current)).map((migration) => migration.tag);
    throw failed(
      [
        `Couldn't apply the migration ${current.tag}: ${why}`,
        `It was rolled back${ranBefore.length > 0 ? ` with ${ranBefore.join(", ")}` : ""}: no migration was applied.`,
      ],
      { failed: current.tag },
    );
  } finally {
    await withinDeadline(() => session.end()).catch(() => undefined);
  }
}
