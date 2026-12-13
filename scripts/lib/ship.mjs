/**
 * `pnpm release ship`: what it would push to the public repository, and the
 * push. Kept apart from scripts/release.mjs so it can be run against
 * throwaway repositories (ship.test.mjs): everything here takes the
 * checkout and the public repository's URL, and nothing asks or prints.
 *
 * A release publishes one commit: the release commit, the commit on
 * origin/main that set the version (the merge of the "Release x.y.z" pull
 * request). Never "whatever main is now": what merged after the release
 * commit waits for the next release, so main can keep moving while a
 * release runs.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** A reason ship won't push; its message is what the person reads. */
export class ShipRefusal extends Error {}

/** The file whose `version` marks a release (the others say the same; release.yml checks). */
const VERSION_FILE = "packages/cli/package.json";

const gitIn = (root) => (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The release version at `rev`, or null where the file isn't there or has none. */
function versionAt(git, rev) {
  try {
    return JSON.parse(git("show", `${rev}:${VERSION_FILE}`)).version ?? null;
  } catch {
    return null;
  }
}

/** First-parent commits, newest first, as { sha, line } ("abc1234 Subject"). */
function commitsIn(git, ...range) {
  return git("log", "--first-parent", "--format=%H %h %s", ...range)
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [sha, ...line] = row.split(" ");
      return { sha, line: line.join(" ") };
    });
}

const isAncestor = (root, a, b) => spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: root }).status === 0;

/** Fetches the public repository's main and returns its sha. */
function fetchPublic(git, publicUrl) {
  try {
    git("fetch", "--quiet", publicUrl, "main");
    return git("rev-parse", "FETCH_HEAD");
  } catch (error) {
    throw new ShipRefusal(`couldn't read the public repository's main (${publicUrl}): ${String(error.stderr ?? error.message).trim()}`);
  }
}

/**
 * How what was merged on the public repository comes into the private
 * main: a merge commit, pushed. A squash would leave the public commits
 * out of main's history, and ship's push would still not be a fast-forward.
 */
export const bringIn = (publicUrl) =>
  `git switch main && git pull && git fetch ${publicUrl} main && git merge --no-ff -m "Bring in what was merged on the public repository" FETCH_HEAD && git push origin main`;

/**
 * The commits the public main has that `rev` doesn't (merged on the public
 * repository), newest first, as { sha, line }; [] when `rev` has them all.
 */
export function publicOnly({ root, publicUrl, rev }) {
  const git = gitIn(root);
  const publicHead = fetchPublic(git, publicUrl);
  return git("log", "--format=%H %h %s", publicHead, `^${rev}`)
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [sha, ...line] = row.split(" ");
      return { sha, line: line.join(" ") };
    });
}

/**
 * The release commit on `ref` (a commit of main's first-parent history):
 * the newest commit that changed the release version, which is the version
 * `ref` says. Throws when there is none.
 */
export function releaseCommit(git, ref) {
  const version = versionAt(git, ref);
  if (!version) throw new ShipRefusal(`${ref} has no version in ${VERSION_FILE}.`);
  for (const sha of git("log", "--first-parent", "--format=%H", ref, "--", VERSION_FILE).split("\n").filter(Boolean)) {
    if (versionAt(git, sha) === version && versionAt(git, `${sha}^`) !== version) return { sha, version };
  }
  throw new ShipRefusal(`no commit on ${ref} sets the version to ${version}.`);
}

/**
 * What ship would push: the release commit on origin/main, the commits
 * from the public main up to it (newest first), and the commits on main
 * after it, which wait for the next release. Reads only (two fetches);
 * the checkout's branch and tree don't matter. Refuses a push that
 * wouldn't be a fast-forward.
 */
export function planShip({ root, publicUrl }) {
  const git = gitIn(root);
  git("fetch", "--quiet", "origin", "main");
  const main = git("rev-parse", "origin/main");
  const { sha: release, version } = releaseCommit(git, main);
  const publicHead = fetchPublic(git, publicUrl);
  const subject = git("log", "-1", "--format=%h %s", release);
  const later = commitsIn(git, main, `^${release}`, `^${publicHead}`);
  const plan = { version, release, subject, publicHead, later };
  // The public main has it (it was pushed already, or something after it was).
  if (isAncestor(root, release, publicHead)) return { ...plan, commits: [] };
  if (!isAncestor(root, publicHead, release)) {
    const missing = git("log", "--format=%h %s", publicHead, `^${release}`).split("\n").filter(Boolean);
    throw new ShipRefusal(
      [
        `the public repository's main (${publicHead.slice(0, 8)}) has ${plural(missing.length, "commit")} the release commit doesn't, so the push wouldn't be a fast-forward:`,
        ...listed(missing.map((line) => ({ line })), 15),
        "",
        ...(isAncestor(root, publicHead, main)
          ? ["They reached main after the release commit. Release again, so the release commit has them:", "", "  pnpm release patch"]
          : [
              "They were merged on the public repository. Bring them into this main with a merge commit (a squash leaves them out), then release again. Never force the push.",
              "",
              `  ${bringIn(publicUrl)}`,
              "  pnpm release patch",
            ]),
      ].join("\n"),
    );
  }
  return { ...plan, commits: commitsIn(git, `${publicHead}..${release}`) };
}

