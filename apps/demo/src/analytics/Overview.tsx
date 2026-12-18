import { useMemo, useState } from "react";
import {
  BookmarkSimpleIcon,
  FunnelSimpleIcon,
  XIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { Btn, Panel } from "@/client/components/optic";
import { Section } from "@/client/components/optic/workspace";
import { count, shortDate, uid, type TrafficDimension } from "../data/model";
import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import { Empty, Field, field, FormDialog, Pick } from "../ui/shared";
import { Legend, TrendLines } from "../ui/TrendLines";
import {
  breakdown,
  choices,
  dimensions,
  display,
  facets,
  metricNames,
  periods,
  readReport,
  reportData,
  type Results,
  type Visitor,
} from "./traffic";

export function Period({
  value,
  onChange,
}: {
  value: number;
  onChange: (days: string) => void;
}) {
  return (
    <Pick
      label="Date range"
      value={String(value)}
      items={periods.map((n) => ({
        value: String(n),
        label: "Last " + n + " days",
      }))}
      onChange={onChange}
    />
  );
}
export function Breakdown({
  rows,
  title,
  options,
  apply,
}: {
  rows: Visitor[];
  title: string;
  options: TrafficDimension[];
  apply: (key: TrafficDimension, value: string) => void;
}) {
  const [dimension, setDimension] = useState(options[0]);
  const [all, setAll] = useState(false);
  const groups = breakdown(rows, dimension);
  const max = groups[0]?.[1] || 1;
  const names: Record<TrafficDimension, string> = {
    source: "Sources",
    channel: "Channels",
    country: "Countries",
    campaign: "Campaigns",
    device: "Devices",
    page: "Pages",
  };
  return (
    <Section
      title={title}
      flush
      actions={
        options.length > 1 ? (
          <Pick
            label={title + " breakdown"}
            value={dimension}
            items={options.map((value) => ({ value, label: names[value] }))}
            onChange={(v) => {
              setDimension(v as TrafficDimension);
              setAll(false);
            }}
          />
        ) : null
      }
      footer={
        groups.length > 6 ? (
          <button className="demo-link" onClick={() => setAll(!all)}>
            {all
              ? "Show less"
              : "View all " +
                groups.length +
                " " +
                names[dimension].toLowerCase()}
          </button>
        ) : null
      }
    >
      <div className="demo-bars demo-num">
        <div>
          <span>{dimensions[dimension]}</span>
          <span>Visitors</span>
          <span>Share</span>
        </div>
        {groups.slice(0, all ? undefined : 6).map(([name, total]) => (
          <button
            key={name}
            onClick={() => apply(dimension, name)}
            title={"Filter by " + name}
          >
            <span className="demo-bar-key">
              <i style={{ width: (total / max) * 100 + "%" }} aria-hidden />
              <span className="truncate">{name}</span>
            </span>
            <span>{count(total)}</span>
            <span>{((total / rows.length) * 100).toFixed(1)}%</span>
          </button>
        ))}
      </div>
    </Section>
  );
}
function Change({
  current,
  previous,
  metric,
}: {
  current: number;
  previous: number;
  metric: string;
}) {
  if (!previous) return null;
  const diff = Math.round((1000 * (current - previous)) / previous) / 10;
  const better = metric === "Bounce rate" ? diff < 0 : diff > 0;
  return (
    <small className={!diff ? "demo-faint" : better ? "demo-good" : "demo-bad"}>
      {diff > 0 ? "+" : ""}
      {diff}%
    </small>
  );
}
export function TopStats({
  results,
  metric,
  page,
  compare,
  onChange,
}: {
  results: Results;
  metric: string;
  page?: string;
  compare: boolean;
  onChange: (v: string) => void;
}) {
  const { totals, reference, current, previous } = results;
  const format = (value: number) => display(metric, value);
  const series = [
    { key: "current", label: metric, color: "var(--o-bar)", format },
  ];
  if (compare)
    series.push({
      key: "previous",
      label: "Previous period",
      color: "var(--o-warn)",
      format,
    });
  const points = current.map((b, i) => ({
    date: b.date,
    current: b.totals[metric],
    previous: previous[i].totals[metric],
  }));
  return (
    <Panel className="demo-clip">
      <div className="demo-metrics">
        {metricNames(page).map((label) => (
          <button
            key={label}
            aria-pressed={label === metric}
            onClick={() => onChange(label)}
          >
            <span>{label}</span>
            <span>
              <b>{display(label, totals[label])}</b>
              {compare && (
                <Change
                  current={totals[label]}
                  previous={reference[label]}
                  metric={label}
                />
              )}
            </span>
          </button>
        ))}
      </div>
      <div className="demo-pad o-area-dashboard demo-analytics-chart">
        <div className="demo-tools">
          <Legend series={series} />
          {compare && (
            <span className="demo-hint">
              vs. {shortDate(previous[0].date)} –{" "}
              {shortDate(previous.at(-1)!.date)}
            </span>
          )}
        </div>
        <TrendLines label={metric} series={series} data={points} sharedScale />
      </div>
    </Panel>
  );
}

function FilterDialog({ route, close }: { route: Route; close: () => void }) {
  const [selected, setSelected] = useState<TrafficDimension>("source");
  const [value, setValue] = useState(
    route.query.get(selected) || choices(selected)[0],
  );
  return (
    <FormDialog
      title="Filter traffic"
      onClose={close}
      save="Apply filter"
      onSave={() => {
        route.setQuery({ [selected]: value }, false);
        close();
      }}
    >
      <Field label="Filter by">
        <Pick
          label="Filter by"
          value={selected}
          items={facets.map((key) => ({ value: key, label: dimensions[key] }))}
          onChange={(v) => {
            const key = v as TrafficDimension;
            setSelected(key);
            setValue(route.query.get(key) || choices(key)[0]);
          }}
        />
      </Field>
      <Field label={dimensions[selected]}>
        <Pick
          label="Filter value"
          value={value}
          items={choices(selected)}
          onChange={setValue}
        />
      </Field>
    </FormDialog>
  );
}
export function Overview({ route }: { route: Route }) {
  const s = useDemo();
  const config = readReport(route.query);
  const { days, compare, filters, metric } = config;
  const dataKey = JSON.stringify(filters);
  const results = useMemo(
    () => reportData(s.created, days, filters),
    [s.created, days, dataKey],
  );
  const [modal, setModal] = useState<"save" | "filter">();
  const close = () => setModal(undefined);
  const filterKeys = facets.filter((key) => filters[key]);
  const clear = () =>
    route.setQuery(Object.fromEntries(filterKeys.map((k) => [k, undefined])));
  const apply = (key: TrafficDimension, v: string) =>
    route.setQuery({ [key]: v }, false);
  const reportName = filters.page || filters.source || filters.channel;
  return (
    <Page
      title="Overview"
      actions={
        <>
          <Period value={days} onChange={(days) => route.setQuery({ days })} />
          <Btn
            aria-pressed={compare}
            className="demo-compare"
            onClick={() =>
              route.setQuery({ compare: compare ? "off" : undefined })
            }
          >
            Compare
          </Btn>
          <Btn icon={<BookmarkSimpleIcon />} onClick={() => setModal("save")}>
            Save report
          </Btn>
        </>
      }
    >
      <div className="demo-tools">
        <div className="demo-actions">
          <Btn icon={<FunnelSimpleIcon />} onClick={() => setModal("filter")}>
            Filter
          </Btn>
          {filterKeys.map((key) => (
            <Btn
              key={key}
              onClick={() => route.setQuery({ [key]: undefined })}
              aria-label={"Remove " + dimensions[key] + " filter"}
            >
              {dimensions[key]} · {filters[key]} <XIcon size={14} />
            </Btn>
          ))}
          {filterKeys.length > 1 && (
            <Btn variant="quiet" onClick={clear}>
              Clear all
            </Btn>
          )}
        </div>
        <span className="demo-hint">
          {shortDate(results.current[0].date)} –{" "}
          {shortDate(results.current.at(-1)!.date)} · Daily
        </span>
      </div>
      {results.rows.length ? (
        <>
          <TopStats
            results={results}
            metric={metric}
            page={filters.page}
            compare={compare}
            onChange={(metric) => route.setQuery({ metric })}
          />
          {filters.page && (
            <div className="demo-actions">
              <button
                className="demo-link"
                onClick={() =>
                  go("seo/insights?page=" + encodeURIComponent(filters.page!))
                }
              >
                See searches for {filters.page} in OpenSEO
              </button>
            </div>
          )}
          <div className="demo-pair">
            <Breakdown
              title="Acquisition"
              options={["source", "channel", "campaign"]}
              rows={results.rows}
              apply={apply}
            />
            <Breakdown
              title="Landing pages"
              options={["page"]}
              rows={results.rows}
              apply={apply}
            />
            <Breakdown
              title="Locations"
              options={["country"]}
              rows={results.rows}
              apply={apply}
            />
            <Breakdown
              title="Devices"
              options={["device"]}
              rows={results.rows}
              apply={apply}
            />
          </div>
        </>
      ) : (
        <Panel>
          <Empty
            title="No visits match these filters"
            body="Try a wider date range or remove a filter."
            reset={clear}
          />
        </Panel>
      )}
      {modal === "filter" && <FilterDialog route={route} close={close} />}
      {modal === "save" && (
        <FormDialog
          title="Save report"
          description="Keep this date range, metric and filters in Reports."
          onClose={close}
          save="Save report"
          onSave={(form) => {
            const name = field(form, "name");
            if (!name) return;
            const id = uid();
            change((d) => {
              d.reports.unshift({ id, name, ...config });
            });
            close();
            toast.success("Report saved", {
              action: {
                label: "View reports",
                onClick: () => go("analytics/reports"),
              },
            });
          }}
        >
          <Field label="Report name">
            <input
              name="name"
              className="o-input"
              required
              autoFocus
              maxLength={80}
              pattern=".*\S.*"
              defaultValue={
                (reportName ? reportName + " · " : "") +
                metric +
                " · " +
                days +
                " days"
              }
            />
          </Field>
        </FormDialog>
      )}
    </Page>
  );
}
