import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { PREVIEW_CHANNEL, rollbackFeed } from "../scripts/preview-lib.mjs";

it("only selects a saved manifest for the requested preview version", () => {
  const feedDir = mkdtempSync(join(tmpdir(), "version-fixture-"));
  try {
    const to = "1.2.3-preview.7";
    mkdirSync(join(feedDir, "history"));
    mkdirSync(join(feedDir, PREVIEW_CHANNEL));
    const saved = join(feedDir, "history", to + ".latest-mac.yml");
    const latest = join(feedDir, PREVIEW_CHANNEL, "latest-mac.yml");
    writeFileSync(latest, "unchanged");
    for (const invalid of ["1.2.3", "folder/name", "", "next"]) {
      expect(() => rollbackFeed({ feedDir, to: invalid })).toThrow("Expected a preview version");
    }
    writeFileSync(saved, "version: 1.2.3-preview.6");
    expect(() => rollbackFeed({ feedDir, to })).toThrow("does not match");
    expect(readFileSync(latest, "utf8")).toBe("unchanged");
    writeFileSync(saved, "version: " + to);
    expect(rollbackFeed({ feedDir, to })).toBe(to);
    expect(readFileSync(latest, "utf8")).toBe("version: " + to);
  } finally {
    rmSync(feedDir, { recursive: true, force: true });
  }
});
