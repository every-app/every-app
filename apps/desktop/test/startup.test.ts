import { describe, expect, it, vi } from "vitest";
import { WindowRevealGate } from "../src/main/windowReveal";
import { coordinatedRecent, shouldStartReleased, shouldStartReserved } from "../src/renderer/src/homeHydration";

describe("WindowRevealGate", () => {
  it("defers the first show until ready-to-show fires, then shows immediately on later calls", () => {
    const reveal = vi.fn();
    let timerFn: (() => void) | undefined;
    const clearTimer = vi.fn(() => {
      timerFn = undefined;
    });
    const gate = new WindowRevealGate({
      reveal,
      setTimer: (fn) => {
        timerFn = fn;
        return 1;
      },
      clearTimer,
    });

    expect(gate.requestShow()).toBe(false);
    expect(reveal).not.toHaveBeenCalled();
    expect(timerFn).toBeTypeOf("function");

    gate.markReady();
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(clearTimer).toHaveBeenCalledWith(1);

    // Subsequent show calls (e.g. Dock/tray reopen) reveal immediately without re-arming a timer.
    expect(gate.requestShow()).toBe(true);
    expect(reveal).toHaveBeenCalledTimes(2);
  });

  it("reveals via the fallback timer if the renderer never emits ready-to-show", () => {
    const reveal = vi.fn();
    let timerFn: (() => void) | undefined;
    const gate = new WindowRevealGate(
      {
        reveal,
        setTimer: (fn) => {
          timerFn = fn;
          return 42;
        },
        clearTimer: vi.fn(),
      },
      2500,
    );

    gate.requestShow();
    expect(reveal).not.toHaveBeenCalled();

    // Fallback fires: window still becomes visible.
    timerFn?.();
    expect(gate.isReady).toBe(true);
    expect(reveal).toHaveBeenCalledTimes(1);

    // A late ready-to-show does not double-reveal.
    gate.markReady();
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it("does not pop the window open if closed before ready-to-show", () => {
    const reveal = vi.fn();
    const clearTimer = vi.fn();
    const gate = new WindowRevealGate({
      reveal,
      setTimer: () => 7,
      clearTimer,
    });

    gate.requestShow();
    gate.cancelPendingShow();
    expect(clearTimer).toHaveBeenCalledWith(7);

    gate.markReady();
    expect(reveal).not.toHaveBeenCalled();
  });

  it("resets cleanly when the window is destroyed", () => {
    const reveal = vi.fn();
    const gate = new WindowRevealGate({
      reveal,
      setTimer: () => 9,
      clearTimer: vi.fn(),
    });

    gate.requestShow();
    gate.markReady();
    expect(gate.isReady).toBe(true);

    gate.reset();
    expect(gate.isReady).toBe(false);
    expect(gate.requestShow()).toBe(false);
    expect(reveal).toHaveBeenCalledTimes(1);
  });
});

describe("homeHydration", () => {
  const readyRecent = { status: "ready" as const, data: [{ id: "m-1" }] };

  it("starts released when Coming up is settled or Notes already has cached query data on remount", () => {
    expect(shouldStartReleased("loading", false)).toBe(false);
    expect(shouldStartReleased("ready", false)).toBe(true);
    expect(shouldStartReleased("error", false)).toBe(true);
    // Returning to Home with cached query data (e.g. expired sign-in or slow calendar) never blanks Notes.
    expect(shouldStartReleased("loading", true)).toBe(true);
    // And reserves Coming up height only when mounting with cached Notes while calendar is still loading.
    expect(shouldStartReserved("loading", false)).toBe(false);
    expect(shouldStartReserved("loading", true)).toBe(true);
    expect(shouldStartReserved("ready", true)).toBe(false);
  });

  it("holds Notes in loading during initial cold load until Coming up settles or timeout releases it", () => {
    expect(coordinatedRecent("loading", readyRecent, false)).toEqual({ status: "loading" });
    expect(coordinatedRecent("ready", readyRecent, false)).toBe(readyRecent);
    expect(coordinatedRecent("error", readyRecent, false)).toBe(readyRecent);
    // Timeout fallback releases Notes even if Coming up is still loading.
    expect(coordinatedRecent("loading", readyRecent, true)).toBe(readyRecent);
  });
});
