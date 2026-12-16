#!/usr/bin/env node
// Private previews of Every App for Mac (docs/preview.md): build one commit as the real Every App
// (com.everyapp.desktop, signed by the same Developer ID team as releases, notarized), and publish it
// to a feed that only this Mac can reach (http://127.0.0.1:47823/mac-preview, a launchd agent serving
// ~/.everyapp-desktop-preview/feed). Public releases, the public feed and git are never touched.
//
//   pnpm preview publish [--commit <rev>] [--arch arm64|x64] [--no-notarize]
//                                 build <rev> (default HEAD, committed files only) and publish it
//   pnpm preview install [<version>]   switch this Mac's /Applications/Every App.app to a preview (the
//                                 latest built one), keeping the app it replaces for restore
//   pnpm preview restore [<backup>]    put back the app `install` replaced (default: the newest backup)
//   pnpm preview rollback <version>    point the feed back at an earlier preview
//   pnpm preview server [start|stop]   the feed's launchd agent (publish starts it)
//   pnpm preview status
//
// Environment: EVERYAPP_DESKTOP_SIGN_ID (when the keychain has several Developer IDs); APPLE_API_KEY +
// APPLE_API_KEY_ID + APPLE_API_ISSUER, else read from ~/.everyapp-desktop-release.env (docs/release.md);
// EVERYAPP_DESKTOP_PREVIEW_HOME (default ~/.everyapp-desktop-preview).

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import {
  DEFAULT_PORT,
  PREVIEW_CHANNEL,
  backupApp,
  compareVersions,
  feedUrlFor,
  manifestVersion,
  previewVersion,
  publishToFeed,
  recordingActive,
  rollbackFeed,
} from "./preview-lib.mjs";

const DESKTOP = resolve(import.meta.dirname, "..");
const identity = JSON.parse(readFileSync(join(DESKTOP, "identity.json"), "utf8"));
const { productName: PRODUCT, appId: APP_ID, storageName: STORAGE } = identity.release;
const HELPER_ID = identity.helper.bundleId;
const HOME = process.env.EVERYAPP_DESKTOP_PREVIEW_HOME || join(homedir(), ".everyapp-desktop-preview");
const FEED_DIR = join(HOME, "feed");
const BUILDS = join(HOME, "builds");
const BACKUPS = join(HOME, "backups");
const SERVER_DIR = join(HOME, "server");
const LABEL = `${APP_ID}.preview-feed`;
const AGENT = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const FEED = feedUrlFor(DEFAULT_PORT);
const INSTALLED = `/Applications/${PRODUCT}.app`;
const MAIN_LOG = join(homedir(), "Library", "Logs", STORAGE, "main.log");
const RELEASE_ENV = join(homedir(), ".everyapp-desktop-release.env");

