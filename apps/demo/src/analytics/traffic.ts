import { count, day, type Report, type TrafficDimension } from "../data/model";
import { sitePages } from "../data/search";

export const dimensions: Record<TrafficDimension, string> = {
  source: "Source",
  channel: "Channel",
  page: "Page",
  country: "Country",
  device: "Device",
  campaign: "Campaign",
};
export const facets = Object.keys(dimensions) as TrafficDimension[];
export const referrers = [
  ["Google", "Organic search", "None"],
  ["Direct", "Direct", "None"],
  ["Search Notes", "Email", "Friday newsletter"],
  ["LinkedIn", "Social", "Free tools"],
  ["Bing", "Organic search", "None"],
  ["bluehour.example", "Referral", "Link building handbook"],
  ["Google Ads", "Paid search", "Backlink checker"],
  ["DuckDuckGo", "Organic search", "None"],
  ["OpenSEO", "Email", "Product updates"],
  ["Reddit", "Social", "SEO guides"],
] as const;
const countries = [
  "United States",
  "Canada",
  "United Kingdom",
  "Australia",
  "Germany",
  "Japan",
  "Netherlands",
  "France",
];
const devices = ["Mobile", "Desktop", "Tablet"];
export function choices(key: TrafficDimension) {
  switch (key) {
    case "page":
      return sitePages;
    case "country":
      return countries;
    case "device":
      return devices;
    default:
      return [
        ...new Set(
          referrers.map(
            (r) => r[key === "source" ? 0 : key === "channel" ? 1 : 2],
          ),
        ),
      ];
  }
}

// Each synthetic visitor has one acquisition source, a landing page and
// one or more visits that day. This keeps all breakdowns additive.
export type Visitor = Record<TrafficDimension, string> & {
  visits: number;
  views: number;
  bounces: number;
  seconds: number;
  scroll: number;
  step: number;
};
const cache = new Map<string, Visitor[]>();
export function visitors(date: string) {
  const cached = cache.get(date);
  if (cached) return cached;
  const index = Math.round(Date.parse(date) / 86400000);
  let seed = (index * 8191) >>> 0;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pick = <T>(items: readonly T[], weights: number[]): T => {
    let cursor = random() * weights.reduce((a, b) => a + b, 0);
    return items[weights.findIndex((w) => (cursor -= w) < 0)];
  };
  const friday = index % 7 === 1;
  const weekend = index % 7 === 2 || index % 7 === 3;
  const volume = Math.round(
    (220 + (index % 365) * 0.34 + random() * 90) *
      (friday ? 1.46 : weekend ? 0.78 : 1),
  );
  const rows = Array.from({ length: volume }, (): Visitor => {
    const [source, channel, campaign] = pick(referrers, [
      39,
      19,
      friday ? 40 : 6,
      8,
      6,
      5,
      7,
      3,
      4,
      3,
    ]);
    const page =
      source === "bluehour.example"
        ? "/backlink-checker"
        : pick(
            sitePages,
            channel === "Email"
              ? [5, 8, 20, 24, 11, 8, 2, 9, 5, 5, 2, 1]
              : channel === "Paid search"
                ? [4, 55, 2, 3, 2, 1, 1, 1, 1, 1, 28, 1]
                : [22, 17, 11, 9, 7, 9, 6, 5, 4, 4, 3, 3],
          );
    const country = pick(countries, [73, 9, 5, 4, 3, 3, 2, 1]);
    const device = pick(devices, [55, 41, 4]);
    const visits = random() > 0.88 ? 2 : 1;
    const bounces = random() < (device === "Mobile" ? 0.49 : 0.35) ? 1 : 0;
    const views = visits + (visits - bounces) * Math.ceil(4 * random());
    const step = views === 1 ? 1 : random() < 0.73 ? 2 : random() < 0.9 ? 3 : 4;
    return {
      source,
      channel,
      campaign,
      page,
      country,
      device,
      visits,
      bounces,
      views,
      scroll: Math.round(25 + random() * 75),
      seconds: Math.round(views * (11 + random() * 79)),
      step,
    };
  });
  cache.set(date, rows);
  return rows;
}
export type Filters = Report["filters"];
export function metricNames(page?: string) {
  return page
    ? [
        "Visitors",
        "Visits",
        "Pageviews",
        "Bounce rate",
        "Scroll depth",
        "Visit duration",
      ]
    : [
        "Visitors",
        "Visits",
        "Pageviews",
        "Views per visit",
        "Bounce rate",
        "Visit duration",
      ];
}
export const periods = [7, 30, 90];
export function readReport(
  query: URLSearchParams,
): Omit<Report, "id" | "name"> {
  const days = Number(query.get("days"));
  const filters: Filters = {};
  for (const facet of facets) {
    const v = query.get(facet);
    if (v) filters[facet] = v;
  }
  const metric = query.get("metric") || "";
  return {
    days: periods.includes(days) ? days : 30,
    metric: metricNames(filters.page).includes(metric) ? metric : "Visitors",
    compare: query.get("compare") !== "off",
    filters,
  };
}
export function address(report: Partial<Report>) {
  const query = new URLSearchParams(report.filters);
  if (report.days) query.set("days", String(report.days));
  if (report.metric) query.set("metric", report.metric);
  if (report.compare === false) query.set("compare", "off");
  return "analytics/overview?" + query;
}

// Adapted from OpenAnalytics overview/top-stats.ts. See licenses/OpenAnalytics.txt.
// Store ratios as fractions so every place formats the same aggregate.
export function metrics(rows: Visitor[]): Record<string, number> {
  let visits = 0,
    views = 0,
    bounces = 0,
    duration = 0,
    scroll = 0;
  for (const v of rows) {
    visits += v.visits;
    views += v.views;
    bounces += v.bounces;
    duration += v.seconds;
    scroll += v.scroll;
  }
  return {
    Visitors: rows.length,
    Visits: visits,
    Pageviews: views,
    "Views per visit": views / (visits || 1),
    "Bounce rate": bounces / (visits || 1),
    "Visit duration": duration / (visits || 1),
    "Scroll depth": scroll / (rows.length * 100 || 1),
  };
}
export function display(metric: string, value: number) {
  if (metric === "Views per visit") return value.toFixed(2);
  if (metric === "Bounce rate" || metric === "Scroll depth")
    return Math.round(value * 1000) / 10 + "%";
  if (metric === "Visit duration")
    return (
      Math.floor(value / 60) +
      ":" +
      String(Math.floor(value % 60)).padStart(2, "0")
    );
  return count(Math.round(value));
}

export function reportData(now: number, days: number, filters: Filters) {
  const keys = Object.keys(filters) as TrafficDimension[];
  const buckets = Array.from({ length: days * 2 }, (_, i) => {
    const date = day(i - days * 2, now);
    const rows = visitors(date).filter((v) =>
      keys.every((key) => v[key] === filters[key]),
    );
    return { date, rows, totals: metrics(rows) };
  });
  const current = buckets.slice(days),
    previous = buckets.slice(0, days);
  const rows = current.flatMap((b) => b.rows);
  return {
    current,
    previous,
    rows,
    totals: metrics(rows),
    reference: metrics(previous.flatMap((b) => b.rows)),
  };
}
export type Results = ReturnType<typeof reportData>;
export function breakdown(rows: Visitor[], by: TrafficDimension) {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row[by], (totals.get(row[by]) ?? 0) + 1);
  return [...totals.entries()].sort((a, b) => b[1] - a[1]);
}
