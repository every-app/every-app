import { track } from "@/lib/analytics";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Eye,
  GitFork,
  Link as LinkIcon,
  Scale,
  Star,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DOWNLOAD_URLS,
  EVERY_APP_REPO,
  OPENSCRIBE_REPO,
  type Repo,
} from "@/lib/openscribe-data";
import { PublicLayout } from "@/home/layout";
import { Print } from "@/home/print";
import { buildPageSeo } from "@/lib/seo";

const title = "OpenScribe: open-source AI meeting notes for Mac";
const description =
  "Open source alternative to Wispr Flow and Granola. Don't give another company all your meeting notes: transcribe your meetings and save the notes in your own Cloudflare account.";

// The commands the desktop app's onboarding shows
// (apps/desktop/src/shared/setup.ts), with the public repository.
const SETUP_COMMANDS = {
  cli: "npm install -g everyapp",
  gateway: "everyapp setup",
  scribe: `everyapp install ${OPENSCRIBE_REPO.url}`,
};

export const Route = createFileRoute("/openscribe")({
  head: () =>
    buildPageSeo({
      title,
      description,
      path: "/openscribe",
      cardTitle: "OpenScribe",
    }),
  component: OpenScribe,
});

const linkClass =
  "text-(--ink) underline underline-offset-4 hover:text-(--accent)";

const reasons: Array<{ title: string; line: string }> = [
  {
    title: "Stored in your own cloud",
    line: "Transcripts and notes are kept in your Cloudflare account, not ours.",
  },
  {
    title: "Shared with your team",
    line: "The people you invite to your Gateway sign in and see the meetings you share.",
  },
  {
    title: "On every device",
    line: "Read your notes in a browser on any computer or phone.",
  },
  {
    title: "Shareable with participants",
    line: "Send the people who were in the meeting a link to its notes.",
  },
];

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      track("prompt_or_command_copied", {
        source: "openscribe",
        app: "every-app/open-scribe",
        type:
          command === SETUP_COMMANDS.cli
            ? "cli"
            : command === SETUP_COMMANDS.gateway
              ? "gateway"
              : "install",
      });
      setCopied(true);
    } catch {
      // The command is on the page to select by hand.
    }
  };

  return (
    <div className="mt-3 flex items-center gap-2 rounded-md border border-(--line) bg-(--surface) py-1.5 pr-1.5 pl-4">
      <code className="min-w-0 flex-1 py-1.5 font-mono text-sm break-words text-(--ink)">
        {command}
      </code>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? "Copied" : `Copy: ${command}`}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded text-(--body) transition-colors hover:bg-(--soft) hover:text-(--ink)"
      >
        {copied ? (
          <Check className="h-4 w-4" aria-hidden="true" />
        ) : (
          <Copy className="h-4 w-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

// Apple's logo, as on any "Download for macOS" button.
function AppleLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
    </svg>
  );
}

/**
 * One button: the Apple Silicon build, with the Intel one behind the arrow.
 * The menu is a <details>, so it opens without JavaScript; with it, a click
 * outside or Escape closes it.
 */
