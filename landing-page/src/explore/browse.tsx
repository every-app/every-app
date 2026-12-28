import { track } from "@/lib/analytics";
import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Clipboard,
  Plus,
  Search,
  Share2,
  X,
} from "lucide-react";
import { GatewayLink, PublicLayout, type Open } from "../home/layout";
import { appCatalog, findApps, starterFor } from "../home/apps";
import { byline, Emblem } from "./summary";
import {
  byEveryApp,
  github,
  install,
  key,
  matches,
  related,
  release,
  terminalOnly,
  url,
  type Listing,
} from "./catalog";
import "./browse.css";

function Copy({
  value,
  label,
  installApp,
}: {
  value: string;
  label: string;
  installApp?: string;
}) {
  const [status, set] = useState<"idle" | "copied" | "manual">("idle");
  const link = label === "Copy link";
  function content() {
    if (!link) return value;
    const origin = /^https?:$/.test(window.location.protocol)
      ? window.location.origin
      : "https://everyapp.com";
    return new URL(value, origin).href;
  }
  if (status === "manual") {
    return (
      <label className="market-manual">
        Select and copy{" "}
        {link
          ? "this link"
          : label === "Copy example"
            ? "this example"
            : "this command"}
        <input
          type="text"
          readOnly
          autoFocus
          aria-label={
            link
              ? "Listing link"
              : label === "Copy example"
                ? "Example"
                : "Install command"
          }
          onFocus={(e) => e.currentTarget.select()}
          value={content()}
        />
      </label>
    );
  }
  return (
    <button
      type="button"
      aria-live="polite"
      className={label === "Copy command" ? "outline-button" : "text-link"}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(content());
          if (installApp)
            track("prompt_or_command_copied", {
              type: "install",
              source: "listing",
              app: installApp,
            });
          set("copied");
          setTimeout(() => set("idle"), 2500);
        } catch {
          set("manual");
        }
      }}
    >
      {status === "copied" ? (
        <Check size={15} />
      ) : link ? (
        <Share2 size={15} />
      ) : (
        <Clipboard size={15} />
      )}
      {status === "copied" ? "Copied" : label}
    </button>
  );
}

function Install({ item }: { item: Listing }) {
  const [gateway, set] = useState("");
  const [open, toggle] = useState(false);
  const [error, warn] = useState(false);
  if (terminalOnly(item)) {
    return (
      <>
        <p>
          {item.name} installs from your terminal. You need everyapp 0.5.2 or
          newer and a Cloudflare API token. The setup guide covers both.
        </p>
        <div className="mt-4 mb-5">
          <a className="outline-button" href="/openhawk#set-up">
            Open the setup guide <ArrowRight size={16} aria-hidden="true" />
          </a>
        </div>
        <p>Then run this to install the latest release:</p>
        <Command item={item} />
      </>
    );
  }
  return (
    <>
      {item.kind === "apps" && (
        <button
          type="button"
          className="outline-button"
          onClick={() => {
            if (!open) track("workspace_install_opened", { app: item.repo });
            toggle(!open);
          }}
          aria-expanded={open}
        >
          Install in my workspace <ChevronDown size={16} aria-hidden="true" />
        </button>
      )}
      {open && (
        <form
          className="install-form"
          onSubmit={(e) => {
            e.preventDefault();
            try {
              // Browsers differ on spaces in hostnames. Only accept an origin.
              if (/\s/u.test(gateway)) throw Error();
              const target = new URL(
                gateway.includes("://") ? gateway : "https://" + gateway,
              );
              if (
                target.protocol !== "https:" ||
                target.hostname.includes("%") ||
                target.username ||
                target.password ||
                target.pathname !== "/" ||
                target.search ||
                target.hash
              )
                throw Error();
              const dest = new URL("/install", target.origin);
              dest.searchParams.set("source", release(item));
              track("workspace_review_clicked", { app: item.repo });
              window.location.assign(dest.href);
            } catch {
              warn(true);
            }
          }}
        >
          <label>
            Workspace address
            <span className="market-hint">
              Use the address where you sign in to EveryApp.
            </span>
            <input
              required
              aria-invalid={error}
              aria-describedby={error ? "workspace-error" : undefined}
              placeholder="apps.yourcompany.com"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={gateway}
              onChange={(e) => {
                set(e.target.value.trim());
                warn(false);
              }}
            />
          </label>
          {error && (
            <p id="workspace-error" role="alert">
              Enter just your workspace address, like apps.yourcompany.com.
            </p>
          )}
          <div className="market-actions">
            <button type="submit" className="outline-button">
              Review in workspace <ArrowUpRight size={16} />
            </button>
          </div>
        </form>
      )}
      {item.kind === "apps" ? (
        <details
          className="market-terminal"
          onToggle={(e) => {
            if (e.currentTarget.open)
              track("terminal_install_opened", { app: item.repo });
          }}
        >
          <summary>
            Install from your terminal{" "}
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <p>
            {item.version
              ? "This installs release " + item.version + ". "
              : "This installs the latest release. "}
            Review the source code and requested access before installing.
          </p>
          {item.needs !== "No extra setup" && !item.published && (
            <p>Required services or software · {item.needs}</p>
          )}
          <Command item={item} />
        </details>
      ) : (
        <>
          <p>
            <a href={github(item)} target="_blank" rel="noreferrer">
              Review the skill instructions
            </a>{" "}
            before adding it to your project.
          </p>
          <details className="market-terminal">
            <summary>
              Install with GitHub CLI{" "}
              <ChevronDown size={16} aria-hidden="true" />
            </summary>
            <p>
              Run this command in your project, then choose your AI assistant.
            </p>
            <Command item={item} />
          </details>
        </>
      )}
    </>
  );
}

