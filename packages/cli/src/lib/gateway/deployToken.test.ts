import { describe, expect, it } from "vitest";
import { deployTokenUrl } from "./deployToken";

/** The permissions the token page is opened with, as Cloudflare's template reads them. */
function requested(url: string): Array<{ key: string; type: string }> {
  return JSON.parse(new URL(url).searchParams.get("permissionGroupKeys")!);
}

describe("deployTokenUrl", () => {
  it("asks for what a browser install of a pipeline into an R2 Data Catalog calls", () => {
    const keys = requested(deployTokenUrl("apps.example.com"));
    // Pipelines Write and Workers R2 Data Catalog Write, by permission group ID
    // (neither has a template short key); R2 storage alone gets 403 on both.
    expect(keys).toContainEqual({ key: "e34111af393449539859485aa5ddd5bd", type: "edit" });
    expect(keys).toContainEqual({ key: "d229766a2f7f4d299f20eaa8c9b1fde9", type: "edit" });
    expect(keys).toContainEqual({ key: "workers_r2", type: "edit" });
  });

  it("names the token after the Gateway", () => {
    expect(new URL(deployTokenUrl("apps.example.com")).searchParams.get("name")).toBe(
      "EveryApp apps.example.com",
    );
  });
});
