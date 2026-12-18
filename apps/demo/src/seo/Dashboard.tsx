import { track } from "../usage";
import { appConnected } from "../settings/workspace";
import { useMemo, useState } from "react";
import {
  CaretRightIcon,
  ChartBarIcon,
  CheckCircleIcon,
  GlobeIcon,
  LinkSimpleIcon,
  TrendUpIcon,
} from "@phosphor-icons/react";
import { Page } from "@/client/components/PageHeader";
import { Btn, Panel, Seg } from "@/client/components/optic";
import { Section } from "@/client/components/optic/workspace";
import { Period } from "../analytics/Overview";
import { address, readReport, reportData } from "../analytics/traffic";
import { count, domain, type Keyword } from "../data/model";
import { hash, sitePages } from "../data/search";
import { go, type Route } from "../nav";
import { useDemo } from "../store";
import { Empty, Grid, Item, Pick, Search, Stats } from "../ui/shared";
import { Legend, TrendLines } from "../ui/TrendLines";
import { DashPanel, Delta, Stat } from "./parts";
import {
  insights,
  movement,
  opportunity,
  rankingStats,
  rankTerms,
  siteIssues,
} from "./search";
import { Movement } from "./Keywords";

const clicksSeries = [
  { key: "clicks", label: "Clicks", color: "var(--o-bar-on)" },
  { key: "impressions", label: "Impressions", color: "var(--o-kd-1)" },
];
const visitSeries = [
  { key: "visitors", label: "Visitors", color: "var(--o-bar-on)" },
  { key: "views", label: "Pageviews", color: "var(--o-warn)" },
];
const sites = [
  ["bluehour.example", "Link building handbook", "/backlink-checker", 8],
  ["sunhill.example", "Open-source tools for founders", "/open-source-seo", 5],
  ["rosewalk.example", "Keyword research workshop", "/keyword-generator", 3],
  ["searchnotes.example", "Free tools for SEOs", "/tools", 7],
  ["webmanual.example", "SEO reporting basics", "/seo-report", 3],
  [
    "buildindex.example",
    "Connect Search Console to an agent",
    "/google-search-console-mcp",
    4,
  ],
] as const;
const panelLink = (label: string, path: string) => (
  <Btn size="sm" variant="quiet" onClick={() => go(path)}>
    {label}
    <CaretRightIcon />
  </Btn>
);
export function health(done: string[]) {
  const open = siteIssues.filter((i) => !done.includes(i.title));
  return {
    open,
    score:
      100 -
      open.reduce(
        (n, i) =>
          n + (i.severity === "Error" ? 6 : i.severity === "Warning" ? 3 : 1),
        0,
      ),
  };
}
type Data = ReturnType<typeof insights>;
function SearchChart({ data }: { data: Data }) {
  return (
    <div className="o-dash-body">
      <dl className="o-dash-stats">
        <Stat label="Clicks" value={count(data.clicks)} />
        <Stat label="Impressions" value={count(data.impressions)} />
        <Stat label="Click-through rate" value={data.ctr} />
        <Stat label="Average position" value={data.position} />
      </dl>
      <Legend series={clicksSeries} />
      <span className="demo-scale">Each line is relative to its own peak.</span>
      <TrendLines
        label="Daily clicks and impressions from Google Search"
        series={clicksSeries}
        data={data.points}
      />
    </div>
  );
}
function QueryTable({ route, data }: { route: Route; data: Data }) {
  type Query = Data["keywords"][number];
  return (
    <Panel className="demo-clip">
      {data.keywords.length ? (
        <Grid<Query>
          label="Search results"
          rows={data.keywords}
          getRowId={(t) => t.word.term}
          currentRowId={route.query.get("kw") ?? undefined}
          onRowOpen={(t) => route.setQuery({ kw: t.word.term }, false)}
          columns={[
            {
              id: "query",
              header: "Query",
              width: "minmax(0,1fr)",
              cell: (t) => (
                <span className="demo-keyword-term">{t.word.term}</span>
              ),
              by: (t) => t.word.term,
            },
            {
              id: "clicks",
              header: "Clicks",
              align: "end",
              width: "80px",
              cell: (t) => count(t.clicks),
              by: (t) => t.clicks,
            },
            {
              id: "impressions",
              header: "Impressions",
              align: "end",
              width: "115px",
              cell: (t) => count(t.impressions),
              by: (t) => t.impressions,
              hideBelow: 460,
            },
            {
              id: "ctr",
              header: "CTR",
              align: "end",
              width: "85px",
              cell: (t) => ((100 * t.clicks) / t.impressions).toFixed(1) + "%",
              by: (t) => t.clicks / t.impressions,
              hideBelow: 650,
            },
            {
              id: "position",
              header: "Position",
              align: "end",
              width: "96px",
              cell: (t) => "#" + t.word.position,
              by: (t) => t.word.position ?? 0,
              hideBelow: 375,
            },
            {
              id: "page",
              header: "Page",
              width: "minmax(0,0.8fr)",
              cell: (t) => (
                <button
                  className="demo-link truncate"
                  onClick={(e) => {
                    e.stopPropagation();
                    go(
                      address({
                        filters: { page: t.word.page, source: "Google" },
                        days: data.points.length,
                      }),
                    );
                  }}
                >
                  {t.word.page}
                </button>
              ),
              by: (t) => t.word.page,
              hideBelow: 870,
            },
          ]}
        />
      ) : (
        <Empty
          title="No queries for this page"
          reset={() => route.setQuery({ page: undefined })}
        />
      )}
    </Panel>
  );
}
export function Insights({ route }: { route: Route }) {
  const s = useDemo();
  const { days } = readReport(route.query);
  const page = route.query.get("page") ?? "";
  const data = useMemo(
    () => insights(s.created, days, page),
    [s.created, days, page],
  );
  return (
    <Page
      title="GSC Insights"
      description={
        appConnected(s.workspace, "search", "seo") ? undefined : (
          <>
            Search Console is disconnected. Showing saved data.{" "}
            <button
              className="demo-link"
              onClick={() => go("seo/settings/integrations")}
            >
              Reconnect
            </button>
          </>
        )
      }
      actions={
        <>
          <Pick
            label="Landing page"
            value={page}
            items={[{ value: "", label: "All pages" }, ...sitePages]}
            onChange={(page) => route.setQuery({ page })}
          />
          <Period value={days} onChange={(days) => route.setQuery({ days })} />
        </>
      }
    >
      <div className="o-area-dashboard">
        <DashPanel
          id="search-console"
          title="Google Search"
          action={panelLink(
            "View traffic",
            address({
              days,
              filters: { source: "Google", ...(page ? { page } : {}) },
            }),
          )}
        >
          <SearchChart data={data} />
        </DashPanel>
      </div>
      <h2 className="demo-subhead">
        Search queries <span className="o-count">{data.keywords.length}</span>
      </h2>
      <QueryTable route={route} data={data} />
    </Page>
  );
}
function LinkActivity() {
  return (
    <Section
      title="Backlinks"
      count={sites.reduce((n, site) => n + site[3], 0)}
      description="Pages on other sites that link to OpenSEO."
      flush
    >
      {sites.map(([site, title, target, count]) => (
        <Item
          key={site}
          lead={<LinkSimpleIcon />}
          title={title}
          description={site + " → " + target}
          meta={count + " links"}
          onClick={() => go("seo/domain?domain=" + site)}
        />
      ))}
    </Section>
  );
}
function Overview({ route, data }: { route: Route; data: Data }) {
  const s = useDemo();
  const days = data.points.length;
  const traffic = useMemo(
    () => reportData(s.created, days, {}),
    [days, s.created],
  );
  const words = rankTerms(s);
  const { current, before } = rankingStats(words);
  const { open, score } = health(s.auditDone);
  const top = words
    .filter((t) => t.position)
    .sort((a, b) => Math.abs(movement(b)) - Math.abs(movement(a)))
    .slice(0, 4);
  const select = (k: Keyword) => route.setQuery({ kw: k.term }, false);
  return (
    <div className="o-area-dashboard">
      <div className="o-dash-grid">
        <DashPanel
          wide
          id="search"
          icon={<GlobeIcon />}
          title="Google Search"
          action={panelLink("View insights", "seo/insights?days=" + days)}
        >
          <div className="demo-search-split">
            <SearchChart data={data} />
            <div className="demo-keyword-side">
              <h3 className="o-sub-title">Opportunities</h3>
              {s.keywords
                .filter(opportunity)
                .sort((a, b) => b.volume - a.volume)
                .slice(0, 4)
                .map((k) => (
                  <Item
                    key={k.term}
                    title={k.term}
                    meta={"#" + k.position}
                    onClick={() => select(k)}
                  />
                ))}
              <button
                className="demo-link"
                onClick={() => go("seo/opportunities")}
              >
                View all opportunities
              </button>
            </div>
          </div>
        </DashPanel>
        <DashPanel
          id="analytics"
          title="Analytics"
          icon={<ChartBarIcon />}
          action={panelLink("View traffic", address({ days }))}
        >
          <div className="o-dash-body">
            <dl className="o-dash-stats">
              <Stat label="Visitors" value={count(traffic.rows.length)} />
              <Stat label="Pageviews" value={count(traffic.totals.Pageviews)} />
            </dl>
            <Legend series={visitSeries} />
            <span className="demo-scale">
              Each line is relative to its own peak.
            </span>
            <TrendLines
              label="Visitors and pageviews"
              series={visitSeries}
              data={traffic.current.map((b) => ({
                date: b.date,
                visitors: b.totals.Visitors,
                views: b.totals.Pageviews,
              }))}
            />
          </div>
        </DashPanel>
        <DashPanel
          id="rankings"
          title="Rankings"
          icon={<TrendUpIcon />}
          action={panelLink("Rank Tracking", "seo/rank-tracking")}
        >
          <div className="o-dash-body">
            <dl className="o-dash-stats">
              <Stat label="In the top 3" value={current.top3}>
                <Delta change={current.top3 - before.top3} unit="" />
              </Stat>
              <Stat label="In the top 10" value={current.top10}>
                <Delta change={current.top10 - before.top10} unit="" />
              </Stat>
              <Stat
                label="Average position"
                value={current.mean ? current.mean.toFixed(1) : "—"}
              >
                <Delta
                  change={Number((before.mean - current.mean).toFixed(1))}
                  unit=""
                />
              </Stat>
            </dl>
            {top.length > 0 ? (
              <div className="demo-movers">
                <h3 className="o-sub-title">Biggest moves · 30 days</h3>
                {top.map((k) => (
                  <Item
                    title={k.term}
                    key={k.term}
                    meta={<Movement word={k} />}
                    onClick={() => select(k)}
                  />
                ))}
              </div>
            ) : (
              <p className="demo-hint">
                Track a ranking keyword to see changes.
              </p>
            )}
          </div>
        </DashPanel>
        <DashPanel
          id="health"
          title="Site health"
          icon={<CheckCircleIcon />}
          action={panelLink("Site Audit", "seo/audit")}
        >
          <div className="o-dash-body">
            <dl className="o-dash-stats">
              <Stat label="Health score" value={score + "%"} />
              <Stat label="Pages checked" value={sitePages.length} />
              <Stat label="Issues to review" value={open.length} />
            </dl>
          </div>
        </DashPanel>
        <DashPanel
          id="links"
          title="Link activity"
          icon={<LinkSimpleIcon />}
          action={
            <Btn
              size="sm"
              variant="quiet"
              onClick={() => {
                track("demo_action", { action: "check_backlinks" });
                route.setQuery({ tab: "backlinks" });
              }}
            >
              Backlinks
              <CaretRightIcon />
            </Btn>
          }
        >
          <div className="o-dash-body">
            <dl className="o-dash-stats">
              <Stat
                label="Backlinks"
                value={sites.reduce((n, site) => n + site[3], 0)}
              />
              <Stat label="Referring domains" value={sites.length} />
            </dl>
          </div>
        </DashPanel>
      </div>
    </div>
  );
}

