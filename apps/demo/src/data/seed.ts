import { preferences } from "./preferences";
import { workspace } from "../settings/workspace";
import { shareFromRae } from "../scribe/simulation";
import { company, defaultPins, uid, type DemoState } from "./model";
import { people } from "./people";
import { mailbox } from "./mail";
import { folders, recordings, templates } from "./meetings";
import { initialKeywords, initialQuery } from "./search";

export function seed(now = Date.now()): DemoState {
  const records = people(now);
  return {
    session: uid(),
    created: now,
    builderIntroSeen: true,
    theme: "system",
    layout: "grid",
    appCount: 12,
    pinDefaultsVersion: 2,
    pinned: defaultPins(),
    workspace: workspace(now),
    preferences: preferences(),
    lists: ["Backlink outreach", "Community", "Partners", "Product"],
    ...records,
    ...mailbox(now, records.contacts),
    meetings: shareFromRae(recordings(now, records.contacts)),
    folders: structuredClone(folders),
    templates: structuredClone(templates),
    defaultTemplate: "general",
    briefs: [
      {
        id: "selfhost",
        term: "self hosted seo",
        title: "Running your own SEO tools",
        body: "Who it’s for\nDevelopers evaluating self-hosted search tools.\n\nWhat to cover\n• Compare hosted and self-hosted setups.\n• Add a project and run an audit.\n• Show a keyword history.\n\nNext step\nLink to /open-source-seo.",
        updated: now - 86400000,
      },
    ],
    keywords: structuredClone(initialKeywords),
    tracked: initialKeywords.slice(0, 22).map((k) => k.term),
    saved: [
      initialQuery,
      "free seo report",
      "seo software pricing",
      "competitor analysis",
      "website traffic checker",
    ],
    searches: [initialQuery, "open source seo tools", "seo software pricing"],
    auditDone: [],
    siteName: company,
    seenAlerts: [],
    reports: [
      {
        id: "backlink-checker",
        name: "Backlink checker traffic",
        days: 30,
        metric: "Visitors",
        compare: true,
        filters: { page: "/backlink-checker" },
      },
      {
        id: "referrals",
        name: "Blue Hour referrals",
        days: 7,
        metric: "Visitors",
        compare: true,
        filters: { source: "bluehour.example" },
      },
      {
        id: "search",
        name: "Organic search",
        days: 30,
        metric: "Pageviews",
        compare: true,
        filters: { channel: "Organic search" },
      },
    ],
  };
}
