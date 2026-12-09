/**
 * The release freeze: while a release runs, nothing merges into its
 * repository. merge-guard, the hook that checks agents' merges, refuses a
 * pull request into a frozen repository unless it is the release's own (a
 * branch release/* titled "Release x.y.z"). A freeze is one file,
 * people/ben/state/freeze/<owner>__<repo> on every-app/nest's main, and
 * these functions write and delete it through the GitHub API, as Nest's
 * bin/freeze does, so they work on a machine without a Nest checkout.
 *
 * Releases can overlap (the npm packages and the Mac app share this
 * repository), so the file holds one block per release that froze it
 * ("reason: …", "by: …", "since: …", a blank line between blocks). A
 * release lifts only its own block, and the file goes once no block is
 * left. Writes carry the file's sha, so two at once can't lose one; the
 * loser reads again and retries.
 *
 * They never throw and never stop a release: each returns the one line to
 * print, and whether it worked.
 */
import { spawnSync } from "node:child_process";
import os from "node:os";

const NEST = "every-app/nest";
const DIR = "people/ben/state/freeze";
const ATTEMPTS = 3;
/** Lifts a freeze by hand, from anywhere in the checkout (in apps/desktop, a bare `pnpm release` is the Mac release). */
export const LIFT = "pnpm -w release unfreeze";

function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8" });
  if (result.error) {
    return { ok: false, out: "", err: result.error.code === "ENOENT" ? "gh isn't installed" : result.error.message };
  }
  const err = (result.stderr ?? "").trim().split("\n").at(-1) || `gh exited ${result.status}`;
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err };
}

const contents = (repo) => `repos/${NEST}/contents/${DIR}/${repo.replace("/", "__")}`;
/** GitHub's answer when the file changed since it was read: read it again and retry. */
const conflict = (err) => /\b(409|422)\b/.test(err);

/** The freeze file: { sha, blocks } (sha "" and no blocks when `repo` isn't frozen), or { why } when it can't be read. */
function read(repo) {
  const got = gh(["api", `${contents(repo)}?ref=main`]);
  if (!got.ok) return /\b404\b|Not Found/.test(got.err) ? { sha: "", blocks: [] } : { why: got.err };
  let file;
  try {
    file = JSON.parse(got.out);
  } catch {
    return { why: `unexpected answer from gh: ${got.out.slice(0, 60)}` };
  }
  const text = Buffer.from(file.content ?? "", "base64").toString("utf8");
  return { sha: file.sha, blocks: text.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean) };
}

/** The release a block is for: its reason line, or its first line for a file written some other way. */
const reasonOf = (block) => /^reason: (.*)$/m.exec(block)?.[1] ?? block.split("\n")[0];
const frozenFor = (repo, blocks) => `Merges into ${repo} stay frozen for ${blocks.map(reasonOf).join(" and ")} (lift: ${LIFT}).`;

function write(repo, sha, blocks, message) {
  const args = blocks.length > 0
    ? ["-X", "PUT", "-f", `content=${Buffer.from(`${blocks.join("\n\n")}\n`).toString("base64")}`]
    : ["-X", "DELETE"];
  return gh(["api", ...args, contents(repo), "-f", `message=${message}`, "-f", "branch=main", ...(sha ? ["-f", `sha=${sha}`] : []), "--jq", ".commit.sha"]);
}

/** Freezes merges into `repo` (owner/name) for `reason`, e.g. "the everyapp 0.4.5 release", beside any other release's freeze. */
export function freeze(repo, reason) {
  const block = [
    `reason: ${reason}`,
    `by: ${os.userInfo().username}@${os.hostname().split(".")[0]}`,
    `since: ${new Date().toISOString().replace(/\.\d+Z$/, "Z")}`,
  ].join("\n");
  const failed = (why) => ({ ok: false, line: `Couldn't freeze merges into ${repo} (${why}); carrying on.` });
  for (let attempt = 1; ; attempt += 1) {
    const file = read(repo);
    if (file.why) return failed(file.why);
    const blocks = [...file.blocks.filter((b) => reasonOf(b) !== reason), block];
    const put = write(repo, file.sha, blocks, `freeze: ${repo} on: ${reason}`);
    if (put.ok) return { ok: true, line: `Froze merges into ${repo} for ${reason} (lift: ${LIFT}).` };
    if (!conflict(put.err) || attempt === ATTEMPTS) return failed(put.err);
  }
}

/**
 * Lifts `reason`'s freeze on `repo`, or with no reason (by hand) every
 * freeze on it. `lifted` is whether merges are open now; `none` is true
 * when there was no freeze at all.
 */
export function unfreeze(repo, reason) {
  const failed = (why) => ({ ok: false, lifted: false, none: false, line: `Couldn't lift the merge freeze on ${repo} (${why}). Lift it: ${LIFT}` });
  for (let attempt = 1; ; attempt += 1) {
    const file = read(repo);
    if (file.why) return failed(file.why);
    if (!file.sha) return { ok: true, lifted: false, none: true, line: `No merge freeze on ${repo}.` };
    const rest = reason ? file.blocks.filter((b) => reasonOf(b) !== reason) : [];
    if (rest.length > 0 && rest.length === file.blocks.length) {
      return { ok: true, lifted: false, none: false, line: frozenFor(repo, rest) };
    }
    const done = write(repo, file.sha, rest, reason ? `freeze: ${repo} off: ${reason}` : `freeze: ${repo} off`);
    if (done.ok) {
      return rest.length > 0
        ? { ok: true, lifted: false, none: false, line: frozenFor(repo, rest) }
        : { ok: true, lifted: true, none: false, line: `Lifted the merge freeze on ${repo}.` };
    }
    if (!conflict(done.err) || attempt === ATTEMPTS) return failed(done.err);
  }
}

/** The line that says `repo` is still frozen, and for what, or "" when it isn't (or that can't be read). */
export function stillFrozen(repo) {
  const file = read(repo);
  return file.blocks?.length ? frozenFor(repo, file.blocks) : "";
}