export function Dashboard({ route }: { route: Route }) {
  const s = useDemo();
  const { days } = readReport(route.query);
  const data = useMemo(() => insights(s.created, days), [s.created, days]);
  const tab = route.query.get("tab") || "overview";
  return (
    <Page
      title="Dashboard"
      actions={
        <Period value={days} onChange={(days) => route.setQuery({ days })} />
      }
      nav={
        <div className="demo-tabs">
          <Seg
            label="Dashboard"
            value={tab}
            options={[
              { label: "Overview", value: "overview" },
              { label: "Keywords", value: "keywords" },
              { label: "Backlinks", value: "backlinks" },
            ]}
            onChange={(tab) => {
              if (tab === "backlinks")
                track("demo_action", { action: "check_backlinks" });
              route.setQuery({ tab }, false);
            }}
          />
        </div>
      }
    >
      {tab === "keywords" ? (
        <QueryTable route={route} data={data} />
      ) : tab === "backlinks" ? (
        <LinkActivity />
      ) : (
        <Overview route={route} data={data} />
      )}
    </Page>
  );
}

export function DomainOverview({ route }: { route: Route }) {
  const s = useDemo();
  const site = route.query.get("domain") || domain;
  const [input, setInput] = useState(site);
  const own = site === domain;
  const data = useMemo(() => insights(s.created, 30), [s.created]);
  const words = own
    ? data.keywords.slice(0, 8).map((k) => k.word)
    : [...s.keywords]
        .filter((k) => k.page)
        .sort((a, b) => hash(a.term + site) - hash(b.term + site))
        .slice(0, 8);
  const n = hash(site);
  function analyze() {
    const name = input
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .split("/")[0]
      .trim()
      .slice(0, 100);
    if (name) {
      setInput(name);
      route.setQuery({ domain: name }, false);
    }
  }
  return (
    <Page title="Domain Overview">
      <div className="demo-research">
        <Search
          wide
          keys
          label="Domain"
          value={input}
          onChange={setInput}
          onSubmit={analyze}
        />
        <Btn variant="primary" disabled={!input.trim()} onClick={analyze}>
          Analyze
        </Btn>
      </div>
      <h2 className="demo-subhead break-all">{site}</h2>
      <Stats
        items={[
          {
            label: "Monthly Google clicks",
            value: count(own ? data.clicks : (n % 13790) + 320),
          },
          {
            label: "Organic keywords",
            value: count(own ? data.keywords.length : 15 + (n % 170)),
          },
          {
            label: "Referring domains",
            value: own ? sites.length : 4 + (n % 83),
          },
        ]}
      />
      <Section
        title="Top organic keywords"
        description={"Simulated estimates · " + s.preferences.seo.market}
        flush
      >
        {words.map((k, i) => (
          <Item
            key={k.term}
            title={k.term}
            meta={"#" + (own ? k.position : 1 + ((i + n) % 15))}
            description={count(k.volume) + " monthly searches"}
            onClick={() => go("seo/keywords?q=" + encodeURIComponent(k.term))}
          />
        ))}
      </Section>
    </Page>
  );
}
