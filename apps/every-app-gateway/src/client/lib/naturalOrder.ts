/**
 * Names in the order a person expects: numbers by their value ("Tool 2"
 * before "Tool 10"), and case and accents ignored. The server's lists come
 * sorted by byte, which puts "Tool 10" before "Tool 2".
 */
const collator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function compareNames(a: string, b: string): number {
  return collator.compare(a, b);
}

/** A copy of `items` in name order. */
export function byName<T extends { name: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => compareNames(a.name, b.name));
}
