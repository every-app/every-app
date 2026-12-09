// pnpm test:scripts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { LIFT, freeze, stillFrozen, unfreeze } from "./freeze.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPO = "every-app/private-every-app";
const FILE = "people/ben/state/freeze/every-app__private-every-app";

/**
 * A fake `gh` first on PATH: `gh api` on every-app/nest's contents, kept in a
 * folder. It answers a missing file with gh's 404, refuses a write whose sha
 * isn't the file's (as GitHub does), logs every call, with FAKE_GH_FAIL
 * fails every call with that message, and while the file FAKE_GH_RACE names
 * exists, writes that file's text as the freeze just before the next write
 * (another release getting there first), then deletes it.
 */
const FAKE_GH = String.raw`
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + "\n");
const die = (message) => { process.stderr.write("gh: " + message + "\n"); process.exit(1); };
if (process.env.FAKE_GH_FAIL) die(process.env.FAKE_GH_FAIL);
if (args[0] !== "api") die("unexpected " + args.join(" "));
let method = "GET", endpoint = "", fields = {};
for (let i = 1; i < args.length; i++) {
  if (args[i] === "-X") method = args[++i];
  else if (args[i] === "-f") { const [k, ...v] = args[++i].split("="); fields[k] = v.join("="); }
  else if (args[i] === "--jq") i++;
  else endpoint = args[i];
}
const prefix = "repos/every-app/nest/contents/";
if (!endpoint.startsWith(prefix)) die("unexpected endpoint " + endpoint);
const file = path.join(process.env.FAKE_GH_STORE, endpoint.slice(prefix.length).replace(/\?ref=main$/, ""));
const sha = () => crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");
if (method !== "GET" && process.env.FAKE_GH_RACE && fs.existsSync(process.env.FAKE_GH_RACE)) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.copyFileSync(process.env.FAKE_GH_RACE, file);
  fs.rmSync(process.env.FAKE_GH_RACE);
}
const exists = fs.existsSync(file);
if (method === "GET") {
  if (!exists) die("Not Found (HTTP 404)");
  const content = fs.readFileSync(file).toString("base64").replace(/.{60}/g, "$&\n");
  console.log(JSON.stringify({ type: "file", sha: sha(), content, encoding: "base64" }));
  process.exit(0);
}
if (fields.branch !== "main") die("branch isn't main (HTTP 422)");
if (method === "PUT") {
  if (exists && fields.sha !== sha()) die("sha wasn't supplied or doesn't match (HTTP 409)");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(fields.content, "base64"));
} else if (method === "DELETE") {
  if (!exists) die("Not Found (HTTP 404)");
  if (fields.sha !== sha()) die("sha doesn't match (HTTP 409)");
  fs.rmSync(file);
} else die("unexpected method " + method);
console.log("c0ffee");
`;

let base;
let store;
let savedPath;
const env = () => ({ ...process.env });
const calls = () =>
  fs.existsSync(path.join(base, "log"))
    ? fs.readFileSync(path.join(base, "log"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    : [];
const stored = () => fs.readFileSync(path.join(store, FILE), "utf8");

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-freeze-"));
  store = path.join(base, "store");
  const bin = path.join(base, "bin");
  fs.mkdirSync(bin);
  fs.mkdirSync(store);
  fs.writeFileSync(path.join(base, "fake-gh.mjs"), FAKE_GH);
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${path.join(base, "fake-gh.mjs")}" "$@"\n`, { mode: 0o755 });
  savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
  process.env.FAKE_GH_STORE = store;
  process.env.FAKE_GH_LOG = path.join(base, "log");
  delete process.env.FAKE_GH_FAIL;
});

afterEach(() => {
  process.env.PATH = savedPath;
  delete process.env.FAKE_GH_STORE;
  delete process.env.FAKE_GH_LOG;
  delete process.env.FAKE_GH_FAIL;
  delete process.env.FAKE_GH_RACE;
  fs.rmSync(base, { recursive: true, force: true });
});

