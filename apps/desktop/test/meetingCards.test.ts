import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarEvent, UpcomingResponse } from "@shared/api";

const power = vi.hoisted(() => ({ resume: () => {}, notified: [] as { title: string; body: string }[] }));
vi.mock("electron", () => ({
  app: { isPackaged: false, getName: () => "Every App", setName: () => {}, setPath: () => {}, getPath: () => "/tmp", commandLine: { hasSwitch: () => false, getSwitchValue: () => "" } },
  Notification: class {
    static isSupported = () => true;
    constructor(readonly options: { title: string; body: string }) {}
    show() {
      power.notified.push(this.options);
    }
  },
  powerMonitor: { on: (_: string, fn: () => void) => (power.resume = fn) },
}));

import { validArgs } from "../src/main/ipcValidation";
import { promptBounds } from "../src/main/calendar/cards";
import { CalendarService } from "../src/main/calendar/service";

const START = Date.parse("2026-12-22T15:00:00Z");
const MIN = 60_000;
const meeting = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e1",
  title: "Weekly sync",
  start: new Date(START).toISOString(),
  end: new Date(START + 30 * MIN).toISOString(),
  conferenceUrl: "https://meet.test/abc",
  attendees: [],
  ...over,
});

function setup(events: CalendarEvent[]) {
  const world = { events, offline: false, recording: false };
  const api = {
    upcoming: async () => {
      if (world.offline) throw new Error("offline");
      return { events: world.events, connected: true } as UpcomingResponse;
    },
  };
  const takeNotes = vi.fn(async (_event: CalendarEvent, _join: boolean) => {});
  const auth: { api: unknown } = { api };
  const service = new CalendarService(
    Object.assign(auth, { handleError: () => false }) as never,
    { takeNotes, recordCall: () => {}, isRecording: () => world.recording, recordingEventId: () => undefined },
    () => {},
  );
  const titles = () => service.prompts.cards.map((c) => c.title);
  return { world, auth, service, takeNotes, titles };
}

beforeEach(() => {
  vi.useFakeTimers({ now: START - 10 * MIN });
  power.notified.length = 0;
});
afterEach(() => void vi.useRealTimers());

