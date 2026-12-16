import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the starter bundle and the packed archive exclude local files", (t) => {
  const root = fs.mkdtempSync(join(tmpdir(), "starter-package-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cli = join(root, "packages/cli");
  const bundle = join(cli, "scripts/bundle-starter.mjs");
  const starter = join(root, "starter");
  fs.mkdirSync(join(cli, "scripts"), { recursive: true });
  fs.copyFileSync(new URL("../packages/cli/scripts/bundle-starter.mjs", import.meta.url), bundle);
  fs.mkdirSync(join(starter, "src"), { recursive: true });
  const local = [".dev.vars.staging", "src/.env.test.local", "src/.envrc", ".npmrc", "everyapp-release.tar.gz"];
  for (const file of ["everyapp.config.ts", ".gitignore", "src/example.ts", ...local]) {
    fs.writeFileSync(join(starter, file), "fixture");
  }
  execFileSync(process.execPath, [bundle]);
  for (const file of local) assert.equal(fs.existsSync(join(cli, "starter", file)), false, file);
  assert.ok(fs.existsSync(join(cli, "starter/gitignore")));
  assert.ok(fs.existsSync(join(cli, "starter/src/example.ts")));

  const check = fileURLToPath(new URL("./check-package.mjs", import.meta.url));
  const archive = join(root, "fixture.tgz");
  fs.renameSync(cli, join(root, "package"));
  function inspect() {
    execFileSync("tar", ["-czf", archive, "-C", root, "package"]);
    return spawnSync(process.execPath, [check, archive], { encoding: "utf8" });
  }
  assert.equal(inspect().status, 1); // No dist.
  fs.mkdirSync(join(root, "package/dist"));
  fs.writeFileSync(join(root, "package/dist/index.js"), "fixture");
  assert.equal(inspect().status, 0);
  fs.writeFileSync(join(root, "package/dist/.env.preview"), "fixture");
  const rejected = inspect();
  assert.equal(rejected.status, 1);
  assert.doesNotMatch(rejected.stderr, /preview/);
});
