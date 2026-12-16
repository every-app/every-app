import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const selector = fileURLToPath(new URL("./website-docs.mjs", import.meta.url));
const files = ["landing-page/content/docs/start.md", "landing-page/content/agent/mcp.md", "docs/security.md"];

// Use a real Git checkout and two tags. All fetches point at the fixture.
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "site-docs-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    PATH: `${cwd}:${process.env.PATH}`, HOME: cwd, GIT_ALLOW_PROTOCOL: "file",
    GITHUB_ACTIONS: "true", LATEST: "0.4.5",
  };
  const git = (...args) => execFileSync("git", args, { cwd, env });
  const read = path => readFileSync(join(cwd, path), "utf8");
  const write = (path, text) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), text);
  };
  git("init", "-q");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", `url.${pathToFileURL(cwd).href}.insteadOf`, "https://github.com/every-app/every-app.git");
  for (const v of ["0.4.4", "0.4.5", "main"]) {
    for (const path of [...files, "landing-page/home"]) write(path, v);
    if (v === "main") write("landing-page/content/docs/future.md", v);
    git("add", ".");
    git("commit", "-qm", v);
    if (v !== "main") git("tag", `gateway-v${v}`);
  }
  writeFileSync(join(cwd, "npm"), `#!/bin/bash
case "$2" in
  everyapp@latest) echo "$LATEST" ;;
  "$MISSING") exit 1 ;;
  everyapp@*|@every-app/sdk@*) echo "\${2##*@}" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  return {
    select: overrides => spawnSync(process.execPath, [selector], { cwd, encoding: "utf8", env: { ...env, ...overrides } }),
    check: version => {
      for (const path of files) assert.equal(read(path), version);
      assert.equal(read("landing-page/home"), "main");
      assert.equal(existsSync(join(cwd, "landing-page/content/docs/future.md")), version === "main");
    },
  };
}

test("missing packages or tags stop selection before any docs are replaced", t => {
  const { select, check } = fixture(t);
  for (const VERSION of ["", "0.4.4"]) {
    for (const name of ["everyapp", "@every-app/sdk"]) {
      const MISSING = `${name}@${VERSION || "0.4.5"}`;
      const result = select({ VERSION, MISSING });
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes(MISSING));
    }
  }
  assert.equal(select({ VERSION: "0.4.6" }).status, 1);
  check("main");
});

test("cutover keeps main's guides without relying on the previous SDK or tag", t => {
  const { select, check } = fixture(t);
  assert.equal(select({ LATEST: "0.4.4", MISSING: "@every-app/sdk@0.4.4" }).status, 0);
  check("main");
});

test("a slow npm latest stops the deploy, a newer latest wins and rollback is explicit", t => {
  const { select, check } = fixture(t);
  const stale = select({ LATEST: "0.4.4", MIN_VERSION: "0.4.5" });
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /npm latest is still/);
  assert.equal(select({ VERSION: "0.4.4", MIN_VERSION: "0.4.5" }).status, 1);
  check("main");
  for (const options of [{}, { MIN_VERSION: "0.4.4" }, { MIN_VERSION: "0.4.5" }, { VERSION: "0.4.4" }]) {
    const result = select(options);
    assert.equal(result.status, 0, result.stderr);
    check(options.VERSION || "0.4.5");
  }
});
