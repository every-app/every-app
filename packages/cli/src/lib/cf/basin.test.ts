import { describe, expect, it } from "vitest";
import { findPipelineSink, findPipelineStream, isPipelineOutdated } from "./basin";
import { CfOutputError } from "./errors";
import { FakeCf } from "./fakeCf";

const NAME = "every_acme_events__events";

describe("Cloudflare's Pipelines answers", () => {
  it.each([
    ["streams", findPipelineStream],
    ["sinks", findPipelineSink],
  ] as const)("refuses %s without an id or a name instead of reading the string undefined", async (noun, find) => {
    for (const listed of [{ name: NAME }, { id: 7, name: NAME }, { id: "0f3a9c" }, { id: "", name: NAME }]) {
      const cf = new FakeCf().on(["pipelines", noun, "list"], { stdout: JSON.stringify([listed]) });
      await expect(find(cf, NAME)).rejects.toBeInstanceOf(CfOutputError);
    }
  });

  it("reads a sink's empty bucket, namespace and table as unset", async () => {
    const cf = new FakeCf().on(["pipelines", "sinks", "list"], {
      stdout: JSON.stringify([{ id: "5b21", name: NAME, config: { bucket: "", namespace: null } }]),
    });
    const sink = await findPipelineSink(cf, NAME);
    expect(sink).not.toBeNull();
    expect(sink!.spec.bucket).toBeUndefined();
    expect(sink!.spec.namespace).toBeUndefined();
    expect(sink!.spec.table).toBeUndefined();
  });

  it("reads a pipeline as outdated only when Cloudflare says so", async () => {
    const answer = (body: object) => new FakeCf().on(["pipelines", "get"], { stdout: JSON.stringify(body) });
    await expect(isPipelineOutdated(answer({ id: "p", name: "n", outdated: true }), "p")).resolves.toBe(true);
    await expect(isPipelineOutdated(answer({ id: "p", name: "n" }), "p")).resolves.toBe(false);
  });
});
