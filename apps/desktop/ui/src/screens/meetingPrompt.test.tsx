import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MeetingPrompt, startsLabel } from "./MeetingPrompt";

afterEach(cleanup);
const start = "2026-12-22T15:00:00.000Z";
const at = (seconds: number) => new Date(Date.parse(start) + seconds * 1000);

describe("MeetingPrompt", () => {
  it("says how long until the start, then how late", () => {
    expect(startsLabel(start, at(-290))).toBe("Starts in 5 min");
    expect(startsLabel(start, at(-60))).toBe("Starts in less than a minute");
    expect(startsLabel(start, at(20))).toBe("Starting now");
    expect(startsLabel(start, at(130))).toBe("Started 2 min ago");
  });

  it("offers Join only with a call link; after a failure only Try again", () => {
    const onAct = vi.fn();
    const props = { title: "Weekly sync", start, now: at(-60), onAct };
    const { rerender } = render(<MeetingPrompt {...props} canJoin />);
    fireEvent.click(screen.getByRole("button", { name: "Join & take notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Take notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onAct.mock.calls).toEqual([["join"], ["notes"], ["dismiss"]]);
    rerender(<MeetingPrompt {...props} canJoin={false} />);
    expect(screen.queryByRole("button", { name: "Join & take notes" })).toBeNull();
    rerender(<MeetingPrompt {...props} canJoin error="No microphone." />);
    expect(screen.getByText("Notes didn't start. No microphone.")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent || b.getAttribute("aria-label"))).toEqual(["Close", "Try again"]);
  });
});
