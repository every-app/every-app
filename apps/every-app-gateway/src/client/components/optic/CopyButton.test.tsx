// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { copyText } from "@/client/lib/clipboard";
import { CopyButton } from "./CopyButton";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/client/lib/clipboard", () => ({ copyText: vi.fn() }));

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ClipboardItem", undefined);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("starts one copy even when clicked twice before React renders", async () => {
  const build = vi.fn(async () => "fixture");
  act(() => root.render(<CopyButton value={build} successMessage="Copied" />));
  const button = container.querySelector("button")!;
  await act(async () => {
    button.click();
    button.click();
  });
  expect(build).toHaveBeenCalledTimes(1);
  expect(copyText).toHaveBeenCalledTimes(1);
  expect(toast.success).toHaveBeenCalledTimes(1);
});

it("reports an immediate build error and lets the person try again", async () => {
  const build = vi
    .fn<() => Promise<string>>()
    .mockImplementationOnce(() => {
      throw new Error("fixture");
    })
    .mockResolvedValue("retry");
  act(() =>
    root.render(
      <CopyButton
        value={build}
        successMessage="Copied"
        loadFailed="Unavailable"
      />,
    ),
  );
  const button = container.querySelector("button")!;
  await act(async () => button.click());
  expect(toast.error).toHaveBeenCalledWith("Unavailable");
  expect(copyText).not.toHaveBeenCalled();
  await act(async () => button.click());
  expect(copyText).toHaveBeenCalledWith("retry");
});
