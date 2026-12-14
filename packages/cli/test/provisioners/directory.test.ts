import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { FakeCloudflare } from "@/test/fakeCloudflare";
import { LIVE_PREFIX, uploadPrebuilt } from "./live";

const mock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/cf/deploy", () => ({ cfDeploy: mock }));

it("prepares the fixture below the private CLI directory and removes it on failure", async () => {
  const account = { name: "fixture", accountId: "fixture", zone: "example.test", cf: new FakeCloudflare().cf };
  let dir = "";
  mock.mockImplementationOnce(async ({ cwd }: { cwd: string }) => {
    dir = cwd;
    expect(path.dirname(dir)).toBe(path.join(os.homedir(), ".everyapp", "cf", "tmp"));
    expect(fs.existsSync(path.join(dir, ".cloudflare", "output", "v1", "config.json"))).toBe(true);
    throw new Error("fixture interrupted");
  });
  await expect(uploadPrebuilt(account, { workerName: LIVE_PREFIX + "fixture", env: {} })).rejects.toThrow("fixture interrupted");
  expect(mock).toHaveBeenCalledOnce();
  expect(fs.existsSync(dir)).toBe(false);
});
