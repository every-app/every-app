import { ArrowRight } from "lucide-react";
import { Print } from "../home/print";
import { useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { source, url, type Entry, type Listing, type Source } from "./catalog";
import { Summary } from "./summary";
type Preview = Pick<Listing, "version" | "name" | "description">;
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
  const [repo, setRepo] = useState("");
  const [folder, setFolder] = useState("");
  const [contact, setContact] = useState("");
  const [draft, edit] = useState<Listing>();
  const [preview, show] = useState(false);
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
      edit(undefined);
      setTicket(undefined);
      show(false);
      copy(false);
      void run(async () =>
        setTicket(await api<Status>({ receipt: receipt() }, "status")),
      );
    };
    load();
    window.addEventListener("hashchange", load);
    return () => window.removeEventListener("hashchange", load);
  }, [status]);
  async function start(s: Source, previous?: Listing) {
    const meta = await api<Preview>({ ...s, action: "preview" });
    edit({
      ...s,
      name: meta.name,
      description: meta.description,
      category: "",
      needs: "",
      compatible: "",
      example: "",
      published: 0,
      ...previous,
      version: meta.version,
    });
    show(false);
    window.scrollTo(0, 0);
  }
  function input(
    field: "description" | "name" | "category" | "needs" | "example",
    label: string,
    max: number,
    min = 1,
  ) {
    const attrs = {
      value: draft![field],
      required: min > 0,
      minLength: min,
      maxLength: max,
      onChange: (
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
      ) => edit({ ...draft!, [field]: e.target.value }),
    };
    return (
      <label>
        {label}
        {max > 80 ? <textarea {...attrs} /> : <input {...attrs} />}
      </label>
    );
  }

  const importing = !draft && !status;
  const skill = kind === "skills";
  return (
    <div className={importing ? "xp-form xp-import" : "xp-form"}>
      <header>
        <h1>
          {draft
            ? preview
              ? "Preview listing"
              : "Listing details"
            : status
              ? "Submission status"
              : skill
                ? "Share a skill"
                : "Share an app"}
        </h1>
        {importing && (
          <>
            <p className="market-lead">
              Recommend {skill ? "a skill" : "an app"} you made or one you love.
              No account needed.
            </p>
            <Print id="build" />
          </>
        )}
      </header>
      {error && !importing && <p role="alert">{error}</p>}
      {busy && !importing && (
        <p className="xp-working" role="status">
          Working…
        </p>
      )}
      {status && !draft ? (
        ticket && (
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
                onClick={() =>
                  run(() => start(source.parse(ticket.item), ticket.item))
                }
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
        )
      ) : !draft ? (
        <div className="xp-columns">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                const path = repo
                  .trim()
                  .replace(/^https:\/\/github\.com\//i, "")
                  .replace(/\/$/, "")
                  .replace(/\.git$/, "");
                const linked =
                  kind === "skills"
                    ? path.match(/^([^/]+\/[^/]+)\/(?:blob|tree)\/[^/]+\/(.+)$/)
                    : null;
                const result = source.safeParse({
                  kind,
                  repo: linked?.[1] ?? path,
                  folder:
                    kind === "skills"
                      ? (linked?.[2] ?? folder)
                          .trim()
                          .replace(/(^|\/)SKILL\.md$/, "")
                          .replace(/\/$/, "")
                      : "",
                });
                if (!result.success)
                  throw Error(result.error.issues[0].message);
                await start(result.data);
              });
            }}
          >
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
            <div
              id="listing-fields"
              role="tabpanel"
              aria-labelledby={`listing-${kind}`}
            >
              <label>
                {skill
                  ? "GitHub repository or SKILL.md link"
                  : "GitHub repository"}
                <input
                  required
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="https://github.com/you/project"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                />
              </label>
              {kind === "skills" && (
                <label>
                  Skill path (optional)
                  <input
                    placeholder="skills/my-skill/SKILL.md"
                    value={folder}
                    onChange={(e) => setFolder(e.target.value)}
                  />
                  <small>
                    Leave blank for a direct link or a skill at the repository
                    root.
                  </small>
                </label>
              )}
              {error && <p role="alert">{error}</p>}
              <button className="solid" disabled={busy}>
                {busy ? "Importing…" : "Import from GitHub"}{" "}
                <ArrowRight size={16} />
              </button>
            </div>
          </form>
          <aside>
            <h2>What you’ll need</h2>
            <p>
              {skill
                ? "A public GitHub repository with an open source license and a SKILL.md file on the default branch."
                : "A public GitHub repository with an open source license, a README and an EveryApp release."}
            </p>
            <h2>What happens next</h2>
            <p>
              You’ll edit and preview your listing before submitting it. We
              review every listing before it appears on Explore.
            </p>
          </aside>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();

            if (!preview) {
              void run(async () => {
                const meta = await api<Preview>({
                  ...source.parse(draft),
                  action: "preview",
                });
                edit({ ...draft, version: meta.version });
                show(true);
                window.scrollTo(0, 0);
              });
              return;
            }
            void run(async () => {
              const result = await api<{ receipt: string }>({
                ...draft,
                contact: contact.trim() || undefined,
                action: "submit",
                receipt: status ? receipt() : undefined,
              });
              if (status) window.location.reload();
              else window.location.replace("/explore/status#" + result.receipt);
            });
          }}
        >
          {preview ? (
            <article className="xp-box">
              <Summary item={draft} />
            </article>
          ) : (
            <>
              <p>
                {draft.repo} {draft.folder}
              </p>
              {input("name", "Name", 70)}
              {input("description", "What does it do?", 500, 10)}
              {input("category", "Category", 36, 2)}
              {input("needs", "Setup needs and third-party costs", 300)}
              {draft.kind === "skills" && (
                <>
                  <label>
                    Works with
                    <select
                      value={draft.compatible}
                      onChange={(e) =>
                        edit({ ...draft, compatible: e.target.value })
                      }
                    >
                      <option value="">Any app</option>
                      {items
                        .filter((i) => i.kind === "apps")
                        .map((i) => (
                          <option value={i.repo} key={i.repo}>
                            {i.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  {input("example", "Example prompt (optional)", 300, 0)}
                </>
              )}
              <label>
                Contact email (optional)
                <input
                  type="email"
                  autoComplete="email"
                  value={contact}
                  maxLength={254}
                  onChange={(e) => setContact(e.target.value)}
                />
                <small>
                  Only reviewers see this. Save your status link to check for
                  feedback.
                </small>
              </label>
              <label>
                Screenshot (optional)
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f)
                      void run(async () =>
                        edit({ ...draft, image: await screenshot(f) }),
                      );
                  }}
                />
              </label>
              {draft.image && (
                <button
                  type="button"
                  onClick={() => edit({ ...draft, image: undefined })}
                >
                  Remove screenshot
                </button>
              )}
            </>
          )}

          {preview && (
            <p>
              We’ll credit {draft.repo.split("/")[0]} on the public listing.
              Your email stays private.
            </p>
          )}
          <div className="xp-actions">
            <button disabled={busy} className="solid">
              {preview ? "Submit for review" : "Preview listing"}
            </button>
            {preview && (
              <button
                type="button"
                onClick={() => {
                  show(false);
                  window.scrollTo(0, 0);
                }}
              >
                Edit
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                edit(undefined);
                warn("");
                setContact("");
                window.scrollTo(0, 0);
                show(false);
              }}
            >
              {status ? "Cancel" : "Start over"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
