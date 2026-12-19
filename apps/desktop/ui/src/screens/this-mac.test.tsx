import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MeetingDetail } from "../types";
import { Sidebar, type SidebarProps } from "./AppFrame";
import { HomeScreen } from "./HomeScreen";
import { MeetingScreen } from "./MeetingScreen";
import { OnboardingScreen } from "./OnboardingScreen";
import { SettingsScreen } from "./SettingsScreen";

afterEach(cleanup);

// No Gateway is connected: everything is on this Mac. The screens drop what needs a team or a
// model, and say once, where it is missed, that a Gateway brings it.

const meeting: MeetingDetail = {
  id: "m-1",
  title: "Pricing call",
  startsAt: "2026-11-02T15:00:00.000Z",
  endsAt: "2026-11-02T15:30:00.000Z",
  status: "done",
  visibility: "private",
  ownerUserId: "this-mac",
  ownerEmail: null,
  attendeeCount: 0,
  mine: true,
  attendees: [],
  folders: [],
  template: { id: "general", name: "General", chosen: false },
  segments: [{ seq: 1, startedMs: 0, endedMs: 1000, speaker: "me", text: "Hello there." }],
  notes: null,
  jottings: null,
  shareLinks: [],
};

describe("first run without a Gateway", () => {
  it("is three steps, starting with permissions", () => {
    render(
      <OnboardingScreen
        step="permissions"
        appName="Scribe"
        optionalGateway
        permissions={{ mic: "unknown", systemAudio: "unknown", notifications: "unknown" }}
      />,
    );
    expect(screen.getByText("Step 1 of 3")).toBeTruthy();
    expect(screen.queryByLabelText("Your Gateway address")).toBeNull();
    // No calendar to be reminded from.
    expect(screen.getByText("Get asked to record when a call starts.")).toBeTruthy();
    expect(screen.queryByText("Get notified before meetings.")).toBeNull();
  });

  it("Connect a Gateway is optional: it says what a Gateway adds, what happens to this Mac's meetings, and leads back", () => {
    const onNotNow = vi.fn();
    render(<OnboardingScreen step="gateway" appName="Scribe" optionalGateway onNotNow={onNotNow} address="" />);
    expect(screen.getByText("Optional")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Connect a Gateway" })).toBeTruthy();
    expect(screen.getByText(/Share meetings with your team, see your calendar, and have notes written for you/)).toBeTruthy();
    expect(screen.getByText(/The meetings already on this Mac stay on this Mac.*sign out of it and these are back\./)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onNotNow).toHaveBeenCalledOnce();
  });

  it("after a Gateway's sign-in ended: asks for it again without pitching one, and offers this Mac instead", () => {
    const onNotNow = vi.fn();
    render(
      <OnboardingScreen
        step="gateway"
        appName="Scribe"
        optionalGateway
        signInAgain
        onNotNow={onNotNow}
        address="apps.acme.com"
        error="Your sign-in expired. Sign in again."
      />,
    );
    expect(screen.getByText("Signed out")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sign in to your Gateway again" })).toBeTruthy();
    expect(screen.getByText("Your sign-in expired. Sign in again.")).toBeTruthy();
    expect(screen.getByText(/Without it, you see the meetings kept on this Mac/)).toBeTruthy();
    expect(screen.queryByText(/Share meetings with your team/)).toBeNull();
    expect(screen.queryByText(/No Gateway yet/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use this Mac without a Gateway" }));
    expect(onNotNow).toHaveBeenCalledOnce();
  });

  it("after a Gateway's sign-in ended, the app isn't on it: the install command is there, and so is this Mac", () => {
    const onNotNow = vi.fn();
    render(
      <OnboardingScreen
        step="add-app"
        appName="Scribe"
        optionalGateway
        signInAgain
        onNotNow={onNotNow}
        gatewayHost="apps.acme.com"
        setupCommands={{ cli: "npm i -g everyapp", gateway: "everyapp setup", scribe: "everyapp install scribe" }}
      />,
    );
    expect(screen.getByText("everyapp install scribe")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use this Mac without a Gateway" }));
    expect(onNotNow).toHaveBeenCalledOnce();
  });

  it("signing in to a Gateway again, permissions read as with a Gateway", () => {
    render(
      <OnboardingScreen
        step="permissions"
        appName="Scribe"
        optionalGateway
        signInAgain
        permissions={{ mic: "unknown", systemAudio: "unknown", notifications: "unknown" }}
      />,
    );
    expect(screen.getByText("Get notified before meetings.")).toBeTruthy();
  });

  it("a Gateway that must come first has no Not now", () => {
    render(<OnboardingScreen step="gateway" appName="Scribe" address="" />);
    expect(screen.getByText("Step 1 of 4")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Connect your Gateway" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
  });
});

describe("Home without a Gateway", () => {
  it("says the calendar comes with a Gateway, and where to connect one", () => {
    const onConnectGateway = vi.fn();
    const onConnectCalendar = vi.fn();
    render(
      <HomeScreen
        comingUp={{ status: "ready", data: { state: "unavailable", reason: "this_mac", help: { admin: false } } }}
        recent={{ status: "ready", data: [] }}
        onTakeNotes={() => {}}
        onOpenMeeting={() => {}}
        onConnectCalendar={onConnectCalendar}
        onConnectGateway={onConnectGateway}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Your calendar shows here once an Every App Gateway is connected. Until then, start a note whenever a meeting begins.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Connect a Gateway" }));
    expect(onConnectGateway).toHaveBeenCalledOnce();
    expect(onConnectCalendar).not.toHaveBeenCalled();
  });
});

describe("Settings without a Gateway", () => {
  it("has a Gateway section in place of the account, and no calendar row", () => {
    const onConnect = vi.fn();
    render(
      <SettingsScreen
        account={{ status: "loading" }}
        permissions={{ status: "loading" }}
        calendar={{ status: "ready", data: { state: "unavailable", reason: "this_mac", help: { admin: false } } }}
        launchAtLogin
        detectCalls
        theme="system"
        gateway={{ onConnect }}
        onSignOut={() => {}}
      />,
    );
    expect(screen.getByText("Every App Gateway")).toBeTruthy();
    expect(screen.getByText("Optional. Your meetings and dictation stay on this Mac without one.")).toBeTruthy();
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.queryByText("Account")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
    expect(screen.queryByText(/Google Calendar/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connect a Gateway" }));
    expect(onConnect).toHaveBeenCalledOnce();
  });
});

describe("a meeting without a Gateway", () => {
  const base = { jottings: "", onJottingsChange: () => {}, folders: [], templates: [], orgName: "Team", writtenNotes: false, sharing: false };

  it("has the person's own notes and the transcript: no jottings tab, template or sharing", () => {
    render(<MeetingScreen {...base} meeting={{ ...meeting, notes: { markdown: "- pricing", model: "manual", generatedAt: "", editedAt: null } }} phase="after" />);
    expect(screen.getByText("pricing")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Your jottings" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Transcript" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Share/ })).toBeNull();
    expect(screen.queryByTitle("The template the notes are written with")).toBeNull();
  });

  it("with no notes: write them here (a Gateway wouldn't write them for a meeting kept on this Mac)", () => {
    const onSaveNotes = vi.fn();
    render(<MeetingScreen {...base} meeting={meeting} phase="after" onSaveNotes={onSaveNotes} />);
    expect(screen.getByText("No notes for this meeting.")).toBeTruthy();
    expect(screen.getByText("What was said is under Transcript.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect a Gateway" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Write notes" }));
    const editor = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "My own notes" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    expect(onSaveNotes).toHaveBeenCalledWith("My own notes");
  });

  it("while recording: the notepad promises only what happens here", () => {
    render(
      <MeetingScreen
        {...base}
        meeting={{ ...meeting, status: "recording", endsAt: null }}
        phase="during"
        live={{ recording: { meetingId: "m-1", title: "Pricing call", startedAt: meeting.startsAt, mic: "ok", system: "ok" }, levels: { mic: 0, system: 0 }, partial: { me: "", them: "" }, elapsedMs: 1000 }}
      />,
    );
    expect(screen.getByPlaceholderText("Write notes as you go. They are kept with the transcript.")).toBeTruthy();
  });

  it("left recording: Finish keeps it as it is, with no notes to write", () => {
    const onFinish = vi.fn();
    render(<MeetingScreen {...base} meeting={{ ...meeting, status: "recording", endsAt: null }} phase="after" onFinish={onFinish} />);
    expect(screen.getByText("Finish it to keep what was transcribed and your notes.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Finish" }));
    expect(onFinish).toHaveBeenCalledOnce();
  });
});

describe("the sidebar without a Gateway", () => {
  const base: SidebarProps = {
    current: { to: "home" },
    onNavigate: () => {},
    folders: { status: "ready", data: [] },
    orgName: "Team",
    account: null,
    team: false,
    onNewFolder: () => {},
    onNewNote: () => {},
  };

  it("has no team: no Shared with me or Templates, and New folder makes a private one at once", () => {
    const onNewFolder = vi.fn();
    render(<Sidebar {...base} onNewFolder={onNewFolder} />);
    expect(screen.queryByText("Shared with me")).toBeNull();
    expect(screen.queryByText("Templates")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    expect(onNewFolder).toHaveBeenCalledWith("private");
    // Nobody is signed in: the foot is Settings alone.
    expect(screen.getByRole("button", { name: "Settings" }).textContent).toBe("Settings");
  });

  it("with a Gateway they are there", () => {
    render(<Sidebar {...base} team account={{ name: "Ben", email: "ben@every.to", orgName: "Every" }} />);
    expect(screen.getByText("Shared with me")).toBeTruthy();
    expect(screen.getByText("Templates")).toBeTruthy();
  });
});
