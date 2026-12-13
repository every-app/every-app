import type { D1Database, D1Statement } from "@/lib/cf/d1";
import { errorMessage } from "@/lib/errors";

/**
 * Status asks several independent questions at once. Send SELECTs queued
 * together in one D1 request, preserving the row sets each reader expects.
 * Never group writes (including lazy table creation) or timed requests.
 */
export function statusReads(db: D1Database): D1Database {
  type Rows = Awaited<ReturnType<D1Database["run"]>>;
  let pending: D1Statement[] = [];
  let batch: Promise<Rows> | undefined;
  async function flush() {
    const statements = pending;
    pending = [];
    batch = undefined;
    const results = await db.run(statements);
    if (results.length !== statements.length) throw new Error("Incomplete Gateway query results");
    return results;
  }
  return {
    async run(statements, options) {
      if (options || !statements.length || statements.some(({ sql }) => !/^\s*SELECT\b/i.test(sql))) {
        return db.run(statements, options);
      }
      const group = pending;
      const start = group.length;
      pending.push(...statements);
      batch ??= Promise.resolve().then(flush);
      try {
        return (await batch).slice(start, start + statements.length);
      } catch (error) {
        // An older Gateway can lack an optional table. Let each reader
        // apply its own compatibility handling without losing the others.
        if (group.length === statements.length || !/no such (table|column)/i.test(errorMessage(error))) throw error;
        return db.run(statements);
      }
    },
  };
}
