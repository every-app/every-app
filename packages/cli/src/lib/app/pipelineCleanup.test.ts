import { moveSinkToken, SinkTokenState } from "@every-app/perimeter/install";
import { describe, expect, it } from "vitest";
import { FakeCloudflare } from "@/test/fakeCloudflare";
import { createSqliteD1 } from "@/test/sqliteD1";
import { readOwnedResources } from "./ownership";
import { revokeSinkTokens } from "./pipelineCleanup";

const WORKER = "every-acme-events";

describe("revokeSinkTokens", () => {
  it("revokes a pending token the Gateway's database failed to mark for revoking, and reports the failure without calling the token live", async () => {
    const account = new FakeCloudflare();
    const db = createSqliteD1();
    const id = "c".repeat(32);
    await moveSinkToken(db, WORKER, { binding: "EVENTS", name: "every_acme_events__events__sink", resourceId: id }, SinkTokenState.Pending);
    account.accountTokens.set(id, { name: "EveryApp Pipelines every-acme-events--lake", value: "sink-token", policies: [] });
    let failNext = true;
    const flaky = {
      run: async (statements: Parameters<typeof db.run>[0]) => {
        if (failNext) {
          failNext = false;
          throw new Error("fetch failed");
        }
        return db.run(statements);
      },
    };
    const rows = (await readOwnedResources(db, WORKER)).filter((row) => row.kind === "pipeline-token");

    const { failed, stopped } = await revokeSinkTokens(account.cf, flaky, WORKER, rows, async () => {});

    expect(stopped).toBeNull();
    expect(account.accountTokens.has(id)).toBe(false);
    expect(failed).toEqual([{ id, live: false, error: expect.objectContaining({ message: "fetch failed" }) }]);
  });
});
