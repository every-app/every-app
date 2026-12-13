import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Run the real command against a local remote, a fake checkout CLI and stubbed HTTPS.
// Git's URL rewrite keeps the whole test offline, including the fetch of private main.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-team-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, "checkout");
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_ALLOW_PROTOCOL: "file",
    GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_EMAIL: "test@example.com",
    CALLS: path.join(dir, "calls"),
  };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  fs.mkdirSync(path.join(cwd, "packages/cli/bin"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "scripts"));
  fs.copyFileSync(new URL("deploy-team.mjs", import.meta.url), path.join(cwd, "scripts/deploy-team.mjs"));
  fs.writeFileSync(path.join(cwd, "packages/cli/bin/everyapp.js"), `
    const fs = require("node:fs");
    const args = process.argv.slice(2);
    const env = process.env;
    fs.appendFileSync(env.CALLS, args.join(" ") + "\\n");
    if (args[0] === "update") process.exit(env.FAIL_UPDATE ? 1 : 0);
    if (env.CONFLICT && args.includes("--check-dns")) {
      console.log(JSON.stringify({type: "error", message: "agents.example.com is in use", data: {fix: "Move the service first"}}));
      process.exit(1);
    }
    const updated = fs.readFileSync(env.CALLS, "utf8").includes("update --");
    const state = JSON.parse(updated ? env.AFTER : env.BEFORE);
    console.log(JSON.stringify({type: "step"}));
    console.log(JSON.stringify({type: "done", data: state}));
  `);
  fs.writeFileSync(path.join(cwd, "stub.mjs"), `
    import fs from "node:fs";
    globalThis.fetch = async (url, options) => {
      fs.appendFileSync(process.env.CALLS, url + " " + options.redirect + "\\n");
      return new Response(null, {status: url.includes("notes.") ? Number(process.env.HTTP || 302) : 200});
    };
  `);
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "Previous build");
  const base = git("rev-parse", "HEAD");
  const migrations = path.join(cwd, "apps/every-app-gateway/drizzle");
  fs.mkdirSync(migrations, { recursive: true });
  fs.writeFileSync(path.join(migrations, "001_notes.sql"), "-- fake migration");
  git("add", ".");
  git("commit", "-qm", "Change Gateway routing");
  const target = git("rev-parse", "HEAD");
  const remote = "https://github.com/every-app/private-every-app.git";
  git("clone", "-q", "--bare", ".", "../remote.git");
  git("config", "url." + path.join(dir, "remote.git") + ".insteadOf", remote);
  git("remote", "add", "origin", remote);
  git("switch", "-q", "-C", "main", base);
  const before = {
    installed: true, gatewayUrl: "https://everyapp.team", release: { gitSha: base }, claimed: true,
    checkout: { treeSha256: "tree" }, fixes: [], inSync: true, upToDate: false,
    apps: [{ id: "notes", hostname: "notes.everyapp.team", status: "active", bound: true }],
  };
  const after = { ...before, upToDate: true, release: { gitSha: target } };
  function run(...args) {
    fs.writeFileSync(env.CALLS, "");
    const result = spawnSync(process.execPath, ["--import", "./stub.mjs", "scripts/deploy-team.mjs", ...args], {
      cwd, encoding: "utf8", env: { ...env, BEFORE: JSON.stringify(before), AFTER: JSON.stringify(after) },
    });
    return { ...result, calls: fs.readFileSync(env.CALLS, "utf8").trim().split("\n").filter(Boolean) };
  }
  return { git, before, after, target, env, run, cwd };
}

const status = "status --gateway https://everyapp.team --json";
const update = "update --gateway https://everyapp.team";

test("fast-forwards, shows the live range, updates once and checks active URLs without following redirects", (t) => {
  const { git, target, run } = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git("rev-parse", "HEAD"), target);
  assert.match(result.stdout, /Change Gateway routing/);
  assert.match(result.stdout, /001_notes.sql/);
  assert.match(result.stdout, new RegExp("Live build " + target));
  assert.deepEqual(result.calls, [status, update, status, "https://everyapp.team/ manual", "https://notes.everyapp.team/ manual"]);
});

test("dry run reads status but never updates or probes", (t) => {
  const { run, before } = fixture(t);
  before.liveDomains = ["everyapp.team", "notes.everyapp.team"];
  const result = run("--dry-run");
  assert.match(result.stdout, /shared DNS/);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Change Gateway routing/);
  assert.deepEqual(result.calls, [status + " --check-dns"]);
});

test("a dry run reports the DNS conflict and fix without building or updating", (t) => {
  const { run, env } = fixture(t);
  env.CONFLICT = "1";
  const result = run("--dry-run");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /agents.example.com is in use/);
  assert.match(result.stderr, /Move the service first/);
  assert.deepEqual(result.calls, [status + " --check-dns"]);
});

test("refuses local edits, other branches, unpublished commits and a public origin before any CLI call", (t) => {
  const { cwd, git, run } = fixture(t);
  function refused() {
    const result = run();
    assert.equal(result.status, 1);
    assert.deepEqual(result.calls, []);
  }
  fs.writeFileSync(path.join(cwd, "untracked"), "keep");
  refused();
  fs.unlinkSync(path.join(cwd, "untracked"));
  git("switch", "-qc", "work");
  refused();
  git("switch", "-q", "main");
  git("commit", "--allow-empty", "-qm", "Local only");
  refused();
  git("remote", "set-url", "origin", "https://github.com/every-app/every-app");
  refused();
});

test("wrong Gateway and update failure never trigger verification or a retry", (t) => {
  const { run, before, env } = fixture(t);
  before.gatewayUrl = "https://demo.example.com";
  const wrong = run();
  assert.equal(wrong.status, 1);
  assert.deepEqual(wrong.calls, [status]);
  before.gatewayUrl = "https://everyapp.team";
  env.FAIL_UPDATE = "1";
  const stopped = run();
  assert.equal(stopped.status, 1);
  assert.deepEqual(stopped.calls, [status, update]);
});

test("verification catches stale code, missing apps, status errors and unreachable apps", (t) => {
  const { run, after, env } = fixture(t);
  after.upToDate = false;
  after.apps = [];
  after.fixes = [{ severity: "error", message: "Worker missing" }];
  const stale = run();
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /source or bindings/);
  assert.match(stale.stderr, /notes is no longer active/);
  assert.match(stale.stderr, /Worker missing/);
  env.HTTP = "503";
  after.apps = [{ id: "notes", hostname: "notes.everyapp.team", status: "active", bound: true }];
  after.upToDate = true;
  after.fixes = [];
  const failed = run();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /notes.everyapp.team · HTTP 503/);
  assert.match(failed.stderr, /changes may be live/);
});

test("a cached build can match main even when its SHA is older", (t) => {
  const { run, before, after } = fixture(t);
  after.release = before.release;
  before.upToDate = true;
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp("Live build " + before.release.gitSha));
  // Even matching code may still need the one-time DNS migration.
  assert.deepEqual(result.calls.slice(0, 3), [status, update, status]);
});
