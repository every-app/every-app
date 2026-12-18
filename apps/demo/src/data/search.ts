import type { Keyword } from "./model";

export const sitePages = [
  "/",
  "/wholesale",
  "/coffee/riverbend",
  "/subscriptions",
  "/coffee/decaf",
  "/brew-guides/cold-brew",
  "/visit",
  "/coffee/meadow",
  "/journal/espresso",
  "/tastings",
  "/wholesale/samples",
  "/brew-guides/pour-over",
];
export const initialQuery = "wholesale coffee";
const terms: [
  string,
  number,
  number,
  number,
  number,
  number,
  number,
  string,
][] = [
  ["wholesale coffee", 8100, 49, 3.2, 12, 16, 1, "Commercial"],
  ["wholesale coffee beans", 6600, 43, 2.7, 9, 12, 1, "Transactional"],
  ["wholesale coffee roasters", 3600, 38, 3.3, 5, 7, 1, "Commercial"],
  ["wholesale coffee suppliers", 2900, 42, 4.5, 14, 12, 1, "Commercial"],
  ["organic wholesale coffee", 1300, 23, 2.4, 18, 25, 1, "Commercial"],
  ["wholesale coffee samples", 880, 14, 1.8, 4, 8, 10, "Transactional"],
  ["wholesale coffee for cafés", 720, 19, 3.7, 8, 10, 1, "Commercial"],
  ["wholesale coffee portland", 590, 11, 2.9, 2, 3, 1, "Local"],
  ["how to buy wholesale coffee", 390, 18, 1.4, 21, 24, 1, "Informational"],
  ["wholesale coffee subscriptions", 260, 12, 1.7, 13, 19, 3, "Commercial"],
  [
    "best wholesale coffee for restaurants",
    210,
    16,
    2.4,
    23,
    21,
    1,
    "Commercial",
  ],
  [
    "wholesale coffee price per pound",
    1900,
    26,
    1.1,
    31,
    39,
    1,
    "Informational",
  ],
  ["coffee roasters portland", 12100, 47, 1.6, 3, 5, 0, "Local"],
  ["portland espresso beans", 1900, 24, 1.4, 6, 5, 2, "Local"],
  ["coffee subscription", 40500, 68, 4.9, 19, 27, 3, "Commercial"],
  ["decaf espresso beans", 5400, 31, 1.5, 11, 15, 4, "Transactional"],
  ["coffee tasting portland", 1600, 15, 0.9, 1, 2, 9, "Local"],
  ["cold brew ratio", 33100, 61, 0.5, 7, 6, 5, "Informational"],
  ["pour over coffee ratio", 14800, 54, 0.7, 16, 18, 11, "Informational"],
  ["finch and fern coffee", 1300, 4, 0.3, 1, 1, 0, "Navigational"],
  ["espresso for oat milk", 2400, 26, 1.1, 12, 17, 8, "Commercial"],
  ["how to dial in espresso", 4400, 38, 0.8, 9, 13, 8, "Informational"],
  ["coffee shop near me", 201000, 87, 2.4, 32, 35, 6, "Local"],
  ["light roast coffee", 22200, 53, 1.6, 22, 22, 7, "Commercial"],
  ["single origin coffee delivery", 3200, 39, 2.1, 17, 24, 7, "Transactional"],
  ["coffee beans for hotels", 1000, 22, 3.4, 10, 14, 1, "Commercial"],
];
export const initialKeywords: Keyword[] = terms.map(
  ([term, volume, difficulty, cpc, position, previous, page, intent]) => ({
    term,
    volume,
    difficulty,
    cpc,
    position,
    previous,
    page: sitePages[page],
    intent,
  }),
);
export function hash(str: string) {
  let n = 2166136261;
  for (const char of str) n = Math.imul(n ^ char.charCodeAt(0), 16777619);
  return n >>> 0;
}
export function uniqueQuery(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 100);
}
export function ideas(raw: string) {
  const q = uniqueQuery(raw);
  if (!q) return [];
  return [
    q,
    "best " + q,
    q + " near me",
    q + " online",
    q + " prices",
    "where to buy " + q,
    q + " portland",
    q + " reviews",
    "how to choose " + q,
    q + " for cafés",
    q + " suppliers",
    q + " delivery",
  ].map((term, i): Keyword => {
    const n = hash(term);
    return {
      term,
      volume: Math.round(((n % 900) + 50) / (i + 1)) * 10,
      difficulty: 8 + (n % 56),
      cpc: ((n % 420) + 35) / 100,
      position: null,
      previous: null,
      page: "",
      intent:
        i === 2 || i === 6
          ? "Local"
          : i === 8
            ? "Informational"
            : i === 3 || i === 5
              ? "Transactional"
              : "Commercial",
    };
  });
}