function Command({ item }: { item: Listing }) {
  return (
    <div className="market-code">
      <code>{install(item)}</code>
      <Copy
        label="Copy command"
        value={install(item)}
        installApp={item.kind === "apps" ? item.repo : undefined}
      />
    </div>
  );
}
function Grid({ entries }: { entries: Listing[] }) {
  return (
    <div className="market-grid">
      {entries.map((item) => (
        <a key={key(item)} className="market-card" href={url(item)}>
          <Emblem item={item} />
          <span className="market-caption">
            <span className="app-name">{item.name}</span>
            <span className="market-description">{item.description}</span>
            <span className="market-byline">
              {item.category} · {byline(item)}
            </span>
          </span>
        </a>
      ))}
    </div>
  );
}

function Detail({
  item,
  items,
  open,
}: {
  item: Listing;
  items: Listing[];
  open: Open;
}) {
  const others = items.filter((other) => related(other, item));
  const starter = starterFor(item);
  const app = item.kind === "apps";
  return (
    <>
      <a className="market-back" href={app ? "/explore" : "/explore/skills"}>
        <ArrowLeft size={16} />
        All {item.kind}
      </a>
      <article className="market-detail">
        <div>
          <div className="market-identity">
            <Emblem item={item} />
            <div>
              <p className="market-byline">
                {item.category} · {byline(item)}
              </p>
              <h1>{item.name}</h1>
            </div>
          </div>
          <p className="market-lead">{item.description}</p>
          {app && (
            <p className="market-needs">
              {starter && !item.published ? (
                <>
                  {starter.cost}{" "}
                  <a href="/docs/how-it-works#what-it-costs">See all costs</a>
                </>
              ) : (
                <>What you’ll need · {item.needs}</>
              )}
            </p>
          )}
        </div>
        {app && (
          <section className="market-install">
            <h2>New to EveryApp?</h2>
            <p>
              Set up a Gateway once to give your team one place to sign in and
              use {item.name} alongside your other apps.
            </p>
            <GatewayLink open={open} app={{ item, starter }} />
            <h3>Already have a Gateway?</h3>
            <Install item={item} />
          </section>
        )}
        <div className="market-more">
          {item.image && (
            <img
              className="market-shot"
              alt={item.name + " screenshot"}
              src={
                item.image.startsWith("data:image/webp;")
                  ? item.image
                  : "/api/explore/images/" + item.image
              }
            />
          )}
          {item.example && (
            <div className="market-example">
              <h2>After setup, ask your assistant</h2>
              <p>“{item.example}”</p>
              <Copy label="Copy example" value={item.example} />
            </div>
          )}
          <div className="market-actions">
            {starter && (
              <button
                type="button"
                className="outline-button market-preview"
                aria-haspopup="dialog"
                onClick={() =>
                  open({
                    screen: "app",
                    app: { item, starter },
                  })
                }
              >
                See an example…
              </button>
            )}
            <a
              className="text-link"
              href={github(item)}
              target="_blank"
              rel="noreferrer"
            >
              View source <ArrowUpRight size={15} />
            </a>
            <Copy value={url(item)} label="Copy link" />
          </div>
          {item.version && (
            <p className="market-revision">
              Source at submission ·{" "}
              <a
                href={item.kind === "skills" ? github(item) : release(item)}
                title={item.version}
                target="_blank"
                rel="noreferrer"
              >
                {/^[a-f0-9]{40}$/i.test(item.version)
                  ? item.version.slice(0, 8)
                  : item.version}
              </a>
            </p>
          )}
        </div>
        {!app && (
          <section className="market-install">
            <h2>Add this skill</h2>
            <h3>What you’ll need</h3>
            {item.compatible === "every-app/open-seo" &&
            !item.published &&
            others[0] ? (
              <p>
                Connect <a href={url(others[0])}>OpenSEO</a> to your AI
                assistant.
              </p>
            ) : (
              <p>{item.needs}</p>
            )}
            <Install item={item} />
          </section>
        )}
      </article>
      {others.length > 0 && (
        <section className="market-related">
          <h2>{app ? "Skills for " + item.name : "Works with"}</h2>
          <Grid entries={others} />
        </section>
      )}
    </>
  );
}

