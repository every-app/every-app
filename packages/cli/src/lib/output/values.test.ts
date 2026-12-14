import { describe, expect, it } from "vitest";
import { terminalValue } from "./text";
import { formatQueryResults } from "@/commands/db/queryOutput";
import { formatAnswer, formatRows } from "@/lib/gatewayApi/command";

describe("terminal display of external values", () => {
  it("keeps labels, lists, token names and delivery errors in their own cells", () => {
    const rows = [{ "name\r": "sample\nvalue", lastError: "line\u001b\u0007", tags: ["one\u009b", "two"] }];
    for (const display of [formatRows(rows), formatAnswer({ subscriptions: rows })]) {
      expect(display).toContain("name\\r");
      expect(display).toContain("sample\\nvalue");
      expect(display).toContain("line\\u001b\\u0007");
      expect(display).toContain("one\\u009b, two");
    }
    expect(rows[0]?.lastError).toBe("line\u001b\u0007");
  });

  it("displays controls in both query column names and data", () => {
    const display = formatQueryResults([{ rows: [{ "title\t": "line\r\n\u001b" }], changes: 0, duration: 1 }], "production");
    expect(display).toContain("title\\t");
    expect(display).toContain("line\\r\\n\\u001b");
  });
});

it("allows line breaks only for free-form text and preserves printable text", () => {
  const text = "one\ncafé\u007f";
  expect(terminalValue(text, true)).toBe("one\ncafé\\u007f");
  expect(terminalValue(text)).toBe("one\\ncafé\\u007f");
});
