// What Home's "Coming up" card and Settings' Google Calendar row say when the calendar can't be
// used, and the one thing to do about it. Each message says what happened and who does what next:
// a member is told to ask an owner or admin, an admin where to fix it.

import type { CalendarHelp, CalendarUnavailableReason } from "../types";

/** `connect`, `reconnect`, `again`: open the connect link. `setup`: open the Gateway's Providers
 * page. `gateway`: connect an Every App Gateway to this Mac (there is none yet). */
export type CalendarAction =
  | "connect"
  | "reconnect"
  | "again"
  | "reopen"
  | "setup"
  | "gateway";

export interface CalendarCopy {
  text: string;
  /** The Gateway's or Google's own words, shown smaller to whoever can act on them. */
  detail?: string;
  action?: CalendarAction;
  /** Waiting on the browser. */
  waiting?: boolean;
}

/** Where a Google client is added, as the Gateway's sidebar names it. */
const PROVIDERS = "Settings → Integrations → Providers";

const workspace = (help?: CalendarHelp) =>
  help?.orgName?.trim() || "this workspace";

export function unavailableCopy(
  reason: CalendarUnavailableReason | undefined,
  help?: CalendarHelp,
): CalendarCopy {
  const org = workspace(help);
  const admin = help?.admin;
  if (reason === "this_mac") {
    return {
      text: "Your calendar shows here once an Every App Gateway is connected. Until then, start a note whenever a meeting begins.",
      action: "gateway",
    };
  }
  if (reason === "no_gateway") {
    return {
      text: "This Scribe isn't running behind an Every App Gateway, so there is no Google to connect.",
    };
  }
  if (reason === "not_listed") {
    return {
      text:
        admin === true
          ? `The Scribe on ${org} is a version from before calendar reminders. Update Scribe on your Gateway to turn them on.`
          : `The Scribe on ${org} is a version from before calendar reminders. Ask an owner or admin to update it.`,
    };
  }
  if (reason === "api_disabled") {
    return admin === true
      ? {
          text: "Google won't share calendars: the Google Calendar API is off in the Google Cloud project your Google client belongs to. Turn it on there (APIs & Services → Library → Google Calendar API).",
          detail: help?.detail,
        }
      : {
          text: `Google won't share calendars with ${org}. Ask an owner or admin to turn on the Google Calendar API for the workspace's Google client.`,
        };
  }
  if (admin === true) {
    return {
      text: `Google isn't set up on ${org}'s Every App Gateway yet, so there is no calendar to connect. Add a Google client under ${PROVIDERS}, then connect here.`,
      detail: help?.detail,
      action: help?.canOpenSetup ? "setup" : undefined,
    };
  }
  if (admin === false) {
    return {
      text: `Google Calendar isn't set up for ${org} yet. Ask an owner or admin to add Google to Every App (${PROVIDERS}). Then connect your calendar here.`,
    };
  }
  return {
    text: `Google Calendar isn't set up on this workspace yet. An owner or admin adds Google to Every App under ${PROVIDERS}.`,
  };
}

export function disconnectedCopy(
  c: {
    reconnect: boolean;
    attempt?: "waiting" | "unfinished";
    scope?: boolean;
    help?: CalendarHelp;
  },
  /** What the screen says when nothing is wrong: the calendar just isn't connected yet. */
  invitation: string,
): CalendarCopy {
  if (c.attempt === "waiting") {
    return {
      text: "Finish connecting in your browser. This updates by itself once Google Calendar is connected.",
      action: "reopen",
      waiting: true,
    };
  }
  if (c.attempt === "unfinished") {
    const next =
      c.help?.admin === true
        ? `If it showed an error, check the Google client under ${PROVIDERS}.`
        : `If it showed an error, send it to an owner or admin of ${workspace(c.help)}: the workspace's Google setup needs fixing.`;
    return {
      text: `Google Calendar isn't connected yet. If your browser is still asking, finish there. ${next}`,
      action: "again",
    };
  }
  if (c.scope) {
    return {
      text: "Google didn't let Scribe read your calendar. Reconnect and allow calendar access.",
      action: "reconnect",
    };
  }
  if (c.reconnect) {
    return {
      text: "Your Google Calendar connection stopped working. Reconnect to see upcoming meetings.",
      action: "reconnect",
    };
  }
  return { text: invitation, action: "connect" };
}

export function actionLabel(action: CalendarAction, short = false): string {
  switch (action) {
    case "connect":
      return short ? "Connect" : "Connect Google Calendar";
    case "reconnect":
      return short ? "Reconnect" : "Reconnect Google Calendar";
    case "again":
      return "Try again";
    case "reopen":
      return short ? "Open again" : "Open the browser again";
    case "setup":
      return "Open Providers";
    case "gateway":
      return short ? "Connect" : "Connect a Gateway";
  }
}
