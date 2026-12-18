import fs from "node:fs/promises";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { runLogged } from "./childLog";
import { EveryAppError } from "./errors";

it("filters a child's log, verbose echo, and failure data even across writes", async () => {
  let echo = "";
  const spy = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    echo += String(chunk);
    return true;
  });
  const script = `
    const key = process.env.CLOUDFLARE_API_TOKEN;
    process.stdout.write(key.slice(0, 5));
    console.error("build failed");
    console.error(process.env.STRIPE_KEY);
    console.error("SENDGRID_KEY=unsafe-value");
    setTimeout(() => {
      process.stdout.write(key.slice(5));
      process.exitCode = 1;
    }, 25);
  `;
  const error = await runLogged(process.execPath, ["-e", script], {
    what: "Building", echo: true, env: { CLOUDFLARE_API_TOKEN: "dummy-credential", STRIPE_KEY: "unsafe-key" },
  }).catch((caught: unknown) => caught).finally(() => spy.mockRestore());
  expect(error).toBeInstanceOf(EveryAppError);
  const failure = error as EveryAppError;
  const log = String(failure.data?.["log"]);
  try {
    for (const text of [echo, await fs.readFile(log, "utf8"), failure.message, JSON.stringify(failure.data)]) {
      expect(text).toContain("build failed");
      expect(text).toContain("[redacted]");
      expect(text).not.toMatch(/dummy|credential|unsafe/);
    }
  } finally {
    await fs.unlink(log);
    await fs.rmdir(path.dirname(log));
  }
});
