import type { Preferences } from "./preferences";
import type { Workspace } from "../settings/workspace";
import type { Folder, MeetingDetail, Template } from "@every-app/desktop-ui";
import { compareNames } from "@/client/lib/naturalOrder";
import { moreAppIds, moreApps, type MoreAppId } from "./moreApps";

export const company = "OpenSEO";
export const domain = "openseo.so";
export const mailDomain = "openseo.example";
export const owner = { name: "Ellis Reed", email: "ellis@" + mailDomain };
export const team = [
  owner,
  { name: "Rae Park", email: "rae@" + mailDomain },
  { name: "Theo Bell", email: "theo@" + mailDomain },
];
export const products = {
  analytics: {
    name: "OpenAnalytics",
    icon: "analytics",
    description: "See which sites and searches send visitors to openseo.so.",
    home: "overview",
  },
  crm: {
    name: "OpenCRM",
    icon: "crm",
    description: "Track backlink outreach, editors and follow-ups.",
    home: "contacts",
  },
  mail: {
    name: "OpenMail",
    icon: "openmail",
    description: "Read outreach replies and draft a response to an editor.",
    home: "inbox",
  },
  scribe: {
    name: "OpenScribe",
    icon: "scribe",
    description: "Find meeting notes, transcripts and next steps.",
    home: "home",
  },
  seo: {
    name: "OpenSEO",
    icon: "openseo",
    description:
      "Track rankings and backlinks for openseo.so in this self-hosted example.",
    home: "dashboard",
  },
  outreach: {
    name: "Link tracker",
    icon: "outreach",
    description: "Track outreach from a first pitch to a published link.",
    home: "queue",
  },
  ...moreApps,
} as const;
export type AppId = keyof typeof products;
export const standardApps: Exclude<AppId, "outreach" | MoreAppId>[] = [
  "analytics",
  "seo",
  "mail",
  "crm",
  "scribe",
];
export const defaultPins = (): AppId[] => [
  "mission-control",
  "analytics",
  "seo",
  "scribe",
];
export const stages = [
  "Prospect",
  "Pitch sent",
  "Editor replied",
  "In review",
  "Link live",
  "Declined",
  "Not a fit",
] as const;
export type Stage = (typeof stages)[number];
export function isOpen(stage: Stage) {
  return stages.indexOf(stage) < 4;
}
export type Contact = {
  id: string;
  name: string;
  role: string;
  company: string;
  email: string;
  city: string;
  owner: string;
  list: string;
  notes: { body: string; at: number }[];
  last: number;
  archived?: boolean;
};
export type Deal = {
  id: string;
  contactId: string;
  name: string;
  value: number;
  stage: Stage;
  close: string;
  notes: string;
  updated: number;
};
export type Task = {
  id: string;
  contactId: string;
  title: string;
  due: string;
  done: boolean;
  pitchFor?: string;
};
export type MailFolder = "inbox" | "archive" | "trash" | "spam" | "sent";
export type Message = {
  fromMe: boolean;
  fromName?: string;
  signature?: string;
  body: string;
  at: number;
};
export type Thread = {
  id: string;
  contactId?: string;
  address: string;
  sender: string;
  subject: string;
  messages: Message[];
  folder: MailFolder;
  unread: boolean;
  starred: boolean;
  label: string;
  suggestion?: string;
};
export type Draft = {
  id: string;
  to: string;
  subject: string;
  body: string;
  threadId?: string;
  at: number;
};
export type Meeting = MeetingDetail & {
  contactId?: string;
  eventId?: string;
  timerStartedAt?: number;
  action?: string;
};
export type Keyword = {
  term: string;
  volume: number;
  difficulty: number;
  cpc: number;
  position: number | null;
  previous: number | null;
  page: string;
  intent: string;
};
export type TrafficDimension =
  | "source"
  | "channel"
  | "page"
  | "country"
  | "device"
  | "campaign";
export type Report = {
  id: string;
  name: string;
  days: number;
  metric: string;
  compare: boolean;
  filters: Partial<Record<TrafficDimension, string>>;
};
export type Brief = {
  id: string;
  term: string;
  title: string;
  body: string;
  updated: number;
};
export type Pitch = {
  dealId: string;
  targetUrl: string;
  prepared?: string;
  taskId?: string;
  draftId?: string;
};
export type CustomTool = {
  name: string;
  days: number;
  targetUrl: string;
  autoTask: boolean;
  autoDraft: boolean;
  pitches: Pitch[];
};
export type DemoState = {
  session: string;
  created: number;
  builderIntroSeen: boolean;
  theme: "system" | "dark" | "light";
  layout: "grid" | "list";
  /** How many apps the workspace has, to see a design with more of them. */
  appCount: 12 | 24;
  pinDefaultsVersion: 2;
  pinned: AppId[];
  workspace: Workspace;
  preferences: Preferences;
  dealView?: "inline" | "due";
  lists: string[];
  contacts: Contact[];
  deals: Deal[];
  tasks: Task[];
  threads: Thread[];
  drafts: Draft[];
  labels: string[];
  signature: string;
  meetings: Meeting[];
  folders: Folder[];
  templates: Template[];
  defaultTemplate: string;
  briefs: Brief[];
  keywords: Keyword[];
  tracked: string[];
  saved: string[];
  searches: string[];
  auditDone: string[];
  reports: Report[];
  seenAlerts: string[];
  siteName: string;
  custom?: CustomTool;
};
export function appInfo(s: DemoState, id: AppId) {
  const data = products[id];
  const prefs = s.workspace.apps[id];
  return {
    ...data,
    id,
    name:
      id === "outreach" && s.custom
        ? s.custom.name
        : (prefs?.name ?? data.name),
    description: prefs?.description ?? data.description,
  };
}
export function apps(s: DemoState) {
  const ids: AppId[] = [...standardApps, ...moreAppIds(s.appCount)];
  if (s.custom) ids.push("outreach");
  return ids
    .filter((id) => !s.workspace.apps[id]?.removed)
    .map((id) => appInfo(s, id))
    .sort(
      (a, b) =>
        Number(s.pinned.includes(b.id)) - Number(s.pinned.includes(a.id)) ||
        compareNames(a.name, b.name),
    );
}
export function uid() {
  return crypto.randomUUID();
}
export function daysFrom(start: number, count: number) {
  const d = new Date(start);
  d.setDate(d.getDate() + count);
  return d.getTime();
}
export function dateKey(time = Date.now()) {
  const d = new Date(time);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export function day(offset = 0, now = Date.now()) {
  return dateKey(daysFrom(now, offset));
}
export function shortDate(time: number | string) {
  const d = new Date(
    typeof time === "string" && time.length === 10 ? time + "T12:00" : time,
  );
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
export function clock(time: number) {
  return new Date(time).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}
export function when(time: number) {
  return dateKey(time) === day() ? clock(time) : shortDate(time);
}
export function dueLabel(due: string) {
  return due === day()
    ? "Today"
    : due === day(1)
      ? "Tomorrow"
      : due === day(-1)
        ? "Yesterday"
        : shortDate(due);
}
export const money = (value: number) =>
  value.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
export const count = (value: number) => value.toLocaleString("en-US");
export const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase())
    .join("");
export const matches = (q: string, ...values: string[]) =>
  q
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((word) => values.join(" ").toLowerCase().includes(word));
export function toggle<T>(items: T[], item: T) {
  if (items.includes(item)) items.splice(items.indexOf(item), 1);
  else items.push(item);
}