/** Push exactly `release` to the public repository's main: a fast-forward, never forced. */
export function pushShip({ root, publicUrl, release }) {
  execFileSync("git", ["push", publicUrl, `${release}:refs/heads/main`], { cwd: root, stdio: "inherit" });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The newest `limit` commits as indented lines, and how many more there are. */
function listed(commits, limit) {
  return [
    ...commits.slice(0, limit).map(({ line }) => `    ${line}`),
    ...(commits.length > limit ? [`    and ${commits.length - limit} more`] : []),
  ];
}

/**
 * The lines that show a plan: the release commit, what the push carries,
 * and what waits for the next release, each with its newest `limit`
 * commits.
 */
export function planLines({ release, subject, publicHead, commits, later }, limit = 15) {
  return [
    `  Release    ${subject}`,
    ...(commits.length === 0
      ? ["  Commits    none: the public main has the release commit"]
      : [`  Commits    ${commits.length} (${publicHead.slice(0, 8)}..${release.slice(0, 8)})`, ...listed(commits, limit)]),
    ...(later.length === 0
      ? []
      : [`  Waiting    ${plural(later.length, "commit")} on main after the release commit wait for the next release`, ...listed(later, limit)]),
  ];
}

/** A new dispatch would run on public main, which may have moved since the push. */
export function releaseRetry(repo, release, id) {
  if (!id) {
    return `Couldn't find the Release run for ${release.slice(0, 8)}. Check this commit and rerun ship once the run appears:\n\n  gh run list -R ${repo} --workflow release.yml --commit ${release}`;
  }
  return `Check the Release run for ${release.slice(0, 8)}. If it failed, fix the cause and retry this same run:\n\n  gh run view ${id} -R ${repo}\n  gh run rerun ${id} -R ${repo}\n  gh run watch ${id} -R ${repo} --exit-status\n  pnpm release ship`;
}

/** Only the commit that set the version may start or finish publishing it. */
export function requireReleaseCommit(root, sha) {
  const { sha: release } = releaseCommit(gitIn(root), sha);
  if (release !== sha) throw new ShipRefusal(`Retry the Release run for ${release}. This later commit cannot publish that version.`);
}

/** Resolve the remote tag again even on a retry that skipped Gateway creation. */
export function requireGatewayTag(root, sha, version) {
  const git = gitIn(root);
  const tag = `gateway-v${version}`;
  git("fetch", "--quiet", "--no-tags", "origin", `refs/tags/${tag}`);
  const tagged = git("rev-parse", "FETCH_HEAD^{commit}");
  if (tagged !== sha) throw new ShipRefusal(`${tag} points to ${tagged}. Refusing to publish npm packages from ${sha}.`);
}

/** Run only in the read-only CI job, from the release checkout. */
export function checkPublicApps(root = ".") {
  const table = readFileSync(join(root, "landing-page/content/agent/apps.md"), "utf8");
  const repos = [...table.matchAll(/\| (https:\/\/github\.com\/[\w.-]+\/[\w.-]+) \|/g)].map((m) => m[1]);
  if (repos.length === 0) throw new Error("found no app repositories in landing-page/content/agent/apps.md");
  const refused = [];
  for (const repo of repos) {
    const result = spawnSync(process.execPath, ["packages/cli/bin/everyapp.js", "install", repo, "--dry-run", "--json"], {
      cwd: root,
      encoding: "utf8",
      timeout: 60_000,
    });
    let event;
    try {
      event = JSON.parse(result.stdout.trim().split("\n").at(-1));
    } catch {}
    if (result.status !== 0 || event?.type !== "done") {
      if (event?.code !== "RELEASE_INVALID") throw new Error(`Could not check ${repo}: ${event?.message || result.error || result.stderr || result.status}`);
      refused.push({ repo, why: event.message });
    }
  }
  return refused;
}

/**
 * The compatibility check's closing lines about the apps' pins. An app re-pins when it needs
 * something from the new version, not because a release happened: `refused`
 * is the public apps whose latest release this CLI won't install
 * ({ repo, why }), and only those are told to.
 */
export function repinLines({ version, refused }) {
  if (refused.length === 0) {
    return [
      "",
      `No app needs re-pinning: everyapp ${version} installs every public app's latest release.`,
      "Re-pin an app when it needs something from this version (.github/RELEASE.md, \"When an app re-pins\").",
      "",
    ];
  }
  return [
    "",
    `everyapp ${version} won't install ${refused.length === 1 ? "this app's latest release" : "these apps' latest releases"}. Re-pin ${refused.length === 1 ? "it" : "each"} and release it again:`,
    ...refused.flatMap(({ repo, why }) => [
      "",
      `  ${repo}`,
      `    ${why}`,
      "",
      `  pnpm pack-for-app ../${repo.replace(/\/+$/, "").split("/").at(-1)} --npm ${version}`,
    ]),
    "",
    "No other app needs re-pinning.",
    "",
  ];
}

/**
 * A workflow being queued or a Gateway tag existing is not proof that both
 * packages are available. A retry is advisory: the first invocation may
 * already have started a deploy, and a newer release may be live by now.
 */
export function releaseDocs({ missing, resume, dispatch, version }) {
  if (missing.length) {
    return `Can't confirm ${missing.join(", ")}. No website deploy started. After publication, run pnpm release ship again.`;
  }
  const repo = "every-app/private-every-app";
  const args = ["workflow", "run", "deploy-website.yml", "-R", repo, "--ref", "main", "-f", `minimum=${version}`];
  const retry = `If the website deploy didn't start, refresh the docs for the latest release:\n\n  gh ${args.join(" ")}`;
  if (resume) return retry;
  // Resolve latest in the deploy job. A laptop may resume after a newer release.
  const result = dispatch(args);
  if (result.status !== 0) return `Couldn't start the everyapp.com deploy (${result.stderr?.trim() || "gh failed"}). ${retry}`;
  return `Started the everyapp.com deploy with the latest published docs. Watch it:\n\n  gh run list -R ${repo} --workflow deploy-website.yml --limit 1`;
}
