/**
 * A HOME for tests. The CLI runs cf below `~/.everyapp` and refuses a home
 * with a directory above it that other users can write to
 * (lib/cf/privateDir.ts). So a test home lives in the first of these with
 * no such directory above it: the temp directory; this package's
 * node_modules/.cache, for the shared `/tmp` on Linux; and `~/.cache`, for
 * a checkout under a group-writable folder (umask 002, Ubuntu's default,
 * e.g. a T3 worktree), where node_modules/.cache has one too. Nobody has to
 * point TMPDIR somewhere private by hand.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_CACHE = fileURLToPath(
  new URL("../../node_modules/.cache/everyapp-test-homes", import.meta.url),
);

function othersCanWriteAbove(dir: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  for (let current = fs.realpathSync(dir); ; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
    if ((stat.uid !== uid && stat.uid !== 0) || stat.mode & 0o022) return true;
    if (path.dirname(current) === current) return false;
  }
}

/** Where test homes go. Runs before setup.ts points HOME at one. */
function homesDir(): string {
  const tmp = os.tmpdir();
  if (!othersCanWriteAbove(tmp)) return tmp;
  const candidates = [PACKAGE_CACHE, path.join(os.homedir(), ".cache", "everyapp-test-homes")];
  for (const dir of candidates) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // mkdir's mode is filtered through the umask, and the folder may be older.
    fs.chmodSync(dir, 0o700);
    if (!othersCanWriteAbove(dir)) return dir;
  }
  throw new Error(
    `CLI tests need a folder for test homes that only you can write to, and ${tmp}, ${candidates.join(" and ")} each have a folder above them that others can write to.\n` +
      "Make one and point TMPDIR at it: mkdir -m 700 -p ~/.cache/tmp && TMPDIR=~/.cache/tmp pnpm test",
  );
}

/** A new, empty home directory; the caller removes it. */
export function makeTestHome(): string {
  return fs.mkdtempSync(path.join(homesDir(), "everyapp-home-"));
}
