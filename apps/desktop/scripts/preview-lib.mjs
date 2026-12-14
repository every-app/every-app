// The pure parts of scripts/preview-mac.mjs (docs/preview.md), tested in test/preview.test.ts.

import { lstatSync, realpathSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export const PREVIEW_CHANNEL = "mac-preview";
export const DEFAULT_PORT = 47823;
export const feedUrlFor = (port = DEFAULT_PORT) => `http://127.0.0.1:${port}/${PREVIEW_CHANNEL}`;

/** `X.Y.Z` or `X.Y.Z-preview.N`, parsed; null for anything else. */
export function parseVersion(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-preview\.(\d+))?$/.exec(version ?? "");
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], preview: m[4] === undefined ? undefined : BigInt(m[4]) };
}

/** semver order for the two shapes above: a preview comes before its own X.Y.Z. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`Not a version this compares: ${x ? b : a}`);
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1;
  if (x.preview === y.preview) return 0;
  if (x.preview === undefined) return 1;
  if (y.preview === undefined) return -1;
  return x.preview < y.preview ? -1 : 1;
}

/** A preview of a commit whose package.json says `base`: the next patch, then `-preview.<UTC time>`.
 * It sorts after every public release up to `base` (so an installed release updates to it) and
 * before the next one, and a later preview always sorts after an earlier one. */
export function previewVersion(base, date = new Date()) {
  const parsed = parseVersion(base);
  if (!parsed || parsed.preview !== undefined) throw new Error(`apps/desktop/package.json's version should be X.Y.Z, not ${base}`);
  const [a, b, c] = parsed.core;
  const stamp = date.toISOString().replace(/[-:T]/g, "").slice(0, 14); // yyyymmddHHMMSS
  return `${a}.${b}.${c + 1}-preview.${stamp}`;
}

/** The `version:` of a latest-mac.yml. */
export function manifestVersion(text) {
  return /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(text ?? "")?.[1];
}

/** The `url:` entries of a latest-mac.yml's files. */
export function manifestFiles(text) {
  return [...(text ?? "").matchAll(/^\s*- url:\s*(\S+)\s*$/gm)].map((m) => m[1]);
}

/** Publishes a built preview (its latest-mac.yml and the files it names) into the feed folder.
 * Refuses a version that isn't newer than the feed's. Release files first, latest-mac.yml last
 * (written whole, then renamed in), so the app never reads a manifest naming a file that isn't
 * there. A published file name never gets different bytes. Every manifest is kept in history/
 * for rollbackFeed. */
export function publishToFeed({ buildDir, feedDir, now = new Date() }) {
  const manifest = readFileSync(join(buildDir, "latest-mac.yml"), "utf8");
  const version = manifestVersion(manifest);
  if (!version) throw new Error(`${buildDir}/latest-mac.yml has no version`);
  const channelDir = join(feedDir, PREVIEW_CHANNEL);
  const current = existsSync(join(channelDir, "latest-mac.yml")) ? manifestVersion(readFileSync(join(channelDir, "latest-mac.yml"), "utf8")) : undefined;
  if (current && compareVersions(version, current) <= 0) {
    throw new Error(`The feed already has ${current}; ${version} isn't newer, and the app only moves forward.`);
  }
  mkdirSync(channelDir, { recursive: true });
  mkdirSync(join(feedDir, "history"), { recursive: true });
  const files = manifestFiles(manifest).flatMap((name) => [name, `${name}.blockmap`]).filter((name) => existsSync(join(buildDir, name)));
  if (!manifestFiles(manifest).every((name) => files.includes(name))) throw new Error(`${buildDir} lacks a file its latest-mac.yml names`);
  for (const name of files) {
    if (basename(name) !== name) throw new Error(`Unexpected file name in latest-mac.yml: ${name}`);
    const target = join(channelDir, name);
    if (existsSync(target)) {
      if (!readFileSync(target).equals(readFileSync(join(buildDir, name)))) throw new Error(`${name} is already in the feed with different bytes`);
      continue;
    }
    copyFileSync(join(buildDir, name), `${target}.partial`);
    renameSync(`${target}.partial`, target);
  }
  writeFileSync(join(feedDir, "history", `${version}.latest-mac.yml`), manifest);
  writeFileSync(join(channelDir, "latest-mac.yml.partial"), manifest);
  renameSync(join(channelDir, "latest-mac.yml.partial"), join(channelDir, "latest-mac.yml"));
  return { version, previous: current, files, at: now.toISOString() };
}

/** Points the feed back at an earlier published version (its manifest from history/). Copies that
 * already updated stay where they are (the updater never downgrades); the rest stop at that one. */
export function rollbackFeed({ feedDir, to }) {
  if (typeof to !== "string" || parseVersion(to)?.preview === undefined) throw new Error("No published manifest for this version. Expected a preview version.");
  const saved = join(feedDir, "history", `${to}.latest-mac.yml`);
  if (!existsSync(saved)) throw new Error(`No published manifest for ${to} in ${join(feedDir, "history")}`);
  const manifest = readFileSync(saved, "utf8");
  if (manifestVersion(manifest) !== to) throw new Error("Saved manifest does not match the requested version");
  for (const name of manifestFiles(manifest)) {
    if (!existsSync(join(feedDir, PREVIEW_CHANNEL, name))) throw new Error(`${name} is gone from the feed`);
  }
  const channelDir = join(feedDir, PREVIEW_CHANNEL);
  writeFileSync(join(channelDir, "latest-mac.yml.partial"), manifest);
  renameSync(join(channelDir, "latest-mac.yml.partial"), join(channelDir, "latest-mac.yml"));
  return to;
}

/** From main.log: is a meeting recording running? The last start/stop line decides; a start that a
 * helper launched after it would have ended (a crash or a quit) doesn't count. */
export function recordingActive(log, helperStartedAt) {
  let last;
  for (const line of log.split("\n")) {
    const m = /^(\S+Z) (?:\[helper\] everyapp-helper: recording (started|stopped)|recording [0-9a-f-]{8,}$|(stopped)[;( ]|start of .* (cancelled)|recording .* (cut short))/.exec(line);
    if (!m) continue;
    const started = m[2] === "started" || (!m[2] && !m[3] && !m[4] && !m[5]);
    last = { at: new Date(m[1]), started };
  }
  if (!last?.started) return false;
  return !(helperStartedAt && helperStartedAt > last.at);
}

/** A dated backup created by swapApp, with no links at either level. */
export function backupApp(root, dir, name) {
  const match = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-(.+)$/.exec(basename(dir));
  if (!match || !parseVersion(match[1]) || dirname(resolve(dir)) !== resolve(root) ||
      !lstatSync(root).isDirectory() || !lstatSync(dir).isDirectory() || dirname(realpathSync(dir)) !== realpathSync(root)) {
    throw new Error("Choose a backup from the preview backups folder.");
  }
  const app = join(realpathSync(dir), name);
  if (!lstatSync(app).isDirectory()) throw new Error("Expected an app folder in the backup.");
  return app;
}
