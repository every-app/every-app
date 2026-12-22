import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { LiveSource } from "../lib/live";
import type { Levels, MeetingDetail } from "../types";
import { AppFrame, type SidebarProps } from "./AppFrame";
import { MeetingScreen, type LiveState } from "./MeetingScreen";
import { SelfTest } from "./SelfTest";

afterEach(cleanup);

function source<T>(value: T): LiveSource<T> & { set: (next: T) => void; readers: () => number } {
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set: (next) => {
      value = next;
      for (const listener of listeners) listener();
    },
    readers: () => listeners.size,
  };
}

/** Counts how often `key` of `object` is read: a component that takes it reads it at each render. */
function counted<T extends object, K extends keyof T>(object: T, key: K): { value: T; reads: () => number } {
  const kept = object[key];
  let reads = 0;
  const value = Object.defineProperty({ ...object }, key, { enumerable: true, get: () => (reads++, kept) });
  return { value, reads: () => reads };
}

const recording = { meetingId: "m-1", title: "Pricing call", startedAt: "", mic: "ok", system: "ok" } as const;

const meeting: MeetingDetail = {
  id: "m-1",
  title: "Pricing call",
  startsAt: "2026-11-02T15:00:00.000Z",
  endsAt: null,
  status: "recording",
  visibility: "private",
  ownerUserId: "u-1",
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

/** Ten levels and a second of the timer. */
function talk(levels: ReturnType<typeof source<Levels>>, elapsed: ReturnType<typeof source<number>>) {
  for (let i = 1; i <= 10; i++) act(() => levels.set({ mic: i / 10, system: 0.2 }));
  act(() => elapsed.set(62_000));
}

describe("while levels and the timer move", () => {
  it("only the recorder bar's meters and timer are drawn again, not the frame, the sidebar or the page", () => {
    const levels = source<Levels>({ mic: 0, system: 0 });
    const elapsed = source(61_000);
    const sidebar = counted<SidebarProps, "folders">(
      { current: { to: "home" }, onNavigate: () => {}, folders: { status: "ready", data: [] }, orgName: "Every", onNewNote: () => {} },
      "folders",
    );
    let layouts = 0;
    let pages = 0;
    const Page = () => <p>{`Home ${++pages}`}</p>;
    const Layout = () => {
      layouts++;
      return (
        <AppFrame
          sidebar={sidebar.value}
          recorder={{ recording, levels, elapsedMs: elapsed, here: false, onOpen: () => {}, onTranscript: () => {}, onStop: () => {} }}
        >
          <Page />
        </AppFrame>
      );
    };
    const { unmount } = render(<Layout />);
    const drawn = [layouts, pages, sidebar.reads()];
    expect(drawn[2]).toBeGreaterThan(0);

    talk(levels, elapsed);
    const bar = screen.getByRole("group", { name: "Recording" });
    expect(bar.textContent).toContain("Mic level 100%");
    expect(bar.textContent).toContain("1:02");
    expect([layouts, pages, sidebar.reads()]).toEqual(drawn);

    unmount();
    expect(levels.readers() + elapsed.readers()).toBe(0);
  });

  it("the recording meeting's page, notepad and live transcript are not drawn again", () => {
    const levels = source<Levels>({ mic: 0, system: 0 });
    const elapsed = source(61_000);
    // MeetingScreen and its transcript drawer read these at every render.
    const shown = counted(meeting, "segments");
    const live = counted<LiveState, "partial">({ recording, levels, elapsedMs: elapsed, partial: { me: "", them: "Thinking" } }, "partial");
    render(
      <MeetingScreen
        meeting={shown.value}
        phase="during"
        jottings=""
        onJottingsChange={() => {}}
        live={live.value}
        defaultTranscriptOpen
        folders={[]}
        templates={[]}
        orgName="Every"
      />,
    );
    expect(screen.getByText("Hello there.")).toBeTruthy();
    const drawn = [shown.reads(), live.reads()];
    expect(Math.min(...drawn)).toBeGreaterThan(0);

    talk(levels, elapsed);
    const bar = screen.getByRole("group", { name: "Recording" });
    expect(bar.textContent).toContain("Mic level 100%");
    expect(bar.textContent).toContain("1:02");
    expect([shown.reads(), live.reads()]).toEqual(drawn);
  });

  it("the audio check moves its own meters only", () => {
    const levels = source<Levels>({ mic: 0, system: 0 });
    let settings = 0;
    const Settings = () => {
      settings++;
      return <SelfTest state={{ kind: "checking", levels }} onStart={() => {}} onStop={() => {}} onOpenSettings={() => {}} />;
    };
    render(<Settings />);
    act(() => levels.set({ mic: 0.6, system: 0.3 }));
    expect(screen.getAllByRole("meter").map((m) => m.getAttribute("aria-valuenow"))).toEqual(["60", "30"]);
    expect(settings).toBe(1);
  });
});
