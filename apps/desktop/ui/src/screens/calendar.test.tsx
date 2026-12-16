import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComingUp } from "../types";
import { HomeScreen } from "./HomeScreen";
import { SettingsScreen, type CalendarConnection } from "./SettingsScreen";

afterEach(cleanup);

// Google Calendar that can't be used: each state says what happened and who does what next, and a
// button only where a click does something.

function home(
  comingUp: ComingUp,
  handlers: {
    onConnect?: () => void;
    onSetup?: () => void;
    onRetry?: () => void;
  } = {},
) {
  render(
    <HomeScreen
      comingUp={{ status: "ready", data: comingUp }}
      recent={{ status: "ready", data: [] }}
      onTakeNotes={() => {}}
      onOpenMeeting={() => {}}
      onConnectCalendar={handlers.onConnect ?? (() => {})}
      onOpenCalendarSetup={handlers.onSetup}
      onRetry={handlers.onRetry}
    />,
  );
}

function settings(
  calendar: CalendarConnection,
  handlers: { onConnect?: () => void; onSetup?: () => void } = {},
) {
  render(
    <SettingsScreen
      account={{ status: "loading" }}
      permissions={{ status: "loading" }}
      calendar={{ status: "ready", data: calendar }}
      launchAtLogin
      detectCalls
      theme="system"
      onConnectCalendar={handlers.onConnect ?? (() => {})}
      onOpenCalendarSetup={handlers.onSetup}
    />,
  );
}

describe("Google not set up on the Gateway", () => {
  it("tells a member to ask an owner or admin, with no button that does nothing", () => {
    home({
      state: "unavailable",
      reason: "not_configured",
      help: { admin: false, orgName: "Acme" },
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Google Calendar isn't set up for Acme yet. Ask an owner or admin to add Google to Every App (Settings → Integrations → Providers). Then connect your calendar here.",
    );
    expect(
      screen.queryByRole("button", { name: /Connect|Providers/ }),
    ).toBeNull();
  });

  it("tells an admin where to add it, in the Gateway's words, and opens that page", () => {
    const onSetup = vi.fn();
    home(
      {
        state: "unavailable",
        reason: "not_configured",
        help: {
          admin: true,
          orgName: "Acme",
          canOpenSetup: true,
          detail:
            "Google Workspace isn't set up on this Gateway: it needs GOOGLE_WORKSPACE_CLIENT_ID.",
        },
      },
      { onSetup },
    );
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toContain(
      "Google isn't set up on Acme's Every App Gateway yet, so there is no calendar to connect. Add a Google client under Settings → Integrations → Providers, then connect here.",
    );
    expect(status).toContain("it needs GOOGLE_WORKSPACE_CLIENT_ID");
    fireEvent.click(screen.getByRole("button", { name: "Open Providers" }));
    expect(onSetup).toHaveBeenCalledOnce();
  });

  it("says the same in Settings", () => {
    const onSetup = vi.fn();
    settings(
      {
        state: "unavailable",
        reason: "not_configured",
        help: { admin: true, orgName: "Acme", canOpenSetup: true },
      },
      { onSetup },
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Add a Google client under Settings → Integrations → Providers",
    );
    fireEvent.click(screen.getByRole("button", { name: "Open Providers" }));
    expect(onSetup).toHaveBeenCalledOnce();
  });

  it("an older Scribe, which names no reason or role, still says who sets it up", () => {
    settings({ state: "unavailable" });
    expect(screen.getByRole("status").textContent).toBe(
      "Google Calendar isn't set up on this workspace yet. An owner or admin adds Google to Every App under Settings → Integrations → Providers.",
    );
  });

  it("names the other reasons there is nothing to connect", () => {
    home({
      state: "unavailable",
      reason: "not_listed",
      help: { admin: false, orgName: "Acme" },
    });
    expect(screen.getByRole("status").textContent).toBe(
      "The Scribe on Acme is a version from before calendar reminders. Ask an owner or admin to update it.",
    );
    cleanup();
    home({
      state: "unavailable",
      reason: "api_disabled",
      help: {
        admin: true,
        detail: "Google Calendar API has not been used in project 1.",
      },
    });
    expect(screen.getByRole("status").textContent).toContain(
      "the Google Calendar API is off in the Google Cloud project your Google client belongs to",
    );
    expect(screen.getByRole("status").textContent).toContain(
      "Google Calendar API has not been used in project 1.",
    );
    cleanup();
    home({
      state: "unavailable",
      reason: "api_disabled",
      help: { admin: false, orgName: "Acme" },
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Google won't share calendars with Acme. Ask an owner or admin to turn on the Google Calendar API for the workspace's Google client.",
    );
  });
});

describe("Connecting in the browser", () => {
  it("offers Connect, and the click reaches the app", () => {
    const onConnect = vi.fn();
    home({ state: "disconnected", reconnect: false }, { onConnect });
    fireEvent.click(
      screen.getByRole("button", { name: "Connect Google Calendar" }),
    );
    expect(onConnect).toHaveBeenCalledOnce();
  });

  it("shows it is waiting on the browser, and can open it again", () => {
    const onConnect = vi.fn();
    home(
      { state: "disconnected", reconnect: false, attempt: "waiting" },
      { onConnect },
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Finish connecting in your browser. This updates by itself once Google Calendar is connected.",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open the browser again" }),
    );
    expect(onConnect).toHaveBeenCalledOnce();
    cleanup();
    settings({ state: "disconnected", reconnect: false, attempt: "waiting" });
    expect(screen.getByRole("status").textContent).toContain(
      "Finish connecting in your browser.",
    );
    expect(screen.getByRole("button", { name: "Open again" })).toBeTruthy();
  });

  it("says so when the person is back without a connection, and who looks at an error", () => {
    home({
      state: "disconnected",
      reconnect: false,
      attempt: "unfinished",
      help: { admin: false, orgName: "Acme" },
    });
    expect(screen.getByRole("status").textContent).toBe(
      "Google Calendar isn't connected yet. If your browser is still asking, finish there. If it showed an error, send it to an owner or admin of Acme: the workspace's Google setup needs fixing.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    cleanup();
    settings({
      state: "disconnected",
      reconnect: false,
      attempt: "unfinished",
      help: { admin: true },
    });
    expect(screen.getByRole("status").textContent).toContain(
      "If it showed an error, check the Google client under Settings → Integrations → Providers.",
    );
  });

  it("asks to reconnect a connection that stopped working, or one without calendar access", () => {
    home({ state: "disconnected", reconnect: true });
    expect(screen.getByRole("status").textContent).toBe(
      "Your Google Calendar connection stopped working. Reconnect to see upcoming meetings.",
    );
    expect(
      screen.getByRole("button", { name: "Reconnect Google Calendar" }),
    ).toBeTruthy();
    cleanup();
    settings({ state: "disconnected", reconnect: true, scope: true });
    expect(screen.getByRole("status").textContent).toBe(
      "Google didn't let Scribe read your calendar. Reconnect and allow calendar access.",
    );
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy();
  });

  it("offers Try again when Google didn't answer", () => {
    const onRetry = vi.fn();
    home(
      {
        state: "error",
        message: "Couldn't read your Google Calendar just now.",
      },
      { onRetry },
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