describe("the release freeze", () => {
  it("writes the file merge-guard reads, on Nest's main, and says how to lift it", () => {
    const result = freeze(REPO, "the everyapp 0.4.5 release");
    assert.deepEqual(result, {
      ok: true,
      line: `Froze merges into ${REPO} for the everyapp 0.4.5 release (lift: ${LIFT}).`,
    });
    assert.match(stored(), /^reason: the everyapp 0\.4\.5 release\nby: [^@\n]+@[^\n]+\nsince: \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/);
    const put = calls().find((args) => args.includes("PUT"));
    assert.ok(put.includes(`repos/every-app/nest/contents/${FILE}`));
    assert.ok(put.includes(`message=freeze: ${REPO} on: the everyapp 0.4.5 release`));
    assert.ok(!put.some((arg) => arg.startsWith("sha=")), "a new freeze has no sha to replace");
    assert.equal(stillFrozen(REPO), `Merges into ${REPO} stay frozen for the everyapp 0.4.5 release (lift: ${LIFT}).`);
  });

  it("lifts its release's freeze with the file's sha, and says when there was nothing to lift", () => {
    freeze(REPO, "the everyapp 0.4.5 release");
    const sha = crypto.createHash("sha1").update(stored()).digest("hex");
    assert.deepEqual(unfreeze(REPO, "the everyapp 0.4.5 release"), { ok: true, lifted: true, none: false, line: `Lifted the merge freeze on ${REPO}.` });
    assert.ok(!fs.existsSync(path.join(store, FILE)));
    const del = calls().find((args) => args.includes("DELETE"));
    assert.ok(del.includes(`sha=${sha}`) && del.includes(`message=freeze: ${REPO} off: the everyapp 0.4.5 release`) && del.includes("branch=main"));

    assert.deepEqual(unfreeze(REPO, "the everyapp 0.4.5 release"), { ok: true, lifted: false, none: true, line: `No merge freeze on ${REPO}.` });
    assert.equal(stillFrozen(REPO), "");
  });

  it("keeps overlapping releases apart: each lifts its own, and merges open when the last one does", () => {
    freeze(REPO, "the everyapp 0.4.5 release");
    freeze(REPO, "the Every App for Mac 0.2.0 release");
    freeze(REPO, "the everyapp 0.4.5 release"); // bump run again: one block, not two
    assert.deepEqual(stored().match(/^reason: .*$/gm), ["reason: the Every App for Mac 0.2.0 release", "reason: the everyapp 0.4.5 release"]);

    const npm = unfreeze(REPO, "the everyapp 0.4.5 release");
    assert.deepEqual(npm, { ok: true, lifted: false, none: false, line: `Merges into ${REPO} stay frozen for the Every App for Mac 0.2.0 release (lift: ${LIFT}).` });
    assert.deepEqual(stored().match(/^reason: .*$/gm), ["reason: the Every App for Mac 0.2.0 release"]);
    assert.equal(unfreeze(REPO, "the Every App for Mac 0.2.0 release").lifted, true);
    assert.ok(!fs.existsSync(path.join(store, FILE)));
  });

  it("leaves a freeze someone else set (bin/freeze by hand) to them; a bare unfreeze lifts everything", () => {
    fs.mkdirSync(path.dirname(path.join(store, FILE)), { recursive: true });
    fs.writeFileSync(path.join(store, FILE), "reason: 0.4.5 release (pnpm release ship)\nby: ben@mac\nsince: 2026-12-09T10:00:00Z\n");
    const writes = () => calls().filter((args) => args.includes("PUT") || args.includes("DELETE")).length;

    assert.deepEqual(unfreeze(REPO, "the everyapp 0.4.5 release"), {
      ok: true, lifted: false, none: false, line: `Merges into ${REPO} stay frozen for 0.4.5 release (pnpm release ship) (lift: ${LIFT}).`,
    });
    assert.equal(writes(), 0);
    freeze(REPO, "the everyapp 0.4.5 release");
    assert.match(stored(), /^reason: 0\.4\.5 release \(pnpm release ship\)\n[^]*\n\nreason: the everyapp 0\.4\.5 release\n/);
    assert.equal(unfreeze(REPO).lifted, true);
    assert.ok(!fs.existsSync(path.join(store, FILE)));
  });

  it("reads again when another release wrote in between, and keeps both", () => {
    const race = path.join(base, "race");
    fs.writeFileSync(race, "reason: the Every App for Mac 0.2.0 release\nby: ben@mac\nsince: 2026-12-09T10:00:00Z\n");
    process.env.FAKE_GH_RACE = race;
    assert.equal(freeze(REPO, "the everyapp 0.4.5 release").ok, true);
    assert.equal(calls().filter((args) => args.includes("PUT")).length, 2);
    assert.deepEqual(stored().match(/^reason: .*$/gm), ["reason: the Every App for Mac 0.2.0 release", "reason: the everyapp 0.4.5 release"]);
    delete process.env.FAKE_GH_RACE;
  });

  it("never throws when gh fails: one line, and the lift command", () => {
    process.env.FAKE_GH_FAIL = "HTTP 403: Resource not accessible by integration";
    assert.deepEqual(freeze(REPO, "the everyapp 0.4.5 release"), {
      ok: false,
      line: `Couldn't freeze merges into ${REPO} (gh: HTTP 403: Resource not accessible by integration); carrying on.`,
    });
    assert.deepEqual(unfreeze(REPO, "the everyapp 0.4.5 release"), {
      ok: false,
      lifted: false,
      none: false,
      line: `Couldn't lift the merge freeze on ${REPO} (gh: HTTP 403: Resource not accessible by integration). Lift it: ${LIFT}`,
    });
    assert.equal(stillFrozen(REPO), "");
  });

  it("says so when gh isn't installed", () => {
    process.env.PATH = path.join(base, "store");
    assert.deepEqual(freeze(REPO, "the everyapp 0.4.5 release"), {
      ok: false,
      line: `Couldn't freeze merges into ${REPO} (gh isn't installed); carrying on.`,
    });
  });
});

