// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Seg } from "./controls";

let container: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("moves focus to the next enabled segment for arbitrary string values", () => {
  const changed = vi.fn();
  const options = [
    { value: "one", label: "One" },
    { value: "two", label: "Two", disabled: true },
    { value: 'three "quoted"', label: "Three" },
  ];
  act(() =>
    root.render(
      <Seg label="Choices" value="one" options={options} onChange={changed} />,
    ),
  );
  const buttons = container.querySelectorAll("button");
  act(() => {
    buttons[0]!.focus();
    buttons[0]!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  expect(changed).toHaveBeenCalledWith(options[2]!.value);
  expect(document.activeElement).toBe(buttons[2]);
});
