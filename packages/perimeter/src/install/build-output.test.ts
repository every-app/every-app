import { describe, expect, it } from "vitest";
import {
  upgradeRootConfig,
  upgradeWorkerConfig,
  validateWorkerBuildOutput,
} from "./build-output";

const WORKER = {
  name: "every-acme-todo",
  compatibilityDate: "2026-10-01",
  manifest: { type: "partial", mainModule: "index.js", modules: {} },
};

describe("upgradeRootConfig", () => {
  it("moves a v0 root config's account settings under settings", () => {
    expect(
      upgradeRootConfig({
        accountId: "acct",
        complianceRegion: "fedramp_high",
        buildContext: { isPreview: false, mode: "production" },
      }),
    ).toEqual({
      settings: { accountId: "acct", complianceRegion: "fedramp_high" },
      buildContext: { isPreview: false, mode: "production" },
    });
  });

  it("leaves one without them, or a v1 one, as it is", () => {
    const built = { buildContext: { isPreview: false, mode: "production" } };
    expect(upgradeRootConfig(built)).toEqual(built);
    const v1 = { ...built, settings: { accountId: "acct" } };
    expect(upgradeRootConfig(v1)).toEqual(v1);
  });
});

describe("upgradeWorkerConfig", () => {
  it("moves what cf 1.0 moved, and keeps the rest", () => {
    const v0 = {
      ...WORKER,
      firstPartyWorker: true,
      tailConsumers: [
        { worker: "tail-a" },
        { worker: "tail-b", streaming: true },
        { worker: "tail-c", streaming: false },
      ],
      triggers: [
        { type: "scheduled", schedule: "0 6 * * *" },
        { type: "queue", name: "jobs", maxConcurrency: null, maxRetries: 3 },
        { type: "queue", name: "crawls", maxConcurrency: 5 },
      ],
    };
    expect(upgradeWorkerConfig(v0)).toEqual({
      ...WORKER,
      experimental: {
        firstPartyWorker: true,
        streamingTailConsumers: [{ worker: "tail-b" }],
      },
      tailConsumers: [{ worker: "tail-a" }, { worker: "tail-c" }],
      triggers: [
        { type: "scheduled", schedule: "0 6 * * *" },
        { type: "queue", name: "jobs", maxRetries: 3 },
        { type: "queue", name: "crawls", maxConcurrency: 5 },
      ],
    });
  });

  it("changes nothing in a config with none of them", () => {
    expect(upgradeWorkerConfig(WORKER)).toEqual(WORKER);
  });
});

describe("validateWorkerBuildOutput", () => {
  const v0 = {
    ...WORKER,
    triggers: [{ type: "queue", name: "jobs", maxConcurrency: null }],
  };

  it("checks a v0 config as it upgrades to v1", () => {
    expect(() =>
      validateWorkerBuildOutput(v0, { version: "v0" }),
    ).not.toThrow();
  });

  it("refuses at v1 what only v0 allowed", () => {
    expect(() => validateWorkerBuildOutput(v0)).toThrow(/maxConcurrency/);
  });
});
