import { useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";
import {
  github,
  key,
  release,
  url,
  type Entry,
  type Published,
  type Queue,
} from "./catalog";
import { Summary } from "./summary";

type Decision = "approve" | "changes" | "reject" | "unlist";
async function queue(body?: object) {
  const res = await fetch(
    "/explore/admin/queue",
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  if (!res.headers.get("content-type")?.includes("application/json"))
    throw Error("Reload this page to sign in again.");
  const data = (await res.json()) as Queue & { error?: string };
  if (!res.ok) throw Error(data.error || "Could not load reviews.");
  return data;
}
const checks = [
  "I reviewed the source, dependencies and requested access.",
  "The listing accurately describes the project, setup and costs.",
];
function ReviewCard({
  entry,
  busy,
  decide,
  update,
}: {
  entry: Entry;
  busy: boolean;
  decide: (action: Decision, note: string) => void;
  update: boolean;
}) {
  const [note, setNote] = useState("");
  const [confirmed, confirm] = useState<boolean[]>([]);
  const { item, review } = entry;
  const root = "https://github.com/" + item.repo;
  const tree = root + "/tree/" + review.commit;
  return (
    <article className="xp-box xp-review" id={entry.revision}>
      <small>
        {update ? "Proposed update" : "New submission"} ·{" "}
        {new Date(entry.submitted).toLocaleDateString()}
      </small>
      <Summary item={item} privateImage />
      {item.compatible && <p>Works with {item.compatible}</p>}
      {entry.contact && <p>Private contact · {entry.contact}</p>}
      <section>
        <h3>
          <ShieldCheck size={18} /> Repository checks
        </h3>
        <p>
          <CheckCircle2 size={16} /> Public repository · {review.license} ·{" "}
          {item.kind === "apps"
            ? "README and release asset found"
            : "Skill instructions and metadata found"}
        </p>
        <div className="xp-actions">
          <a href={tree} target="_blank" rel="noreferrer">
            {item.repo} at {review.commit.slice(0, 8)} ↗
          </a>
          {item.kind === "apps" ? (
            <>
              <a href={release(item)} target="_blank" rel="noreferrer">
                Release ↗
              </a>
              <a
                href={root + "/blob/" + review.commit + "/everyapp.config.ts"}
                target="_blank"
                rel="noreferrer"
              >
                App permissions ↗
              </a>
              <a
                href={root + "/blob/" + review.commit + "/package.json"}
                target="_blank"
                rel="noreferrer"
              >
                Dependencies ↗
              </a>
            </>
          ) : (
            <a href={github(item)} target="_blank" rel="noreferrer">
              Read SKILL.md ↗
            </a>
          )}
        </div>
        {review.digest && <small>Release asset · {review.digest}</small>}
        <h3>
          <TriangleAlert size={18} /> What to inspect
        </h3>
        <p>
          Pattern checks cover{" "}
          {item.kind === "apps"
            ? "the root configuration and package manifest"
            : "SKILL.md"}
          . Inspect the source yourself before approving.
        </p>
        {review.signals.length ? (
          <ul>
            {review.signals.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        ) : (
          <p>No matching patterns found.</p>
        )}
      </section>
      {checks.map((text, i) => (
        <label key={text}>
          <input
            type="checkbox"
            checked={!!confirmed[i]}
            onChange={(e) => {
              const next = [...confirmed];
              next[i] = e.target.checked;
              confirm(next);
            }}
          />
          {text}
        </label>
      ))}
      <label className="xp-feedback">
        Feedback for the submitter
        <textarea
          maxLength={500}
          value={note}
          placeholder="Required to request changes or reject"
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="xp-actions">
        <button
          className="solid"
          disabled={busy || !checks.every((_, i) => confirmed[i])}
          onClick={() => decide("approve", "")}
        >
          Approve and publish
        </button>
        <button
          className="outline-button"
          disabled={busy || !note.trim()}
          onClick={() => decide("changes", note)}
        >
          Request changes
        </button>
        <button
          className="outline-button"
          disabled={busy || !note.trim()}
          onClick={() => decide("reject", note)}
        >
          Reject
        </button>
      </div>
    </article>
  );
}

export function Admin() {
  const [data, update] = useState<Queue>();
  const [tab, select] = useState<"Pending" | "Published" | "History">(
    "Pending",
  );
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const [message, tell] = useState("");
  async function refresh(row?: Published, action?: Decision, note = "") {
    if (
      action === "unlist" &&
      !window.confirm("Remove this listing from Explore?")
    )
      return;
    wait(true);
    warn("");
    tell("");
    try {
      if (row && action) {
        await queue({
          ...row.item,
          action,
          revision: row.revision,
          note,
          reviewed: action === "approve" ? true : undefined,
        });
        tell(
          {
            approve: "Published",
            unlist: "Unlisted",
            reject: "Rejected",
            changes: "Changes requested",
          }[action] +
            " · " +
            row.item.name,
        );
      }
      update(await queue());
    } catch (e) {
      warn(e instanceof Error ? e.message : "Could not complete this request.");
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (data && window.location.hash)
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
  }, [data]);
  const pending = data?.submissions.filter((r) => r.status === "pending") ?? [];
  const history = data?.submissions.filter((r) => r.status !== "pending") ?? [];
  return (
    <div className="xp-admin">
      <div className="xp-row">
        <div>
          <small>Private · Explore</small>
          <h1>Review listings</h1>
        </div>
        <button
          className="outline-button"
          onClick={() => refresh()}
          disabled={busy}
        >
          <RefreshCw size={15} />
          Refresh
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {data && !data.notifications && (
        <p className="xp-notice">
          Slack is disconnected. New submissions still appear here.
        </p>
      )}
      {data?.notifications && data.delayed > 0 && (
        <p>{data.delayed} Slack notifications waiting for delivery.</p>
      )}
      <div className="xp-tabs">
        {(["Pending", "Published", "History"] as const).map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => select(t)}>
            {t}{" "}
            {t === "Pending"
              ? pending.length
              : t === "Published"
                ? data?.published.length
                : history.length}
          </button>
        ))}
      </div>
      {!data ? (
        busy && <p>Loading queue…</p>
      ) : tab === "Pending" ? (
        pending.length ? (
          pending.map((row) => (
            <ReviewCard
              key={row.revision}
              entry={row}
              busy={busy}
              update={data.published.some((p) => key(p.item) === key(row.item))}
              decide={(action, note) => refresh(row, action, note)}
            />
          ))
        ) : (
          <div className="xp-box">No submissions waiting for review.</div>
        )
      ) : tab === "Published" ? (
        data.published.map((row) => (
          <article className="xp-box xp-row" key={key(row.item)}>
            <div>
              <a href={url(row.item)}>
                {row.item.name} <ExternalLink size={14} />
              </a>
              <small>
                {row.item.repo} · {row.item.kind}
              </small>
            </div>
            <button
              className="outline-button"
              disabled={busy}
              onClick={() => refresh(row, "unlist")}
            >
              Unlist
            </button>
          </article>
        ))
      ) : history.length ? (
        history.map((r) => (
          <article className="xp-box" key={r.revision}>
            <small>
              {r.status === "changes" ? "Changes requested" : r.status} ·{" "}
              {r.item.repo}
            </small>
            <h3>{r.item.name}</h3>
            {r.note && <p>{r.note}</p>}
          </article>
        ))
      ) : (
        <div className="xp-box">No reviews yet.</div>
      )}
    </div>
  );
}