function DownloadButton() {
  const menuRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const close = (event: Event) => {
      const menu = menuRef.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") menu.open = false;
      } else if (!menu.contains(event.target as Node)) {
        menu.open = false;
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  return (
    <div className="inline-flex max-w-full text-(--paper)">
      <a
        href={DOWNLOAD_URLS.appleSilicon}
        className="inline-flex h-12 items-center gap-2 rounded-l-md bg-(--button) px-2 text-sm font-medium transition-colors hover:bg-(--button-hover) sm:px-5 sm:text-base"
      >
        <AppleLogo className="h-5 w-5 -translate-y-px" />
        Download for macOS
      </a>
      <details ref={menuRef} className="group relative">
        <summary
          aria-label="Other downloads"
          className="ml-px flex h-12 w-11 cursor-pointer list-none items-center justify-center rounded-r-md bg-(--button) transition-colors hover:bg-(--button-hover) [&::-webkit-details-marker]:hidden"
        >
          <ChevronDown
            className="h-4 w-4 transition-transform group-open:rotate-180"
            aria-hidden="true"
          />
        </summary>
        <div className="absolute top-full right-0 z-10 mt-2 w-56 overflow-hidden rounded-md border border-(--line) bg-(--surface) py-1 text-sm text-(--ink) shadow-xl">
          <a
            href={DOWNLOAD_URLS.appleSilicon}
            className="block px-4 py-2.5 transition-colors hover:bg-(--soft) hover:text-(--ink)"
          >
            Apple Silicon
            <span className="block text-xs text-(--muted)">
              Macs from late 2020 on
            </span>
          </a>
          <a
            href={DOWNLOAD_URLS.intel}
            className="block px-4 py-2.5 transition-colors hover:bg-(--soft) hover:text-(--ink)"
          >
            Intel
            <span className="block text-xs text-(--muted)">Older Macs</span>
          </a>
        </div>
      </details>
    </div>
  );
}

function Step({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex gap-5">
      <span
        aria-hidden="true"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-(--rule) text-sm text-(--body)"
      >
        {number}
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-lg font-medium text-(--ink)">{title}</h3>
        <div className="mt-1.5 text-base leading-relaxed text-(--body)">
          {children}
        </div>
      </div>
    </li>
  );
}

function formatCount(count: number): string {
  return count >= 1000
    ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k`
    : String(count);
}

// Each repository preview links to GitHub. Keep unpublished counts hidden.
function RepoHeader({ repo }: { repo: Repo }) {
  const actions: Array<{
    label: string;
    count: number | null;
    icon: React.ReactNode;
  }> = [
    {
      label: "Watch",
      count: repo.watchers,
      icon: <Eye className="h-4 w-4 text-(--muted)" aria-hidden="true" />,
    },
    {
      label: "Fork",
      count: repo.forks,
      icon: <GitFork className="h-4 w-4 text-(--muted)" aria-hidden="true" />,
    },
    {
      label: "Star",
      count: repo.stars,
      icon: (
        <Star
          className="h-4 w-4 fill-current text-[light-dark(#e9a90c,#ffca46)]"
          aria-hidden="true"
        />
      ),
    },
  ];

  return (
    <a
      href={repo.url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`${repo.owner}/${repo.name} on GitHub`}
      className="group block rounded-md border border-(--line) bg-(--surface) text-(--ink) transition-colors hover:border-(--rule)"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-(--line) px-4 py-4 sm:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <img
            src="/android-chrome-192x192.png"
            alt=""
            width={24}
            height={24}
            className="h-6 w-6 shrink-0 rounded-md"
          />
          <span className="min-w-0 text-base sm:text-xl">
            <span className="text-(--muted)">{repo.owner}</span>
            <span className="mx-1 text-(--muted)">/</span>
            <span className="font-semibold group-hover:text-[light-dark(#325d9c,#92bcff)]">
              {repo.name}
            </span>
          </span>
          {repo.public ? (
            <span className="hidden sm:block shrink-0 rounded-full border border-(--line) px-2 py-px text-xs font-medium text-(--muted)">
              Public
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {actions.map((action) => (
            <span
              key={action.label}
              className="inline-flex h-7 items-center gap-1 sm:gap-2 rounded-md border border-(--line) bg-(--soft) px-1 sm:px-3 text-xs font-medium"
            >
              {action.icon}
              {action.label}
              {action.count === null ? null : (
                <span className="rounded-full bg-(--surface) px-1.5 py-px">
                  {formatCount(action.count)}
                </span>
              )}
            </span>
          ))}
        </div>
      </div>

      <div className="px-4 py-4 sm:px-5">
        <p className="text-base font-semibold">About</p>
        <p className="mt-2 text-base leading-normal">{repo.description}</p>
        {repo.homepage ? (
          <p className="mt-3 flex items-center gap-2 text-base font-semibold text-[light-dark(#325d9c,#92bcff)]">
            <LinkIcon className="h-4 w-4 text-(--muted)" aria-hidden="true" />
            {repo.homepage.replace(/^https?:\/\//, "")}
          </p>
        ) : null}
        {repo.topics.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {repo.topics.map((topic) => (
              <span
                key={topic}
                className="rounded-full bg-[#388bfd1a] px-2.5 py-0.5 text-xs font-medium text-[light-dark(#325d9c,#92bcff)]"
              >
                {topic}
              </span>
            ))}
          </div>
        ) : null}
        {repo.license ? (
          <p className="mt-3 flex items-center gap-2 text-sm text-(--muted)">
            <Scale className="h-4 w-4" aria-hidden="true" />
            {repo.license} license
          </p>
        ) : null}

        {repo.languages.length > 0 ? (
          <div className="mt-4">
            <div
              className="flex h-2 gap-0.5 overflow-hidden rounded-full"
              aria-hidden="true"
            >
              {repo.languages.map((language) => (
                <span
                  key={language.name}
                  style={{
                    flexGrow: language.percent,
                    backgroundColor: language.color,
                  }}
                />
              ))}
            </div>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {repo.languages.map((language) => (
                <li key={language.name} className="flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: language.color }}
                  />
                  <span className="font-semibold">{language.name}</span>
                  <span className="text-(--muted)">{language.percent}%</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </a>
  );
}

function OpenScribe() {
  return (
    <PublicLayout>
      <div className="frame reading">
        <header className="grid items-center gap-x-6 md:grid-cols-[1fr_auto]">
          <h1 className="max-w-4xl">
            Open source alternative to Wispr Flow and Granola
          </h1>
          <p>
            Own your transcriptions. Transcribe your meetings with OpenScribe
            and save the notes in your own Cloudflare account.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2">
            <DownloadButton />
            <a className="text-link" href="#set-up">
              Set up your Gateway <ArrowRight size={16} aria-hidden="true" />
            </a>
          </div>
          <div className="market-mark hidden md:col-start-2 md:row-start-1 md:row-span-3 md:block">
            <Print id="scribe" />
          </div>
        </header>

        <section aria-labelledby="on-github" className="pb-16">
          <h2 id="on-github" className="mb-6">
            Star our projects on GitHub
          </h2>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <RepoHeader repo={OPENSCRIBE_REPO} />
            <RepoHeader repo={EVERY_APP_REPO} />
          </div>
        </section>

        <section
          aria-labelledby="why"
          className="border-t border-(--line) py-14"
        >
          <h2 id="why" className="mb-9">
            Your meetings stay yours
          </h2>
          <ul className="grid gap-x-10 gap-y-8 sm:grid-cols-2">
            {reasons.map((reason) => (
              <li key={reason.title}>
                <h3 className="text-lg font-medium text-(--ink)">
                  {reason.title}
                </h3>
                <p className="mt-1.5 text-base leading-relaxed text-(--body)">
                  {reason.line}
                </p>
              </li>
            ))}
          </ul>
          <p className="mt-10 max-w-2xl text-base leading-relaxed text-(--body)">
            The{" "}
            <Link
              to="/docs/$"
              params={{ _splat: "how-it-works" }}
              className={linkClass}
            >
              Every App Gateway
            </Link>{" "}
            makes this possible by simplifying hosting in your Cloudflare
            account.
          </p>
          <p className="mt-3 text-base text-(--muted)">
            Coming later: automatic emails.
          </p>
        </section>

        <section
          aria-labelledby="set-up"
          className="border-t border-(--line) py-14"
        >
          <h2 id="set-up" className="mb-9">
            Set it up
          </h2>
          <ol className="max-w-2xl space-y-10">
            <Step number={1} title="Download the Mac app">
              <p>
                Open it and it walks you through the rest: the next two steps
                are the commands it shows.
              </p>
              <div className="mt-5">
                <DownloadButton />
              </div>
            </Step>
            <Step number={2} title="Set up your Gateway">
              <p>
                You need a Cloudflare account on Workers Paid and a domain on
                Cloudflare. It takes about 20 minutes.{" "}
                <Link
                  to="/docs/$"
                  params={{ _splat: "quickstart" }}
                  className={linkClass}
                >
                  The full guide
                </Link>
              </p>
              <CopyCommand command={SETUP_COMMANDS.cli} />
              <CopyCommand command={SETUP_COMMANDS.gateway} />
            </Step>
            <Step number={3} title="Install OpenScribe on it">
              <p>This deploys OpenScribe to your Cloudflare account.</p>
              <CopyCommand command={SETUP_COMMANDS.scribe} />
            </Step>
            <Step number={4} title="Sign in">
              <p>
                Back in the app, enter your Gateway&apos;s address and sign in.
              </p>
            </Step>
          </ol>
        </section>
      </div>
    </PublicLayout>
  );
}
