import { expect, it, vi } from "vitest";
import { statusReads } from "./reads";
import type { D1Database } from "@/lib/cf/d1";

it("groups independent SELECTs and returns each caller's own rows in order", async () => {
  const run = vi.fn<D1Database["run"]>(async (queries) => queries.map(({ sql }) => [{ sql }]));
  const db = statusReads({ run });
  expect(await Promise.all([
    db.run([{ sql: "SELECT 1" }]),
    db.run([{ sql: "SELECT 2" }, { sql: "SELECT 3" }]),
  ])).toEqual([[[{ sql: "SELECT 1" }]], [[{ sql: "SELECT 2" }], [{ sql: "SELECT 3" }]]]);
  expect(run).toHaveBeenCalledTimes(1);
  await Promise.all([
    db.run([{ sql: "UPDATE apps SET secret_names = ?" }]),
    db.run([{ sql: "SELECT 4" }], { timeoutMs: 50 }),
    db.run([{ sql: "SELECT 5" }]),
  ]);
  expect(run).toHaveBeenCalledTimes(4);
});

it("isolates missing tables but never fans a service failure out into more requests", async () => {
  const run = vi.fn<D1Database["run"]>(async (queries) => {
    if (queries.some(({ sql }) => sql.includes("legacy"))) throw new Error("no such table: legacy");
    return [[{ value: 1 }]];
  });
  const db = statusReads({ run });
  const [first, second] = await Promise.allSettled([
    db.run([{ sql: "SELECT 1" }]), db.run([{ sql: "SELECT * FROM legacy" }]),
  ]);
  expect(first).toMatchObject({ status: "fulfilled", value: [[{ value: 1 }]] });
  expect(second.status).toBe("rejected");
  run.mockClear().mockRejectedValue(new Error("Too many requests"));
  await expect(Promise.all([db.run([{ sql: "SELECT 1" }]), db.run([{ sql: "SELECT 2" }])])).rejects.toThrow("Too many");
  expect(run).toHaveBeenCalledTimes(1);
});
