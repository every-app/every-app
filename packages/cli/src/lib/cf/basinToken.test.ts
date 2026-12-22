import { describe, expect, it } from "vitest";
import { EveryAppError } from "@/lib/errors";
import { createBasinToken } from "./basin";
import { FakeCf } from "./fakeCf";

describe("a Basin token Cloudflare doesn't make", () => {
  it("says a login that can't create account API tokens is the reason, not an unfinished token", async () => {
    const cf = new FakeCf().on(["accounts", "tokens", "create"], {
      exitCode: 1,
      stderr: "┌ APIError\n│ [9109] Unauthorized to access requested resource\n│ 403 Forbidden · HTTP /accounts/0123456789abcdef0123456789abcdef/tokens\n└\n",
    });
    const failure = await createBasinToken(cf, "0123456789abcdef0123456789abcdef", "every-acme-app--lake", async () => {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EveryAppError);
    const error = failure as EveryAppError;
    expect(error.code).toBe("CF_AUTH");
    expect(error.message).toBe("This Cloudflare login can't create account API tokens, so the deploy can't make “EveryApp Basin every-acme-app--lake”");
    expect(error.fix).toMatch(/Account API Tokens Write/);
    expect(error.rerun).toBeUndefined();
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
    expect(error.message).toBe("Cloudflare refused this login, so the deploy can't make “EveryApp Basin every-acme-app--lake”");
    // Logging in again wouldn't help: a login can't create the token either.
    expect(error.rerun).toBeUndefined();
    expect(error.fix).toBe("deploy again with a Cloudflare API token that has Account API Tokens Write, R2 and Basin permissions");
    expect(`${error.message} ${error.fix}`).not.toMatch(/can't create account API tokens|unfinished|cf auth login/);
  });

  it("gives a 9109 it doesn't recognise the advice every other failure gets, not login advice", async () => {
    const cf = new FakeCf().on(["accounts", "tokens", "create"], {
      exitCode: 1,
      stderr: "┌ APIError\n│ [9109] Something Cloudflare has not said before\n│ 403 Forbidden · HTTP /accounts/0123456789abcdef0123456789abcdef/tokens\n└\n",
    });
    const failure = await createBasinToken(cf, "0123456789abcdef0123456789abcdef", "every-acme-app--lake", async () => {}).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(EveryAppError);
    const error = failure as EveryAppError;
    expect(error.code).toBe("CF_AUTH");
    expect(error.message).toBe("Cloudflare did not return a Basin token for every-acme-app--lake.");
    expect(error.fix).toMatch(/unfinished “EveryApp Basin every-acme-app--lake”/);
    expect(error.rerun).toBeUndefined();
    expect(`${error.message} ${error.fix}`).not.toMatch(/refused this login|can't create account API tokens|cf auth login/);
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
