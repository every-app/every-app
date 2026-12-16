// pnpm test:scripts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = path.join(ROOT, "scripts", "ci-only.mjs");

function runGuard(env) {
  const { CI: _ci, npm_lifecycle_event: _event, ...rest } = process.env;
  return spawnSync(process.execPath, [GUARD], { encoding: "utf8", env: { ...rest, ...env } });
}

describe("ci-only", () => {
  it("refuses outside CI with one line naming the scoped run", () => {
    for (const env of [{}, { CI: "" }, { CI: "0" }, { CI: "false" }, { CI: "FALSE" }, { CI: "no" }, { CI: "yes" }, { CI: " true" }]) {
      const result = runGuard({ ...env, npm_lifecycle_event: "test:integration" });
      assert.equal(result.status, 1);
      assert.equal(result.stdout, "");
      assert.equal(
        result.stderr,
        "pnpm test:integration runs every package at once, so it runs only in CI. Test the files you changed: pnpm -C <package> exec vitest run --silent=true <files>\n",
      );
    }
  });

  it("lets CI=true or CI=1 through, and nothing else", () => {
    for (const CI of ["true", "TRUE", "1"]) {
      const result = runGuard({ CI, npm_lifecycle_event: "test" });
      assert.equal(result.status, 0, CI);
      assert.equal(result.stderr, "", CI);
    }
  });

  it("guards the root scripts that fan out over every package", () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    for (const name of ["test", "test:integration"]) {
      assert.match(scripts[name], /^node scripts\/ci-only\.mjs && pnpm -r /, name);
    }
  });
});

// vitest watches by default in a terminal unless it is given `run`.
describe("no package's test script watches", () => {
  const files = execFileSync("git", ["ls-files", "*package.json"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => path.basename(file) === "package.json");

  it("finds the workspace's packages", () => {
    assert.ok(files.includes("packages/cli/package.json"));
  });

  it("gives vitest `run` in every test script but test:watch", () => {
    const watching = [];
    for (const file of files) {
      const { scripts = {} } = JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"));
      for (const [name, command] of Object.entries(scripts)) {
        if (!/^test(:|$)/.test(name) || name === "test:watch") continue;
        if (/(^|\s)vitest(?=\s|$)(?!\s+(run|--run)\b)/.test(command)) watching.push(`${file} ${name}: ${command}`);
      }
    }
    assert.deepEqual(watching, []);
  });
});
