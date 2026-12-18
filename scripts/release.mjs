#!/usr/bin/env node
/**
 * Releases the SDK, the CLI and the Gateway at one version. The version is
 * committed: the release is a commit that changes it, and publishing
 * publishes exactly what that commit says. Nothing is rewritten on the way
 * out and nothing has to be put back.
 *
 *   pnpm release <patch|minor|major|x.y.z>    1. bump: a "Release x.y.z" commit, pushed, its pull request opened
 *   pnpm release ship [--dry-run]             2. after the merge: push the release commit to the public repository, which publishes
 *
 * bump writes the version into packages/sdk, packages/cli and
 * apps/every-app-gateway package.json and the SDK's SDK_VERSION
 * (scripts/lib/versions.mjs), on a branch `release/<version>`, commits,
 * pushes the branch and opens its pull request (--no-push stops after the
 * commit). Merge it like any pull request.
 *
 * ship is the release: the public repository's Release workflow
 * (.github/workflows/release.yml) publishes the Gateway release and both
 * npm packages when main arrives there with a version that isn't out yet.
 * It publishes one commit, the release commit: the commit on origin/main
 * that set the version (the merged pull request). What merged after it
 * waits for the next release, so main keeps moving while a release runs,
 * and ship runs from any branch: it reads origin/main, not the checkout.
 *   1. shows the version, the release commit, what the push publishes, the
 *      commits the public main doesn't have up to the release commit, and
 *      the ones after it that wait;
 *   2. checks the Leak Check is green on the release commit (or, when a
 *      later push cancelled that run, on the nearest later commit, whose
 *      scan covers it), and that the push is a fast-forward;
 *   3. asks, and only on yes pushes the release commit to the public main;
 *   4. watches the Release workflow and links its public app compatibility
 *      report. On failure, retry the same run at the same commit.
 *   5. after publication, starts the website deploy with the released docs.
 * It needs a terminal, because it asks. --dry-run does 1 and 2 and pushes
 * nothing.
 *
 * See .github/RELEASE.md.
 */
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";
import { ShipRefusal, bringIn, planLines, planShip, publicOnly, pushShip, releaseDocs, releaseRetry } from "./lib/ship.mjs";
import { PUBLISHED, currentVersion, nextVersion, writeVersion } from "./lib/versions.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_REPO = "every-app/every-app";
// Read anonymously over HTTPS (it is public); pushed over SSH, as it always was by hand.
const PUBLIC_READ_URL = `https://github.com/${PUBLIC_REPO}.git`;
const PUBLIC_PUSH_URL = `git@github.com:${PUBLIC_REPO}.git`;
const USAGE = "usage: pnpm release <patch|minor|major|x.y.z> [--no-push]   or   pnpm release ship [--dry-run]";

function fail(message) {
  console.error(`\nrelease: ${message}`);
  process.exit(1);
}

function run(command, args, cwd = ROOT) {
  console.log(`\n> ${[command, ...args].join(" ")}${cwd === ROOT ? "" : `   (in ${path.relative(ROOT, cwd)})`}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) fail(`${command} ${args.join(" ")} failed (exit ${result.status ?? result.signal})`);
}

const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();

function requireCleanTree() {
  if (git("status", "--porcelain") !== "") {
    fail("the git tree has changes; commit or stash them first, so what is released is a commit.");
  }
}

/** Whether npm has `name` at `version`. */
function onNpm(name, version) {
  const result = spawnSync("npm", ["view", `${name}@${version}`, "version", "--prefer-online"], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim() === version;
}

function current() {
  try {
    return currentVersion(ROOT);
  } catch (error) {
    fail(error.message);
  }
}

function bump(how, { push }) {
  requireCleanTree();
  run("git", ["fetch", "--quiet", "origin", "main"]);
  if (git("rev-parse", "HEAD") !== git("rev-parse", "origin/main")) {
    fail("bump from an up-to-date main: git switch main && git pull, then run this again.");
  }
  // The release commit has to have what was merged on the public repository, or ship can't push it.
  let missing;
  try {
    missing = publicOnly({ root: ROOT, publicUrl: PUBLIC_READ_URL, rev: "HEAD" });
  } catch (error) {
    if (error instanceof ShipRefusal) fail(error.message);
    throw error;
  }
  if (missing.length > 0) {
    fail(
      [
        `the public repository's main has ${missing.length} commit${missing.length === 1 ? "" : "s"} this main doesn't (merged there):`,
        ...missing.slice(0, 15).map(({ line }) => `    ${line}`),
        "",
        "Bring them in with a merge commit first (a squash leaves them out), or ship couldn't push this release:",
        "",
        `  ${bringIn(PUBLIC_READ_URL)}`,
      ].join("\n"),
    );
  }
  const from = current();
  let version;
  try {
    version = nextVersion(from, how);
  } catch (error) {
    fail(error.message);
  }
  for (const { name } of PUBLISHED) {
    if (onNpm(name, version)) fail(`${name}@${version} is already on npm; pick the next version.`);
  }
  const branch = `release/${version}`;
  git("switch", "-c", branch);
  writeVersion(ROOT, version);
  git("commit", "-am", `Release ${version}`);
  console.log(`\n${from} → ${version}, committed on ${branch}.`);
  const byHand = `git push -u origin ${branch} && gh pr create --fill`;
  if (!push) {
    console.log(`\nPush it and open its pull request:\n\n  ${byHand}\n`);
  } else {
    run("git", ["push", "-u", "origin", branch]);
    const opened = spawnSync(
      "gh",
      [
        "pr", "create", "--base", "main", "--head", branch,
        "--title", `Release ${version}`,
        "--body", `${from} → ${version} for @every-app/sdk, everyapp and the Gateway (\`pnpm release\`).\n\nMerging publishes nothing. After the merge, \`pnpm release ship\` pushes the merged commit to the public repository, whose Release workflow publishes. What merges after it waits for the next release.`,
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    if (opened.status === 0) console.log(`\nPull request: ${opened.stdout.trim()}`);
    else console.log(`\nThe branch is pushed, but the pull request wasn't opened (${(opened.stderr || "gh failed").trim()}). Open it:\n\n  gh pr create --fill`);
  }
  console.log(`\nMerge it, then release the merged commit (what merges after it waits for the next release):\n\n  pnpm release ship\n`);
}

/** owner/name of the repository `origin` is, on github.com; null when it isn't one. */
function originRepo() {
  let url = "";
  try {
    url = git("remote", "get-url", "origin");
  } catch {}
  return /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1] ?? null;
}

