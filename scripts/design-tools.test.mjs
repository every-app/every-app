import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scripts = fileURLToPath(new URL("../.agents/skills/design-pass/scripts/", import.meta.url));

function run(script, ...args) {
  return spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8" });
}

test("design tools reject invalid options before opening a browser", () => {
  for (const [tool, flag, value, message] of [
    ["shoot.mjs", "--themes", "sepia", "--themes takes dark and light"],
    ["film.mjs", "--every", "0", "--every must be a whole number"],
    ["film.mjs", "--for", "Infinity", "--for must be a whole number"],
    ["zoom.mjs", "--scale", "Infinity", "--scale must be a number"],
    ["zoom.mjs", "--width", "4001", "--width must be a number"],
  ]) {
    const result = run(tool, flag, value);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(message), result.stderr);
  }
});

test("film leaves earlier frames and neighboring files alone", (t) => {
  const out = fs.mkdtempSync(join(tmpdir(), "design-film-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const files = ["frame-00001.png", "notes.txt"];
  for (const file of files) fs.writeFileSync(join(out, file), "fixture");
  const result = run("film.mjs", "--out", out);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /already contains frames/);
  for (const file of files) assert.equal(fs.readFileSync(join(out, file), "utf8"), "fixture");
});
