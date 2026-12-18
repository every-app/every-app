import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the leak check covers side branches and merge edits, excluding public history", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "history-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgSign", "false");
  function commit(value) {
    writeFileSync(join(cwd, "file"), value + "\n");
    git("add", "file");
    git("commit", "-qm", value);
    return git("rev-parse", "HEAD");
  }

  const base = commit("published");
  git("switch", "-qc", "public");
  const divergent = commit("public-only");
  git("switch", "-qc", "topic", base);
  commit("temporary");
  commit("final");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "--no-commit", "topic");
  commit("merge-edit");

  // Run the workflow's scan step with a local stand-in that records just
  // added lines from Git, using the exact log options passed to gitleaks.
  const workflow = readFileSync(new URL("../.github/workflows/leak-check.yml", import.meta.url), "utf8");
  const step = workflow.slice(workflow.lastIndexOf("        run: |\n") + "        run: |\n".length)
    .replace(/^          /gm, "");
  writeFileSync(join(cwd, "gitleaks"), `#!/bin/bash
set -eu
for arg; do
  if [[ "$arg" == --log-opts=* ]]; then
    read -ra opts <<< "\${arg#--log-opts=}"
    exec git log -p "\${opts[@]}" > patches
  fi
done
exit 1
`, { mode: 0o700 });
  for (const BASE of [base, divergent, ""]) {
    execFileSync("bash", ["-c", step], { cwd, env: { ...process.env, BASE, RUNNER_TEMP: cwd } });
    const patches = readFileSync(join(cwd, "patches"), "utf8");
    assert.match(patches, /^\+temporary$/m);
    assert.match(patches, /^\+final$/m);
    assert.match(patches, /^\+merge-edit$/m);
    assert.doesNotMatch(patches, /^\+public-only$/m);
    assert.equal(/^\+published$/m.test(patches), BASE === "");
  }

  // A temporary file on a merged branch should be checked even if
  // nothing in its contents matches a scanner rule.
  git("switch", "-qc", "another");
  const name = ".dev.vars.fixture";
  writeFileSync(join(cwd, name), "fixture");
  git("add", "-f", name);
  git("commit", "-qm", "add local file");
  git("rm", "-q", name);
  git("commit", "-qm", "remove local file");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "second merge", "another");
  const result = spawnSync("bash", ["-c", step], {
    cwd, encoding: "utf8", env: { ...process.env, BASE: base, RUNNER_TEMP: cwd },
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /local credential file/);
  assert.ok(!result.stdout.includes(name) && !result.stderr.includes(name));
});
