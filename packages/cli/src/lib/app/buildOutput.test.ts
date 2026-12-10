import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findBuildOutput, upgradeBuildOutput } from "./buildOutput";

let root: string;

function write(file: string, content: object): void {
  const target = path.join(root, ".cloudflare/output", file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(content));
}

const read = (file: string) =>
  JSON.parse(fs.readFileSync(path.join(root, ".cloudflare/output", file), "utf8"));

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "everyapp-build-output-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("findBuildOutput", () => {
  it("finds the one version a build left, v1 or v0, past macOS's litter", async () => {
    write("v0/config.json", {});
    fs.writeFileSync(path.join(root, ".cloudflare/output/.DS_Store"), "");
    expect(await findBuildOutput(root)).toEqual({
      version: "v0",
      dir: path.join(root, ".cloudflare/output/v0"),
    });
  });

  it("refuses none, several, or a version it doesn't read", async () => {
    await expect(findBuildOutput(root)).rejects.toMatchObject({
      code: "INVALID_BUILD_OUTPUT",
      data: { versions: [] },
    });
    write("v0/config.json", {});
    write("v1/config.json", {});
    await expect(findBuildOutput(root)).rejects.toMatchObject({
      code: "INVALID_BUILD_OUTPUT",
      message: expect.stringContaining("several"),
    });
    fs.rmSync(path.join(root, ".cloudflare/output"), { recursive: true });
    write("v2/config.json", {});
    await expect(findBuildOutput(root)).rejects.toMatchObject({
      code: "INVALID_BUILD_OUTPUT",
      message: expect.stringContaining("v2"),
    });
  });
});

describe("upgradeBuildOutput", () => {
  it("moves a v0 Build Output to v1, its root and every Worker's config upgraded", async () => {
    write("v0/config.json", { accountId: "acct", buildContext: { mode: "production" } });
    write("v0/workers/default/worker.config.json", { name: "app", firstPartyWorker: true });
    write("v0/workers/helper/worker.config.json", {
      name: "helper",
      triggers: [{ type: "queue", name: "jobs", maxConcurrency: null }],
    });

    expect(await upgradeBuildOutput(root)).toEqual({
      version: "v1",
      dir: path.join(root, ".cloudflare/output/v1"),
    });
    expect(fs.readdirSync(path.join(root, ".cloudflare/output"))).toEqual(["v1"]);
    expect(read("v1/config.json")).toEqual({
      settings: { accountId: "acct" },
      buildContext: { mode: "production" },
    });
    expect(read("v1/workers/default/worker.config.json")).toEqual({
      name: "app",
      experimental: { firstPartyWorker: true },
    });
    expect(read("v1/workers/helper/worker.config.json")).toEqual({
      name: "helper",
      triggers: [{ type: "queue", name: "jobs" }],
    });
  });

  it("leaves a v1 Build Output as it is", async () => {
    write("v1/config.json", { buildContext: { mode: "production" } });
    write("v1/workers/default/worker.config.json", { name: "app" });
    const before = fs.readFileSync(path.join(root, ".cloudflare/output/v1/workers/default/worker.config.json"), "utf8");
    expect((await upgradeBuildOutput(root)).version).toBe("v1");
    expect(fs.readFileSync(path.join(root, ".cloudflare/output/v1/workers/default/worker.config.json"), "utf8")).toBe(before);
  });
});
