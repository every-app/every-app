/** In-memory daily budget for provider tests. SQLite concurrency is
 * covered separately in rate-limit-counter.sqlite.test.ts. */
export function mailBudget(
  values: Map<string, number>,
  unreadable = () => false,
) {
  return {
    reserveDaily: async (
      gateway: string,
      keys: string[],
      limits: { perGateway: number; perAddress: number },
    ) => {
      if (unreadable()) throw new Error("D1 unavailable");
      const count = (key: string) => values.get(key) ?? 0;
      if (count(gateway) + keys.length > limits.perGateway) return "gateway";
      if (keys.some((key) => count(key) >= limits.perAddress)) return "address";
      values.set(gateway, count(gateway) + keys.length);
      for (const key of keys) values.set(key, count(key) + 1);
      return null;
    },
  };
}
