import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { rateLimitCounters } from "@/db/schema";

/** The live counts of these keys (a key without a row counts 0). */
async function read(keys: string[], now = new Date()) {
  const rows = await db
    .select({ key: rateLimitCounters.key, count: rateLimitCounters.count })
    .from(rateLimitCounters)
    .where(
      and(
        inArray(rateLimitCounters.key, keys),
        gt(rateLimitCounters.expiresAt, now),
      ),
    );
  return new Map(rows.map((row) => [row.key, row.count]));
}

/** Reserve one unit per distinct address, and the same total for the
 * gateway, in a single SQLite statement. Keys include their UTC day.
 * The read after a refusal only chooses the message, never admission. */
async function reserveDaily(
  gatewayKey: string,
  addressKeys: readonly string[],
  limits: { perGateway: number; perAddress: number },
  dayEnds: Date,
): Promise<"address" | "gateway" | null> {
  const addresses = [...new Set(addressKeys)];
  if (!addresses.length) return null;
  const requested = [
    [gatewayKey, addresses.length, limits.perGateway],
    ...addresses.map((key) => [key, 1, limits.perAddress]),
  ];
  const rows = await db.all<{ key: string }>(sql`
    WITH requested(key, units, ceiling) AS (
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]')
      FROM json_each(${JSON.stringify(requested)})
    )
    INSERT INTO rate_limit_counters (key, count, expires_at)
    SELECT key, units, ${dayEnds.getTime()} FROM requested
    WHERE NOT EXISTS (
      SELECT 1 FROM requested AS r
      LEFT JOIN rate_limit_counters AS c ON c.key = r.key
      WHERE coalesce(c.count, 0) + r.units > r.ceiling
    )
    ON CONFLICT(key) DO UPDATE SET count = count + excluded.count
    RETURNING key
  `);
  if (rows.length === requested.length) return null;
  const counts = await read([gatewayKey], new Date(dayEnds.getTime() - 1));
  return (counts.get(gatewayKey) ?? 0) + addresses.length > limits.perGateway
    ? "gateway"
    : "address";
}

/** Undo one pending registration for each of its date-specific counters. */
async function release(keys: string[]): Promise<void> {
  await db
    .update(rateLimitCounters)
    .set({ count: sql`max(0, ${rateLimitCounters.count} - 1)` })
    .where(inArray(rateLimitCounters.key, keys));
}

/** Count one more against each key, in windows ending at `expiresAt`. */
async function increment(keys: string[], expiresAt: Date): Promise<void> {
  const [first, ...rest] = keys.map((key) =>
    db
      .insert(rateLimitCounters)
      .values({ key, count: 1, expiresAt })
      .onConflictDoUpdate({
        target: rateLimitCounters.key,
        set: { count: sql`${rateLimitCounters.count} + 1` },
      }),
  );
  if (first) await db.batch([first, ...rest]);
}

/**
 * Count one more against a key and return the new count, in one statement,
 * so concurrent callers at a limit see distinct counts (the decision rides
 * the write; a read-then-increment would let them all through).
 */
async function incrementReturning(
  key: string,
  expiresAt: Date,
): Promise<number> {
  const [row] = await db
    .insert(rateLimitCounters)
    .values({ key, count: 1, expiresAt })
    .onConflictDoUpdate({
      target: rateLimitCounters.key,
      set: { count: sql`${rateLimitCounters.count} + 1` },
    })
    .returning({ count: rateLimitCounters.count });
  return row?.count ?? 1;
}

/**
 * Claim a key once: true for the one request that writes its row, false
 * for every other, whichever isolate or location it runs in (a budget of
 * one, e.g. a single-use handoff code). The row lives until `expiresAt`,
 * which must outlast whatever the key stands for.
 */
async function claimOnce(key: string, expiresAt: Date): Promise<boolean> {
  const claimed = await db
    .insert(rateLimitCounters)
    .values({ key, count: 1, expiresAt })
    .onConflictDoNothing()
    .returning({ key: rateLimitCounters.key });
  return claimed.length === 1;
}

/** Unique holds expire even when a Worker disappears without cleanup.
 * The range on the primary key is restricted to one fixed-length digest. */
async function reserveListen(holder: string, limit: number, until: number) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(holder),
  );
  const prefix =
    "listen:" +
    Array.from(new Uint8Array(hash), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
  const key = prefix + ":" + crypto.randomUUID();
  const rows = await db.all(sql`
    INSERT INTO rate_limit_counters (key, count, expires_at)
    SELECT ${key}, 1, ${until}
    WHERE (SELECT count(*) FROM rate_limit_counters
           WHERE key >= ${prefix + ":"} AND key < ${prefix + ";"} AND expires_at > ${Date.now()}) < ${limit}
    RETURNING key
  `);
  if (!rows.length) return null;
  return async () => {
    await db.delete(rateLimitCounters).where(eq(rateLimitCounters.key, key));
  };
}

/** Delete counters whose window ended; returns how many. */
async function deleteExpired(now = new Date()): Promise<number> {
  const deleted = await db
    .delete(rateLimitCounters)
    .where(lte(rateLimitCounters.expiresAt, now))
    .returning({ key: rateLimitCounters.key });
  return deleted.length;
}

export const RateLimitCounterRepository = {
  read,
  reserveDaily,
  release,
  increment,
  incrementReturning,
  claimOnce,
  reserveListen,
  deleteExpired,
} as const;
