import { describe, expect, it } from "vitest";
import { CfError, isNetworkDrop, isRefusal, isTrafficSplitRefusal, isWorkerNotFound, parseCfOutput } from "./errors";

// Captured from cf 1.0.0-beta.14 with NO_COLOR=1, logged out and offline.
const D1_ID_REJECTED = `
┌ Error
│ Expected a D1 database ID, but received <database>="DB". Database names and
│ binding names are not accepted.
└
`;

const NOT_LOGGED_IN = `
┌ Error
│ No authentication token found.
│
│ Please set one of the following:
│   1. Set the CLOUDFLARE_API_TOKEN environment variable
│   2. Run 'cf auth login' to authenticate via OAuth
│
│ For API tokens, visit: https://dash.cloudflare.com/profile/api-tokens
└
`;

// Captured from cf 1.0.0-beta.14 against the API (account id shortened).
const WORKFLOW_NOT_FOUND = `
┌ APIError
│ [10200] workflows.api.error.workflow.not_found
│ 404 Not Found · HTTP /accounts/0123/workflows/every-acme-todo--rank-check
└
`;

// Vectorize's API errors as cf 1.0.0-beta.14 printed them live (2026-10-24,
// account id shortened): a duplicate name, a missing index, and one deleted
// a moment ago (410 for a while; a create of the name works at once).
const vectorizeError = (code: number, slug: string, status: string) => `
┌ APIError
│ [${code}] vectorize.index.${slug} - Index name "every-acme-notes--vectors"
│ ${status} · HTTP /accounts/0123/vectorize/v2/indexes/every-acme-notes--vectors
└
`;

// Message text from cf's source; the API renders codes as "[code: N]".
const box = (message: string) => `┌ Error\n│ ${message}\n└\n`;

describe("parseCfOutput", () => {
  it("unwraps the boxed message and rejoins wrapped lines", () => {
    expect(parseCfOutput(D1_ID_REJECTED)).toEqual({
      message:
        'Expected a D1 database ID, but received <database>="DB". Database names and binding names are not accepted.',
      apiCodes: [],
      kind: "d1_id_rejected",
    });
  });

  it("keeps list items and paragraphs on their own lines", () => {
    const parsed = parseCfOutput(NOT_LOGGED_IN);
    expect(parsed.kind).toBe("auth");
    expect(parsed.message).toBe(
      [
        "No authentication token found.",
        "",
        "Please set one of the following:",
        "  1. Set the CLOUDFLARE_API_TOKEN environment variable",
        "  2. Run 'cf auth login' to authenticate via OAuth",
        "",
        "For API tokens, visit: https://dash.cloudflare.com/profile/api-tokens",
      ].join("\n"),
    );
  });

  it.each([
    [
      "strict_conflict",
      "Aborting the upload operation because of conflicts. To override and upload anyway, remove the `--strict` flag",
    ],
    [
      "subdomain_missing",
      "Workflows require your account to have a workers.dev subdomain. Register a workers.dev subdomain here: https://dash.cloudflare.com/acct/workers/onboarding",
    ],
    [
      "email_unverified",
      "A request to the Cloudflare API failed. Please verify your email address [code: 10034]",
    ],
    [
      "r2_not_enabled",
      "Please enable R2 through the Cloudflare Dashboard. [code: 10042]",
    ],
    [
      "access_not_enabled",
      "[9999] access.api.error.not_enabled 403 Forbidden · HTTP /accounts/0123/access/organizations",
    ],
    ["auth", "Authentication error [code: 10000]"],
    ["not_found", 'Database "every-todo" not found'],
    [
      "not_found",
      "This Worker does not exist on your account. [code: 10007]",
    ],
    ["not_found", "get: 'key not found' [code: 10009]"],
    [
      "already_exists",
      "A database with that name already exists [code: 7502]",
    ],
    [
      "already_exists",
      "a namespace with this account ID and title already exists [code: 10014]",
    ],
    ["unknown", "Something else went wrong"],
  ] as const)("classifies %s", (kind, message) => {
    expect(parseCfOutput(box(message)).kind).toBe(kind);
  });

  it("reads an API error's box and code", () => {
    expect(parseCfOutput(WORKFLOW_NOT_FOUND)).toEqual({
      message:
        "[10200] workflows.api.error.workflow.not_found 404 Not Found · HTTP /accounts/0123/workflows/every-acme-todo--rank-check",
      apiCodes: [10200],
      kind: "not_found",
    });
  });

  it.each([
    [3002, "duplicate_name", "409 Conflict", "already_exists"],
    [3000, "not_found", "404 Not Found", "not_found"],
    // Cloudflare sends 410 with no status text.
    [3005, "deleted", "410 ", "not_found"],
    [3001, "invalid_name", "400 Bad Request", "unknown"],
  ] as const)("reads Vectorize's [%i] vectorize.index.%s as %s", (code, slug, status, kind) => {
    expect(parseCfOutput(vectorizeError(code, slug, status))).toMatchObject({
      apiCodes: [code],
      kind,
    });
  });

  it("collects every API error code", () => {
    expect(
      parseCfOutput(box("Upload failed [code: 10021] then [code: 10042]"))
        .apiCodes,
    ).toEqual([10021, 10042]);
  });

  it("falls back to the last 20 lines when cf printed no box", () => {
    expect(
      parseCfOutput("warming up\nerror during build:\nError: boom\n").message,
    ).toBe("warming up\nerror during build:\nError: boom");
    expect(parseCfOutput("").message).toBe(
      "cf failed without an error message",
    );
    const build = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
    const message = parseCfOutput(build.slice(25).join("\n"), build.slice(0, 25).join("\n")).message;
    expect(message.split("\n")).toEqual(build.slice(10));
  });

  it("decides retries and deploy remedies before the diagnostic is hidden", () => {
    const hidden = (stderr: string) =>
      new CfError(parseCfOutput(stderr), { exitCode: 1, stderr }, () => "[redacted]");
    expect(isNetworkDrop(hidden("fetch failed"))).toBe(true);
    expect(isNetworkDrop(hidden("Authentication error [code: 10000] network"))).toBe(false);
    expect(isTrafficSplitRefusal(hidden("The active traffic split is unchanged"))).toBe(true);
    expect(hidden("Queue handler is missing").queueHandlerMissing).toBe(true);
  });

  it("finds cf's refusal to replace a traffic split unattended", () => {
    const stderr = [
      "▲ Deploying will replace the active traffic split (5e1f2a3b (90%), 9c8d7e6f (10%)) and send 100% of traffic to the new version. A non-interactive deploy requires explicit approval.",
      "  cf deploy --force",
      "▲ Deploy cancelled. The active traffic split is unchanged.",
    ].join("\n");
    expect(parseCfOutput(stderr)).toMatchObject({ kind: "strict_conflict" });
    const error = new CfError(parseCfOutput(stderr), { exitCode: 1, stderr });
    expect(isTrafficSplitRefusal(error)).toBe(true);
    const abort = "Aborting the upload operation because of conflicts.";
    expect(isTrafficSplitRefusal(new CfError(parseCfOutput("", abort), { exitCode: 1, stderr: "", stdout: abort }))).toBe(false);
  });

  it("finds the strict-mode abort cf prints on stdout, with no box", () => {
    expect(
      parseCfOutput(
        "",
        "Uploading every-app-gateway\nAborting the upload operation because of conflicts. To override and upload anyway, remove the `--strict` flag\n",
      ),
    ).toMatchObject({
      kind: "strict_conflict",
      message: expect.stringContaining("Aborting the upload operation"),
    });
  });
});