/** The Leak Check's conclusion on `sha` in the private repository: "success", another conclusion ("failure", "cancelled", …), "running", or "none". */
function leakCheck(sha) {
  const repo = originRepo() ?? fail("origin isn't a github.com repository, so its Leak Check can't be read.");
  const result = spawnSync(
    "gh",
    ["api", `repos/${repo}/commits/${sha}/check-runs`, "--paginate", "--jq", ".check_runs[] | [.name, .status, (.conclusion // \"\")] | @tsv"],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (result.status !== 0) fail(`couldn't read the checks on ${sha.slice(0, 8)} (gh: ${result.stderr.trim()})`);
  const runs = result.stdout.split("\n").map((line) => line.split("\t")).filter(([name]) => /^leak check/i.test(name ?? ""));
  if (runs.length === 0) return "none";
  if (runs.some(([, status]) => status !== "completed")) return "running";
  return runs.every(([, , conclusion]) => conclusion === "success") ? "success" : runs.find(([, , c]) => c !== "success")[2];
}

/**
 * The Leak Check that clears the release commit, as { sha, result }: its
 * own, or when that run was cancelled (a later push to main cancels a
 * running one) or never ran, the nearest later commit's on main that
 * finished. Each run scans every commit the public main doesn't have up to
 * its own, so a later one covers the release commit too.
 */
function releaseLeakCheck({ release, later }) {
  const own = leakCheck(release);
  if (own !== "cancelled" && own !== "none") return { sha: release, result: own };
  let running = null;
  // `later` is newest first; the nearest ten, nearest first.
  for (const { sha } of later.slice(-10).reverse()) {
    const result = leakCheck(sha);
    if (result === "running") running ??= sha;
    else if (result !== "cancelled" && result !== "none") return { sha, result };
  }
  return running ? { sha: running, result: "running" } : { sha: release, result: own };
}

/** What a push at `version` makes the public Release workflow publish: the parts that aren't out yet. */
function unreleased(version) {
  const gateway = spawnSync("gh", ["release", "view", `gateway-v${version}`, "-R", PUBLIC_REPO], { encoding: "utf8" });
  return [
    ...(gateway.status === 0 ? [] : [`the Gateway release gateway-v${version}`]),
    ...PUBLISHED.filter(({ name }) => !onNpm(name, version)).map(({ name }) => `${name}@${version} on npm`),
  ];
}

/** The public Release workflow's run for `sha`, once it exists; null if none shows up in time. */
function releaseRun(sha, attempts = 30) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
    const result = spawnSync(
      "gh",
      ["run", "list", "-R", PUBLIC_REPO, "--workflow", "release.yml", "--branch", "main", "--event", "push", "--commit", sha, "--limit", "1", "--json", "databaseId", "--jq", ".[0].databaseId // empty"],
      { encoding: "utf8" },
    );
    const id = result.stdout?.trim();
    if (result.status === 0 && /^\d+$/.test(id)) return id;
  }
  return null;
}

