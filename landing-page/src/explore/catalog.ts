import { z } from "zod";

export const repository = z
  .string()
  .trim()
  .regex(
    /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_][a-z\d_.-]{0,99}$/i,
    "Enter a public GitHub repository.",
  )
  .toLowerCase();
export const source = z
  .object({
    repo: repository,
    folder: z
      .string()
      .trim()
      .max(180)
      .regex(
        /^(?:[a-z\d_][a-z\d_.-]*(?:\/[a-z\d_][a-z\d_.-]*)*)?$/i,
        "Use the path to the skill folder.",
      )
      .default(""),
    kind: z.enum(["apps", "skills"]),
  })
  .refine(
    (s) => s.kind === "skills" || !s.folder,
    "App releases come from the repository root.",
  );
export type Source = z.infer<typeof source>;
export const fields = z.object({
  name: z.string().trim().min(1).max(70),
  description: z.string().trim().min(10).max(500),
  category: z.string().trim().min(2).max(36).default("General"),
  needs: z.string().trim().min(1).max(300).default("Not specified"),
  compatible: z.string().max(140).default(""),
  example: z.string().trim().max(300).default(""),
});
export type Listing = Source &
  z.infer<typeof fields> & {
    version: string;
    skillName?: string;
    image?: string;
    published: number;
  };
export type Review = {
  license: string;
  commit: string;
  digest?: string;
  signals: string[];
};
export type Entry = {
  item: Listing;
  status: "pending" | "changes" | "listed" | "rejected" | "unlisted";
  note: string;
  revision: string;
  submitted: number;
  review?: Review;
  contact?: string;
  reviewedBy?: string;
  reviewedAt?: number;
};
export type Published = { item: Listing; revision: string };
// SEO Party skills are community contributions hosted in our organization.
const seo = "every-app/seo-party-skills";
export function byEveryApp(item: Listing) {
  return item.repo.startsWith("every-app/") && item.repo !== seo;
}
export function release(s: Listing) {
  return (
    "https://github.com/" +
    s.repo +
    (s.version ? "/releases/tag/" + s.version : "")
  );
}
export function key(s: Source) {
  return [s.kind, s.repo, ...(s.folder ? [s.folder] : [])].join("/");
}
export function url(s: Source) {
  return "/explore/" + key(s);
}
export function github(s: Listing) {
  return (
    "https://github.com/" +
    s.repo +
    (s.kind === "skills"
      ? "/blob/" +
        s.version +
        "/" +
        (s.folder ? s.folder + "/" : "") +
        "SKILL.md"
      : "")
  );
}
// The Gateway's browser installer refuses an app that uses Cloudflare
// Pipelines, because only the CLI can ask to allow the key it needs.
export function terminalOnly(s: Source) {
  return s.kind === "apps" && s.repo === "every-app/openhawk";
}
export function install(s: Listing) {
  return s.kind === "apps"
    ? "everyapp install " + release(s)
    : "gh skill install " +
        s.repo +
        " " +
        (s.folder ? s.folder + "/SKILL.md" : s.skillName) +
        " --pin " +
        s.version;
}
export function related(a: Listing, b: Listing) {
  return (
    a.kind !== b.kind &&
    (a.kind === "skills" ? a.compatible === b.repo : b.compatible === a.repo)
  );
}
export function matches(s: Listing, query: string) {
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) =>
      [
        s.name,
        s.repo,
        s.category,
        s.description,
        s.compatible,
        s.needs,
        s.folder,
      ]
        .join(" ")
        .toLowerCase()
        .includes(word),
    );
}
function app(
  repo: string,
  name: string,
  category: string,
  description: string,
  needs = "No extra setup",
): Listing {
  return {
    kind: "apps",
    repo,
    folder: "",
    name,
    description,
    category,
    needs,
    compatible: "",
    example: "",
    version: "",
    published: 0,
  };
}
function skill(
  folder: string,
  name: string,
  description: string,
  example: string,
  platform = false,
): Listing {
  return {
    kind: "skills",
    repo: platform ? "every-app/every-app" : seo,
    folder: "skills/" + folder,
    name,
    description,
    example,
    category: platform ? "Development" : "Marketing",
    needs: platform
      ? "An agent with access to your project"
      : "Connect OpenSEO to your agent.",
    compatible: platform ? "" : "every-app/open-seo",
    version: platform
      ? "a0a61564f54e3eb1c69dd23c0397cc3643fdc669"
      : "609e1d55f7702074c669e25251ba3afb7cdff9f6",
    published: 0,
  };
}
export const seeds: Listing[] = [
  app(
    "every-app/open-seo",
    "OpenSEO",
    "Marketing",
    "Find keywords, track rankings and audit your site. An open source alternative to Ahrefs and Semrush.",
    "OpenRouter and DataForSEO",
  ),
  app(
    "every-app/open-crm",
    "OpenCRM",
    "Sales",
    "Keep track of contacts, companies and deals.",
  ),
  app(
    "every-app/openhawk",
    "OpenHawk",
    "Analytics",
    "See what people do in your product, watch replays and trace errors. An open source alternative to PostHog.",
  ),
  app(
    "matthewdonsemail-lab/log-everyapp",
    "log",
    "Communication",
    "Read messages from X, Slack, Discord and Instagram in one inbox.",
    "A local log installation",
  ),
  app(
    "every-app/open-analytics",
    "OpenAnalytics",
    "Analytics",
    "See where visitors come from without tracking cookies.",
  ),
  app(
    "every-app/open-scribe",
    "OpenScribe",
    "Productivity",
    "Turn meetings on your Mac into searchable notes.",
    "A Mac and an OpenAI key",
  ),
  app(
    "every-app/open-mail",
    "OpenMail",
    "Communication",
    "Run an inbox on your own domain and get help drafting replies.",
    "A mail domain on Cloudflare and an AI provider",
  ),
  skill(
    "every-app-mvp",
    "EveryApp MVP",
    "Turn a product’s website into a small app of your own with its core features.",
    "Make a booking calendar for my team based on this website.",
    true,
  ),
  skill(
    "port-oss",
    "Port an open source app",
    "Bring an open source app, or one you already have, to EveryApp. You approve anything left out.",
    "Port this GitHub repository to EveryApp and show me what would change.",
    true,
  ),
  skill(
    "reverse-engineer-seo",
    "Reverse engineer SEO",
    "Learn which pages bring a competitor its search traffic.",
    "How does my competitor get traffic from Google?",
  ),
  skill(
    "keyword-gap",
    "Keyword gap",
    "Find keywords your competitors rank for and your site is missing.",
    "Find three searches we could win with a new page.",
  ),
  skill(
    "free-tool",
    "Free tool",
    "Plan a free tool people will find in search and link to.",
    "What calculator would attract buyers to my site?",
  ),
  skill(
    "money-pages",
    "Money pages",
    "Find comparison, pricing and alternative pages for people ready to buy.",
    "Which comparison pages should we write first?",
  ),
  skill(
    "customer-keywords",
    "Customer keywords",
    "Find the search terms your customers use before they buy.",
    "What do small retailers search for when choosing a CRM?",
  ),
];
