import { describe, expect, it } from "vitest";
import { createBasinToken, findPipelineSink, findPipelineStream, isPipelineOutdated } from "./basin";
import { EveryAppError } from "@/lib/errors";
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

  it("says a login that can't create account API tokens is the reason, not an unfinished token", async () => {
    const cf = new FakeCf().on(["accounts", "tokens", "create"], {
      exitCode: 1,
      stderr: "┌ APIError\n│ [9109] Unauthorized to access requested resource\n│ 403 Forbidden · HTTP /accounts/0123456789abcdef0123456789abcdef/tokens\n└\n",
    });
    const failure = await createBasinToken(cf, "0123456789abcdef0123456789abcdef", "every-acme-app--lake", async () => {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EveryAppError);
    const error = failure as EveryAppError;
    expect(error.code).toBe("CF_AUTH");
    expect(error.message).toBe("This Cloudflare login can't create account API tokens, so the deploy can't make “EveryApp Basin every-acme-app--lake”.");
    expect(error.fix).toMatch(/Account API Tokens Write/);
    expect(`${error.message} ${error.fix}`).not.toMatch(/unfinished/);
  });

  it("doesn't blame the login's permissions for a 9109 that says the token is invalid", async () => {
    const cf = new FakeCf().on(["accounts", "tokens", "create"], {
      exitCode: 1,
      stderr: "┌ APIError\n│ [9109] Invalid access token\n│ 403 Forbidden · HTTP /accounts/0123456789abcdef0123456789abcdef/tokens\n└\n",
    });
    const failure = await createBasinToken(cf, "0123456789abcdef0123456789abcdef", "every-acme-app--lake", async () => {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EveryAppError);
    const error = failure as EveryAppError;
    expect(error.code).toBe("CF_AUTH");
    expect(error.message).toBe("Cloudflare refused this login, so the deploy can't make “EveryApp Basin every-acme-app--lake”.");
    expect(error.fix).toMatch(/cf auth login/);
    expect(`${error.message} ${error.fix}`).not.toMatch(/can't create account API tokens|unfinished/);
  });

  it("still asks to look for an unfinished token when Cloudflare fails for another reason", async () => {
    const cf = new FakeCf().on(["accounts", "tokens", "create"], {
      exitCode: 1,
      stderr: "┌ APIError\n│ [10013] An unknown error has occurred\n│ 500 Internal Server Error\n└\n",
    });
    const failure = await createBasinToken(cf, "0123456789abcdef0123456789abcdef", "every-acme-app--lake", async () => {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EveryAppError);
    expect((failure as EveryAppError).message).toBe("Cloudflare did not return a Basin token for every-acme-app--lake.");
    expect((failure as EveryAppError).fix).toMatch(/unfinished “EveryApp Basin every-acme-app--lake”/);
  });
});
