import { track } from "../usage";
import { displayMoney } from "../data/preferences";
import { useState } from "react";
import {
  BookmarkSimpleIcon,
  CheckIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  PlusIcon,
  TrendUpIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { Btn, Panel } from "@/client/components/optic";
import { Section } from "@/client/components/optic/workspace";
import { count, domain, matches, type Keyword } from "../data/model";
import { hash, initialQuery, uniqueQuery } from "../data/search";
import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import {
  Detail,
  Empty,
  Field,
  field,
  FormDialog,
  Grid,
  IconButton,
  Item,
  Pick,
  Search,
  Stats,
  type Column,
} from "../ui/shared";
import { address } from "../analytics/traffic";
import {
  addKeywords,
  monthly,
  movement,
  opportunity,
  positions,
  rankTerms,
  rankingStats,
  research,
} from "./search";
import { TrendChart, trendRange } from "./TrendChart";
import { Delta } from "./parts";

export function researchLink(term: string) {
  return "seo/keywords?q=" + encodeURIComponent(term);
}
export function briefLink(term: string) {
  return "seo/briefs?new=" + encodeURIComponent(term);
}
export function searchKeywords(term: string) {
  const q = uniqueQuery(term);
  if (!q) return;
  track("demo_action", { action: "search_keywords" });
  change((d) => {
    d.searches = [q, ...d.searches.filter((v) => v !== q)].slice(0, 8);
  });
  go(researchLink(q));
}
function mutateList(
  words: Keyword[],
  key: "saved" | "tracked",
  remove: boolean,
) {
  change((d) => {
    if (remove) d[key] = d[key].filter((t) => !words.some((w) => w.term === t));
    else addKeywords(d, words, key);
  });
  const message =
    key === "saved"
      ? remove
        ? "Removed from Saved Keywords"
        : "Added to Saved Keywords"
      : remove
        ? "Stopped tracking"
        : "Added to Rank Tracking";
  toast.success(
    message,
    remove
      ? {}
      : {
          action: {
            label: "View",
            onClick: () =>
              go(key === "saved" ? "seo/saved" : "seo/rank-tracking"),
          },
        },
  );
}
function WordActions({ word }: { word: Keyword }) {
  const s = useDemo();
  const saved = s.saved.includes(word.term),
    tracked = s.tracked.includes(word.term);
  return (
    <div className="demo-actions">
      <Btn
        aria-pressed={saved}
        icon={<BookmarkSimpleIcon weight={saved ? "fill" : "bold"} />}
        onClick={() => mutateList([word], "saved", saved)}
      >
        {saved ? "Saved" : "Save"}
      </Btn>
      <Btn
        aria-pressed={tracked}
        icon={tracked ? <CheckIcon /> : <TrendUpIcon />}
        onClick={() => mutateList([word], "tracked", tracked)}
      >
        {tracked ? "Tracking" : "Track"}
      </Btn>
    </div>
  );
}
function Difficulty({ value }: { value: number }) {
  const color = value <= 25 ? 1 : value <= 45 ? 2 : value <= 65 ? 3 : 4;
  return (
    <span
      className="o-kd"
      title={["", "Easy", "Moderate", "Hard", "Very hard"][color]}
    >
      <span className="o-mini">
        <i
          style={{
            width: value + "%",
            background: "var(--o-kd-" + color + ")",
          }}
        />
      </span>
      <span className="o-n">{value}</span>
    </span>
  );
}
export function Movement({ word }: { word: Keyword }) {
  return word.position && word.previous ? (
    <span className="o-area-dashboard">
      <Delta change={movement(word)} unit="" label={"Was #" + word.previous} />
    </span>
  ) : (
    <span className="demo-faint">—</span>
  );
}
function KeywordMetrics({ word }: { word: Keyword }) {
  const s = useDemo();
  return (
    <dl className="o-metrics">
      {[
        ["Monthly volume", count(word.volume)],
        ["Keyword difficulty", <Difficulty value={word.difficulty} />],
        [
          "Cost per click",
          displayMoney(word.cpc, s.preferences.seo.currency, 2),
        ],
        ["Position", word.position ? "#" + word.position : "Unranked"],
      ].map(([label, value]) => (
        <div className="o-metric" key={String(label)}>
          <dt>{label}</dt>
          <dd>
            <span className="o-v">{value}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
const otherSites = [
  "pineandpost.example",
  "littlecreek.example",
  "searchnotes.example",
  "domainwatch.example",
  "ranktools.example",
  "copperleaf.example",
  "buildindex.example",
];
function OverviewPanel({ word }: { word: Keyword }) {
  const s = useDemo();
  const trend = monthly(word, s.created);
  const results = [...otherSites].sort(
    (a, b) => hash(a + word.term) - hash(b + word.term),
  );
  if (word.position && word.position <= 7)
    results.splice(word.position - 1, 0, domain);
  return (
    <section
      className="o-panel o-overview o-thick o-cast demo-keyword"
      aria-labelledby="kw-title"
    >
      <div className="o-ov-main">
        <div className="o-ov-top">
          <div className="o-ov-head">
            <h2 id="kw-title">{word.term}</h2>
            <span className="o-tag">{word.intent}</span>
            <span className="o-grow" />
            <WordActions word={word} />
          </div>
          <KeywordMetrics word={word} />
        </div>
        <div className="o-trend-wrap">
          <div className="o-sub-head">
            <h3 className="o-sub-title">
              Monthly searches{" "}
              <span className="o-hint">{trendRange(trend)}</span>
            </h3>
          </div>
          <TrendChart
            trend={trend}
            label={"Monthly searches for " + word.term}
          />
        </div>
      </div>
      <div className="o-serp demo-serp">
        <div className="o-sub-head">
          <h3 className="o-sub-title">
            Top results{" "}
            <span className="o-hint">{s.preferences.seo.market}</span>
          </h3>
        </div>
        <ol>
          {results.slice(0, 7).map((site, i) => (
            <li key={site}>
              <span>{i + 1}</span>
              <button
                className="truncate"
                onClick={() => go("seo/domain?domain=" + site)}
                title={"Explore " + site}
              >
                {site}
              </button>
            </li>
          ))}
        </ol>
        {word.position && word.position > 7 && (
          <div className="demo-hint">
            {domain} ranks #{word.position}.
          </div>
        )}
      </div>
    </section>
  );
}

export function WordDetail({ word, route }: { word: Keyword; route: Route }) {
  const s = useDemo();
  const history = positions(word, s.created);
  const trend = monthly(word, s.created);
  return (
    <Detail
      title={word.term}
      description={word.intent + " · " + s.preferences.seo.market}
      onClose={() => route.setQuery({ kw: undefined })}
      actions={
        <>
          <WordActions word={word} />
          <Btn
            icon={<NotePencilIcon />}
            onClick={() => go(briefLink(word.term))}
          >
            Create brief
          </Btn>
        </>
      }
    >
      <section>
        <KeywordMetrics word={word} />
      </section>
      {word.page && (
        <section>
          <h3>Ranking page</h3>
          <Item
            title={domain + word.page}
            description="View landing page traffic in OpenAnalytics"
            onClick={() => go(address({ filters: { page: word.page } }))}
          />
        </section>
      )}
      <section>
        <h3>Position history</h3>
        {history.length ? (
          <>
            <div className="demo-tools">
              <span>Last 30 days</span>
              <Movement word={word} />
            </div>
            <div className="demo-ranks">
              {history.map((p) => (
                <span
                  key={p.date}
                  title={p.date + " · #" + p.position}
                  style={{
                    height:
                      Math.max(
                        7,
                        100 -
                          (p.position * 90) /
                            Math.max(...history.map((d) => d.position), 10),
                      ) + "%",
                  }}
                />
              ))}
            </div>
            <div className="demo-tools demo-hint">
              <span>Started at #{word.previous}</span>
              <span>Now #{word.position}</span>
            </div>
          </>
        ) : (
          <p className="demo-soft">
            This site doesn’t rank for this search in the demo data.
          </p>
        )}
      </section>
      <section>
        <h3>Monthly searches</h3>
        <TrendChart trend={trend} label={"Monthly searches for " + word.term} />
        <div className="demo-actions">
          <Btn
            icon={<MagnifyingGlassIcon />}
            onClick={() => searchKeywords(word.term)}
          >
            Research this keyword
          </Btn>
        </div>
      </section>
    </Detail>
  );
}

function KeywordTable({
  route,
  words,
  ranking = false,
  showSearch = false,
}: {
  route: Route;
  words: Keyword[];
  ranking?: boolean;
  showSearch?: boolean;
}) {
  const s = useDemo();
  const [selected, setSelected] = useState(new Set<string>());
  const [filter, setFilter] = useState(""),
    [intent, setIntent] = useState(""),
    [difficulty, setDifficulty] = useState("");
  const filtered = words.filter(
    (w) =>
      matches(filter, w.term, w.page) &&
      (!intent || w.intent === intent) &&
      (!difficulty || w.difficulty <= Number(difficulty)),
  );
  const chosen = filtered.filter((k) => selected.has(k.term));
  const saved = route.page === "saved";
  const position: Column<Keyword> = {
    id: "position",
    header: "Position",
    width: "84px",
    align: "end",
    cell: (w) => (w.position ? "#" + w.position : "—"),
    by: (w) => w.position ?? 101,
  };
  const volume: Column<Keyword> = {
    id: "volume",
    header: "Volume",
    width: "84px",
    align: "end",
    cell: (w) => count(w.volume),
    by: (w) => w.volume,
    help: "Estimated monthly searches",
  };
  const kd: Column<Keyword> = {
    id: "difficulty",
    header: "KD",
    width: "92px",
    align: "end",
    cell: (w) => <Difficulty value={w.difficulty} />,
    by: (w) => w.difficulty,
    help: "Keyword difficulty, out of 100",
    hideBelow: 460,
  };
  const columns: Column<Keyword>[] = [
    {
      id: "term",
      header: "Keyword",
      width: "minmax(0,1fr)",
      cell: (w) => (
        <span className="demo-keyword-term" title={w.term}>
          {w.term}
        </span>
      ),
      by: (w) => w.term,
    },
    ...(ranking
      ? [
          position,
          {
            id: "change",
            header: "Change",
            cell: (w: Keyword) => <Movement word={w} />,
            by: movement,
            width: "108px",
            hideBelow: 455,
          },
          { ...volume, hideBelow: 610 },
          { ...kd, hideBelow: 720 },
        ]
      : [volume, kd, { ...position, hideBelow: 590 }]),
    {
      id: "intent",
      header: "Intent",
      width: "130px",
      cell: (w) => <span className="demo-soft">{w.intent}</span>,
      by: (w) => w.intent,
      hideBelow: 855,
    },
    {
      id: "cpc",
      header: "CPC",
      cell: (w) => displayMoney(w.cpc, s.preferences.seo.currency, 2),
      align: "end",
      by: (w) => w.cpc,
      width: "87px",
      hideBelow: 970,
    },
  ];
  function bulk(key: "saved" | "tracked", remove = false) {
    mutateList(chosen, key, remove);
    setSelected(new Set());
  }
  return (
    <>
      <div className="demo-tools">
        {showSearch ? (
          <Search
            label="Filter keywords"
            value={filter}
            onChange={setFilter}
            keys
          />
        ) : (
          <h2 className="demo-subhead">
            Keyword ideas <span className="o-count">{filtered.length}</span>
          </h2>
        )}
        <div className="demo-actions">
          <Pick
            label="Search intent"
            items={[
              { value: "", label: "All intents" },
              ...new Set(words.map((w) => w.intent)),
            ]}
            value={intent}
            onChange={setIntent}
          />
          <Pick
            label="Keyword difficulty"
            items={[
              { value: "", label: "Any difficulty" },
              { value: "25", label: "KD ≤ 25" },
              { value: "45", label: "KD ≤ 45" },
              { value: "65", label: "KD ≤ 65" },
            ]}
            value={difficulty}
            onChange={setDifficulty}
          />
        </div>
      </div>
      {chosen.length > 0 && (
        <div className="demo-actions">
          {chosen.length} selected
          <Btn onClick={() => bulk("saved", saved)}>
            {saved ? "Remove from saved" : "Save keywords"}
          </Btn>
          <Btn onClick={() => bulk("tracked", ranking)}>
            {ranking ? "Stop tracking" : "Track keywords"}
          </Btn>
          <Btn variant="quiet" onClick={() => setSelected(new Set())}>
            Clear
          </Btn>
        </div>
      )}
      <Panel className="demo-clip">
        {filtered.length ? (
          <Grid<Keyword>
            label={ranking ? "Rankings" : "Keywords"}
            rows={filtered}
            getRowId={(w) => w.term}
            selection={{ selected, onChange: setSelected }}
            columns={columns}
            currentRowId={route.query.get("kw") ?? undefined}
            onRowOpen={(w) => route.setQuery({ kw: w.term }, false)}
            actionsVisible
            actionsWidth="44px"
            rowActions={(w) => {
              const on = s.saved.includes(w.term);
              return (
                <IconButton
                  label={(on ? "Unsave " : "Save ") + w.term}
                  aria-pressed={on}
                  onClick={(e) => {
                    e.stopPropagation();
                    mutateList([w], "saved", on);
                  }}
                >
                  <BookmarkSimpleIcon weight={on ? "fill" : "bold"} />
                </IconButton>
              );
            }}
          />
        ) : words.length ? (
          <Empty
            title="No matching keywords"
            reset={() => {
              setIntent("");
              setFilter("");
              setDifficulty("");
            }}
          />
        ) : (
          <Empty
            title={saved ? "No saved keywords" : "No tracked keywords"}
            action="Research keywords"
            reset={() => go("seo/keywords")}
          />
        )}
      </Panel>
    </>
  );
}
export function Research({ route }: { route: Route }) {
  const s = useDemo();
  const term =
    uniqueQuery(route.query.get("q") || initialQuery) || initialQuery;
  const [value, setValue] = useState(term);
  const words = research(s.keywords, term);
  const word = words.find((w) => w.term === route.query.get("kw"));
  return (
    <Page title="Keyword Research">
      <div className="demo-stack">
        <div className="demo-research">
          <Search
            wide
            keys
            label="Keywords"
            placeholder="Enter a keyword…"
            value={value}
            onChange={setValue}
            onSubmit={() => searchKeywords(value)}
          />
          <Btn
            variant="primary"
            disabled={!value.trim()}
            onClick={() => searchKeywords(value)}
          >
            Search
          </Btn>
        </div>
        <div className="demo-actions demo-recent">
          <span className="demo-hint">Recent</span>
          {s.searches.slice(0, 4).map((q) => (
            <button
              key={q}
              className="demo-link"
              onClick={() => {
                setValue(q);
                searchKeywords(q);
              }}
            >
              {q}
            </button>
          ))}
        </div>
      </div>
      <OverviewPanel word={words[0]} />
      <KeywordTable route={route} words={words} />
      {word && <WordDetail word={word} route={route} />}
    </Page>
  );
}
export function KeywordList({ route }: { route: Route }) {
  const s = useDemo();
  const [adding, setAdding] = useState(false);
  const ranking = route.page === "rank-tracking";
  const words = ranking
    ? rankTerms(s)
    : s.saved.map((t) => s.keywords.find((k) => k.term === t)!).filter(Boolean);
  const { current } = rankingStats(words);
  return (
    <Page
      title={ranking ? "Rank Tracking" : "Saved Keywords"}
      actions={
        <Btn
          variant="primary"
          icon={<PlusIcon />}
          onClick={() => setAdding(true)}
        >
          Add keywords
        </Btn>
      }
    >
      {ranking && (
        <Stats
          items={[
            { label: "Tracked keywords", value: words.length },
            { label: "In the top 3", value: current.top3 },
            { label: "In the top 10", value: current.top10 },
            {
              label: "Average position",
              value: current.mean ? current.mean.toFixed(1) : "—",
            },
          ]}
        />
      )}
      <KeywordTable route={route} words={words} ranking={ranking} showSearch />
      {adding && (
        <FormDialog
          title="Add keywords"
          description="Enter one per line or separate them with commas."
          save={ranking ? "Track keywords" : "Save keywords"}
          onClose={() => setAdding(false)}
          onSave={(form) => {
            const terms = [
              ...new Set(
                field(form, "terms")
                  .split(/[,\n]/)
                  .map(uniqueQuery)
                  .filter(Boolean),
              ),
            ];
            if (!terms.length) {
              toast.error("Enter a keyword");
              return;
            }
            mutateList(
              terms.map((t) => research(s.keywords, t)[0]),
              ranking ? "tracked" : "saved",
              false,
            );
            setAdding(false);
          }}
        >
          <Field label="Keywords">
            <textarea
              required
              autoFocus
              maxLength={1000}
              className="o-input"
              name="terms"
              rows={6}
              placeholder="open source keyword tracker"
            />
          </Field>
        </FormDialog>
      )}
    </Page>
  );
}
export function Opportunities({ route }: { route: Route }) {
  const s = useDemo();
  const [view, setView] = useState("Near page one");
  const terms = s.keywords
    .filter((k) =>
      view === "Near page one"
        ? opportunity(k)
        : view === "Low difficulty"
          ? k.difficulty <= 25 && k.position !== null
          : movement(k) < 0,
    )
    .sort((a, b) => b.volume - a.volume);
  return (
    <Page
      title="Opportunities"
      actions={
        <Pick
          label="Opportunity type"
          value={view}
          items={["Near page one", "Low difficulty", "Lost positions"]}
          onChange={setView}
        />
      }
    >
      <Section
        title={view}
        count={terms.length}
        description={
          view === "Near page one"
            ? "These searches rank between positions 11 and 20. Update the matching page to compete for the top ten."
            : view === "Lost positions"
              ? "These rankings fell over the past month. Check which pages need better answers."
              : "These searches have a keyword difficulty of 25 or less."
        }
        flush
      >
        {terms.map((k) => (
          <div className="demo-report" key={k.term}>
            <Item
              title={k.term}
              description={
                "#" +
                k.position +
                " · " +
                count(k.volume) +
                " monthly searches · " +
                k.page
              }
              meta={<Movement word={k} />}
              onClick={() => route.setQuery({ kw: k.term }, false)}
            />
            <Btn size="sm" onClick={() => go(briefLink(k.term))}>
              Create brief
            </Btn>
          </div>
        ))}
      </Section>
    </Page>
  );
}
