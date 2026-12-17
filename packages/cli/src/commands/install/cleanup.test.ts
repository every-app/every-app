import { expect, it, vi } from "vitest";
import { install } from "./index";

const cleanup = vi.hoisted(() => vi.fn());
const emit = vi.hoisted(() => vi.fn());
const apps = { openmail: { tools: { get_outreach: "read" }, why: "Read outreach." } };
vi.mock("@/lib/app/release", () => ({
  fetchAppRelease: async () => ({ manifest: { id: "fixture", apps }, release: { version: "1", cliVersion: "1" }, cleanup }),
}));
vi.mock("@/lib/output/run", () => ({
  runCommand: (_flags: unknown, run: (out: unknown) => Promise<void>) => run({ emit }),
}));
vi.mock("../configure", () => ({}));
vi.mock("../deploy/deployApp", () => ({}));
vi.mock("../deploy", () => ({}));

it("cleans up a fetched package even when the Gateway address is invalid", async () => {
  await expect(install({ gateway: "https://" }, "fixture")).rejects.toThrow(/gateway/i);
  expect(cleanup).toHaveBeenCalledOnce();
});

it("still checks a package offline without requiring a Gateway", async () => {
  cleanup.mockClear();
  await install({ gateway: "https://", "dry-run": true }, "fixture");
  expect(cleanup).toHaveBeenCalledOnce();
  expect(emit.mock.lastCall?.[0]).toMatchObject({
    type: "done",
    data: {
      appTools: apps,
      facts: [
        { label: "App", value: "openmail" },
        { label: "Read", value: "get_outreach" },
        { label: "Why", value: "Read outreach." },
      ],
    },
  });
});
