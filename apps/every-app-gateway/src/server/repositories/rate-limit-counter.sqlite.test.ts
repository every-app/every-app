import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestDb } from "@/test/sqlite-db";

const testDb = vi.hoisted(() => ({ current: null as TestDb | null }));

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("@/db", async () => {
  const { testDbProxy } = await import("@/test/sqlite-db");
  const schema = await import("@/db/schema");
  return { db: testDbProxy(testDb), schema };
});

import { createTestDb } from "@/test/sqlite-db";
import { RateLimitCounterRepository as counters } from "./RateLimitCounterRepository";

beforeEach(async () => {
  testDb.current = await createTestDb();
});
afterEach(() => {
  testDb.current = null;
});

describe("daily reservations", () => {
  it("spends both budgets together and rejects a whole group if one address is full", async () => {
    const end = new Date(Date.now() + 60_000);
    const take = (keys: string[]) =>
      counters.reserveDaily(
        "gateway",
        keys,
        { perGateway: 3, perAddress: 1 },
        end,
      );
    expect(await take(["a"])).toBeNull();
    expect(await take(["a", "b"])).toBe("address");
    expect(await take(["b", "b"])).toBeNull();
    expect(await take(["a"])).toBe("address");
    expect(await take(["c", "d"])).toBe("gateway");
    const results = await Promise.all([take(["c"]), take(["d"])]);
    expect(results.filter((r) => r === null)).toHaveLength(1);
    const counts = await counters.read(["gateway", "a", "b", "c", "d"]);
    expect(counts.get("gateway")).toBe(3);
    expect(counts.get("a")).toBe(1);
    expect(counts.get("b")).toBe(1);
    expect(counts.size).toBe(4);
  });
});
