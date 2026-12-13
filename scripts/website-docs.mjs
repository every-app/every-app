// Both site preflight and deployment build site code with the docs for the
// installable CLI. Only run in a disposable Actions checkout.
import { execFileSync } from "node:child_process";
import { compareVersions, isVersion, PUBLISHED } from "./lib/versions.mjs";

const { GITHUB_ACTIONS, VERSION: rollback, MIN_VERSION: minimum } = process.env;
if (GITHUB_ACTIONS !== "true") throw new Error("Run only in the website workflow");
if (rollback && minimum) throw new Error("Choose a rollback or a release, not both");

const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
const published = (name) => run("npm", "view", name, "version", "--prefer-online");
const version = rollback || published("everyapp@latest");
if (!isVersion(version)) throw new Error("Expected a CLI version");
if (minimum && compareVersions(version, minimum) < 0) {
  throw new Error(`npm latest is still ${version}. Retry when it reaches ${minimum}.`);
}

// Remove after the first release newer than 0.4.4. The older tag lacks
// Plausible and Umami. Only an explicit rollback may take them offline.
if (!rollback && version === "0.4.4") {
  console.log("::notice::Keeping main's docs until the first release after 0.4.4.");
} else {
  for (const { name } of PUBLISHED) {
    if (published(`${name}@${version}`) !== version) throw new Error(`Cannot verify ${name}@${version}`);
  }
  run("git", "fetch", "--quiet", "--depth=1", "--no-tags", "https://github.com/every-app/every-app.git", `refs/tags/gateway-v${version}`);
  const released = run("git", "rev-parse", "FETCH_HEAD^{commit}");
  // Restore also drops pages added after the release. Refuse a missing
  // directory explicitly, since restore can also remove an entire subtree.
  const paths = ["landing-page/content/docs", "landing-page/content/agent", "docs/security.md"];
  for (const path of paths) run("git", "cat-file", "-e", `${released}:${path}`);
  run("git", "restore", "--source", released, "--staged", "--worktree", "--", ...paths);
  console.log(`::notice::Using everyapp ${version} docs from every-app/every-app@${released.slice(0, 12)}.`);
}