const step = (s) => console.log(`\n\x1b[1m▸ ${s}\x1b[0m`);
const note = (s) => console.log(`  ${s}`);
function die(message) {
  console.error(`\n\x1b[31merror:\x1b[0m ${message}`);
  process.exit(1);
}
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
const tryRun = (cmd, args, opts) => {
  try {
    return run(cmd, args, opts);
  } catch {
    return undefined;
  }
};
const live = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.status !== 0) die(`${cmd} ${args.join(" ")} failed (exit ${r.status ?? r.signal}).`);
};
const plist = (app, key) => tryRun("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, join(app, "Contents", "Info.plist")]);
const teamOf = (path) => /^TeamIdentifier=(\S+)$/m.exec(spawnSync("codesign", ["-dv", "--verbose=2", path], { encoding: "utf8" }).stderr)?.[1];

// ── Signing ──────────────────────────────────────────────────────────────────
function signingIdentity() {
  const ids = [...new Set([...run("security", ["find-identity", "-v", "-p", "codesigning"]).matchAll(/"(Developer ID Application: [^"]+)"/g)].map((m) => m[1]))];
  const wanted = process.env.EVERYAPP_DESKTOP_SIGN_ID;
  if (wanted) return ids.includes(wanted) ? wanted : die(`EVERYAPP_DESKTOP_SIGN_ID="${wanted}" isn't in the keychain. Found: ${ids.join("; ") || "none"}.`);
  if (ids.length === 0) die('No "Developer ID Application" identity in the keychain (docs/release.md, "Once").');
  if (ids.length > 1) die(`Several Developer IDs; pick one with EVERYAPP_DESKTOP_SIGN_ID: ${ids.join("; ")}`);
  return ids[0];
}
const teamOfIdentity = (id) => /\(([A-Z0-9]{10})\)$/.exec(id)?.[1];

/** Notarization credentials from the environment, else from the release env file (export K=V lines). */
function notaryEnv() {
  const keys = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"];
  const env = Object.fromEntries(keys.map((k) => [k, process.env[k]]).filter(([, v]) => v));
  if (Object.keys(env).length < 3 && existsSync(RELEASE_ENV)) {
    for (const m of readFileSync(RELEASE_ENV, "utf8").matchAll(/^\s*export\s+(APPLE_API_KEY|APPLE_API_KEY_ID|APPLE_API_ISSUER)=["']?([^"'\s#]+)["']?/gm)) {
      env[m[1]] ??= m[2];
    }
  }
  if (keys.some((k) => !env[k])) return undefined;
  if (!existsSync(env.APPLE_API_KEY)) die(`APPLE_API_KEY must be the path to the .p8 file; ${env.APPLE_API_KEY} doesn't exist.`);
  return env;
}

// ── Feed server (launchd) ────────────────────────────────────────────────────
function nodeForAgent() {
  const candidates = [process.env.EVERYAPP_DESKTOP_PREVIEW_NODE, `/etc/profiles/per-user/${userInfo().username}/bin/node`, "/opt/homebrew/bin/node", "/usr/local/bin/node", process.execPath];
  for (const node of candidates) {
    if (!node || !existsSync(node)) continue;
    const [major, minor] = (tryRun(node, ["-p", "process.versions.node"]) ?? "0.0").split(".").map(Number);
    if (major > 22 || (major === 22 && minor >= 18)) return node; // type stripping for updates/index.ts
  }
  die("No Node 22.18 or later for the feed server (set EVERYAPP_DESKTOP_PREVIEW_NODE).");
}

async function feedAnswers() {
  try {
    const r = await fetch(`${FEED}/latest-mac.yml`, { signal: AbortSignal.timeout(2000) });
    return r.status === 200 || r.status === 404;
  } catch {
    return false;
  }
}

async function serverStart() {
  mkdirSync(SERVER_DIR, { recursive: true });
  mkdirSync(join(FEED_DIR, PREVIEW_CHANNEL), { recursive: true });
  // A copy, so the agent never depends on this checkout.
  copyFileSync(join(DESKTOP, "updates", "index.ts"), join(SERVER_DIR, "index.ts"));
  copyFileSync(join(DESKTOP, "updates", "local-server.mjs"), join(SERVER_DIR, "local-server.mjs"));
  writeFileSync(join(SERVER_DIR, "package.json"), '{ "type": "module" }\n');
  const node = nodeForAgent();
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const args = [node, join(SERVER_DIR, "local-server.mjs"), FEED_DIR, String(DEFAULT_PORT)];
  mkdirSync(join(homedir(), "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(
    AGENT,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${args.map((a) => `<string>${esc(a)}</string>`).join("")}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${esc(join(HOME, "server.log"))}</string>
  <key>StandardErrorPath</key><string>${esc(join(HOME, "server.log"))}</string>
</dict>
</plist>
`,
  );
  const domain = `gui/${process.getuid()}`;
  spawnSync("launchctl", ["bootout", `${domain}/${LABEL}`], { stdio: "ignore" });
  for (let i = 0; i < 20 && spawnSync("launchctl", ["print", `${domain}/${LABEL}`], { stdio: "ignore" }).status === 0; i++) await sleep(250);
  live("launchctl", ["bootstrap", domain, AGENT]);
  for (let i = 0; i < 40; i++) {
    if (await feedAnswers()) return note(`feed server: ${FEED}/ (launchd ${LABEL})`);
    await sleep(250);
  }
  die(`The feed server didn't come up; see ${join(HOME, "server.log")}.`);
}

function serverStop() {
  spawnSync("launchctl", ["bootout", `gui/${process.getuid()}/${LABEL}`], { stdio: "ignore" });
  rmSync(AGENT, { force: true });
  note(`feed server stopped and removed from launchd (the feed folder stays: ${FEED_DIR})`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── publish ──────────────────────────────────────────────────────────────────
async function publish(opts) {
  if (process.platform !== "darwin") die("Previews are built on a Mac.");
  const root = run("git", ["-C", DESKTOP, "rev-parse", "--show-toplevel"]);
  const commit = tryRun("git", ["-C", root, "rev-parse", "--verify", `${opts.commit}^{commit}`]) ?? die(`No commit ${opts.commit}.`);
  const short = commit.slice(0, 9);
  const base = JSON.parse(run("git", ["-C", root, "show", `${commit}:apps/desktop/package.json`])).version;
  const version = previewVersion(base);
  const arch = opts.arch;

  step(`${PRODUCT} preview ${version} from ${short} (${arch})`);
  if (opts.commit === "HEAD" && run("git", ["-C", root, "status", "--porcelain"])) {
    note("This checkout has uncommitted changes. They stay where they are and aren't in the preview: it builds the commit.");
  }
  const id = signingIdentity();
  const team = teamOfIdentity(id);
  note(`signing: ${id}`);
  if (existsSync(INSTALLED)) {
    const installedTeam = teamOf(INSTALLED);
    if (installedTeam && installedTeam !== team) {
      die(`${INSTALLED} is signed by team ${installedTeam}, this identity by ${team}: the updater refuses a different team, and the saved sign-in wouldn't open.`);
    }
    note(`team ${team}, the same as the installed ${PRODUCT} ${plist(INSTALLED, "CFBundleShortVersionString")}`);
  }
  const notary = opts.notarize ? (notaryEnv() ?? die(`No notarization credentials (APPLE_API_KEY…, or ${RELEASE_ENV}). --no-notarize skips it.`)) : undefined;
  note(notary ? `notarizing with API key ${notary.APPLE_API_KEY_ID}` : "not notarizing (--no-notarize)");
  const feedNow = existsSync(join(FEED_DIR, PREVIEW_CHANNEL, "latest-mac.yml")) ? manifestVersion(readFileSync(join(FEED_DIR, PREVIEW_CHANNEL, "latest-mac.yml"), "utf8")) : undefined;
  if (feedNow && compareVersions(version, feedNow) <= 0) die(`The feed has ${feedNow}, newer than ${version} (from ${base}).`);

  // A clean checkout of the commit, outside this one.
  mkdirSync(join(HOME, "work"), { recursive: true });
  const work = mkdtempSync(join(HOME, "work", `${short}-`));
  const src = join(work, "src");
  const cleanup = () => {
    spawnSync("git", ["-C", root, "worktree", "remove", "--force", src], { stdio: "ignore" });
    rmSync(work, { recursive: true, force: true });
  };
  process.on("exit", cleanup);
  step(`Checking out ${short} into ${src}`);
  live("git", ["-C", root, "worktree", "add", "-q", "--detach", src, commit]);
  live("pnpm", ["install", "--frozen-lockfile", "--prefer-offline", "--reporter=silent"], { cwd: src });
  const desktop = join(src, "apps", "desktop");

  step("Building the universal helper");
  const helper = run("bash", [join(desktop, "mac", "scripts", "build-helper.sh")], {
    cwd: desktop,
    env: { ...process.env, EVERYAPP_DESKTOP_HELPER_ARCHS: "arm64 x86_64", EVERYAPP_DESKTOP_SIGN_ID: id },
    stdio: ["ignore", "pipe", "inherit"],
  }).split("\n").pop();
  note(`${helper} (${run("lipo", ["-archs", helper])})`);

  step(`Building and signing the app${notary ? ", notarizing it (a few minutes)" : ""}`);
  const env = { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false", CSC_NAME: id.replace(/^Developer ID Application: /, ""), EVERYAPP_DESKTOP_HELPER_BINARY: helper, EVERYAPP_DESKTOP_UPDATE_URL: FEED };
  for (const k of ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID", "APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"]) delete env[k];
  Object.assign(env, notary ?? {});
  delete env.ELECTRON_RUN_AS_NODE; // breaks Electron (README.md)
  live("pnpm", ["exec", "electron-vite", "build"], { cwd: desktop, env });
  live(
    "pnpm",
    ["exec", "electron-builder", "--config", "electron-builder.config.cjs", "--mac", "zip", `--${arch}`, "--publish", "never",
      `-c.extraMetadata.version=${version}`, "-c.detectUpdateChannel=false", `-c.mac.extendInfo.EveryAppCommit=${commit}`],
    { cwd: desktop, env },
  );

  step("Verifying");
  const built = join(desktop, "dist", "release");
  const app = join(built, arch === "x64" ? "mac" : `mac-${arch}`, `${PRODUCT}.app`);
  const zipName = `EveryApp-${version}-${arch}-mac.zip`;
  const zip = join(built, zipName);
  const yml = join(built, "latest-mac.yml");
  for (const f of [app, zip, yml]) if (!existsSync(f)) die(`electron-builder didn't produce ${basename(f)}.`);
  verifyApp(app, { version, team, commit, arch, notarized: !!notary });
  const unzipped = join(work, "unzipped");
  live("ditto", ["-x", "-k", zip, unzipped]);
  verifyApp(join(unzipped, `${PRODUCT}.app`), { version, team, commit, arch, notarized: !!notary });
  note("the app inside the zip verifies the same");
  const manifest = readFileSync(yml, "utf8");
  if (manifestVersion(manifest) !== version || !manifest.includes(`url: ${zipName}`)) die(`latest-mac.yml isn't for ${zipName}.`);
  const sha = run("node", ["-e", "process.stdout.write(require('crypto').createHash('sha512').update(require('fs').readFileSync(process.argv[1])).digest('base64'))", zip]);
  if (!manifest.includes(sha)) die("latest-mac.yml's sha512 doesn't match the zip.");
  note(`latest-mac.yml: ${version}, sha512 matches ${zipName}`);

  const out = join(BUILDS, version);
  mkdirSync(out, { recursive: true });
  for (const f of [zip, `${zip}.blockmap`, yml]) if (existsSync(f)) copyFileSync(f, join(out, basename(f)));
  writeFileSync(join(out, "preview.json"), `${JSON.stringify({ version, commit, arch, team, notarized: !!notary, feed: FEED, builtAt: new Date().toISOString() }, null, 2)}\n`);
  cleanup();

  step(`Publishing ${version} to ${FEED}/`);
  const published = publishToFeed({ buildDir: out, feedDir: FEED_DIR });
  note(`${published.files.join(", ")}, then latest-mac.yml${published.previous ? ` (was ${published.previous})` : ""}`);
  if (!(await feedAnswers())) await serverStart();
  const served = await (await fetch(`${FEED}/latest-mac.yml`)).text();
  if (manifestVersion(served) !== version) die(`${FEED}/latest-mac.yml says ${manifestVersion(served)}, not ${version}.`);
  const head = await fetch(`${FEED}/${zipName}`, { method: "HEAD" });
  if (head.status !== 200) die(`${FEED}/${zipName} answers ${head.status}.`);

  const installed = existsSync(INSTALLED) ? plist(INSTALLED, "CFBundleShortVersionString") : undefined;
  console.log(`\n✓ Published ${PRODUCT} ${version} (${short}) to the private preview feed.`);
  if (installed && /-preview\./.test(installed)) {
    console.log(`  This Mac's ${PRODUCT} ${installed} gets it at its next check (launch, every 6 h, or Check for Updates…).`);
  } else {
    console.log(`  This Mac runs ${PRODUCT} ${installed ?? "(not installed)"} from the public feed. To switch it to previews:\n\n  pnpm preview install\n`);
  }
}

function verifyApp(app, { version, team, commit, arch, notarized }) {
  const exe = plist(app, "CFBundleExecutable");
  const want = arch === "x64" ? "x86_64" : arch;
  if (run("lipo", ["-archs", join(app, "Contents", "MacOS", exe)]) !== want) die(`${app} isn't a ${want} build.`);
  live("codesign", ["--verify", "--deep", "--strict", app]);
  if (teamOf(app) !== team) die(`${app} is signed by team ${teamOf(app)}, not ${team}.`);
  if (plist(app, "CFBundleIdentifier") !== APP_ID) die(`${app}'s bundle id isn't ${APP_ID}.`);
  if (plist(app, "CFBundleShortVersionString") !== version) die(`${app}'s version isn't ${version}.`);
  if (plist(app, "EveryAppCommit") !== commit) die(`${app}'s Info.plist doesn't record ${commit}.`);
  for (const key of ["NSMicrophoneUsageDescription", "NSAudioCaptureUsageDescription"]) if (!plist(app, key)) die(`${app}'s Info.plist lacks ${key}.`);
  const helper = join(app, "Contents", "MacOS", identity.helper.binary);
  if (!new RegExp(`^Identifier=${HELPER_ID.replace(/\./g, "\\.")}$`, "m").test(spawnSync("codesign", ["-dv", helper], { encoding: "utf8" }).stderr)) die(`The bundled helper isn't signed as ${HELPER_ID}.`);
  const updateYml = readFileSync(join(app, "Contents", "Resources", "app-update.yml"), "utf8");
  if (!updateYml.includes(`url: ${FEED}`) || /^channel:/m.test(updateYml)) die(`${app}'s app-update.yml isn't the preview feed's: ${updateYml}`);
  if (notarized) live("xcrun", ["stapler", "validate", "-q", app]);
  note(`${basename(app)}: ${want}, ${APP_ID} ${version}, team ${team}, helper ${HELPER_ID}, feed ${FEED}${notarized ? ", notarized and stapled" : ""}`);
}

// ── install / restore (this Mac) ─────────────────────────────────────────────
function helperStartedAt() {
  const pid = tryRun("pgrep", ["-f", `${INSTALLED}/Contents/MacOS/${identity.helper.binary}`])?.split("\n")[0];
  const started = pid && tryRun("ps", ["-o", "lstart=", "-p", pid]);
  return started ? new Date(started) : undefined;
}
const appRunning = () => !!tryRun("pgrep", ["-x", PRODUCT]);

function refuseWhileRecording() {
  if (!existsSync(MAIN_LOG) || !appRunning()) return;
  const log = readFileSync(MAIN_LOG, "utf8").split("\n").slice(-5000).join("\n");
  if (recordingActive(log, helperStartedAt())) die(`${PRODUCT} is recording a meeting. Run this again after Stop; nothing was changed.`);
}

async function quitApp() {
  if (!appRunning()) return false;
  spawnSync("osascript", ["-e", `tell application id "${APP_ID}" to quit`], { stdio: "ignore" });
  for (let i = 0; i < 120 && appRunning(); i++) await sleep(500);
  if (appRunning()) die(`${PRODUCT} didn't quit within a minute; nothing was changed.`);
  return true;
}

async function swapApp(newApp, label) {
  refuseWhileRecording();
  const current = existsSync(INSTALLED) ? plist(INSTALLED, "CFBundleShortVersionString") : undefined;
  const wasRunning = await quitApp();
  if (current) {
    const backup = join(BACKUPS, `${new Date().toISOString().replace(/[:.]/g, "-")}-${current}`);
    mkdirSync(backup, { recursive: true });
    renameSync(INSTALLED, join(backup, `${PRODUCT}.app`)); // same volume: a move, nothing re-signed
    note(`kept ${PRODUCT} ${current} in ${backup}`);
  }
  live("ditto", [newApp, INSTALLED]);
  live("codesign", ["--verify", "--deep", "--strict", INSTALLED]);
  note(`installed ${label}`);
  if (wasRunning) {
    live("open", ["-a", INSTALLED]);
    note(`${PRODUCT} is running again`);
  }
}

async function install(version) {
  const versions = existsSync(BUILDS) ? readdirSync(BUILDS).filter((v) => existsSync(join(BUILDS, v, "preview.json"))).sort(compareVersions) : [];
  const v = version ?? versions.at(-1) ?? die("No preview built yet: pnpm preview publish");
  const info = JSON.parse(readFileSync(join(BUILDS, v, "preview.json"), "utf8"));
  const zip = join(BUILDS, v, `EveryApp-${v}-${info.arch}-mac.zip`);
  const current = existsSync(INSTALLED) ? plist(INSTALLED, "CFBundleShortVersionString") : undefined;
  if (current && compareVersions(v, current) <= 0 && !process.argv.includes("--force")) die(`${PRODUCT} ${current} is installed, not older than ${v} (--force installs it anyway).`);
  if (current && teamOf(INSTALLED) !== info.team) die(`The installed app's team (${teamOf(INSTALLED)}) isn't the preview's (${info.team}); the sign-in wouldn't carry over.`);
  step(`Installing ${PRODUCT} ${v} on this Mac`);
  const tmp = mkdtempSync(join(HOME, "unzip-"));
  try {
    live("ditto", ["-x", "-k", zip, tmp]);
    await swapApp(join(tmp, `${PRODUCT}.app`), `${PRODUCT} ${v} (${info.commit.slice(0, 9)})`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (!(await feedAnswers())) await serverStart();
  console.log(`\n✓ ${PRODUCT} ${v} is installed and follows the private preview feed.\n  Settings, the sign-in and recordings carry over (same app, same team). To go back:\n\n  pnpm preview restore\n`);
}

async function restore(backup) {
  const all = existsSync(BACKUPS) ? readdirSync(BACKUPS).sort() : [];
  const dir = backup ? resolve(backup) : join(BACKUPS, all.at(-1) ?? die(`No backups in ${BACKUPS}.`));
  const app = backupApp(BACKUPS, dir, `${PRODUCT}.app`);
  const v = plist(app, "CFBundleShortVersionString");
  step(`Restoring ${PRODUCT} ${v} from ${dir}`);
  await swapApp(app, `${PRODUCT} ${v}`);
  rmSync(app, { recursive: true });
  if (readdirSync(dirname(app)).length === 0) rmdirSync(dirname(app));
  console.log(`\n✓ ${PRODUCT} ${v} is back${/-preview\./.test(v) ? "" : ", on its own feed"}. The previews stay in ${BUILDS}.`);
}

async function status() {
  const installed = existsSync(INSTALLED) ? plist(INSTALLED, "CFBundleShortVersionString") : undefined;
  const yml = existsSync(join(INSTALLED, "Contents", "Resources", "app-update.yml")) ? readFileSync(join(INSTALLED, "Contents", "Resources", "app-update.yml"), "utf8") : "";
  console.log(`installed: ${installed ? `${PRODUCT} ${installed}, team ${teamOf(INSTALLED)}, feed ${/^url:\s*(\S+)/m.exec(yml)?.[1] ?? "none"}` : "none"}`);
  const local = existsSync(join(FEED_DIR, PREVIEW_CHANNEL, "latest-mac.yml")) ? manifestVersion(readFileSync(join(FEED_DIR, PREVIEW_CHANNEL, "latest-mac.yml"), "utf8")) : undefined;
  console.log(`feed: ${local ?? "empty"} in ${FEED_DIR}; server ${(await feedAnswers()) ? `up at ${FEED}/` : "down (pnpm preview server start)"}`);
  const builds = existsSync(BUILDS) ? readdirSync(BUILDS).sort(compareVersions) : [];
  console.log(`builds: ${builds.join(", ") || "none"}`);
  console.log(`backups: ${(existsSync(BACKUPS) ? readdirSync(BACKUPS).sort() : []).join(", ") || "none"}`);
}

// ── CLI ──────────────────────────────────────────────────────────────────────
const [command, ...rest] = process.argv.slice(2);
const flag = (name) => {
  const i = rest.indexOf(name);
  return i === -1 ? undefined : (rest[i + 1] ?? die(`${name} needs a value.`));
};
const usage = () => console.log(readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 19).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));

switch (command) {
  case "publish": {
    const arch = flag("--arch") ?? (process.arch === "x64" ? "x64" : "arm64");
    if (arch !== "arm64" && arch !== "x64") die("--arch: arm64 or x64.");
    await publish({ commit: flag("--commit") ?? "HEAD", arch, notarize: !rest.includes("--no-notarize") });
    break;
  }
  case "install":
    await install(rest.find((a) => !a.startsWith("--")));
    break;
  case "restore":
    await restore(rest[0]);
    break;
  case "rollback":
    rollbackFeed({ feedDir: FEED_DIR, to: rest[0] ?? die("rollback needs the version to go back to.") });
    console.log(`✓ The preview feed says ${rest[0]} again. Copies already past it stay where they are.`);
    break;
  case "server":
    if (rest[0] === "stop") serverStop();
    else await serverStart();
    break;
  case "status":
    await status();
    break;
  default:
    usage();
    process.exit(command && command !== "--help" && command !== "-h" ? 2 : 0);
}