describe("isWorkerNotFound", () => {
  const cfError = (message: string) =>
    new CfError(parseCfOutput(box(message)), { exitCode: 1, stderr: box(message) });

  it("matches only Cloudflare error code 10007, not other not_found resources", () => {
    expect(isWorkerNotFound(cfError("[10007] This Worker does not exist on your account. [code: 10007]"))).toBe(true);
    expect(isWorkerNotFound(cfError('Database "every-todo" not found [code: 7404]'))).toBe(false);
    expect(isWorkerNotFound(cfError("get: 'key not found' [code: 10009]"))).toBe(false);
    expect(isWorkerNotFound(cfError("[10200] workflows.api.error.workflow.not_found"))).toBe(false);
    expect(isWorkerNotFound(cfError("Queue not found [code: 11000]"))).toBe(false);
    expect(isWorkerNotFound(new Error("This Worker does not exist on your account. [code: 10007]"))).toBe(false);
  });
});

describe("isRefusal", () => {
  const apiError = (lines: string) => {
    const stderr = `\n┌ APIError\n│ ${lines}\n└\n`;
    return new CfError(parseCfOutput(stderr), { exitCode: 1, stderr });
  };

  it("goes by the status Cloudflare answered with, whatever its code", () => {
    expect(isRefusal(apiError('[2] Unrecognized key: "x"\n│ 400 Bad Request · HTTP /accounts/0123/pipelines/v1/streams'))).toBe(true);
    expect(isRefusal(apiError("Sink Definition was invalid 422 Unprocessable Entity · HTTP /accounts/0123/pipelines/v1/sinks"))).toBe(true);
    expect(isRefusal(apiError("[1012] upstream said 403\n│ 502 Bad Gateway · HTTP /accounts/0123/pipelines/v1/sinks"))).toBe(false);
    expect(isRefusal(apiError("[1000] slow\n│ 408 Request Timeout · HTTP /accounts/0123/pipelines/v1/sinks"))).toBe(false);
    expect(isRefusal(apiError("fetch failed"))).toBe(false);
  });
});