describe("the meeting card", () => {
  it("comes up a minute before the meeting and stays until it is five minutes in", async () => {
    const { service, titles } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(9 * MIN - 1000);
    expect(titles()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(titles()).toEqual(["Weekly sync"]);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(titles()).toEqual(["Weekly sync"]);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(titles()).toEqual([]);
    service.stop();
  });

  it("comes up on wake when the Mac slept past the reminder, before the network is back", async () => {
    const { world, service, titles } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    world.offline = true;
    // Asleep: the clock moves, the timers don't.
    vi.setSystemTime(START + 34_000);
    power.resume();
    expect(titles()).toEqual(["Weekly sync"]);
    service.stop();
  });

  it("sleeping through part of the wait doesn't make the reminder late", async () => {
    const { world, service, titles } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    world.offline = true;
    vi.setSystemTime(START - 2 * MIN);
    power.resume();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(titles()).toEqual(["Weekly sync"]);
    service.stop();
  });

  it("comes up when the app opens within five minutes of the start, not later", async () => {
    for (const [late, expected] of [[4, ["Weekly sync"]], [6, []]] as const) {
      vi.setSystemTime(START + late * MIN);
      const { service, titles } = setup([meeting()]);
      service.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(titles()).toEqual(expected);
      service.stop();
    }
  });

  it("closed before the start, it isn't asked again", async () => {
    const { service, titles, takeNotes } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(9 * MIN);
    service.act("e1", "dismiss");
    await vi.advanceTimersByTimeAsync(4 * MIN);
    expect(titles()).toEqual([]);
    expect(takeNotes).not.toHaveBeenCalled();
    service.stop();
  });

  it("joins or takes notes once, and comes back with the reason when notes don't start", async () => {
    const { service, takeNotes } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(9 * MIN);
    takeNotes.mockRejectedValueOnce(new Error("No microphone."));
    service.act("e1", "join");
    service.act("e1", "join");
    expect(service.prompts.cards).toEqual([]);
    expect(takeNotes.mock.calls.map(([e, join]) => [e.id, join])).toEqual([["e1", true]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.prompts.cards).toMatchObject([{ id: "e1", error: "No microphone." }]);
    service.act("e1", "notes");
    expect(takeNotes).toHaveBeenLastCalledWith(expect.objectContaining({ id: "e1" }), false);
    service.stop();
  });

  it("goes when the meeting is moved, follows a new title, and shows meetings at once side by side", async () => {
    const { world, service, titles } = setup([meeting(), meeting({ id: "e2", title: "Other" })]);
    service.start();
    await vi.advanceTimersByTimeAsync(9 * MIN);
    expect(titles()).toEqual(["Weekly sync", "Other"]);
    world.events = [meeting({ title: "Renamed" }), meeting({ id: "e2", title: "Other", start: new Date(START + 60 * MIN).toISOString(), end: undefined })];
    await service.refresh();
    expect(titles()).toEqual(["Renamed"]);
    service.stop();
    expect(titles()).toEqual([]);
  });

  it("nothing of the last Gateway's comes up after switching: not a late answer, not a failed start", async () => {
    const { auth, service, titles, takeNotes } = setup([meeting()]);
    vi.setSystemTime(START - 30_000);
    service.start();
    const late = service.refresh();
    auth.api = { upcoming: async () => ({ events: [], connected: true }) };
    await late;
    await vi.advanceTimersByTimeAsync(0);
    expect(titles()).toEqual([]);

    const other = setup([meeting()]);
    other.service.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(other.titles()).toEqual(["Weekly sync"]);
    let fail = (_: Error) => {};
    other.takeNotes.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    other.service.act("e1", "notes");
    other.auth.api = auth.api;
    fail(new Error("gone"));
    await vi.advanceTimersByTimeAsync(0);
    expect(other.titles()).toEqual([]);
    expect(takeNotes).not.toHaveBeenCalled();
    service.stop();
    other.service.stop();
  });

  it("a start that fails after the meeting was cancelled doesn't bring its card back", async () => {
    const { world, service, titles, takeNotes } = setup([meeting()]);
    vi.setSystemTime(START - 30_000);
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    let fail = (_: Error) => {};
    takeNotes.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    service.act("e1", "notes");
    world.events = [];
    await service.refresh();
    fail(new Error("No microphone."));
    await vi.advanceTimersByTimeAsync(0);
    expect(titles()).toEqual([]);
    service.stop();
  });

  it("a meeting that starts during a recording isn't nudged", async () => {
    vi.setSystemTime(START + MIN);
    const { world, service, titles } = setup([meeting()]);
    world.recording = true;
    service.start();
    await vi.advanceTimersByTimeAsync(MIN);
    expect(titles()).toEqual([]);
    service.stop();
  });

  it("a start that fails too late for a card, or after a sign-out, still says so", async () => {
    for (const signOut of [false, true]) {
      power.notified.length = 0;
      vi.setSystemTime(START + 4.9 * MIN);
      const { service, titles, takeNotes } = setup([meeting()]);
      service.start();
      await vi.advanceTimersByTimeAsync(0);
      let fail = (_: Error) => {};
      takeNotes.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
      service.act("e1", "notes");
      if (signOut) service.stop();
      else await vi.advanceTimersByTimeAsync(8000);
      fail(new Error("No microphone."));
      await vi.advanceTimersByTimeAsync(0);
      expect(titles()).toEqual([]);
      expect(power.notified).toEqual([{ title: "Scribe couldn't start", body: "No microphone." }]);
      service.stop();
    }
  });

  it("a meeting whose notes were stopped early isn't asked about again", async () => {
    const { world, service, titles } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(9 * MIN);
    world.recording = true;
    service.recordingStarted("e1");
    await vi.advanceTimersByTimeAsync(2 * MIN);
    world.recording = false;
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(titles()).toEqual([]);
    service.stop();
  });

  it("notes taken and stopped before the reminder was due: no reminder", async () => {
    const { service, titles } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    service.recordingStarted("e1");
    await service.refresh();
    await vi.advanceTimersByTimeAsync(8 * MIN);
    expect(titles()).toEqual([]);
    service.stop();
  });

  it("a slow answer doesn't bring back a meeting a newer one no longer has", async () => {
    const { auth, service } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    const answers: ((events: CalendarEvent[]) => void)[] = [];
    (auth.api as { upcoming: unknown }).upcoming = () => new Promise((done) => answers.push((events) => done({ events, connected: true })));
    const both = [service.refresh(), service.refresh()];
    answers[1]!([]);
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!([meeting()]);
    await Promise.all(both);
    expect(service.state.events).toEqual([]);
    service.stop();
  });

  it("back from the browser without connecting shows, even when a newer poll answered first", async () => {
    const { auth, service } = setup([]);
    const disconnected = { events: [], connected: false, connectUrl: "https://gateway.test/connect" };
    const api = auth.api as { upcoming: unknown };
    api.upcoming = async () => disconnected;
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.connect(async () => {}, () => true);
    await vi.advanceTimersByTimeAsync(6_000);
    const answers: (() => void)[] = [];
    api.upcoming = () => new Promise((done) => answers.push(() => done(disconnected)));
    const back = service.refresh(true);
    const poll = service.refresh();
    answers[1]!();
    await poll;
    expect(service.state.connect?.state).toBe("waiting");
    answers[0]!();
    await back;
    expect(service.state.connect?.state).toBe("unfinished");
    service.stop();
  });

  it("a browser opened again while the calendar was asked is still waited for", async () => {
    const { auth, service } = setup([]);
    const disconnected = { events: [], connected: false, connectUrl: "https://gateway.test/connect" };
    const api = auth.api as { upcoming: unknown };
    api.upcoming = async () => disconnected;
    service.start();
    await vi.advanceTimersByTimeAsync(0);
    await service.connect(async () => {}, () => true);
    await vi.advanceTimersByTimeAsync(6_000);
    for (const newerFirst of [false, true]) {
      let answer = () => {};
      api.upcoming = () => new Promise((done) => (answer = () => done(disconnected)));
      const back = service.refresh(true);
      api.upcoming = async () => disconnected;
      if (newerFirst) await service.refresh();
      await service.connect(async () => {}, () => true);
      vi.setSystemTime(Date.now() + 6_000);
      answer();
      await back;
      expect(service.state.connect?.state).toBe("waiting");
    }
    service.stop();
  });

  it("a recording that starts, for whatever reason, puts the cards away", async () => {
    const { service, titles } = setup([meeting()]);
    service.start();
    await vi.advanceTimersByTimeAsync(9 * MIN);
    service.recordingStarted();
    expect(titles()).toEqual([]);
    service.stop();
  });

  it("sits in the top-right corner, below the menu bar, and grows with its cards", () => {
    const area = { x: 100, y: 25, width: 1440, height: 800 };
    const one = promptBounds(area, 1);
    // The card itself (the window less its inset) is 8 points from both edges.
    expect(one.x + one.width - 10).toBe(100 + 1440 - 8);
    expect(one.y + 10).toBe(25 + 8);
    expect(promptBounds(area, 2).height - one.height).toBe(120);
    expect(promptBounds(area, 20).height).toBe(800);
  });

  it("the window can only ask for the three actions", () => {
    expect(validArgs("meetingPrompt:act", ["e1", "join"])).toBe(true);
    expect(validArgs("meetingPrompt:act", ["e1", "open"])).toBe(false);
    expect(validArgs("meetingPrompt:act", [1, "join"])).toBe(false);
  });
});
