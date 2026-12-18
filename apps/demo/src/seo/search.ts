import { day, type DemoState, type Keyword } from "../data/model";
import { hash, ideas, initialKeywords, uniqueQuery } from "../data/search";
import { visitors } from "../analytics/traffic";

export function research(keywords: Keyword[], term: string) {
  const q = uniqueQuery(term);
  if (!q) return [];
  const related = keywords.filter((k) => k.term.includes(q));
  const options = [...related, ...ideas(q)];
  const records = new Map(keywords.map((k) => [k.term, k]));
  const terms = [...new Set([q, ...options.map((k) => k.term)])];
  return terms
    .slice(0, Math.max(12, related.length))
    .map((t) => records.get(t) ?? options.find((k) => k.term === t)!);
}

export function addKeywords(
  d: DemoState,
  words: Keyword[],
  list: "saved" | "tracked",
) {
  for (const word of words) {
    if (!d.keywords.some((k) => k.term === word.term))
      d.keywords.push({ ...word });
    if (!d[list].includes(word.term)) d[list].unshift(word.term);
  }
}
export function monthly(keyword: Keyword, now: number) {
  const base = new Date(now);
  return Array.from({ length: 12 }, (_, i) => {
    const month = new Date(base.getFullYear(), base.getMonth() + i - 12, 1);
    const n = hash(keyword.term + month.getMonth());
    const percent = 72 + (n % 44) + i * 1.4;
    return {
      month: month.getMonth() + 1,
      year: month.getFullYear(),
      searchVolume: Math.round((keyword.volume * percent) / 1000) * 10,
    };
  });
}
export function positions(keyword: Keyword, now: number) {
  const { position, previous } = keyword;
  if (!position || !previous) return [];
  return Array.from({ length: 30 }, (_, i) => {
    const variation =
      i === 0 || i === 29 ? 0 : (hash(keyword.term + i) % 5) - 2;
    return {
      date: day(i - 30, now),
      position: Math.max(
        1,
        Math.round(previous + ((position - previous) * i) / 29 + variation),
      ),
    };
  });
}
export function rankTerms(s: DemoState) {
  return s.tracked
    .map((term) => s.keywords.find((k) => k.term === term)!)
    .filter(Boolean);
}
export const movement = (k: Keyword) => (k.previous ?? 0) - (k.position ?? 0);
export const opportunity = (k: Keyword) =>
  k.position !== null && k.position > 10 && k.position <= 20;
export function rankingStats(terms: Keyword[]) {
  const summary = (key: "position" | "previous") => {
    const ranked = terms
      .map((t) => t[key])
      .filter((pos): pos is number => pos !== null);
    return {
      top3: ranked.filter((p) => p <= 3).length,
      top10: ranked.filter((p) => p <= 10).length,
      mean: ranked.reduce((a, b) => a + b, 0) / ranked.length || 0,
    };
  };
  return { current: summary("position"), before: summary("previous") };
}

// Attribute each of the Analytics Google visits to a matching search and
// landing page, keeping the same totals on date and page changes.
function searchDay(date: string) {
  const byPage = new Map<string, Keyword[]>();
  const clicks = new Map<Keyword, number>();
  for (const keyword of initialKeywords) {
    const list = byPage.get(keyword.page) ?? [];
    list.push(keyword);
    byPage.set(keyword.page, list);
  }
  const weight = (k: Keyword) => Math.sqrt(k.volume) / (k.position ?? 1);
  visitors(date).forEach((row, i) => {
    if (row.source !== "Google") return;
    const pool = byPage.get(row.page);
    if (!pool) return;
    const total = pool.reduce((sum, k) => sum + weight(k), 0);
    let pick = ((hash(date + "-" + i) % 10000) / 10000) * total;
    const selected = pool.find((k) => (pick -= weight(k)) < 0) ?? pool[0];
    clicks.set(selected, (clicks.get(selected) ?? 0) + 1);
  });
  return initialKeywords.map((k) => {
    const total = clicks.get(k) ?? 0;
    const factor = 5 + (k.position ?? 10) * 2.5;
    const impressions = Math.round(
      (total + 0.5) * factor * (0.8 + (hash(date + k.term) % 42) / 100),
    );
    return { word: k, clicks: total, impressions };
  });
}
export function insights(now: number, days: number, page = "") {
  const grouped = new Map<
    Keyword,
    { word: Keyword; impressions: number; clicks: number }
  >();
  let clicks = 0,
    impressions = 0,
    ranks = 0;
  const points = Array.from({ length: days }, (_, index) => {
    const date = day(index - days, now);
    const matches = searchDay(date).filter(
      (t) => !page || t.word.page === page,
    );
    const totals = { date, clicks: 0, impressions: 0 };
    for (const match of matches) {
      const { word } = match;
      const group = grouped.get(word) ?? { word, clicks: 0, impressions: 0 };
      group.clicks += match.clicks;
      group.impressions += match.impressions;
      totals.clicks += match.clicks;
      totals.impressions += match.impressions;
      ranks += (word.position ?? 0) * match.impressions;
      grouped.set(word, group);
    }
    clicks += totals.clicks;
    impressions += totals.impressions;
    return totals;
  });
  return {
    points,
    clicks,
    impressions,
    ctr: ((100 * clicks) / (impressions || 1)).toFixed(1) + "%",
    position: (ranks / (impressions || 1)).toFixed(1),
    keywords: [...grouped.values()].sort((a, b) => b.clicks - a.clicks),
  };
}
export const siteIssues = [
  {
    title: "Broken link to backlink checker",
    page: "/tools",
    severity: "Error",
    text: "Update the legacy checker link to /backlink-checker.",
  },
  {
    title: "Missing meta description",
    page: "/seo-report",
    severity: "Warning",
    text: "Explain which audit results are included in a report.",
  },
  {
    title: "Two pages use the same title",
    page: "/pricing",
    severity: "Warning",
    text: "Give the pricing page its own title.",
  },
  {
    title: "Missing image description",
    page: "/open-source-seo",
    severity: "Notice",
    text: "Describe the self-hosting diagram.",
  },
  {
    title: "Link to the keyword generator",
    page: "/library/link-building",
    severity: "Notice",
    text: "Add a link to /keyword-generator in the research section.",
  },
];
export function plan(term: string, page?: string) {
  return [
    "Who it’s for",
    "Site owners researching “" + term + "”.",
    "",
    "What to cover",
    "• Answer the search question in the opening paragraph.",
    "• Walk through one domain using an example report.",
    "• Show what to do with the results.",
    "",
    "Next step",
    term.includes("backlink")
      ? "Let readers try /backlink-checker."
      : "Link to the relevant tool on /tools.",
    ...(page ? ["", "Page to update", page] : []),
  ].join("\n");
}
