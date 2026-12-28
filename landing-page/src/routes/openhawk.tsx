import { createFileRoute } from "@tanstack/react-router";
import { ArrowDown, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { CopyCommand, Step } from "@/components/setup-steps";
import { PublicLayout } from "@/home/layout";
import { Print } from "@/home/print";
import { buildPageSeo } from "@/lib/seo";

const title = "OpenHawk: open source PostHog alternative";
const description =
  "Product analytics, session replays and error tracking in your own Cloudflare account. Keep your PostHog SDK and switch by changing 2 lines.";

const REPO = "https://github.com/every-app/openhawk";
const GUIDES = `${REPO}/blob/main/docs`;
const COPIED = { source: "openhawk", app: "every-app/openhawk" } as const;

export const Route = createFileRoute("/openhawk")({
  head: () =>
    buildPageSeo({
      title,
      description,
      path: "/openhawk",
      cardTitle: "OpenHawk",
    }),
  component: OpenHawk,
});

const features: Array<{ title: string; line: string }> = [
  {
    title: "See what people do",
    line: "Page views, clicks and your own events, with the people behind them.",
  },
  {
    title: "Watch session replays",
    line: "See what someone did right before they got stuck.",
  },
  {
    title: "Trace errors",
    line: "Follow an error down to the line of code. Upload your source maps to see your original code.",
  },
  {
    title: "Build dashboards",
    line: "Chart the numbers you check every week, or query your data with SQL.",
  },
  {
    title: "Ask your agent",
    line: "Connect Claude, Codex or Cursor and ask, “Find where people drop off before they pay, and fix it.”",
  },
  {
    title: "Keep your data",
    line: "Events and recordings stay in your own Cloudflare account. The code is yours to change.",
  },
];

// From OpenHawk's docs/costs.md, which says how each price was worked out.
const costs = [
  ["1 million", "$5", "$25"],
  ["5 million", "$14", "$733"],
  ["10 million", "$49", "$1,353"],
  ["25 million", "$98", "$2,798"],
  ["50 million", "$195", "$4,860"],
];

const change = [
  ["-", 'posthog.init("phc_<your PostHog token>", {'],
  ["-", '  api_host: "https://us.i.posthog.com",'],
  ["+", 'posthog.init("phc_<your OpenHawk token>", {'],
  ["+", '  api_host: "https://openhawk.apps.yourcompany.com",'],
  [" ", '  defaults: "2025-11-30",'],
  [" ", "});"],
];
const changeColors: Record<string, string> = {
  "-": "bg-[light-dark(#fdeeea,#3a201c)]",
  "+": "bg-[light-dark(#e8f5ee,#16302a)]",
};

function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-(--ink) underline underline-offset-4 hover:text-(--accent)"
    >
      {children}
    </a>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="border-t border-(--line) py-14 text-base leading-relaxed text-(--body)"
    >
      <h2 id={id} className="mb-6 text-(--ink)">
        {title}
      </h2>
      {children}
    </section>
  );
}

