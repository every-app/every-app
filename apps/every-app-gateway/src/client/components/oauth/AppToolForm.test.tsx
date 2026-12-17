// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { allowAppTools } from "@/serverFunctions/appToolConsent";
import { AppToolForm } from "./AppToolForm";
import { ALLOW_ARM_DELAY_MS } from "./useDeliberateAllow";

vi.mock("@/serverFunctions/appToolConsent", () => ({ allowAppTools: vi.fn() }));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const pair = { fromApp: "signals", toApp: "openmail" };
const draft = {
  tool: "create_outreach_draft",
  title: "Create drafts",
  risk: "write" as const,
  granted: false,
};
const status = {
  tool: "get_outreach",
  title: "View status",
  risk: "read" as const,
  granted: false,
};
const context = {
  ...pair,
  fromName: "Signals",
  toName: "OpenMail",
  fromIcon: null,
  toIcon: null,
  toHost: "openmail.example.com",
  callerUrl: "https://signals.example.com/",
  userEmail: "alex@example.com",
  why: "Draft and track outreach.",
  revision: "r1",
  tools: [draft, status],
};
let root: Root;
let container: HTMLDivElement;
const reload = vi.fn();
const leave = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(window.location, "replace").mockImplementation(leave);
  vi.mocked(allowAppTools).mockResolvedValue({ ok: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function render(single = false) {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <AppToolForm
          context={single ? { ...context, tools: [draft] } : context}
          requested={single ? draft.tool : undefined}
          onReload={reload}
        />
      </QueryClientProvider>,
    ),
  );
  return container.querySelector<HTMLButtonElement>("button[value=approve]")!;
}
async function press(element: HTMLElement) {
  await act(async () => {
    element.click();
    await vi.advanceTimersByTimeAsync(1);
  });
}
function arm() {
  act(() => {
    vi.advanceTimersByTime(ALLOW_ARM_DELAY_MS);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
  });
}

it("lets the person deny a single-tool request without granting anything", async () => {
  const allow = render(true);
  expect(allow.disabled).toBe(true);
  arm();
  expect(allow.disabled).toBe(false);
  await press(container.querySelector("button[value=deny]")!);
  expect(allowAppTools).not.toHaveBeenCalled();
  expect(leave).toHaveBeenCalledWith(context.callerUrl);
});

it("approves the entire reviewed request without a client-supplied permission list", async () => {
  const allow = render();
  expect(container.querySelector("h1")?.textContent).toBe(
    "Allow Signals to access OpenMail?",
  );
  expect(container.textContent).toContain(context.userEmail);
  arm();
  expect(container.querySelector('[role="checkbox"]')).toBeNull();
  expect(allow.textContent).toBe("Allow all");
  expect(allowAppTools).not.toHaveBeenCalled();
  expect(allow.disabled).toBe(false);
  await press(allow);
  expect(vi.mocked(allowAppTools).mock.calls[0][0]).toEqual({
    data: { ...pair, revision: "r1" },
  });
  expect(leave).toHaveBeenCalledWith(context.callerUrl);
});

it("requires a new review after a stale single-tool request", async () => {
  vi.mocked(allowAppTools).mockRejectedValueOnce({ code: "INVALID_INPUT" });
  const allow = render(true);
  arm();
  await press(allow);
  expect(vi.mocked(allowAppTools).mock.calls[0][0]).toEqual({
    data: { ...pair, revision: "r1", tool: draft.tool },
  });
  expect(leave).not.toHaveBeenCalled();
  expect(allow.disabled).toBe(true);
  await press(container.querySelector("[role=alert] button")!);
  expect(reload).toHaveBeenCalledOnce();
});
