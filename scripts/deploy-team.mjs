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

// Redraw only our own line. Leave prompts, warnings and piped logs alone.
const terminal = process.stderr.isTTY && process.env.TERM !== "dumb" && !process.env.CI;
let drawn = false;
function progress(label) {
  if (!terminal) return;
  const width = Math.max(1, (process.stderr.columns || 80) - 1);
  process.stderr.write("\r\x1b[2K" + label.slice(0, width));
  drawn = true;
}

function clearProgress() {
  if (drawn) process.stderr.write("\r\x1b[2K");
  drawn = false;
}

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
  progress("Checking for updates…");
  git("fetch", "--quiet", "origin", "refs/heads/main:refs/remotes/origin/main");
  clearProgress();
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
  let waiting = false;
  // The child emits JSON, so its normal reminder for piped runs is absent.
  let current = "";
  const reminder = setInterval(() => {
    if (waiting) return;
    const label = current || "Checking the Gateway";
    if (terminal) progress(label + "…");
    else console.error(label + "…");
  }, 30_000);
  reminder.unref();
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.trim()) continue;
      last = JSON.parse(line);
      if (last.type === "action_required" && last.action === "cloudflare_login") {
        waiting = true;
        clearProgress();
        console.error(last.message, last.data.url, last.data.code);
      }
      if (last.type === "step" && last.step === "status.check" && last.status === "start") waiting = false;
      if (waiting || last.type !== "progress") continue;
      const label = last.step === "status.apps" ? "Checking apps" :
        last.step === "status.settings" ? "Checking settings" : null;
      const { completed, total } = last.data ?? {};
      if (label && Number.isSafeInteger(completed) && Number.isSafeInteger(total) &&
          total > 0 && completed >= 0 && completed <= total) {
        current = completed === total ? "" : label + " · " + completed + "/" + total;
        if (current) progress(current);
        else clearProgress();
      }
    }
  } finally {
    clearInterval(reminder);
    clearProgress();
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

function showChanges(before, target, dryRun) {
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
  const changes = commits ? commits.split("\n") : [];
  if (changes.length > 3 && !dryRun) {
    console.log(changes.length + " commits since the live build " + short(base));
  } else if (changes.length) {
    console.log("Changes since the live build " + short(base));
    console.log(commits);
  } else {
    console.log("No new commits.");
  }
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
  if ([301, 302, 303, 307, 308].includes(response.status)) return "redirect";
  if (!response.ok) throw new Error("HTTP " + response.status);
  return "ok";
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
    if (fix.severity === "warning") {
      const skipped = fix.code === "APP_NOT_UPLOADED" ? ". Address check skipped." : "";
      console.warn("! " + fix.message.split("\n")[0] + skipped);
    }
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
  let completed = 0;
  const showCount = () => progress("Checking addresses · " + completed + "/" + hosts.length);
  showCount();
  const results = await Promise.allSettled(hosts.map((host) =>
    checkAddress(host).finally(() => {
      completed++;
      showCount();
    })));
  clearProgress();
  let redirects = 0;
  results.forEach((result, i) => {
    if (result.status === "rejected") problems.push(hosts[i] + " · " + result.reason.message);
    else if (result.value === "redirect") redirects++;
  });
  if (problems.length) throw new Error(problems.join("\n"));
  const count = active.length;
  const note = redirects ? ` · ${redirects} ${redirects === 1 ? "redirect" : "redirects"}` : "";
  console.log("✓ Gateway matches private main");
  console.log(`  HTTPS reached the Gateway and ${count} active ${count === 1 ? "app" : "apps"}${note}`);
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
  showChanges(before, target, args.includes("--dry-run"));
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
  clearProgress();
  console.error("deploy:team: " + error.message);
  process.exitCode = 1;
});