describe("pnpm release freeze / unfreeze (what scripts/release-mac.sh runs)", () => {
  const origin = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(
    execFileSync("git", ["remote", "get-url", "origin"], { cwd: ROOT, encoding: "utf8" }).trim(),
  )[1];
  const release = (...args) => spawnSync(process.execPath, [path.join(ROOT, "scripts/release.mjs"), ...args], { cwd: ROOT, encoding: "utf8", env: env() });

  it("freezes origin's repository, lifts it, and exits 1 only when gh fails", () => {
    const on = release("freeze", "the Every App for Mac 0.2.0 release");
    assert.equal(on.status, 0, on.stderr);
    assert.equal(on.stdout, `Froze merges into ${origin} for the Every App for Mac 0.2.0 release (lift: ${LIFT}).\n`);
    assert.ok(fs.existsSync(path.join(store, `people/ben/state/freeze/${origin.replace("/", "__")}`)));
    release("freeze", "the everyapp 0.4.5 release");

    const mac = release("unfreeze", "the Every App for Mac 0.2.0 release");
    assert.equal(mac.status, 0, mac.stderr);
    assert.equal(mac.stdout, `Merges into ${origin} stay frozen for the everyapp 0.4.5 release (lift: ${LIFT}).\n`);
    const off = release("unfreeze");
    assert.equal(off.status, 0, off.stderr);
    assert.equal(off.stdout, `Lifted the merge freeze on ${origin}.\n`);
    assert.equal(release("unfreeze").stdout, `No merge freeze on ${origin}.\n`);

    process.env.FAKE_GH_FAIL = "HTTP 401: Bad credentials";
    const failed = release("freeze", "the Every App for Mac 0.2.0 release");
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /^Couldn't freeze merges into .+ \(gh: HTTP 401: Bad credentials\); carrying on\.\n$/);
  });

  it("refuses a freeze without a reason", () => {
    const result = release("freeze");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /needs a reason/);
    assert.deepEqual(calls(), []);
  });
});
