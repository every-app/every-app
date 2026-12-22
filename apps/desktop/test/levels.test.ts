// The meters' levels (ten a second) and the recorder's timer: who is told, and when.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HelperEvent } from "@shared/protocol";
import { reachesWindow } from "../src/main/windowEvents";
import { applyHelperEvent, liveLevels, resetSelfTestProgress } from "../src/renderer/src/live";
import { recordingElapsedSource } from "../src/renderer/src/recording";

const levels = (mic: number, system: number): HelperEvent => ({ event: "levels", mic, system });

describe("the levels the meters follow", () => {
  afterEach(() => resetSelfTestProgress());

  it("tells the meters only when a level changed, so silence costs nothing", () => {
    const told = vi.fn();
    const stop = liveLevels.subscribe(told);
    const still = liveLevels.get();
    for (let i = 0; i < 10; i++) applyHelperEvent(levels(0, 0));
    resetSelfTestProgress();
    expect(told).not.toHaveBeenCalled();
    expect(liveLevels.get()).toBe(still);

    applyHelperEvent(levels(0.2, 0));
    applyHelperEvent(levels(0.2, 0));
    applyHelperEvent(levels(0.2, 0.1));
    expect(told).toHaveBeenCalledTimes(2);
    expect(liveLevels.get()).toEqual({ mic: 0.2, system: 0.1 });
    stop();
    applyHelperEvent(levels(0.5, 0.5));
    expect(told).toHaveBeenCalledTimes(2);
  });

  it("reaches no page as a value: a page only hands the source down", () => {
    const pages = join(import.meta.dirname, "../src/renderer/src/pages");
    for (const name of readdirSync(pages)) expect.soft(readFileSync(join(pages, name), "utf8"), name).not.toMatch(/liveLevels\.|useLive\(/);
  });

  it("isn't sent to a window nobody can see; everything else is", () => {
    const line: HelperEvent = { event: "transcript.segment", seq: 1, speaker: "me", text: "Hi", startedMs: 0, endedMs: 1 };
    const seen = { visible: true, minimized: false };
    expect(reachesWindow(levels(0.1, 0), seen)).toBe(true);
    for (const facts of [{ visible: false, minimized: false }, { visible: true, minimized: true }, undefined]) {
      expect(reachesWindow(levels(0.1, 0), facts)).toBe(false);
      expect(reachesWindow(line, facts)).toBe(true);
    }
  });

  it("clears stale levels when a recording stops or changes while the window was hidden", () => {
    const seen = { visible: true, minimized: false };
    const hidden = { visible: true, minimized: true };
    // Audible input while visible.
    expect(reachesWindow(levels(0.9, 0.5), seen)).toBe(true);
    applyHelperEvent(levels(0.9, 0.5));
    expect(liveLevels.get()).toEqual({ mic: 0.9, system: 0.5 });

    // Window minimizes and silence arrives: level event is skipped.
    expect(reachesWindow(levels(0, 0), hidden)).toBe(false);
    expect(liveLevels.get()).toEqual({ mic: 0.9, system: 0.5 });

    // Stop from the tray: helper emits state { recording: false }, which always reaches the window.
    const stopped: HelperEvent = { event: "state", recording: false, mode: "custom", mic: "ok", system: "ok" };
    expect(reachesWindow(stopped, hidden)).toBe(true);
    applyHelperEvent(stopped);
    expect(liveLevels.get()).toEqual({ mic: 0, system: 0 });
  });
});

describe("the recorder's timer", () => {
  beforeEach(() => void vi.useFakeTimers({ now: Date.parse("2026-12-01T10:00:00.400Z") }));
  afterEach(() => void vi.useRealTimers());

  it("ticks once a second while it records, holds its value in between, and stops with the last reader", () => {
    const source = recordingElapsedSource({ state: "recording", startedAt: "2026-12-01T09:59:00.000Z" });
    const told = vi.fn();
    const stop = source.subscribe(told);
    expect(source.get()).toBe(60_000);
    vi.advanceTimersByTime(300);
    expect(source.get()).toBe(60_000);
    vi.advanceTimersByTime(2_700);
    expect(told).toHaveBeenCalledTimes(3);
    expect(source.get()).toBe(63_000);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds from Stop, and is 0 with no recording", () => {
    const source = recordingElapsedSource({ state: "stopping", startedAt: "2026-12-01T09:59:00.000Z", stoppingSince: "2026-12-01T09:59:30.000Z" });
    source.subscribe(() => {});
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5_000);
    expect(source.get()).toBe(30_000);
    expect(recordingElapsedSource(undefined).get()).toBe(0);
  });
});
