import { describe, expect, it } from "vitest";
import { byName, compareNames } from "./naturalOrder";

describe("natural order", () => {
  it("puts numbered names in number order", () => {
    const names = ["Tool 10", "Tool 2", "Tool 1", "tool 3", "Alpha"];
    expect(
      byName(names.map((name) => ({ name }))).map((item) => item.name),
    ).toEqual(["Alpha", "Tool 1", "Tool 2", "tool 3", "Tool 10"]);
  });

  it("ignores case", () => {
    expect(compareNames("openseo", "OpenSEO")).toBe(0);
  });
});
