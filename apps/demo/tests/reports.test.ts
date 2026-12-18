import { describe, expect, it } from "vitest";
import { seed } from "../src/data/seed";
import {
  address,
  breakdown,
  facets,
  metricNames,
  periods,
  readReport,
  reportData,
} from "../src/analytics/traffic";
import { initialKeywords, sitePages } from "../src/data/search";
import {
  addKeywords,
  insights,
  monthly,
  positions,
  rankingStats,
  rankTerms,
  research,
} from "../src/seo/search";
const now = new Date(2026, 2, 15, 14, 0).getTime();
describe("OpenAnalytics", () => {
  it("round-trips a saved report including its comparison, filters and selected metric", () => {
    const report = {
      days: 90,
      compare: false,
      filters: { channel: "Organic search", page: "/backlink-checker" },
      metric: "Scroll depth",
    };
    const url = address(report);
    expect(readReport(new URLSearchParams(url.split("?")[1]))).toEqual(report);
    expect(metricNames()).not.toContain(report.metric);
    expect(
      readReport(new URLSearchParams("days=365&metric=invalid")).days,
    ).toBe(30);
  });
  it.each(periods)(
    "keeps all %i days, breakdowns and comparisons consistent",
    (days) => {
      const data = reportData(now, days, {});
      expect(data.current).toHaveLength(days);
      expect(data.previous).toHaveLength(days);
      expect(
        new Set([...data.previous, ...data.current].map((b) => b.date)).size,
      ).toBe(days * 2);
      for (const key of facets) {
        const sum = breakdown(data.rows, key).reduce((n, [, v]) => n + v, 0);
        expect(sum).toBe(data.totals.Visitors);
      }
      expect(data.totals.Pageviews).toBeGreaterThan(data.totals.Visits);
      expect(data.totals.Visits).toBeGreaterThan(data.totals.Visitors);
      expect(data.totals.Pageviews).toBe(
        data.current.reduce((v, d) => v + d.totals.Pageviews, 0),
      );
    },
  );
  it("returns empty results on conflicting filters", () => {
    const data = reportData(now, 30, { channel: "Email", source: "Direct" });
    expect(data.rows).toEqual([]);
    expect(
      Object.values(data.totals).every((v) => Number.isFinite(v) && v === 0),
    ).toBe(true);
  });
});
describe("OpenSEO", () => {
  it("uses exactly the same Google traffic for each landing page as OpenAnalytics", () => {
    for (const page of ["", ...sitePages]) {
      const filters = page ? { page, source: "Google" } : { source: "Google" };
      const data = insights(now, 30, page);
      expect(data.clicks).toBe(reportData(now, 30, filters).rows.length);
      expect(data.keywords.reduce((sum, k) => sum + k.clicks, 0)).toBe(
        data.clicks,
      );
      expect(data.points.reduce((sum, p) => sum + p.impressions, 0)).toBe(
        data.impressions,
      );
    }
  });
  it("finds related ideas, produces repeatable simulated searches and preserves unranked additions", () => {
    const s = seed(now);
    const q = research(s.keywords, "  Backlink checker  ");
    expect(q[0].term).toBe("backlink checker");
    expect(q.some((t) => t.term === "free backlink checker")).toBe(true);
    const custom = research(s.keywords, "Oak & maple");
    expect(custom).toEqual(research(s.keywords, "oak & maple"));
    const stats = rankingStats(rankTerms(s));
    addKeywords(s, custom, "saved");
    addKeywords(s, custom, "tracked");
    addKeywords(s, custom, "tracked");
    expect(new Set(s.tracked).size).toBe(s.tracked.length);
    expect(s.saved).toContain("oak & maple");
    expect(rankingStats(rankTerms(s))).toEqual(stats);
  });
  it("matches the ranking history endpoints and shows twelve completed months", () => {
    for (const word of initialKeywords) {
      const series = positions(word, now);
      expect(series[0].position).toBe(word.previous);
      expect(series.at(-1)?.position).toBe(word.position);
      const trend = monthly(word, now);
      expect(trend).toHaveLength(12);
      expect(trend.at(-1)).toMatchObject({ month: 2, year: 2026 });
    }
  });
});

it("attributes Blue Hour referrals to the same page as the backlink outreach", () => {
  const s = seed(now);
  const report = s.reports.find((r) => r.id === "referrals")!;
  const { rows } = reportData(s.created, report.days, report.filters);
  expect(rows.length).toBeGreaterThan(0);
  expect(
    rows.every(
      (row) =>
        row.source === "bluehour.example" && row.page === "/backlink-checker",
    ),
  ).toBe(true);
  expect(s.contacts.find((c) => c.id === "remy")?.email).toMatch(
    /@bluehour\.example$/,
  );
});
