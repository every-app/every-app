import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { InstallationDatabase } from "./error";
import {
  moveSinkToken,
  readOwnedResources,
  SINK_TOKEN_REVOKED,
  SinkTokenState,
} from "./ownership";

const WORKER = "every-acme-events";
const TOKEN = {
  binding: "EVENTS",
  name: "every_acme_events__events__sink",
  resourceId: "token-1",
};

function ledger(): { db: InstallationDatabase; sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(":memory:");
  return {
    sqlite,
    db: {
      run: async (statements) =>
        statements.map(({ sql, params = [] }) =>
          (
            sqlite.prepare(sql).all(...(params as SQLInputValue[])) as Record<
              string,
              unknown
            >[]
          ).map((row) => ({
            ...row,
          })),
        ),
    },
  };
}

const states = async (db: InstallationDatabase) =>
  (await readOwnedResources(db, WORKER)).map(
    ({ kind, binding, name, resourceId, state }) => ({
      kind,
      binding,
      name,
      resourceId,
      state,
    }),
  );

describe("a Pipelines sink token's lifecycle", () => {
  it("refuses every move the lifecycle doesn't state, and leaves the row as it was", async () => {
    const { db } = ledger();
    await expect(
      moveSinkToken(db, WORKER, TOKEN, SinkTokenState.Active),
    ).rejects.toThrow("only reached from pending");
    await expect(
      moveSinkToken(db, WORKER, TOKEN, SINK_TOKEN_REVOKED),
    ).rejects.toThrow("only reached from revoking");
    expect(await states(db)).toEqual([]);

    await moveSinkToken(db, WORKER, TOKEN, SinkTokenState.Pending);
    await moveSinkToken(db, WORKER, TOKEN, SinkTokenState.Active);
    await expect(
      moveSinkToken(db, WORKER, TOKEN, SINK_TOKEN_REVOKED),
    ).rejects.toThrow("only reached from revoking");
    await expect(
      moveSinkToken(db, WORKER, TOKEN, SinkTokenState.Pending),
    ).rejects.toThrow("no recorded token");
    await expect(
      moveSinkToken(
        db,
        WORKER,
        { ...TOKEN, resourceId: "token-2" },
        SinkTokenState.Revoking,
      ),
    ).rejects.toThrow("only reached from pending or active");
    expect(
      (await states(db)).map((row) => [row.resourceId, row.state]),
    ).toEqual([["token-1", "active"]]);
  });

  it("allows exactly the stated moves between every pair of states", async () => {
    const TARGETS: Parameters<typeof moveSinkToken>[3][] = [
      SinkTokenState.Pending,
      SinkTokenState.Active,
      SinkTokenState.Revoking,
      SINK_TOKEN_REVOKED,
    ];
    const allowed = new Set([
      "none>pending",
      "pending>active",
      "pending>revoking",
      "active>revoking",
      "revoking>revoked",
    ]);
    const paths: Record<string, SinkTokenState[]> = {
      none: [],
      pending: [SinkTokenState.Pending],
      active: [SinkTokenState.Pending, SinkTokenState.Active],
      revoking: [SinkTokenState.Pending, SinkTokenState.Revoking],
    };
    const seen: string[] = [];
    for (const [from, path] of Object.entries(paths)) {
      for (const to of TARGETS) {
        const { db } = ledger();
        for (const step of path) await moveSinkToken(db, WORKER, TOKEN, step);
        const before = await states(db);
        const moved = await moveSinkToken(db, WORKER, TOKEN, to).then(
          () => true,
          () => false,
        );
        if (moved) seen.push(`${from}>${to}`);
        else expect(await states(db)).toEqual(before);
      }
    }
    expect(new Set(seen)).toEqual(allowed);
  });

  it("goes on when another run added the state column first", async () => {
    const { db } = ledger();
    await readOwnedResources(db, WORKER);
    let hidden = true;
    const racing: InstallationDatabase = {
      run: async (statements) => {
        const results = await db.run(statements);
        if (hidden && statements.some(({ sql }) => sql.startsWith("PRAGMA"))) {
          hidden = false;
          return results.map((rows) =>
            rows.filter((column) => column["name"] !== "state"),
          );
        }
        return results;
      },
    };
    await moveSinkToken(racing, WORKER, TOKEN, SinkTokenState.Pending);
    expect(await states(db)).toEqual([
      { kind: "pipeline-token", ...TOKEN, state: "pending" },
    ]);
  });

  it("adds the state column to a ledger made before sink tokens", async () => {
    const { db, sqlite } = ledger();
    sqlite.exec(`CREATE TABLE _everyapp_app_resources (
  worker_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  binding TEXT NOT NULL,
  name TEXT NOT NULL,
  resource_id TEXT,
  created_at INTEGER NOT NULL,
  version_id TEXT,
  PRIMARY KEY (worker_name, kind, binding)
)`);
    sqlite.exec(
      `INSERT INTO _everyapp_app_resources (worker_name, kind, binding, name, resource_id, created_at) VALUES ('${WORKER}', 'd1', 'DB', 'every-acme-events', 'db-1', 0)`,
    );
    expect(await states(db)).toEqual([
      {
        kind: "d1",
        binding: "DB",
        name: "every-acme-events",
        resourceId: "db-1",
        state: null,
      },
    ]);

    await moveSinkToken(db, WORKER, TOKEN, SinkTokenState.Pending);
    expect((await states(db)).map((row) => [row.kind, row.state])).toEqual([
      ["d1", null],
      ["pipeline-token", "pending"],
    ]);
  });
});
