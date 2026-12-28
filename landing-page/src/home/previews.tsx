import { useState } from "react";
import { ChevronDown, PenLine } from "lucide-react";
import type { Starter } from "./apps";

// All the sample apps use the same fictional studio and clients. Changes
// here stay in this dialog. No app credentials or business data are needed.
function Switch({
  options,
  value,
  select,
  label,
}: {
  options: string[];
  value: number;
  select: (index: number) => void;
  label: string;
}) {
  return (
    <div className="demo-switch" role="group" aria-label={label}>
      {options.map((text, i) => (
        <button
          type="button"
          key={text}
          aria-pressed={value === i}
          onClick={() => select(i)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const deals = [
  {
    name: "Meridian",
    stage: "Won",
    value: "$28,000",
    next: "Review the launch checklist with Jess.",
    due: "Tomorrow",
  },
  {
    name: "Northstar",
    stage: "Proposal",
    value: "$16,500",
    next: "Send a revised proposal.",
    due: "Overdue",
  },
  {
    name: "Strata",
    stage: "In review",
    value: "$45,000",
    next: "Book a prototype review.",
    due: "Today",
  },
];
const byDueDate = [deals[1], deals[2], deals[0]];

function Deals({ custom }: { custom: boolean }) {
  const [open, setOpen] = useState<string | null>(deals[0].name);
  const rows = custom ? byDueDate : deals;
  return (
    <div className="demo-sales">
      <div className="demo-deal demo-labels">
        <span>Company</span>
        <span>Stage</span>
        <span>Value</span>
      </div>
      {rows.map(({ name, stage, value, next, due }) => {
        const columns = (
          <>
            <strong>{name}</strong>
            <span>{stage}</span>
            <span>{value}</span>
          </>
        );
        return (
          <div key={name} className="demo-deal-line">
            {custom ? (
              <div className="demo-deal">{columns}</div>
            ) : (
              <button
                type="button"
                className="demo-deal"
                aria-expanded={name === open}
                onClick={() => setOpen(name === open ? null : name)}
              >
                {columns}
                <ChevronDown aria-hidden="true" size={15} />
              </button>
            )}
            {(custom || name === open) && (
              <p>
                <strong data-late={due === "Overdue"}>{due}</strong> {next}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Sales() {
  const [view, setView] = useState(0);
  return (
    <>
      <div className="demo-top">
        <strong>Try a customization</strong>
        <Switch
          label="Sales view"
          options={["Original", "Overdue first"]}
          value={view}
          select={setView}
        />
      </div>
      <div className="demo-pages">
        <div aria-hidden={view !== 0}>
          <Deals custom={false} />
        </div>
        <div aria-hidden={view !== 1}>
          <Deals custom />
        </div>
      </div>
    </>
  );
}

function Meeting() {
  const [page, setPage] = useState(0);
  return (
    <>
      <div className="demo-top">
        <strong>Meridian launch</strong>
        <Switch
          label="Meeting view"
          options={["AI notes", "Transcript"]}
          value={page}
          select={setPage}
        />
      </div>
      <div className="demo-pages">
        <div className="demo-notes" aria-hidden={page !== 0}>
          <strong>Decision</strong>
          <p>
            Meridian approved the site. The store opens on Wednesday after a
            final checkout test.
          </p>
          <strong>Next steps</strong>
          <label>
            <input type="checkbox" /> Review product copy with Jess
          </label>
          <label>
            <input type="checkbox" /> Test checkout on mobile
          </label>
        </div>
        <div className="demo-notes" aria-hidden={page !== 1}>
          <strong>Nia · 04:20</strong>
          <p>The site looks great. Could we open the store on Wednesday?</p>
          <strong>Jess · 04:36</strong>
          <p>
            Yes. I’ll review the product copy today and have Eli test checkout
            on mobile.
          </p>
        </div>
      </div>
    </>
  );
}

const email = [
  [
    "Meridian",
    "Ready to launch",
    "We’ve signed off on the new site. Can we launch the store next Wednesday?",
    "Wednesday works. I’ll share the launch checklist so we can agree on who’s doing what.",
  ],
  [
    "Northstar",
    "Identity proposal",
    "Could we see the cost of doing the brand guidelines first?",
    "Of course. I’ll send a revised proposal today with that option broken out.",
  ],
  [
    "Strata",
    "Prototype review",
    "Is Thursday morning still a good time for the first review?",
    "Yes, let’s meet at ten. I’ll send the prototype a day ahead.",
  ],
];
const messages = [
  [
    "Slack",
    "Jess · Launch",
    "Meridian has approved the site. I’ll check the final copy today.",
  ],
  [
    "Instagram",
    "Offset · Direct message",
    "We’re launching a new collection. Is the studio accepting projects for spring?",
  ],
  [
    "Discord",
    "Eli · Studio",
    "The new case study is ready for a design review.",
  ],
  [
    "X",
    "Layer · Direct message",
    "We’d love to feature your studio in our newsletter.",
  ],
];
function Inbox({ social = false }: { social?: boolean }) {
  const [page, setPage] = useState(0);
  const items = social ? messages : email;
  return (
    <>
      <Switch
        label={social ? "Channel" : "Sender"}
        options={items.map(([from]) => from)}
        value={page}
        select={setPage}
      />
      <div className="demo-pages">
        {items.map(([from, subject, body, draft], i) => (
          <div className="demo-notes" key={from} aria-hidden={page !== i}>
            <strong>{subject}</strong>
            <p>{body}</p>
            {draft && (
              <div className="sample-note">
                <strong>
                  <PenLine size={14} aria-hidden="true" />
                  AI draft for review
                </strong>
                <p>{draft}</p>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  );
}

const sources = [
  {
    name: "Last 7 days",
    data: [
      ["Search", 1326],
      ["Direct", 815],
      ["Newsletter", 409],
      ["Social", 228],
    ],
  },
  {
    name: "Last 30 days",
    data: [
      ["Search", 4296],
      ["Direct", 3411],
      ["Social", 1892],
      ["Newsletter", 1166],
    ],
  },
] as const;
function Traffic() {
  const [period, setPeriod] = useState(0);
  const { data } = sources[period];
  const total = data.reduce((n, [, count]) => n + count, 0);
  const number = new Intl.NumberFormat("en-US");
  return (
    <>
      <div className="demo-top">
        <strong>{number.format(total)} visitors</strong>
        <Switch
          label="Period"
          options={sources.map((s) => s.name)}
          value={period}
          select={setPeriod}
        />
      </div>
      <ul className="sample-traffic">
        {data.map(([source, count]) => (
          <li key={source}>
            <span>{source}</span>
            <span className="bar" aria-hidden="true">
              <span style={{ width: `${(100 * count) / data[0][1]}%` }} />
            </span>
            <span>{number.format(count)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
const events = [
  ["Page viewed", 5840],
  ["Product viewed", 2790],
  ["Checkout started", 1120],
  ["Order completed", 806],
] as const;
const errors = [
  ["Payment timed out", 15, "2 hours ago"],
  ["Discount code not found", 6, "Yesterday"],
  ["Unable to load delivery dates", 2, "3 days ago"],
] as const;
function Product() {
  const [page, setPage] = useState(0);
  return (
    <>
      <div className="demo-top">
        <strong>Meridian store</strong>
        <Switch
          label="Product view"
          options={["Top events", "Open errors"]}
          value={page}
          select={setPage}
        />
      </div>
      <div className="demo-pages">
        <div aria-hidden={page !== 0}>
          <ul className="sample-traffic sample-events">
            {events.map(([name, count]) => (
              <li key={name}>
                <span>{name}</span>
                <span className="bar" aria-hidden="true">
                  <span style={{ width: `${(100 * count) / events[0][1]}%` }} />
                </span>
                <span>{count.toLocaleString("en-US")}</span>
              </li>
            ))}
          </ul>
        </div>
        <div aria-hidden={page !== 1}>
          <table className="sample-seo">
            <thead>
              <tr>
                <th>Error</th>
                <th>Count</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {errors.map(([name, count, seen]) => (
                <tr key={name}>
                  <td>{name}</td>
                  <td>{count}</td>
                  <td>{seen}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
const rankings: [string, number, number][] = [
  ["brand identity studio", 4400, 3],
  ["product design agency", 9900, 5],
  ["ecommerce design", 12100, 8],
  ["web design studio", 3600, 12],
];
function Rankings() {
  const [sort, setSort] = useState(0);
  const rows =
    sort === 0 ? rankings : [...rankings].sort((a, b) => b[1] - a[1]);
  return (
    <>
      <div className="demo-top">
        <strong className="sample-domain">forma.example</strong>
        <Switch
          label="Sort keywords"
          options={["Best rank", "Most searches"]}
          value={sort}
          select={setSort}
        />
      </div>
      <table className="sample-seo">
        <thead>
          <tr>
            <th>Keyword</th>
            <th>Searches / mo</th>
            <th>Rank</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([term, count, rank]) => (
            <tr key={term}>
              <td>{term}</td>
              <td>{count.toLocaleString("en-US")}</td>
              <td>{rank}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function AppPreview({ id }: { id: Starter["id"] }) {
  switch (id) {
    case "crm":
      return <Sales />;
    case "scribe":
      return <Meeting />;
    case "mail":
      return <Inbox />;
    case "log":
      return <Inbox social />;
    case "analytics":
      return <Traffic />;
    case "hawk":
      return <Product />;
    case "seo":
      return <Rankings />;
  }
}