async function ship({ dryRun }) {
  // Before anything is read: it asks before it pushes, and only a person answers.
  if (!dryRun && !(process.stdin.isTTY && process.stdout.isTTY)) {
    fail("ship asks before it pushes, so it needs a terminal. Run it yourself; to see what it would push: pnpm release ship --dry-run");
  }
  let plan;
  try {
    plan = planShip({ root: ROOT, publicUrl: PUBLIC_READ_URL });
  } catch (error) {
    if (error instanceof ShipRefusal) fail(error.message);
    throw error;
  }
  const { version, release } = plan;
  const short = release.slice(0, 8);
  const publishes = unreleased(version);
  console.log(
    [
      "",
      `Push the ${version} release commit to ${PUBLIC_REPO}`,
      "",
      `  Version    ${version}`,
      `  Publishes  ${publishes.length > 0 ? publishes.join(", ") : `nothing: ${version} is released already`}`,
      ...planLines(plan),
    ].join("\n"),
  );
  if (plan.commits.length === 0) {
    const next =
      publishes.length > 0
        ? ` ${releaseRetry(PUBLIC_REPO, release, releaseRun(release, 1))}`
        : plan.later.length > 0
          ? " To release what waits, start the next release:\n\n  pnpm release patch"
          : "";
    console.log(`\nNothing to push.${next}\n`);
    if (!dryRun && publishes.length === 0) {
      console.log(releaseDocs({ missing: publishes, version, resume: true }));
    }
    return;
  }
  const leak = releaseLeakCheck(plan);
  const at = leak.sha.slice(0, 8);
  console.log(`  Leak Check ${leak.result === "success" ? "green" : leak.result} on ${at}${leak.sha === release ? "" : " (later on main: its scan covers the release commit)"}`);
  if (leak.result !== "success") {
    const repo = originRepo();
    fail(
      leak.result === "running"
        ? `the Leak Check on ${at} hasn't finished. Run this again when it has.`
        : leak.result === "none"
          ? `no Leak Check ran on ${short}, so nothing says these commits are safe to make public.`
          : leak.result === "cancelled"
            ? `the Leak Check on ${short} was cancelled, and none after it finished. Run it on main (its scan covers the release commit), then this again:\n\n  gh workflow run leak-check.yml -R ${repo}`
            : `the Leak Check on ${at} is ${leak.result}. Fix what it found before anything is pushed.`,
    );
  }
  if (dryRun) {
    console.log("\n(dry run) Nothing pushed.\n");
    return;
  }

  const ask = readline.createInterface({ input: process.stdin, output: process.stdout });
  const what = `${plan.commits.length} commit${plan.commits.length === 1 ? "" : "s"}`;
  const answer = await ask.question(
    `\nPush ${what}, up to the release commit ${short}, to ${PUBLIC_REPO}${publishes.length > 0 ? ` and publish ${version}` : " (publishes nothing)"}? This can't be undone. [y/N] `,
  );
  ask.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log("\nNothing pushed.\n");
    return;
  }
  pushShip({ root: ROOT, publicUrl: PUBLIC_PUSH_URL, release });
  console.log(`\nPushed the release commit ${short} to ${PUBLIC_REPO}.`);

  if (publishes.length > 0) {
    console.log("\nWaiting for the Release workflow...");
    const id = releaseRun(release);
    if (!id) fail(releaseRetry(PUBLIC_REPO, release, id));
    const watched = spawnSync("gh", ["run", "watch", id, "-R", PUBLIC_REPO, "--exit-status"], { stdio: "inherit" });
    if (watched.status !== 0) fail(releaseRetry(PUBLIC_REPO, release, id));
    // A successful workflow can also mean it skipped an older version.
    const missing = unreleased(version);
    const docs = releaseDocs({
      missing,
      version,
      resume: false,
      dispatch: (args) => spawnSync("gh", args, { cwd: ROOT, encoding: "utf8" }),
    });
    if (missing.length) fail(docs);
    console.log(`\nReleased ${version}: the Gateway release and both npm packages are out.`);
    console.log(`\n${docs}`);
    console.log(`See the public app compatibility check: https://github.com/${PUBLIC_REPO}/actions/runs/${id}`);
  }
}

const [command, ...rest] = process.argv.slice(2);
if (!command || command === "--help" || command === "-h") {
  console.log(USAGE);
  process.exit(command ? 0 : 1);
}
if (command === "ship") {
  const unknown = rest.filter((arg) => arg !== "--dry-run");
  if (unknown.length > 0) fail(`unknown ${unknown.join(" ")}\n${USAGE}`);
  await ship({ dryRun: rest.includes("--dry-run") });
} else if (command === "freeze" || command === "unfreeze") {
  fail(`${command} is gone: ship publishes the release commit, so merges go on while a release runs.`);
} else if (command === "publish") {
  fail(`publish is gone: the public repository's Release workflow publishes. pnpm release ship pushes the release commit there. If it failed, run ship again for the original run ID.`);
} else {
  const unknown = rest.filter((arg) => arg !== "--no-push");
  if (unknown.length > 0) fail(USAGE);
  bump(command, { push: !rest.includes("--no-push") });
}
