import { describe, expect, it } from "vitest";
import type { CalendarSnapshot } from "@shared/ipc";
import { calendarConnectionOf, comingUpFrom, connectRefusal } from "../src/renderer/src/calendar";
import { CONNECT_GIVE_UP_MS, CONNECT_SETTLE_MS, connectTarget, nextProgress } from "../src/main/calendar/connect";
import { cameBackOnline } from "../src/renderer/src/connection";

const event = { id: "e1", title: "Acme renewal", start: "2026-11-02T15:00:00.000Z", end: "2026-11-02T15:30:00.000Z", attendees: [] };

describe("Coming up after an outage (Codex V5)", () => {
  it("keeps the events main already has when a refresh fails", () => {
    const failedRefresh: CalendarSnapshot = { connected: true, events: [event], lastRefresh: "2026-11-02T14:00:00.000Z", error: "Couldn't reach Scribe: fetch failed" };
    const shown = comingUpFrom(failedRefresh);
    expect(shown).toMatchObject({ status: "ready", data: { state: "ok", events: [{ id: "e1", title: "Acme renewal" }] } });
  });

  it("shows the error only when there's nothing else, and clears when main refreshes", () => {
    const nothing: CalendarSnapshot = { connected: true, events: [], error: "Couldn't reach Scribe: fetch failed" };
    expect(comingUpFrom(nothing)).toEqual({ status: "ready", data: { state: "error", message: "Couldn't reach Scribe: fetch failed" } });
    // A successful refresh drops `error` (main's CalendarService): the card is back.
    const refreshed: CalendarSnapshot = { connected: true, events: [event], lastRefresh: "2026-11-02T14:05:00.000Z" };
    expect(comingUpFrom(refreshed)).toMatchObject({ status: "ready", data: { state: "ok" } });
  });

  it("asks for a refresh exactly when the connection comes back", () => {
    expect(cameBackOnline("offline", "online")).toBe(true);
    expect(cameBackOnline("signin-needed", "online")).toBe(true);
    expect(cameBackOnline("online", "online")).toBe(false);
    expect(cameBackOnline("online", "offline")).toBe(false);
  });
});

const at = "2026-12-08T10:00:00.000Z";
const https = (url: string) => url.startsWith("https://");
const LINK = "https://gateway.test/connect/google-workspace?app=scribe";

describe("Google Calendar that can't be connected", () => {
  it("says why there is nothing to connect, and who is asking", () => {
    const snapshot: CalendarSnapshot = { connected: false, events: [], lastRefresh: at, admin: false, issue: { reason: "not_configured", detail: "Google Workspace isn't set up on this Gateway." } };
    const help = { admin: false, orgName: "Acme", detail: "Google Workspace isn't set up on this Gateway.", canOpenSetup: undefined };
    expect(comingUpFrom(snapshot, undefined, undefined, "Acme")).toEqual({ status: "ready", data: { state: "unavailable", reason: "not_configured", help } });
    // Settings draws the same thing.
    expect(calendarConnectionOf(snapshot, "ben@acme.test", "Acme")).toEqual({ state: "unavailable", reason: "not_configured", help });
  });

  it("an older Scribe's bare \"not available\" still reads as not set up, never as a Connect button", () => {
    const snapshot: CalendarSnapshot = { connected: false, events: [], lastRefresh: at, issue: { reason: "unavailable" } };
    expect(comingUpFrom(snapshot)).toMatchObject({ status: "ready", data: { state: "unavailable", help: { admin: undefined } } });
    expect(comingUpFrom(snapshot)).not.toHaveProperty("data.reason");
  });

  it("a connection Google or the Gateway no longer honours asks to reconnect", () => {
    const expired: CalendarSnapshot = { connected: true, events: [], lastRefresh: at, connectUrl: LINK, issue: { reason: "reconnect" } };
    expect(comingUpFrom(expired)).toMatchObject({ data: { state: "disconnected", reconnect: true, scope: false } });
    const scope: CalendarSnapshot = { ...expired, issue: { reason: "scope" } };
    expect(calendarConnectionOf(scope, undefined)).toMatchObject({ state: "disconnected", reconnect: true, scope: true });
  });

  it("the Calendar API being off is an admin's to fix, with Google's words", () => {
    const snapshot: CalendarSnapshot = { connected: true, events: [], lastRefresh: at, admin: true, issue: { reason: "api_disabled", detail: "Google Calendar API has not been used in project 1." } };
    expect(comingUpFrom(snapshot)).toMatchObject({ data: { state: "unavailable", reason: "api_disabled", help: { admin: true, detail: "Google Calendar API has not been used in project 1." } } });
  });

  it("Google not answering keeps the events on screen, and says so only when there are none", () => {
    const withEvents: CalendarSnapshot = { connected: true, events: [event], lastRefresh: at, issue: { reason: "unreachable" } };
    expect(comingUpFrom(withEvents)).toMatchObject({ data: { state: "ok" } });
    expect(comingUpFrom({ ...withEvents, events: [] })).toEqual({ status: "ready", data: { state: "error", message: "Couldn't read your Google Calendar just now." } });
  });

  it("Settings waits for main's first answer, then says connected", () => {
    expect(calendarConnectionOf({ connected: true, events: [] }, "ben@acme.test")).toBeUndefined();
    expect(calendarConnectionOf({ connected: true, events: [], lastRefresh: at }, "ben@acme.test")).toEqual({ state: "connected", email: "ben@acme.test" });
  });
});

