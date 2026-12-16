// pnpm test:scripts
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  ShipRefusal, checkPublicApps, planLines, planShip, publicOnly, pushShip, releaseDocs, releaseRetry, repinLines, requireGatewayTag, requireReleaseCommit,
} from "./ship.mjs";

const SCRIPTS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
};
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", env: ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();
const subjects = (commits) => commits.map(({ line }) => line.replace(/^\w+ /, ""));

/**
 * A private origin and a public repository (both bare, both throwaway), and
 * a checkout of the private one on main whose one commit, "Release 0.3.0",
 * the public one has too. The origin's path ends in
 * github.com/every-app/private-every-app.git, so scripts/release.mjs reads
 * it as that repository.
 */
function repositories() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-ship-"));
  dirs.push(base);
  const origin = path.join(base, "github.com/every-app/private-every-app.git");
  const publicUrl = path.join(base, "public.git");
  const root = path.join(base, "checkout");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "--bare", "-b", "main", publicUrl);
  git(base, "init", "-q", "-b", "main", root);
  git(root, "remote", "add", "origin", origin);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  /** A commit on main; `version` also sets the release version, as a "Release x.y.z" commit does. */
  const commit = (message, { version } = {}) => {
    write("file.txt", `${message}\n`);
    if (version) write("packages/cli/package.json", `{\n  "name": "everyapp",\n  "version": "${version}"\n}\n`);
    git(root, "add", "-A");
    git(root, "commit", "-q", "--no-gpg-sign", "-m", message);
    return git(root, "rev-parse", "HEAD");
  };
  const push = () => git(root, "push", "-q", "origin", "HEAD:main");
  const first = commit("Release 0.3.0", { version: "0.3.0" });
  git(root, "push", "-q", "-u", "origin", "main");
  git(root, "push", "-q", publicUrl, "main:main");
  return { base, origin, publicUrl, root, write, commit, push, first, publicHead: () => git(publicUrl, "rev-parse", "main") };
}

