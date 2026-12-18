import { expect, it } from "vitest";
import { diagnosticLines, diagnosticRedactor } from "./diagnostics";

it("masks deploy bindings, nested request values and encoded passwords", () => {
  const redact = diagnosticRedactor({ EVERYAPP_TOKEN: "dummy" }, {
    "secrets.json": { ARBITRARY_BINDING: "dummy-longer" },
    "secret.json": [{ name: "STORE_NAME", value: "store-value" }],
    "hyperdrive.json": { origin: { password: "p@ss +" } },
    "query.json": { batch: [{ params: ["row-value"] }] },
  });
  expect(redact("dummy-longer dummy STORE_NAME store-value p@ss + p%40ss%20%2B row-value"))
    .toBe("[redacted] [redacted] STORE_NAME [redacted] [redacted] [redacted] [redacted]");
});

it("masks credentials a child reads itself without hiding login instructions", () => {
  const redact = diagnosticRedactor({});
  const output = redact([
    "Check your API token permissions",
    "Run cf auth login or set CLOUDFLARE_API_TOKEN",
    "Authorization: Bearer unsafe", "X-Auth-Key: unsafe", "Cookie: session=unsafe",
    "https://host/path?access_token=unsafe", "postgres://name:unsafe@db.example/db",
    '{"client_secret":"unsafe"}', "API_KEY=unsafe", "Bearer unsafe",
    "┌ Error", "│ Authorization: Bearer unsafe", "│ unsafe", "└",
    "┌ Error", "│ Bearer", "│ unsafe", "└",
  ].join("\n"));
  expect(output).not.toContain("unsafe");
  expect(output).toContain("Check your API token permissions");
  expect(output).toContain("Run cf auth login or set CLOUDFLARE_API_TOKEN");
});

it("protects a credential wrapped across lines in a cf error box", () => {
  const redact = diagnosticRedactor({ CF_API_TOKEN: "first-part-second-part", OTHER_SECRET: "first-part-" });
  const password = diagnosticRedactor({ DB_PASSWORD: "one two three" });
  expect(password("┌ Error\n│ one two\n│ three\n└")).toBe("[redacted]");
  const box = "┌ Error\n│ rejected first-part-\n│ second-part\n└\n";
  let streamed = "";
  const lines = diagnosticLines(redact, (text) => { streamed += text; });
  for (const ch of box) lines.push(ch);
  lines.end();
  for (const text of [streamed, redact(box), redact("rejected first-part- second-part")]) {
    expect(text).not.toMatch(/first-part|second-part/);
  }
});

it("discards an oversized unfinished diagnostic through its end", () => {
  let output = "";
  const lines = diagnosticLines(diagnosticRedactor({}), (text) => { output += text; });
  lines.push("x".repeat(70_000));
  lines.push("private");
  lines.push("tail\nnext line\n");
  lines.end();
  expect(output).toBe("[redacted]\nnext line\n");
});
