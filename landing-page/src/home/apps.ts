import { byEveryApp, type Listing, seeds } from "../explore/catalog";

// The directory owns names, authors, availability and links. These apps
// also have custom illustrations, task keywords and interactive examples.
const starters = [
  {
    id: "seo",
    repo: "every-app/open-seo",
    line: "Get more traffic from Google, ChatGPT and Claude",
    keywords:
      "search engine optimization organic traffic competitor rank google",
    guide: "/docs/apps/openseo",
    details:
      "Find the searches that matter to your business and see how your pages rank.",
    cost: "Search data and AI research are billed by use.",
    request:
      "Group keywords by service. Highlight the ones where our site ranks just outside the first page of results.",
  },
  {
    id: "crm",
    repo: "every-app/open-crm",
    line: "Track outreach, follow-ups and deals",
    keywords:
      "customers clients relationships leads sales pipeline follow up tasks manage sales opportunities prospects revenue",
    guide: "/docs/apps/crm",
    details:
      "Keep contacts and deals together. See how a simple change can help you spot a missed follow-up.",
    cost: "You can track contacts and deals without connecting any other services.",
    request:
      "Show the next open task under each deal. Put overdue follow-ups first so our team knows who to call today.",
  },
  {
    id: "hawk",
    repo: "every-app/openhawk",
    line: "PostHog alternative that costs 10x less",
    keywords:
      "product analytics events track tracking website pages views clicks visitors users behavior session replay recordings watch errors exceptions bugs crashes dashboards sql stats metrics",
    guide: "/openhawk",
    details:
      "See what people do in your product. Then watch a replay or open an error to find out why.",
    cost: "At 5 million events a month, we estimate OpenHawk costs $14 to host.",
    request:
      "Put checkouts started and orders completed on one chart. Below it, list the errors people hit at checkout.",
  },
  {
    id: "scribe",
    repo: "every-app/open-scribe",
    line: "AI meeting notes & dictation that you own",
    keywords:
      "transcripts transcription meetings minutes record recording audio calls summary summaries voice dictation video macbook transcribe",
    guide: "/openscribe",
    details:
      "Search your meeting notes on Mac, then go back to the transcript for the exact words.",
    cost: "You’ll need a Mac. Transcription is billed by use.",
    request:
      "Add an Open questions section to every meeting summary. List each unanswered question and the person who will follow up.",
  },
  {
    id: "mail",
    repo: "every-app/open-mail",
    line: "Send and manage email with agents",
    keywords:
      "review mailbox inbox messages support replies reply write compose send receive emails draft responses",
    guide: "/docs/apps/openmail",
    details:
      "Use your own email address. Review each draft and decide what to send.",
    cost: "You’ll need a domain for email. AI drafts can cost extra.",
    request:
      "Group new project inquiries together. Draft a reply that asks about the timeline and budget. Let me review every reply before sending.",
  },
  {
    id: "analytics",
    repo: "every-app/open-analytics",
    line: "Dirt cheap web analytics for unlimited websites",
    keywords:
      "track traffic analytics website pages views visitors campaigns referrals conversions stats metrics",
    guide: "/docs/apps/analytics",
    details:
      "See which pages people visit and how they find your site, without tracking cookies.",
    cost: "You’ll need access to add a small tracking snippet to your site.",
    request:
      "Show our three most visited projects and the number of people who opened the contact page from each one.",
  },
  {
    id: "log",
    repo: "matthewdonsemail-lab/log-everyapp",
    line: "One inbox for social DMs.",
    keywords: "social chat channels DMs direct messages twitter",
    guide: "https://github.com/matthewdonsemail-lab/log-everyapp",
    details:
      "Catch up on messages across four social apps. Switch between channels without opening another inbox.",
    cost: "You’ll also need to install log on your computer.",
    request:
      "Put messages that mention our studio at the top. Group the remaining messages by channel.",
  },
] as const;

export type Starter = (typeof starters)[number];
export type HomeApp = { item: Listing; starter?: Starter };

export function starterFor(item: Listing) {
  return item.kind === "apps"
    ? starters.find((starter) => starter.repo === item.repo)
    : undefined;
}

export function appCatalog(listings: Listing[]): HomeApp[] {
  const apps = new Map(
    listings
      .filter((item) => item.kind === "apps")
      .map((item) => [item.repo, item]),
  );
  const result: HomeApp[] = [];
  for (const starter of starters) {
    const item = apps.get(starter.repo);
    if (item) {
      result.push({ item, starter });
      apps.delete(item.repo);
    }
  }
  return [...result, ...Array.from(apps.values(), (item) => ({ item }))];
}

// Only feature our own picks on the homepage. Apply the same selection
// to the prerendered page and to the catalog refreshed after hydration.
// OpenHawk takes OpenAnalytics' place there. Explore lists both.
export function homepageApps(listings: Listing[]) {
  return appCatalog(listings.filter(byEveryApp)).filter(
    ({ starter }) => starter && starter.id !== "analytics",
  );
}

export const initialApps = homepageApps(seeds);

const words = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[\u2010-\u2014-]/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// Search what visitors can do, as well as the names people already know.
export function findApps(apps: HomeApp[], query: string) {
  if (!query.trim()) return apps;
  const tokens = words(query).split(/\s+/);
  const terms = tokens.filter(
    (token) =>
      !/^(a|an|the|on|to|my|our|for|and|of|in|i|need|want|with)$/.test(token),
  );
  if (!terms.length) return apps;
  return apps.filter(({ item, starter }) => {
    const text = words(
      [
        item.name,
        item.description,
        item.category,
        starter?.line,
        starter?.keywords,
      ].join(" "),
    );
    return terms.every(
      (term) =>
        text.includes(term) ||
        (term.endsWith("s") &&
          term.length > 3 &&
          text.includes(term.slice(0, -1))),
    );
  });
}
