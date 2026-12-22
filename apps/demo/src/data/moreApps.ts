// Apps that only fill out the launcher, to design it for a workspace with
// many of them. They have no screens: opening one shows a placeholder.
// The icons vary on purpose, as installed and home-made apps' icons do: two
// share a picture, one has its own style and some have none (a letter shows).
type App = {
  name: string;
  /** A file in ui/app-icons, or null for the first letter of the name. */
  icon: string | null;
  description: string;
  home: "home";
  /** The states the Gateway puts on a card. */
  status?: "setup" | "paused" | "deploying";
};
const app = (
  name: string,
  icon: string | null,
  description: string,
  status?: App["status"],
): App => ({ name, icon, description, home: "home", status });

/** With the five working apps, a workspace of 12. */
const twelve = {
  "mission-control": app(
    "Mission Control",
    "mission-control.svg",
    "The numbers the team checks every morning, from every tool, on one page.",
  ),
  "session-replay": app(
    "Session Replay",
    null,
    "Watch how people use your product and see where they run into errors.",
  ),
  "explore-reviews": app(
    "Explore Reviews",
    "explore-reviews.png",
    "Review community apps and skills before publishing them on EveryApp.",
  ),
  "knowledge-base": app(
    "Knowledge Base",
    "knowledge-base.svg",
    "One feed of customer feedback from email, GitHub, Discord and calls, sorted by topic.",
  ),
  "agent-board": app(
    "Agent Board",
    "agent-board.svg",
    "Where agents record their work and hand off to each other, and where you see what waits on you.",
  ),
  repolens: app(
    "RepoLens",
    "repolens.svg",
    "Keeps the GitHub traffic, star, fork and download history GitHub forgets.",
  ),
  signups: app(
    "Signups",
    "signups.svg",
    "Explore company signups, see how people use your product and review who to contact.",
  ),
};
/** With these too, a workspace of 24. */
const twentyFour = {
  contracts: app(
    "Contract Tracker",
    "contracts.svg",
    "Keep signed agreements in one place and get a reminder before each one renews.",
  ),
  "feature-requests": app(
    "Feature Requests",
    "feature-requests.svg",
    "Collect what customers ask for and see what comes up most.",
  ),
  "hiring-board": app(
    "Hiring Board",
    "hiring-board.svg",
    "Follow each candidate from application to offer.",
  ),
  invoices: app(
    "Invoices",
    "invoices.svg",
    "Send invoices and see which ones are overdue.",
    "setup",
  ),
  "launch-calendar": app(
    "Launch Calendar",
    "launch-calendar.svg",
    "Plan posts, emails and launches on one shared calendar.",
  ),
  onboarding: app(
    "Onboarding",
    "onboarding.svg",
    "A checklist for every new hire’s first two weeks.",
  ),
  "order-desk": app(
    "Order Desk",
    null,
    "Look up any order, refund it or change the address.",
  ),
  "price-watch": app(
    "Price Watch",
    "price-watch.svg",
    "Check competitor prices every morning and flag what changed.",
    "deploying",
  ),
  "quarterly-goals": app(
    "Quarterly Goals and Planning for Every Team",
    null,
    "Write goals together.",
  ),
  receipts: app(
    "Receipts",
    "receipts.svg",
    "Forward a receipt and AI files it under the right budget.",
    "paused",
  ),
  "support-inbox": app(
    "Support Inbox",
    "support-inbox.svg",
    "Answer customer email together and hand off the tricky threads.",
  ),
  "time-off": app(
    "Time Off",
    "time-off.svg",
    "Ask for days off and see who’s away this week.",
  ),
};
export const moreApps = { ...twelve, ...twentyFour };
export type MoreAppId = keyof typeof moreApps;
export const moreAppIds = (count: 12 | 24) =>
  Object.keys(count === 12 ? twelve : moreApps) as MoreAppId[];
export const isMoreApp = (id: string): id is MoreAppId =>
  Object.hasOwn(moreApps, id);
