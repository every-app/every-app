// The private preview feed (docs/preview.md): versions, publishing into the feed folder, rollback,
// the recording check before an install, and the loopback server (updates/index.ts over a folder).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compareVersions, manifestVersion, previewVersion, publishToFeed, recordingActive, rollbackFeed } from "../scripts/preview-lib.mjs";
import { startServer } from "../updates/local-server.mjs";

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "preview-"));
  dirs.push(d);
  return d;
};

/** A build folder as scripts/preview-mac.mjs leaves it. */
function build(version: string, bytes = `zip of ${version}`) {
  const dir = tmp();
  const zip = `EveryApp-${version}-arm64-mac.zip`;
  writeFileSync(join(dir, zip), bytes);
  writeFileSync(join(dir, `${zip}.blockmap`), "blockmap");
  writeFileSync(join(dir, "latest-mac.yml"), `version: ${version}\nfiles:\n  - url: ${zip}\n    sha512: x\n    size: 1\npath: ${zip}\n`);
  return dir;
}

describe("preview versions", () => {
  it("is the next patch with a UTC stamp", () => {
    expect(previewVersion("0.1.9", new Date("2026-12-08T21:30:05.123Z"))).toBe("0.1.10-preview.20261208213005");
    expect(() => previewVersion("0.1.10-preview.1")).toThrow();
  });

  it("sorts like semver: after the release it's built from, before the next, later after earlier", () => {
    const early = previewVersion("0.1.9", new Date("2026-12-08T10:00:00Z"));
    const late = previewVersion("0.1.9", new Date("2026-12-08T10:00:01Z"));
    expect(compareVersions(early, "0.1.9")).toBe(1);
    expect(compareVersions(early, "0.1.10")).toBe(-1);
    expect(compareVersions(late, early)).toBe(1);
    expect(compareVersions(previewVersion("0.1.10", new Date("2026-01-01T00:00:00Z")), late)).toBe(1);
    expect(compareVersions("0.2.0", "0.10.0")).toBe(-1);
  });
});

describe("publishToFeed", () => {
  it("copies the files, then latest-mac.yml, and keeps each manifest in history", () => {
    const feed = tmp();
    const r = publishToFeed({ buildDir: build("0.1.10-preview.1"), feedDir: feed });
    expect(r).toMatchObject({ version: "0.1.10-preview.1", previous: undefined });
    expect(r.files).toEqual(["EveryApp-0.1.10-preview.1-arm64-mac.zip", "EveryApp-0.1.10-preview.1-arm64-mac.zip.blockmap"]);
    expect(manifestVersion(readFileSync(join(feed, "mac-preview/latest-mac.yml"), "utf8"))).toBe("0.1.10-preview.1");
    expect(readFileSync(join(feed, "history/0.1.10-preview.1.latest-mac.yml"), "utf8")).toContain("version: 0.1.10-preview.1");
  });

  it("refuses a version that isn't newer, and different bytes under a published name", () => {
    const feed = tmp();
    publishToFeed({ buildDir: build("0.1.10-preview.2"), feedDir: feed });
    expect(() => publishToFeed({ buildDir: build("0.1.10-preview.2"), feedDir: feed })).toThrow(/isn't newer/);
    expect(() => publishToFeed({ buildDir: build("0.1.10-preview.1"), feedDir: feed })).toThrow(/isn't newer/);
    const odd = build("0.1.10-preview.3");
    mkdirSync(join(feed, "mac-preview"), { recursive: true });
    writeFileSync(join(feed, "mac-preview/EveryApp-0.1.10-preview.3-arm64-mac.zip"), "something else");
    expect(() => publishToFeed({ buildDir: odd, feedDir: feed })).toThrow(/different bytes/);
    expect(manifestVersion(readFileSync(join(feed, "mac-preview/latest-mac.yml"), "utf8"))).toBe("0.1.10-preview.2");
  });

  it("rolls the feed back to an earlier preview", () => {
    const feed = tmp();
    publishToFeed({ buildDir: build("0.1.10-preview.1"), feedDir: feed });
    publishToFeed({ buildDir: build("0.1.10-preview.2"), feedDir: feed });
    rollbackFeed({ feedDir: feed, to: "0.1.10-preview.1" });
    expect(manifestVersion(readFileSync(join(feed, "mac-preview/latest-mac.yml"), "utf8"))).toBe("0.1.10-preview.1");
    expect(() => rollbackFeed({ feedDir: feed, to: "0.1.9" })).toThrow(/No published manifest/);
  });
});

describe("recordingActive (main.log)", () => {
  const start = "2026-11-19T19:00:00.951Z [helper] everyapp-helper: recording started (realtime)\n2026-11-19T19:00:00.952Z recording 696bb570-b4a6-401e-af73-033782d24a23";
  const stop = "2026-11-19T19:26:58.535Z [helper] everyapp-helper: recording stopped (223 segments)\n2026-11-19T19:26:58.536Z stopped; 223 segments";

  it("follows the last start or stop", () => {
    expect(recordingActive("")).toBe(false);
    expect(recordingActive(`${start}\n2026-11-19T19:10:00.000Z floating recorder hidden`)).toBe(true);
    expect(recordingActive(`${start}\n${stop}`)).toBe(false);
    expect(recordingActive(`${start}\n2026-11-19T19:01:00.000Z recording 696bb570-b4a6-401e-af73-033782d24a23 cut short by a helper crash (1 since launch)`)).toBe(false);
  });

  it("ignores a start from before the running helper launched", () => {
    expect(recordingActive(start, new Date("2026-11-20T08:00:00Z"))).toBe(false);
    expect(recordingActive(start, new Date("2026-11-19T18:00:00Z"))).toBe(true);
  });
});

describe("the loopback feed server", () => {
  async function serve(feed: string) {
    const server = await startServer(feed, 0);
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it("serves mac-preview from the folder, with ranges, and nothing else", async () => {
    const feed = tmp();
    publishToFeed({ buildDir: build("0.1.10-preview.1", "0123456789"), feedDir: feed });
    const base = await serve(feed);
    const yml = await fetch(`${base}/mac-preview/latest-mac.yml`);
    expect(yml.status).toBe(200);
    expect(yml.headers.get("cache-control")).toBe("public, no-cache");
    expect(await yml.text()).toContain("version: 0.1.10-preview.1");
    const part = await fetch(`${base}/mac-preview/EveryApp-0.1.10-preview.1-arm64-mac.zip`, { headers: { range: "bytes=2-4" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("234");
    for (const path of ["/mac/latest-mac.yml", "/mac-preview/../history/0.1.10-preview.1.latest-mac.yml", "/mac-preview/preview.json", "/history/0.1.10-preview.1.latest-mac.yml"]) {
      expect((await fetch(`${base}${path}`)).status, path).toBe(404);
    }
  });
});