type Tab = "apps" | "community" | "skills";

function Directory({
  items,
  tab,
  open,
  canSubmit,
}: {
  items: Listing[];
  tab: Tab;
  canSubmit: boolean;
  open: Open;
}) {
  const skills = tab === "skills";
  const shareSkill = skills && canSubmit;
  const community = tab === "community";
  const [q, query] = useState("");
  const [category, filter] = useState("");
  const [order, sort] = useState("Featured");
  const search = useRef<HTMLInputElement>(null);
  // Reset filters without remounting the directory and losing scroll or focus.
  const [filterTab, setFilterTab] = useState(tab);
  if (filterTab !== tab) {
    setFilterTab(tab);
    query("");
    filter("");
    sort("Featured");
  }
  const apps = appCatalog(items);
  const tools = items.filter((item) => item.kind === "skills");
  const communityApps = apps.filter(({ item }) => !byEveryApp(item));
  const group = skills
    ? tools
    : (community ? communityApps : apps).map((a) => a.item);
  const taskMatches = new Set(
    skills ? [] : findApps(apps, q).map((a) => a.item),
  );
  const visible = group.filter(
    (i) =>
      (taskMatches.has(i) || matches(i, q)) &&
      (!category || i.category === category),
  );
  if (order === "Name") visible.sort((a, b) => a.name.localeCompare(b.name));
  if (order === "Newest") visible.sort((a, b) => b.published - a.published);
  if (order === "Featured" && skills)
    visible.sort((a, b) => Number(!!a.published) - Number(!!b.published));
  function clear() {
    query("");
    search.current?.focus();
  }
  return (
    <>
      <div className="market-intro">
        <h1>Explore apps</h1>
        <p className="market-lead">
          Find apps and skills from EveryApp and the community.
        </p>
        <a
          className="outline-button"
          aria-label={shareSkill ? "Share a skill" : "Share an app"}
          href={shareSkill ? "/explore/submit?type=skills" : "/explore/submit"}
        >
          <Plus size={16} />{" "}
          <span>
            Share
            <span className="share-what">
              {shareSkill ? " a skill" : " an app"}
            </span>
          </span>
        </a>
      </div>
      <div className="market-tools">
        <nav aria-label="Explore">
          {[
            { path: "", label: "All apps", count: apps.length },
            {
              path: "community",
              label: "Community",
              count: communityApps.length,
            },
            { path: "skills", label: "Skills", count: tools.length },
          ].map(({ path, label, count }) => (
            <Link
              key={path}
              to="/explore/$"
              params={{ _splat: path }}
              search={{ type: undefined }}
              activeOptions={{ exact: true, includeSearch: false }}
              resetScroll={false}
            >
              {label}{" "}
              <span>{(path || "apps") === tab ? visible.length : count}</span>
            </Link>
          ))}
        </nav>
        <div className="finder" role="search">
          <Search size={18} strokeWidth={1.7} />
          <input
            ref={search}
            type="search"
            aria-label="Search directory"
            placeholder="Search name, task or maker"
            value={q}
            maxLength={150}
            onChange={(e) => query(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") clear();
            }}
          />
          {!!q && (
            <button type="button" onClick={clear} aria-label="Clear search">
              <X size={17} />
            </button>
          )}
        </div>
        <div className="market-filters">
          <div>
            <select
              aria-label="Category"
              value={category}
              onChange={(e) => filter(e.target.value)}
            >
              <option value="">All categories</option>
              {Array.from(new Set(group.map((i) => i.category)))
                .sort()
                .map((c) => (
                  <option key={c}>{c}</option>
                ))}
            </select>
            <ChevronDown size={16} aria-hidden="true" />
          </div>
          <div>
            <select
              aria-label="Sort by"
              value={order}
              onChange={(e) => sort(e.target.value)}
            >
              <option>Featured</option>
              <option>Newest</option>
              <option>Name</option>
            </select>
            <ChevronDown size={16} aria-hidden="true" />
          </div>
        </div>
      </div>
      <div className="result-status" role="status">
        {visible.length} {skills ? "skill" : "app"}
        {visible.length === 1 ? "" : "s"}
      </div>
      {visible.length ? (
        <Grid entries={visible} />
      ) : (
        <div className="no-matches">
          <h2>{group.length ? "No matches" : "Nothing here yet"}</h2>
          <div className="dialog-actions">
            {group.length ? (
              <button
                type="button"
                className="outline-button"
                onClick={() => {
                  clear();
                  filter("");
                }}
              >
                Clear search and filters
              </button>
            ) : (
              <a className="outline-button" href="/explore">
                All apps
              </a>
            )}
            {!skills && (
              <button
                type="button"
                className="outline-button"
                aria-haspopup="dialog"
                onClick={() =>
                  open({
                    screen: "build",
                    source: "directory",
                    brief: q.trim()
                      ? `Create a shared app in EveryApp for our team to manage ${q.trim()}.`
                      : "I want a custom tool for my team in EveryApp. Ask me what we do by hand today and suggest a simple first version.",
                  })
                }
              >
                Describe the app you need…
              </button>
            )}
          </div>
        </div>
      )}
      {!skills && visible.length > 0 && (
        <p className="market-build">
          Missing an app? <a href="/#build">Make your own</a>.
        </p>
      )}
    </>
  );
}

export function Browse({
  items,
  selected,
  tab,
  canSubmit,
}: {
  items: Listing[];
  canSubmit: boolean;
  selected?: Listing;
  tab: Tab;
}) {
  return (
    <PublicLayout>
      {(open) => (
        <div className="frame market">
          {selected ? (
            <Detail
              key={key(selected)}
              item={selected}
              items={items}
              open={open}
            />
          ) : (
            <Directory
              canSubmit={canSubmit}
              open={open}
              tab={tab}
              items={items}
            />
          )}
        </div>
      )}
    </PublicLayout>
  );
}
