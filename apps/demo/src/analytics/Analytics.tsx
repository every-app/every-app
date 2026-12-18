import { track } from "../usage";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowRightIcon,
  BellIcon,
  CheckIcon,
  FileTextIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { Btn, ConfirmAction } from "@/client/components/optic";
import { SiteSettings } from "./Settings";
import { Section } from "@/client/components/optic/workspace";
import { count, day, domain, shortDate, type Report } from "../data/model";
import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import { Empty, IconButton, Item, Pick, Stats } from "../ui/shared";
import { Breakdown, Overview, Period } from "./Overview";
import { address, breakdown, reportData, visitors } from "./traffic";

function Inbox() {
  const s = useDemo();
  const stats = useMemo(() => {
    const { rows } = reportData(s.created, 7, {});
    return {
      pages: breakdown(rows, "page"),
      sources: breakdown(rows, "source"),
      visitors: rows.length,
    };
  }, [s.created]);
  const alerts = [
    {
      id: "weekly",
      name: "Your week in traffic",
      text:
        count(stats.visitors) +
        " people visited " +
        domain +
        " in the last seven days.",
      filters: {},
    },
    {
      id: "page",
      name: "Top landing page",
      text:
        count(stats.pages[0][1]) +
        " visitors started on " +
        stats.pages[0][0] +
        ". See what brought them here.",
      filters: { page: stats.pages[0][0] },
    },
    {
      id: "source",
      name: "Leading traffic source",
      text:
        stats.sources[0][0] +
        " brought in " +
        count(stats.sources[0][1]) +
        " visitors this week.",
      filters: { source: stats.sources[0][0] },
    },
  ];
  return (
    <Page
      title="Inbox"
      actions={
        <Btn
          disabled={s.seenAlerts.length === alerts.length}
          icon={<CheckIcon />}
          onClick={() =>
            change((d) => {
              d.seenAlerts = alerts.map((a) => a.id);
            })
          }
        >
          Mark all as read
        </Btn>
      }
    >
      <Section title="This week" flush>
        {alerts.map((a) => (
          <Item
            key={a.id}
            lead={
              <BellIcon
                className={
                  s.seenAlerts.includes(a.id)
                    ? ""
                    : "text-[var(--o-accent-text)]"
                }
              />
            }
            title={a.name}
            description={a.text}
            meta={
              !s.seenAlerts.includes(a.id) ? (
                <span className="demo-tag" data-tone="blue">
                  New
                </span>
              ) : null
            }
            onClick={() => {
              if (!s.seenAlerts.includes(a.id))
                change((d) => {
                  d.seenAlerts.push(a.id);
                });
              go(address({ days: 7, filters: a.filters }));
            }}
          />
        ))}
      </Section>
    </Page>
  );
}
function Reports() {
  const s = useDemo();
  const [remove, setRemove] = useState<Report>();
  return (
    <Page
      title="Reports"
      actions={<Btn onClick={() => go("analytics/overview")}>New report</Btn>}
    >
      <Section title="Saved reports" count={s.reports.length} flush>
        {s.reports.map((report) => (
          <div className="demo-report" key={report.id}>
            <Item
              lead={<FileTextIcon />}
              title={report.name}
              description={[
                report.metric,
                "Last " + report.days + " days",
                ...Object.values(report.filters),
                report.compare ? "Compared with previous period" : "",
              ]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => {
                track("demo_action", { action: "open_report" });
                go(address(report));
              }}
            />
            <IconButton
              label={"Delete " + report.name}
              onClick={() => setRemove(report)}
            >
              <TrashIcon />
            </IconButton>
          </div>
        ))}
        {!s.reports.length && (
          <Empty
            title="No saved reports"
            body="Choose a metric and filters in Overview, then save the report here."
          />
        )}
      </Section>
      {remove && (
        <ConfirmAction
          title={"Delete “" + remove.name + "”?"}
          confirmLabel="Delete report"
          onClose={() => setRemove(undefined)}
          onConfirm={() => {
            change((d) => {
              d.reports = d.reports.filter((r) => r.id !== remove.id);
            });
            setRemove(undefined);
            toast("Report deleted");
          }}
        >
          You’ll still have the underlying traffic data.
        </ConfirmAction>
      )}
    </Page>
  );
}
function Realtime() {
  const s = useDemo();
  const [paused, setPaused] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => setTick((t) => t + 1), 5000);
    return () => clearInterval(timer);
  }, [paused]);
  const feed = visitors(day(0, s.created));
  const start = tick % (feed.length - 16);
  const rows = feed.slice(
    start,
    start + 9 + Math.round(Math.sin(tick * 1.3) * 3),
  );
  return (
    <Page
      title="Real-time"
      description="Simulated activity in the last five minutes."
      actions={
        <Btn onClick={() => setPaused(!paused)}>
          {paused ? "Resume" : "Pause"}
        </Btn>
      }
    >
      <Stats
        items={[
          { label: "Active visitors", value: rows.length },
          { label: "Pages", value: new Set(rows.map((r) => r.page)).size },
          {
            label: "Countries",
            value: new Set(rows.map((r) => r.country)).size,
          },
        ]}
      />
      <div className="demo-pair">
        {(["page", "source"] as const).map((key) => (
          <Breakdown
            key={key}
            title={key === "page" ? "Active pages" : "Sources"}
            rows={rows}
            options={[key]}
            apply={(key, v) => go(address({ filters: { [key]: v } }))}
          />
        ))}
      </div>
      <Section title="Latest visits" flush>
        {rows
          .slice(-6)
          .reverse()
          .map((v, i) => (
            <Item
              key={i}
              title={v.page}
              description={v.source + " · " + v.country}
              meta={v.device}
              onClick={() =>
                go(address({ filters: { page: v.page, source: v.source } }))
              }
            />
          ))}
      </Section>
    </Page>
  );
}
function Funnels({ route }: { route: Route }) {
  const s = useDemo();
  const days = readDays(route);
  const [funnel, setFunnel] = useState("Backlink checks");
  const backlinks = funnel === "Backlink checks";
  const page = backlinks ? "/backlink-checker" : "/pricing";
  const labels = backlinks
    ? ["View backlink checker", "Enter a domain", "Run check", "View backlinks"]
    : ["View pricing", "Choose a plan", "Start checkout", "Subscribe"];
  const { rows, current } = useMemo(
    () => reportData(s.created, days, { page }),
    [s.created, days, page],
  );
  const counts = labels.map(
    (_, index) => rows.filter((r) => r.step > index).length,
  );
  return (
    <Page
      title="Funnels"
      actions={
        <Period value={days} onChange={(days) => route.setQuery({ days })} />
      }
    >
      <div className="demo-tools">
        <Pick
          label="Funnel"
          value={funnel}
          items={["Backlink checks", "Subscriptions"]}
          onChange={setFunnel}
        />
        <span className="demo-hint">
          {shortDate(current[0].date)} – {shortDate(current.at(-1)!.date)}
        </span>
      </div>
      <Stats
        items={[
          { label: "Visitors", value: count(counts[0]) },
          {
            label: backlinks ? "Results" : "Subscribers",
            value: count(counts[3]),
          },
          {
            label: "Conversion rate",
            value: ((counts[3] / counts[0]) * 100).toFixed(1) + "%",
          },
        ]}
      />
      <Section
        title="Conversion by step"
        actions={
          <Btn
            size="sm"
            icon={<ArrowRightIcon />}
            onClick={() => go(address({ days, filters: { page } }))}
          >
            View traffic
          </Btn>
        }
      >
        <ol className="demo-funnel">
          {labels.map((label, i) => (
            <li key={label}>
              <div className="demo-tools">
                <span>
                  {i + 1}. {label}
                </span>
                <b>
                  {count(counts[i])}{" "}
                  <span className="demo-soft">
                    · {((counts[i] / counts[0]) * 100).toFixed(1)}%
                  </span>
                </b>
              </div>
              <div>
                <div style={{ width: (counts[i] / counts[0]) * 100 + "%" }} />
              </div>
              {i > 0 && (
                <small className="demo-hint">
                  {count(counts[i - 1] - counts[i])} visitors left before this
                  step
                </small>
              )}
            </li>
          ))}
        </ol>
      </Section>
    </Page>
  );
}
function readDays(route: Route) {
  const n = Number(route.query.get("days"));
  return [7, 30, 90].includes(n) ? n : 30;
}

export function Analytics({ route }: { route: Route }) {
  if (useDemo().preferences.analytics.archived) return <SiteSettings />;
  switch (route.page) {
    case "reports":
      return <Reports />;
    case "inbox":
      return <Inbox />;
    case "realtime":
      return <Realtime />;
    case "funnels":
      return <Funnels route={route} />;
    case "settings":
      return <SiteSettings />;
    default:
      return <Overview route={route} />;
  }
}
