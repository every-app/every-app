import { expect, it, vi } from "vitest";
import { install } from "./index";

const cleanup = vi.hoisted(() => vi.fn());
vi.mock("@/lib/app/release", () => ({
  fetchAppRelease: async () => ({ manifest: { id: "fixture" }, release: { version: "1", cliVersion: "1" }, cleanup }),
}));
vi.mock("@/lib/output/run", () => ({
  runCommand: (_flags: unknown, run: (out: unknown) => Promise<void>) => run({ emit: vi.fn() }),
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
});