function OpenHawk() {
  return (
    <PublicLayout>
      <div className="frame reading">
        <header className="grid items-center gap-x-6 md:grid-cols-[1fr_auto]">
          <h1 className="max-w-4xl">Open source alternative to PostHog</h1>
          <p>
            See what people do in your product, watch replays and trace errors.
            OpenHawk runs in your own Cloudflare account and works with
            PostHog’s SDKs.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2">
            <a className="solid" href="#set-up">
              Install OpenHawk <ArrowDown size={16} aria-hidden="true" />
            </a>
            <a
              className="text-link"
              href={REPO}
              target="_blank"
              rel="noreferrer"
            >
              View on GitHub <ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
          <div className="market-mark hidden md:col-start-2 md:row-start-1 md:row-span-3 md:block">
            <Print id="hawk" />
          </div>
        </header>

        <img
          className="mb-16 h-auto w-full rounded-lg border border-(--line)"
          src="/apps/openhawk/dashboard.webp"
          width={1920}
          height={1116}
          alt="The OpenHawk dashboard for a made-up balloon company, with events per day, top events, open errors and completed bookings"
        />

        <Section id="features" title="See what works and fix what doesn’t">
          <ul className="mt-9 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
            {features.map((feature) => (
              <li key={feature.title}>
                <h3 className="text-lg font-medium text-(--ink)">
                  {feature.title}
                </h3>
                <p className="mt-1.5">{feature.line}</p>
              </li>
            ))}
          </ul>
        </Section>

        <Section id="switch" title="Switch from PostHog by changing 2 lines">
          <p className="max-w-2xl">
            Keep your PostHog SDK and your tracking calls. OpenHawk shows you
            the token and address to use.
          </p>
          <pre className="mt-6 max-w-3xl overflow-x-auto rounded-md border border-(--line) bg-(--surface) py-3 font-mono text-sm leading-relaxed text-(--ink)">
            <code className="block w-max min-w-full">
              {change.map(([mark, line]) => (
                <span
                  key={line}
                  className={`block px-4 ${changeColors[mark] ?? ""}`}
                >
                  {mark} {line}
                </span>
              ))}
            </code>
          </pre>
          <p className="mt-6 max-w-2xl">
            Is your app already live? Run both side by side first, and switch
            when you’re ready.{" "}
            <External href={`${GUIDES}/how-to-incrementally-migrate.md`}>
              Migrate step by step
            </External>
          </p>
          <p className="mt-3 max-w-2xl">
            OpenHawk doesn’t have feature flags, experiments, surveys, cohorts,
            funnels, retention or heatmaps.{" "}
            <External href={`${GUIDES}/api.md#differences-from-posthog`}>
              See every difference
            </External>
          </p>
        </Section>

        <Section id="costs" title="What it costs">
          <p className="max-w-2xl">
            OpenHawk is free and open source. You pay for hosting. It costs less
            because your events sit in low-cost storage, not in a database
            that’s always running.
          </p>
          <table className="mt-8 max-w-3xl table-fixed">
            <thead>
              <tr>
                <th scope="col" style={{ width: "36%" }}>
                  Events a month
                </th>
                <th scope="col">OpenHawk</th>
                <th scope="col">PostHog Cloud</th>
              </tr>
            </thead>
            <tbody>
              {costs.map(([events, ours, theirs]) => (
                <tr key={events}>
                  <td>{events}</td>
                  <td>
                    <strong className="font-semibold text-(--ink)">
                      {ours}
                    </strong>
                  </td>
                  <td>{theirs}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-6 max-w-2xl text-(--muted)">
            Monthly estimates from December 2026, with session recordings and
            errors. PostHog prices are for identified events. Anonymous events
            cost less: $325 at 5 million. From 10 million events, OpenHawk’s
            price includes a single-node PlanetScale database. For production,
            we recommend three nodes, which cost more.{" "}
            <External href={`${GUIDES}/costs.md`}>
              How we calculated these costs
            </External>
          </p>
        </Section>

        <Section id="set-up" title="Set it up">
          <ol className="mt-9 max-w-2xl space-y-10">
            <Step number={1} title="Create a Cloudflare API token">
              <p>
                You need a Cloudflare account on Workers Paid with R2 turned on,
                a domain on Cloudflare and Node 24.22 or newer. OpenHawk can’t
                be installed with a normal Cloudflare login.{" "}
                <External
                  href={`${GUIDES}/self-hosting.md#1-get-what-you-need`}
                >
                  This guide links to a token with the right permissions
                </External>
                . Then set it in your terminal:
              </p>
              <CopyCommand command="export CLOUDFLARE_API_TOKEN=<token>" />
              <CopyCommand command="export CLOUDFLARE_ACCOUNT_ID=<account ID>" />
            </Step>
            <Step number={2} title="Install or update everyapp">
              <p>
                OpenHawk needs version 0.5.2 or newer, so run this even if you
                already use EveryApp.
              </p>
              <CopyCommand
                command="npm install -g everyapp@latest"
                details={{ type: "cli", ...COPIED }}
              />
            </Step>
            <Step number={3} title="Set up your Gateway">
              <p>
                It gives your team one place to sign in to all your apps. Setup
                takes about 20 minutes. Skip this step if you have one.{" "}
                <a
                  href="/docs/quickstart"
                  className="text-(--ink) underline underline-offset-4 hover:text-(--accent)"
                >
                  The full guide
                </a>
              </p>
              <CopyCommand
                command="everyapp setup"
                details={{ type: "gateway", ...COPIED }}
              />
            </Step>
            <Step number={4} title="Install OpenHawk">
              <p>
                For more than 5 million events a month,{" "}
                <External href={`${GUIDES}/self-hosting-with-planetscale.md`}>
                  install it with PlanetScale
                </External>{" "}
                instead.
              </p>
              <CopyCommand
                command={`everyapp install ${REPO}`}
                details={{ type: "install", ...COPIED }}
              />
              <p className="mt-4">
                Say yes when it asks to allow a key. Cloudflare needs it to save
                your events. The key can change the data catalogs of every app
                in your Cloudflare account. Cloudflare keeps it, and OpenHawk
                never gets it.
              </p>
              <p className="mt-3">
                If the install stops with an error, run it again. If your
                Gateway uses Cloudflare Access, then run{" "}
                <code className="font-mono text-sm text-(--ink)">
                  everyapp access on
                </code>{" "}
                so your events can get in.
              </p>
            </Step>
            <Step number={5} title="Send your first event">
              <p>
                Open OpenHawk at the address the install printed. It shows the
                code to add to your app, with your token filled in. The first
                events can take up to 20 minutes to show. To record sessions,
                turn on <strong>Session recording</strong> on the dashboard.
              </p>
              <p className="mt-3">
                Only owners and admins can open OpenHawk at first. An admin can
                give the rest of your team access in the Gateway.
              </p>
            </Step>
          </ol>
        </Section>

        <p className="border-t border-(--line) pt-8 text-sm text-(--muted)">
          OpenHawk isn’t affiliated with or endorsed by PostHog.
        </p>
      </div>
    </PublicLayout>
  );
}
