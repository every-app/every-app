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
    builderIntroSeen: false,
    theme: "system",
    layout: "grid",
    pinDefaultsVersion: 2,
    pinned: defaultPins(),
    workspace: workspace(now),
    preferences: preferences(),
    lists: ["Wholesale", "Retail", "Partners", "Suppliers"],
    ...records,
    ...mailbox(now, records.contacts),
    meetings: shareFromRae(recordings(now, records.contacts)),
    folders: structuredClone(folders),
    templates: structuredClone(templates),
    defaultTemplate: "general",
    briefs: [
      {
        id: "coldbrew",
        term: "cold brew ratio",
        title: "Cold brew for a busy café",
        body: "Who it’s for\nCafé owners planning a summer menu.\n\nWhat to cover\n• Start with a ratio for a one-liter trial batch.\n• Show how to scale it to the morning rush.\n• Explain when to dilute concentrate.\n\nNext step\nLink to /brew-guides/cold-brew and offer a tasting of Riverbend.",
        updated: now - 86400000,
      },
    ],
    keywords: structuredClone(initialKeywords),
    tracked: initialKeywords.slice(0, 22).map((k) => k.term),
    saved: [
      initialQuery,
      "decaf espresso beans",
      "coffee subscription",
      "coffee tasting portland",
      "espresso for oat milk",
    ],
    searches: [initialQuery, "espresso", "coffee subscription"],
    auditDone: [],
    siteName: company,
    seenAlerts: [],
    reports: [
      {
        id: "wholesale",
        name: "Wholesale landing page",
        days: 30,
        metric: "Visitors",
        compare: true,
        filters: { page: "/wholesale" },
      },
      {
        id: "email",
        name: "Newsletter traffic",
        days: 7,
        metric: "Visitors",
        compare: true,
        filters: { channel: "Email" },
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
