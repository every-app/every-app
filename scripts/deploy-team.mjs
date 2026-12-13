// Maintainer shortcut. The checkout launcher installs and rebuilds after the fast-forward.
// Leave all upgrade decisions, prompts, migrations and recovery to everyapp update.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const gateway = "https://everyapp.team";
const cli = "packages/cli/bin/everyapp.js";
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const short = (sha) => sha.slice(0, 9);

function checkMain() {
  if (git("branch", "--show-current") !== "main" || git("status", "--porcelain")) {
    throw new Error("Run from a clean main checkout. Your local work was left in place.");
  }
}

function syncMain() {
  if (!/^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])every-app\/private-every-app(?:\.git)?\/?$/i.test(git("config", "--get", "remote.origin.url"))) {
    throw new Error("Run in the private-every-app checkout with the private repository as origin.");
  }
  checkMain();
  git("fetch", "--quiet", "origin", "refs/heads/main:refs/remotes/origin/main");
  const target = git("rev-parse", "origin/main");
  const previous = git("rev-parse", "HEAD");
  if (git("rev-list", "--count", target + "..HEAD") !== "0") {
    throw new Error("Local main has unpublished commits. Resolve them before updating everyapp.team.");
  }
  git("merge", "--quiet", "--ff-only", target);
  if (git("diff", "--name-only", previous, target, "--", "scripts/deploy-team.mjs")) {
    throw new Error("The deploy command itself changed. Repeat the same command to use the new version.");
  }
  return target;
}

// Stream the device login prompt while the CLI waits. Never echo the full status payload.
async function status({ checkDns = false } = {}) {
  const flags = [cli, "status", "--gateway", gateway, "--json"];
  if (checkDns) flags.push("--check-dns");
  const child = spawn(process.execPath, flags, {
    cwd: root, stdio: ["ignore", "pipe", "inherit"],
  });
  const closed = once(child, "close");
  let last;
  for await (const line of createInterface({ input: child.stdout })) {
    if (!line.trim()) continue;
    last = JSON.parse(line);
    if (last.type === "action_required" && last.action === "cloudflare_login") {
      console.error(last.message, last.data.url, last.data.code);
    }
  }
  const [code] = await closed;
  if (code !== 0 || last?.type !== "done") {
    const fix = last?.data?.fix;
    throw new Error([last?.message || "Could not read Gateway status.", fix && "Fix: " + fix].filter(Boolean).join("\n"));
  }
  const state = last.data;
  if (!state?.installed || state.gatewayUrl !== gateway || !Array.isArray(state.apps)) {
    throw new Error("Could not confirm the installed Gateway at " + gateway);
  }
  return state;
}

function showChanges(before, target) {
  console.log("everyapp.team · private main " + short(target));
  if (before.liveDomains?.some((host) => host !== "everyapp.team")) {
    console.log("Existing apps will move to shared DNS (*.everyapp.team). A code downgrade won't undo this.");
  }
  const base = before.release.gitSha;
  if (!/^[a-f0-9]{7,40}$/.test(base ?? "") ||
      spawnSync("git", ["merge-base", "--is-ancestor", base, target], { cwd: root }).status !== 0) {
    console.log("Live version " + before.release.version + " has no comparable commit here. Changes unknown.");
    return;
  }
  const range = base + ".." + target;
  const commits = git("log", "--first-parent", "--format=%h %s", range);
  console.log("Private main since live build " + short(base) + " (all changes)");
  console.log(commits || "No new commits.");
  const migrations = git("diff", "--name-only", range, "--", "apps/every-app-gateway/drizzle/*.sql");
  if (migrations) console.log("Changed Gateway migrations\n" + migrations);
}

async function checkAddress(host) {
  if (host !== "everyapp.team" && !/^[a-z0-9-]+\.everyapp\.team$/.test(host)) {
    throw new Error("Unexpected app hostname " + host);
  }
  const response = await fetch("https://" + host + "/", {
    redirect: "manual", signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  if (!response.ok && ![301, 302, 303, 307, 308].includes(response.status)) {
    throw new Error("HTTP " + response.status);
  }
}

async function verify(before, after) {
  // The build cache is keyed by Gateway sources. A docs-only merge can reuse an older SHA.
  const problems = [];
  if (!after.claimed || !after.inSync || after.upToDate !== true ||
      !before.checkout?.treeSha256 || before.checkout.treeSha256 !== after.checkout?.treeSha256) {
    problems.push("Gateway ownership, source or bindings could not be verified");
  }
  for (const fix of after.fixes) {
    if (fix.severity === "error") problems.push(fix.message);
    if (fix.severity === "warning") console.warn("! " + fix.message.split("\n")[0]);
  }
  const active = after.apps.filter((app) => app.status === "active");
  for (const app of before.apps.filter((app) => app.status === "active")) {
    if (!active.some((current) => current.id === app.id && current.hostname === app.hostname)) {
      problems.push(app.id + " is no longer active at " + app.hostname);
    }
  }
  for (const app of active) {
    if (!app.bound) problems.push(app.id + " is not bound");
  }
  const hosts = ["everyapp.team", ...active.map((app) => app.hostname)];
  const results = await Promise.allSettled(hosts.map(checkAddress));
  results.forEach((result, i) => {
    if (result.status === "rejected") problems.push(hosts[i] + " · " + result.reason.message);
  });
  if (problems.length) throw new Error(problems.join("\n"));
  const count = active.length;
  console.log(`✓ Gateway matches private main. HTTPS reached the Gateway and ${count} active ${count === 1 ? "app" : "apps"} (redirects count).`);
  console.log("  Live build " + (after.release.gitSha ?? after.release.version) + " · " + new Date().toISOString());
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 1 && args[0] === "--dry-run")) {
    throw new Error("Usage: pnpm deploy:team [--dry-run]");
  }
  const target = syncMain();
  console.log("Checking " + gateway + " …");
  const before = await status({ checkDns: args.includes("--dry-run") });
  showChanges(before, target);
  if (args.includes("--dry-run")) return console.log("Dry run. No Gateway update requested.");
  checkMain();
  if (git("rev-parse", "HEAD") !== target || !before.checkout?.treeSha256) {
    throw new Error("Could not confirm the checkout to deploy. Check main and retry.");
  }
  const update = spawnSync(process.execPath, [cli, "update", "--gateway", gateway], { cwd: root, stdio: "inherit" });
  if (update.status !== 0) throw new Error("Gateway update stopped. Check the output above before retrying.");
  console.log("Checking the Gateway and app addresses …");
  try {
    await verify(before, await status());
  } catch (error) {
    throw new Error("Update finished but verification failed. The changes may be live.\n" + error.message +
      "\nRun: pnpm everyapp status --gateway " + gateway);
  }
}

main().catch((error) => {
  console.error("deploy:team: " + error.message);
  process.exitCode = 1;
});