describe("what ship would push", () => {
  it("is the release commit and the commits before it, never what merged after it", () => {
    const repo = repositories();
    repo.commit("A fix");
    const release = repo.commit("Release 0.3.1", { version: "0.3.1" });
    repo.commit("Merged during the release");
    repo.commit("Merged after that");
    repo.push();

    const plan = planShip(repo);

    assert.equal(plan.version, "0.3.1");
    assert.equal(plan.release, release);
    assert.equal(plan.publicHead, repo.first);
    assert.deepEqual(subjects(plan.commits), ["Release 0.3.1", "A fix"]);
    assert.deepEqual(subjects(plan.later), ["Merged after that", "Merged during the release"]);
    assert.deepEqual(planLines(plan), [
      `  Release    ${release.slice(0, 7)} Release 0.3.1`,
      `  Commits    2 (${repo.first.slice(0, 8)}..${release.slice(0, 8)})`,
      ...plan.commits.map(({ line }) => `    ${line}`),
      "  Waiting    2 commits on main after the release commit wait for the next release",
      ...plan.later.map(({ line }) => `    ${line}`),
    ]);
    // Planning pushed nothing.
    assert.equal(repo.publicHead(), repo.first);

    pushShip({ ...repo, release });
    assert.equal(repo.publicHead(), release);
    const after = planShip(repo);
    assert.deepEqual(after.commits, []);
    assert.deepEqual(subjects(after.later), ["Merged after that", "Merged during the release"]);
    assert.equal(planLines(after)[1], "  Commits    none: the public main has the release commit");
  });

  it("reads origin/main, whatever the checkout's branch and tree", () => {
    const repo = repositories();
    const release = repo.commit("Release 0.3.1", { version: "0.3.1" });
    repo.push();
    git(repo.root, "reset", "-q", "--hard", repo.first);
    git(repo.root, "switch", "-q", "-c", "some-feature");
    repo.write("file.txt", "edited\n");

    const plan = planShip(repo);

    assert.equal(plan.release, release);
    assert.deepEqual(subjects(plan.commits), ["Release 0.3.1"]);
  });

  it("finds a release merged with a merge commit, past a commit that touched the version file without changing it", () => {
    const repo = repositories();
    repo.write("packages/cli/package.json", `{\n  "name": "everyapp",\n  "description": "x",\n  "version": "0.3.0"\n}\n`);
    repo.commit("Touch the version file");
    git(repo.root, "switch", "-q", "-c", "release/0.3.1");
    repo.write("packages/cli/package.json", `{\n  "name": "everyapp",\n  "description": "x",\n  "version": "0.3.1"\n}\n`);
    git(repo.root, "commit", "-q", "--no-gpg-sign", "-am", "Release 0.3.1");
    git(repo.root, "switch", "-q", "main");
    repo.commit("Merged first");
    git(repo.root, "merge", "-q", "--no-ff", "--no-gpg-sign", "-m", "Merge release/0.3.1", "release/0.3.1");
    const release = git(repo.root, "rev-parse", "HEAD");
    repo.commit("Merged after");
    repo.push();

    const plan = planShip(repo);

    assert.equal(plan.release, release);
    assert.deepEqual(subjects(plan.commits), ["Merge release/0.3.1", "Merged first", "Touch the version file"]);
    assert.deepEqual(subjects(plan.later), ["Merged after"]);
  });

  it("has nothing to push when the public main has the release commit, or more", () => {
    const repo = repositories();
    repo.commit("Shipped with 0.3.0 by an older ship");
    repo.push();
    git(repo.root, "push", "-q", repo.publicUrl, "main:main");
    repo.commit("Waiting");
    repo.push();

    const plan = planShip(repo);

    assert.equal(plan.release, repo.first);
    assert.deepEqual(plan.commits, []);
    assert.deepEqual(subjects(plan.later), ["Waiting"]);
  });

  it("shows the newest commits and counts the rest", () => {
    const lines = planLines(
      { release: "b".repeat(40), subject: "bbbbbbb Release", publicHead: "a".repeat(40), commits: [{ line: "3 c" }, { line: "2 b" }, { line: "1 a" }], later: [{ line: "4 d" }] },
      2,
    );
    assert.deepEqual(lines, [
      "  Release    bbbbbbb Release",
      "  Commits    3 (aaaaaaaa..bbbbbbbb)",
      "    3 c",
      "    2 b",
      "    and 1 more",
      "  Waiting    1 commit on main after the release commit wait for the next release",
      "    4 d",
    ]);
  });

  /** A pull request merged on the public repository itself. */
  function mergedOnPublic(repo) {
    const other = path.join(repo.base, "other");
    git(repo.base, "clone", "-q", repo.publicUrl, other);
    fs.writeFileSync(path.join(other, "outside.txt"), "merged on public\n");
    git(other, "add", "-A");
    git(other, "commit", "-q", "--no-gpg-sign", "-m", "An outside pull request (#31)");
    git(other, "push", "-q", "origin", "main");
    return repo.publicHead();
  }

  it("refuses a push that wouldn't be a fast-forward, names what the public main has, and says how to bring it in", () => {
    const repo = repositories();
    const publicHead = mergedOnPublic(repo);
    repo.commit("Release 0.3.1", { version: "0.3.1" });
    repo.push();

    assert.deepEqual(subjects(publicOnly({ ...repo, rev: "HEAD" })), ["An outside pull request (#31)"]);
    assert.throws(
      () => planShip(repo),
      (error) =>
        error instanceof ShipRefusal &&
        /has 1 commit the release commit doesn't, so the push wouldn't be a fast-forward:\n {4}\w+ An outside pull request \(#31\)/.test(error.message) &&
        error.message.includes(`git fetch ${repo.publicUrl} main && git merge --no-ff`) &&
        error.message.includes("\n  pnpm release patch"),
    );
    assert.equal(repo.publicHead(), publicHead);
  });

  it("says to release again when what the public main has reached main after the release commit", () => {
    const repo = repositories();
    const publicHead = mergedOnPublic(repo);
    repo.commit("Release 0.3.1", { version: "0.3.1" });
    git(repo.root, "fetch", "-q", repo.publicUrl, "main");
    git(repo.root, "merge", "-q", "--no-ff", "--no-gpg-sign", "-m", "Bring in what was merged on the public repository", "FETCH_HEAD");
    repo.push();

    assert.deepEqual(publicOnly({ ...repo, rev: "HEAD" }), []);
    assert.throws(
      () => planShip(repo),
      (error) => error instanceof ShipRefusal && /They reached main after the release commit\. Release again/.test(error.message) && !error.message.includes("git merge"),
    );
    assert.equal(repo.publicHead(), publicHead);
  });

  it("says it couldn't read a public repository that isn't there", () => {
    const repo = repositories();
    assert.throws(
      () => planShip({ ...repo, publicUrl: path.join(repo.base, "nowhere.git") }),
      (error) => error instanceof ShipRefusal && /couldn't read the public repository's main/.test(error.message),
    );
  });
});

/**
 * scripts/release.mjs, copied into a throwaway checkout so its ROOT is
 * that checkout, with a fake gh and npm on the PATH and the public
 * repository's URLs mapped to a local one: nothing leaves the machine.
 * `checks` maps a sha to its Leak Check runs as gh's TSV lines.
 */
function shipScript(repo) {
  for (const file of ["release.mjs", "lib/ship.mjs", "lib/versions.mjs"]) {
    fs.mkdirSync(path.dirname(path.join(repo.root, "scripts", file)), { recursive: true });
    fs.copyFileSync(path.join(SCRIPTS, file), path.join(repo.root, "scripts", file));
  }
  const fake = path.join(repo.base, "fake");
  fs.mkdirSync(path.join(fake, "bin"), { recursive: true });
  fs.mkdirSync(path.join(fake, "checks"), { recursive: true });
  fs.writeFileSync(
    path.join(fake, "bin", "gh"),
    `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2), fake = ${JSON.stringify(fake)};
fs.appendFileSync(path.join(fake, "calls"), "gh " + args.join(" ") + "\\n");
const checks = /^repos\\/every-app\\/private-every-app\\/commits\\/(\\w+)\\/check-runs$/.exec(args[1] ?? "");
if (args[0] === "api" && checks) {
  const file = path.join(fake, "checks", checks[1]);
  if (fs.existsSync(file)) process.stdout.write(fs.readFileSync(file, "utf8"));
  process.exit(0);
}
if (args[0] === "run" && args[1] === "list") {
  console.log("15331");
  process.exit(0);
}
if (args[0] === "release" && args[1] === "view") process.exit(fs.existsSync(path.join(fake, "released")) ? 0 : 1);
process.stderr.write("fake gh: unexpected " + args.join(" ") + "\\n");
process.exit(2);
`,
  );
  fs.writeFileSync(path.join(fake, "bin", "npm"), `#!/bin/sh\n[ -e "${fake}/released" ] && echo "\${2##*@}" && exit 0\nexit 1\n`);
  for (const name of ["gh", "npm"]) fs.chmodSync(path.join(fake, "bin", name), 0o755);
  const gitconfig = path.join(fake, "gitconfig");
  fs.writeFileSync(
    gitconfig,
    `[url "${repo.publicUrl}"]\n\tinsteadOf = https://github.com/every-app/every-app.git\n\tinsteadOf = git@github.com:every-app/every-app.git\n`,
  );
  return {
    calls: () => (fs.existsSync(path.join(fake, "calls")) ? fs.readFileSync(path.join(fake, "calls"), "utf8") : ""),
    check: (sha, ...runs) => fs.writeFileSync(path.join(fake, "checks", sha), runs.map((run) => `${run}\n`).join("")),
    released: () => fs.writeFileSync(path.join(fake, "released"), ""),
    run: (...args) => {
      const result = spawnSync(process.execPath, [path.join(repo.root, "scripts/release.mjs"), "ship", ...args], {
        cwd: repo.root,
        encoding: "utf8",
        env: { ...ENV, GIT_CONFIG_GLOBAL: gitconfig, PATH: `${path.join(fake, "bin")}:${process.env.PATH}` },
      });
      return { status: result.status, out: result.stdout + result.stderr };
    },
  };
}

describe("pnpm release ship --dry-run", () => {
  /** 0.3.1's release commit on origin/main with one commit merged after it. */
  function released() {
    const repo = repositories();
    repo.commit("A fix");
    const release = repo.commit("Release 0.3.1", { version: "0.3.1" });
    const after = repo.commit("Merged after the release");
    repo.push();
    return { repo, release, after, ship: shipScript(repo) };
  }

  it("shows the release commit, what waits, and the Leak Check on the release commit, and pushes nothing", () => {
    const { repo, release, after, ship } = released();
    ship.check(release, "Leak check (what isn't public yet)\tcompleted\tsuccess");
    ship.check(after, "Leak check (what isn't public yet)\tcompleted\tfailure");

    const { status, out } = ship.run("--dry-run");

    assert.equal(status, 0, out);
    assert.match(out, /Push the 0\.3\.1 release commit to every-app\/every-app/);
    assert.match(out, /Publishes {2}the Gateway release gateway-v0\.3\.1, @every-app\/sdk@0\.3\.1 on npm, everyapp@0\.3\.1 on npm/);
    assert.match(out, new RegExp(`Release {4}${release.slice(0, 7)} Release 0\\.3\\.1`));
    assert.match(out, /Commits {4}2 \(/);
    assert.match(out, /Waiting {4}1 commit on main after the release commit wait for the next release\n {4}\w+ Merged after the release/);
    assert.match(out, new RegExp(`Leak Check green on ${release.slice(0, 8)}\n`));
    assert.match(out, /\(dry run\) Nothing pushed\./);
    // The later commit's failed check doesn't matter: it isn't pushed.
    assert.doesNotMatch(ship.calls(), new RegExp(after));
    assert.equal(repo.publicHead(), repo.first);
  });

  it("takes the nearest later green Leak Check when a push cancelled the release commit's", () => {
    const { release, after, ship } = released();
    ship.check(release, "Leak check (what isn't public yet)\tcompleted\tcancelled");
    ship.check(after, "Leak check (what isn't public yet)\tcompleted\tsuccess");

    const { status, out } = ship.run("--dry-run");

    assert.equal(status, 0, out);
    assert.match(out, new RegExp(`Leak Check green on ${after.slice(0, 8)} \\(later on main: its scan covers the release commit\\)`));
  });

  it("refuses when the release commit's Leak Check failed, whatever came after", () => {
    const { release, after, ship } = released();
    ship.check(release, "Leak check (what isn't public yet)\tcompleted\tfailure");
    ship.check(after, "Leak check (what isn't public yet)\tcompleted\tsuccess");

    const { status, out } = ship.run("--dry-run");

    assert.equal(status, 1);
    assert.match(out, new RegExp(`release: the Leak Check on ${release.slice(0, 8)} is failure\\. Fix what it found`));
  });

  it("says how to run the Leak Check again when it was cancelled and none after it finished", () => {
    const { release, after, ship } = released();
    ship.check(release, "Leak check (what isn't public yet)\tcompleted\tcancelled");
    ship.check(after, "Leak check (what isn't public yet)\tcompleted\tcancelled");

    const { status, out } = ship.run("--dry-run");

    assert.equal(status, 1);
    assert.match(out, new RegExp(`the Leak Check on ${release.slice(0, 8)} was cancelled, and none after it finished`));
    assert.match(out, /gh workflow run leak-check\.yml -R every-app\/private-every-app/);
  });

  it("waits for a later Leak Check that is still running", () => {
    const { release, after, ship } = released();
    ship.check(release, "Leak check (what isn't public yet)\tcompleted\tcancelled");
    ship.check(after, "Leak check (what isn't public yet)\tin_progress\t");

    const { status, out } = ship.run("--dry-run");

    assert.equal(status, 1);
    assert.match(out, new RegExp(`the Leak Check on ${after.slice(0, 8)} hasn't finished`));
  });

  it("looks up the release push by SHA if a public contribution landed before recovery", () => {
    const { repo, release, after, ship } = released();
    git(repo.root, "push", "-q", repo.publicUrl, `${after}:refs/heads/main`);
    const { status, out } = ship.run("--dry-run");
    assert.equal(status, 0, out);
    assert.match(ship.calls(), new RegExp(`--event push --commit ${release}`));
    assert.match(out, /gh run rerun 15331 -R every-app\/every-app/);
    assert.doesNotMatch(out + ship.calls(), /workflow run/);
  });

  it("has nothing to push once the release is public and out, and points at the next release", () => {
    const { repo, release, ship } = released();
    git(repo.root, "push", "-q", repo.publicUrl, `${release}:refs/heads/main`);
    ship.released();

    const { status, out } = ship.run("--dry-run");

    assert.equal(status, 0, out);
    assert.match(out, /Publishes {2}nothing: 0\.3\.1 is released already/);
    assert.match(out, /Commits {4}none: the public main has the release commit/);
    assert.match(out, /Nothing to push\. To release what waits, start the next release:\n\n {2}pnpm release patch/);
    assert.doesNotMatch(ship.calls(), /check-runs/);
  });
});

describe("pnpm release", () => {
  const SCRIPT = path.join(SCRIPTS, "release.mjs");

  it("ship refuses without a terminal, before it reads or fetches anything", () => {
    const result = spawnSync(process.execPath, [SCRIPT, "ship"], { encoding: "utf8", input: "y\n" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /release: ship asks before it pushes, so it needs a terminal/);
    assert.match(result.stderr, /pnpm release ship --dry-run/);
    assert.equal(result.stdout, "");
  });

  for (const command of ["publish", "freeze", "unfreeze"]) {
    it(`no longer has ${command}`, () => {
      const result = spawnSync(process.execPath, [SCRIPT, command], { encoding: "utf8" });
      assert.equal(result.status, 1);
      assert.match(result.stderr, new RegExp(`${command} is gone`));
    });
  }
});

describe("repinLines", () => {
  it("says no app needs re-pinning when every public app installs", () => {
    const text = repinLines({ version: "0.3.2", refused: [] }).join("\n");
    assert.match(text, /^\nNo app needs re-pinning: everyapp 0\.3\.2 installs every public app's latest release\.\n/);
    assert.doesNotMatch(text, /pack-for-app/);
  });

  it("names only the apps this CLI refuses, each with its own command", () => {
    const lines = repinLines({
      version: "0.3.2",
      refused: [{ repo: "https://github.com/every-app/open-crm", why: "RELEASE_INVALID: the release has no manifest" }],
    });
    assert.deepEqual(lines, [
      "",
      "everyapp 0.3.2 won't install this app's latest release. Re-pin it and release it again:",
      "",
      "  https://github.com/every-app/open-crm",
      "    RELEASE_INVALID: the release has no manifest",
      "",
      "  pnpm pack-for-app ../open-crm --npm 0.3.2",
      "",
      "No other app needs re-pinning.",
      "",
    ]);
  });
});

describe("release recovery", () => {
  it("refuses later public commits even before the release has a tag", () => {
    const repo = repositories();
    const release = repo.commit("Release 0.3.1", { version: "0.3.1" });
    const later = repo.commit("A public contribution");
    requireReleaseCommit(repo.root, release);
    assert.throws(() => requireReleaseCommit(repo.root, later), new RegExp(`Retry the Release run for ${release}`));
  });

  it("checks the remote Gateway tag even when a prior run already created the release", () => {
    const repo = repositories();
    const release = repo.commit("Release 0.3.1", { version: "0.3.1" });
    const later = repo.commit("A public contribution");
    repo.push();
    const tag = "gateway-v0.3.1";
    git(repo.root, "tag", tag, later); // A local tag cannot vouch for the remote.
    assert.throws(() => requireGatewayTag(repo.root, release, "0.3.1"), /git fetch/);
    git(repo.origin, "tag", "-a", "-m", "Published", tag, release);
    requireGatewayTag(repo.root, release, "0.3.1");
    assert.throws(() => requireGatewayTag(repo.root, later, "0.3.1"), /Refusing to publish/);
  });

  it("only recommends rerunning the original run, never dispatching from main", () => {
    const sha = "1234567890abcdef";
    const retry = releaseRetry("every-app/every-app", sha, "123");
    assert.match(retry, /gh run rerun 123 -R every-app\/every-app/);
    assert.match(retry, /gh run watch 123 .* --exit-status/);
    const missing = releaseRetry("every-app/every-app", sha, null);
    assert.match(missing, new RegExp(`--commit ${sha}`));
    assert.doesNotMatch(missing, /gh run rerun/);
    assert.doesNotMatch(retry + missing, /workflow run/);
  });

  it("uses the release checkout's CLI and distinguishes incompatible apps from failed checks", () => {
    const repo = repositories();
    const url = "https://github.com/every-app/open-crm";
    repo.write("landing-page/content/agent/apps.md", `| CRM | ${url} |`);
    repo.write("packages/cli/bin/everyapp.js", `
      require("node:assert/strict").deepEqual(process.argv.slice(2), ["install", "${url}", "--dry-run", "--json"]);
      console.log(JSON.stringify({type:"error", code:"RELEASE_INVALID", message:"Outdated"}));
      process.exitCode = 1;
    `);
    assert.deepEqual(checkPublicApps(repo.root), [{ repo: url, why: "Outdated" }]);
    repo.write("packages/cli/bin/everyapp.js", 'console.log(JSON.stringify({type:"done"}));');
    assert.deepEqual(checkPublicApps(repo.root), []);
    repo.write("packages/cli/bin/everyapp.js", 'console.error("Offline"); process.exitCode = 1;');
    assert.throws(() => checkPublicApps(repo.root), /Offline/);
  });
});

describe("website docs after a release", () => {
  const unexpected = () => assert.fail("must not start a deploy");

  it("gives no deploy command for a partial release, even with a Gateway tag", () => {
    for (const resume of [true, false]) {
      const text = releaseDocs({ missing: ["everyapp@0.4.5 on npm"], resume, dispatch: unexpected });
      assert.match(text, /pnpm release ship again/);
      assert.doesNotMatch(text, /deploy-website|gh workflow run/);
    }
  });

  it("recovers after an interrupted ship without silently redeploying or rolling back", () => {
    const text = releaseDocs({ missing: [], version: "0.4.5", resume: true, dispatch: unexpected });
    assert.match(text, /gh workflow run deploy-website.yml -R every-app\/private-every-app --ref main -f minimum=0\.4\.5$/);
    assert.doesNotMatch(text, /-f version/);
  });

  it("lets the site resolve latest even if a newer release landed while ship was asleep", () => {
    const calls = [];
    const dispatch = (args) => {
      calls.push(args);
      return { status: 0 };
    };
    assert.match(releaseDocs({ missing: [], version: "0.4.5", resume: false, dispatch }), /Started the everyapp.com deploy/);
    assert.deepEqual(calls, [["workflow", "run", "deploy-website.yml", "-R", "every-app/private-every-app", "--ref", "main", "-f", "minimum=0.4.5"]]);
    const error = releaseDocs({ missing: [], version: "0.4.5", resume: false, dispatch: () => ({ status: 1, stderr: "offline" }) });
    assert.match(error, /offline[\s\S]*gh workflow run deploy-website/);
  });
});
