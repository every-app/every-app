import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { backupApp } from "../scripts/preview-lib.mjs";

it("only restores real app directories immediately inside a managed backup", () => {
  const home = mkdtempSync(join(tmpdir(), "backup-fixture-"));
  try {
    const root = join(home, "backups");
    const dir = join(root, "2026-01-01T00-00-00-000Z-1.2.3");
    const name = "Fixture.app";
    const app = join(dir, name);
    mkdirSync(app, { recursive: true });
    expect(backupApp(root, dir, name)).toBe(realpathSync(app));
    expect(() => backupApp(root, root, name)).toThrow();
    const other = join(home, "other");
    mkdirSync(join(other, name), { recursive: true });
    expect(() => backupApp(root, other, name)).toThrow();
    const link = join(root, "2026-01-02T00-00-00-000Z-1.2.3");
    symlinkSync(other, link, "dir");
    expect(() => backupApp(root, link, name)).toThrow();
    rmSync(app, { recursive: true });
    symlinkSync(join(other, name), app, "dir");
    expect(() => backupApp(root, dir, name)).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
