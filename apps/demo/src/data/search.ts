import type { Keyword } from "./model";

export const sitePages = [
  "/",
  "/backlink-checker",
  "/keyword-generator",
  "/pricing",
  "/seo-report",
  "/open-source-seo",
  "/tools",
  "/website-traffic-checker",
  "/ahrefs-alternative",
  "/competitor-analysis",
  "/library/link-building",
  "/google-search-console-mcp",
];
export const initialQuery = "backlink checker";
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
  ["backlink checker", 8100, 49, 3.2, 12, 16, 1, "Commercial"],
  ["free backlink checker", 6600, 43, 2.7, 9, 12, 1, "Transactional"],
  ["check backlinks", 3600, 38, 3.3, 5, 7, 1, "Commercial"],
  ["website backlink checker", 2900, 42, 4.5, 14, 12, 1, "Commercial"],
  ["backlink checker tool", 1300, 23, 2.4, 18, 25, 1, "Commercial"],
  ["link building guide", 880, 14, 1.8, 4, 8, 10, "Transactional"],
  ["find backlinks to my site", 720, 19, 3.7, 8, 10, 1, "Commercial"],
  ["backlink analysis", 590, 11, 2.9, 2, 3, 1, "Commercial"],
  ["how to check backlinks", 390, 18, 1.4, 21, 24, 1, "Informational"],
  ["openseo pricing", 260, 12, 1.7, 13, 19, 3, "Commercial"],
  ["best backlink checker", 210, 16, 2.4, 23, 21, 1, "Commercial"],
  ["seo backlink checker", 1900, 26, 1.1, 31, 39, 1, "Informational"],
  ["open source seo tools", 12100, 47, 1.6, 3, 5, 0, "Commercial"],
  ["keyword generator", 1900, 24, 1.4, 6, 5, 2, "Commercial"],
  ["seo software pricing", 40500, 68, 4.9, 19, 27, 3, "Commercial"],
  ["free seo report", 5400, 31, 1.5, 11, 15, 4, "Transactional"],
  ["competitor analysis", 1600, 15, 0.9, 1, 2, 9, "Commercial"],
  ["self hosted seo", 33100, 61, 0.5, 7, 6, 5, "Informational"],
  ["google search console mcp", 14800, 54, 0.7, 16, 18, 11, "Informational"],
  ["openseo", 1300, 4, 0.3, 1, 1, 0, "Navigational"],
  ["website traffic checker", 2400, 26, 1.1, 12, 17, 8, "Commercial"],
  ["ahrefs alternative", 4400, 38, 0.8, 9, 13, 8, "Informational"],
  ["free seo tools", 201000, 87, 2.4, 32, 35, 6, "Commercial"],
  ["free keyword generator", 22200, 53, 1.6, 22, 22, 2, "Commercial"],
  ["how to check website traffic", 3200, 39, 2.1, 17, 24, 7, "Transactional"],
  ["seo audit report", 1000, 22, 3.4, 10, 14, 4, "Commercial"],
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
    q + " software",
    q + " online",
    q + " prices",
    "how to use " + q,
    q + " open source",
    q + " reviews",
    "how to choose " + q,
    q + " for agencies",
    q + " alternatives",
    q + " tutorial",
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
        i === 5 || i === 8 || i === 11
          ? "Informational"
          : i === 3 || i === 4
            ? "Transactional"
            : "Commercial",
    };
  });
}