describe("A click on Connect Google Calendar", () => {
  const disconnected: CalendarSnapshot = { connected: false, events: [], lastRefresh: at, connectUrl: LINK };

  it("opens the connect link", () => {
    expect(connectTarget(disconnected, https)).toEqual({ url: LINK });
    // The link /me gave at sign-in, when the calendar poll has none.
    expect(connectTarget({ ...disconnected, connectUrl: undefined }, https, LINK)).toEqual({ url: LINK });
    // Connected, but Google wants the person again.
    expect(connectTarget({ ...disconnected, connected: true, issue: { reason: "scope" } }, https)).toEqual({ url: LINK });
  });

  it("opens nothing, and says why, when there is no link to open", () => {
    expect(connectTarget({ ...disconnected, connectUrl: undefined }, https)).toEqual({ refused: "no_link" });
    expect(connectTarget({ ...disconnected, connectUrl: "javascript:alert(1)" }, https)).toEqual({ refused: "no_link" });
    expect(connectTarget({ ...disconnected, connectUrl: undefined, issue: { reason: "not_configured" } }, https, LINK)).toEqual({ refused: "unavailable" });
    expect(connectTarget({ connected: true, events: [], lastRefresh: at }, https, LINK)).toEqual({ refused: "connected" });
    for (const reason of ["unavailable", "connected", "no_link", "browser", "signed_out"] as const) {
      expect(connectRefusal(reason).text.length).toBeGreaterThan(10);
    }
  });

  it("waits while the browser has it, and notices when it ends", () => {
    const since = Date.parse(at);
    const waiting = { state: "waiting", since: at } as const;
    const snapshot: CalendarSnapshot = { ...disconnected, connect: waiting };
    // Still out.
    expect(nextProgress(waiting, snapshot, { now: since + 30_000, cameBack: false })).toEqual(waiting);
    expect(comingUpFrom(snapshot)).toMatchObject({ data: { state: "disconnected", attempt: "waiting" } });
    // The window's own focus right after the browser opened isn't the person coming back.
    expect(nextProgress(waiting, snapshot, { now: since + CONNECT_SETTLE_MS - 1, cameBack: true })).toEqual(waiting);
    // Back in the app without a connection: abandoned, declined, or the browser showed an error.
    expect(nextProgress(waiting, snapshot, { now: since + 30_000, cameBack: true })).toEqual({ state: "unfinished" });
    expect(comingUpFrom({ ...snapshot, connect: { state: "unfinished" } })).toMatchObject({ data: { state: "disconnected", attempt: "unfinished" } });
    // Nobody came back: five minutes is the end of waiting.
    expect(nextProgress(waiting, snapshot, { now: since + CONNECT_GIVE_UP_MS, cameBack: false })).toEqual({ state: "unfinished" });
    // Connected (even late, after "unfinished"): done.
    const connected: CalendarSnapshot = { connected: true, events: [], lastRefresh: at };
    expect(nextProgress(waiting, connected, { now: since + 30_000, cameBack: false })).toBeUndefined();
    expect(nextProgress({ state: "unfinished" }, connected, { now: since + 60_000, cameBack: false })).toBeUndefined();
    // An admin removed Google meanwhile: the card says that instead.
    expect(nextProgress(waiting, { ...snapshot, issue: { reason: "not_configured" } }, { now: since + 30_000, cameBack: false })).toBeUndefined();
  });
});
