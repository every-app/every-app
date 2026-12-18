import { ArrowRight, ChevronDown } from "lucide-react";
import { Print } from "../home/print";
import { useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { source, url, type Entry, type Listing, type Source } from "./catalog";
type Status = Pick<Entry, "status" | "note" | "item">;
async function api<T>(body: object, path = "listing"): Promise<T> {
  const res = await fetch("/api/explore/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(result.error || "Please try again.");
  return result;
}
async function screenshot(file: File) {
  if (
    file.size > 9000000 ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
  )
    throw Error("Choose a PNG, JPEG or WebP under 9 MB.");
  const img = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
  canvas.width = img.width * scale;
  canvas.height = img.height * scale;
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  const image = canvas.toDataURL("image/webp", 0.8);
  if (!image.startsWith("data:image/webp;") || image.length > 480000)
    throw Error("Choose a smaller image.");
  return image;
}

export function Publishing({
  items,
  status,
}: {
  items: Listing[];
  status: boolean;
}) {
  const { type } = useSearch({ from: "/explore/$" });
  const [kind, choose] = useState<Source["kind"]>(type ?? "apps");
  const [revising, revise] = useState(false);
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const [ticket, setTicket] = useState<Status>();
  const [copied, copy] = useState(false);
  async function run(work: () => Promise<void>) {
    wait(true);
    warn("");
    try {
      await work();
    } catch (e) {
      warn(e instanceof Error ? e.message : "Please try again.");
    } finally {
      wait(false);
    }
  }
  function receipt() {
    return window.location.hash.slice(1);
  }
  useEffect(() => {
    if (!status) return;
    const load = () => {
      revise(false);
      setTicket(undefined);
      copy(false);
      void run(async () =>
        setTicket(await api<Status>({ receipt: receipt() }, "status")),
      );
    };
    load();
    window.addEventListener("hashchange", load);
    return () => window.removeEventListener("hashchange", load);
  }, [status]);
  const previous = revising ? ticket?.item : undefined;
  const skill = (previous?.kind ?? kind) === "skills";
  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const repo = value("repo");
    const path = repo
      .replace(/^https:\/\/github\.com\//i, "")
      .replace(/\/$/, "")
      .replace(/\.git$/, "");
    const linked = skill
      ? path.match(/^([^/]+\/[^/]+)\/(?:blob|tree)\/[^/]+\/(.+)$/)
      : null;
    const result = source.safeParse(
      previous ?? {
        kind,
        repo: linked?.[1] ?? path,
        folder: skill
          ? (linked?.[2] ?? value("folder"))
              .replace(/(^|\/)SKILL\.md$/, "")
              .replace(/\/$/, "")
          : "",
      },
    );
    if (!result.success) throw Error(result.error.issues[0].message);
    if (value("description").length < 10)
      throw Error("Describe what it does in at least 10 characters.");
    const file = data.get("image");
    const saved = await api<{ receipt: string }>({
      ...result.data,
      description: value("description"),
      name: value("name") || undefined,
      category: value("category") || undefined,
      needs: value("needs") || undefined,
      compatible: value("compatible"),
      example: value("example"),
      contact: value("contact") || undefined,
      image:
        file instanceof File && file.size ? await screenshot(file) : undefined,
      action: "submit",
      receipt: previous ? receipt() : undefined,
    });
    if (previous) window.location.reload();
    else window.location.replace("/explore/status#" + saved.receipt);
  }

  return (
    <div className={status ? "xp-form" : "xp-form xp-import"}>
      <header>
        <h1>
          {previous
            ? "Revise submission"
            : status
              ? "Submission status"
              : skill
                ? "Share a skill"
                : "Share an app"}
        </h1>
        {!status && (
          <>
            <p className="market-lead">
              Share a project you made or one you love. No account needed.
            </p>
            <Print id="build" />
          </>
        )}
      </header>
      {status && !previous ? (
        <>
          {error && <p role="alert">{error}</p>}
          {busy && <p role="status">Loading submission…</p>}
          {ticket && (
            <article className="xp-box">
              <small>{ticket.item.repo}</small>
              <h2>{ticket.item.name}</h2>
              <p>
                {
                  {
                    pending:
                      "In review. We’ll check the source and listing before anything appears on Explore.",
                    listed: "Approved and listed on Explore.",
                    rejected: "This submission wasn’t accepted.",
                    changes:
                      "The reviewer requested changes. Update the listing and attach any screenshot again.",
                    unlisted: "This version is no longer listed.",
                  }[ticket.status]
                }
              </p>
              {ticket.note && <blockquote>{ticket.note}</blockquote>}
              {ticket.status === "listed" && (
                <a href={url(ticket.item)}>View listing ↗</a>
              )}
              {ticket.status === "changes" && (
                <button
                  className="solid"
                  disabled={busy}
                  onClick={() => revise(true)}
                >
                  Revise submission
                </button>
              )}
              <p className="xp-notice">
                Save this private link to see feedback. Anyone with the link can
                see the submission and respond to change requests. It expires 30
                days after the review.
              </p>
              <div className="xp-actions">
                <button
                  className="outline-button"
                  onClick={() =>
                    run(async () => {
                      await navigator.clipboard.writeText(window.location.href);
                      copy(true);
                    })
                  }
                >
                  {copied ? "Link copied" : "Copy private link"}
                </button>
                <a href="/explore/submit">Share another listing</a>
              </div>
            </article>
          )}
        </>
      ) : (
        <div className={previous ? undefined : "xp-columns"}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              void run(() => submit(form));
            }}
          >
            {previous ? (
              <p>
                {previous.repo} {previous.folder}
              </p>
            ) : (
              <div
                className="xp-tabs"
                role="tablist"
                aria-label="Listing type"
                onKeyDown={(event) => {
                  const tabs =
                    event.currentTarget.querySelectorAll<HTMLButtonElement>(
                      '[role="tab"]',
                    );
                  let next;
                  switch (event.key) {
                    case "ArrowLeft":
                    case "ArrowRight":
                      next = tabs[skill ? 0 : 1];
                      break;
                    case "Home":
                      next = tabs[0];
                      break;
                    case "End":
                      next = tabs[1];
                      break;
                    default:
                      return;
                  }
                  event.preventDefault();
                  next.focus();
                  next.click();
                }}
              >
                {(["apps", "skills"] as const).map((t) => (
                  <button
                    type="button"
                    role="tab"
                    key={t}
                    id={`listing-${t}`}
                    aria-controls="listing-fields"
                    aria-selected={kind === t}
                    tabIndex={kind === t ? 0 : -1}
                    disabled={busy}
                    onClick={() => {
                      choose(t);
                      warn("");
                    }}
                  >
                    {t === "apps" ? "App" : "Skill"}
                  </button>
                ))}
              </div>
            )}
            <div
              id="listing-fields"
              role={previous ? undefined : "tabpanel"}
              aria-labelledby={previous ? undefined : "listing-" + kind}
            >
              {!previous && (
                <label>
                  {skill
                    ? "GitHub repository or SKILL.md link"
                    : "GitHub repository"}
                  <input
                    required
                    name="repo"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="https://github.com/you/project"
                  />
                </label>
              )}
              <label>
                What does it do?
                <textarea
                  name="description"
                  required
                  minLength={10}
                  maxLength={500}
                  defaultValue={previous?.description}
                  placeholder={
                    skill
                      ? "Describe when someone would use this skill."
                      : "Describe what someone can do with this app."
                  }
                />
              </label>
              <details key={skill ? "skills" : "apps"} open={!!previous}>
                <summary>
                  More details (optional){" "}
                  <ChevronDown size={18} aria-hidden="true" />
                </summary>
                {skill && !previous && (
                  <label>
                    Skill path
                    <input
                      name="folder"
                      placeholder="skills/my-skill/SKILL.md"
                    />
                    <small>
                      Leave blank for a direct link or a skill at the repository
                      root.
                    </small>
                  </label>
                )}
                <label>
                  Name
                  <input
                    name="name"
                    maxLength={70}
                    defaultValue={previous?.name}
                    placeholder="Defaults to the project name"
                  />
                </label>
                <label>
                  Category
                  <input
                    name="category"
                    minLength={2}
                    maxLength={36}
                    defaultValue={previous?.category}
                  />
                </label>
                <label>
                  Setup and costs
                  <textarea
                    name="needs"
                    maxLength={300}
                    defaultValue={previous?.needs}
                  />
                </label>
                {skill && (
                  <>
                    <label>
                      Works with
                      <select
                        name="compatible"
                        defaultValue={previous?.compatible}
                      >
                        <option value="">Any app</option>
                        {items
                          .filter((i) => i.kind === "apps")
                          .map((i) => (
                            <option key={i.repo} value={i.repo}>
                              {i.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Example prompt
                      <textarea
                        name="example"
                        maxLength={300}
                        defaultValue={previous?.example}
                      />
                    </label>
                  </>
                )}
                <label>
                  Contact email
                  <input
                    name="contact"
                    type="email"
                    autoComplete="email"
                    maxLength={254}
                  />
                  <small>Only reviewers see this.</small>
                </label>
                <label>
                  Screenshot
                  <input
                    name="image"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                  />
                </label>
              </details>
              {error && <p role="alert">{error}</p>}
              <div className="xp-actions">
                <button className="solid" disabled={busy}>
                  {busy ? "Submitting…" : "Submit for review"}{" "}
                  <ArrowRight size={16} />
                </button>
                {previous && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      revise(false);
                      warn("");
                    }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          </form>
          {!previous && (
            <aside>
              <h2>What happens next</h2>
              <p>
                Your submission goes straight to the review queue. Save your
                private link to check the status and respond to feedback.
              </p>
              <h2>Before we publish</h2>
              <p>
                We’ll check the open source license and{" "}
                {skill
                  ? "the instructions in SKILL.md."
                  : "look for a README and an EveryApp release."}
              </p>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
