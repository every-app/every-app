/**
 * `cf deploy --prebuilt --dry-run` with the real cf, of what everyapp
 * deploys: the gateway release, patched as for an install, and the starter
 * template, built tenant-neutral, installed and checked against the app
 * policy.
 * A dry run reads the Build Output and prints its bindings without any
 * Cloudflare account, credentials or network, so a cf or Vite plugin bump
 * that changes the Build Output fails here instead of in a live deploy.
 *
 * Skipped unless EVERYAPP_CF_DRY_RUN=1, after the SDK and the gateway
 * release are built (`pnpm -C apps/every-app-gateway build:release`), as
 * the integration workflow's "Gateway release and cf dry run" job does.
 *
 * A release a cf beta built (Build Output v0: every Gateway's live release
 * before cf 1.0) is checked too: EVERYAPP_CF_DRY_RUN_V0_RELEASE names one
 * (a published gateway-v0.4.x tarball), else the built release is turned
 * back into v0.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildApp } from "@/lib/app/buildApp";
import { installBuiltWorkers } from "@every-app/perimeter/install";
import { readBuildOutput, writeBuildOutput } from "@/lib/app/policy";
import { cfDeploy } from "@/lib/cf/deploy";
import { makeCfTempDir } from "@/lib/cf/privateDir";
import { createCfRunner } from "@/lib/cf/runner";
import { patchGatewayBuildOutput } from "@/lib/gateway/patchBuildOutput";
import { hashReleaseTree, openRelease } from "@/lib/gateway/release";
import { newGatewaySecrets } from "@/lib/gateway/secretsFile";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const RELEASE = path.join(REPO, "apps/every-app-gateway/every-app-gateway-release.tar.gz");
const TEMPLATE = path.join(REPO, "starter");
// A stand-in account: a dry run never calls the API.
const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
const PUBLIC_KEY =
  "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA\n-----END PUBLIC KEY-----";

/** The built release as a cf beta would have packed it: Build Output v0. */
async function asV0Release(tarball: string, workdir: string): Promise<string> {
  const staged = path.join(workdir, "staged");
  fs.mkdirSync(staged);
  execFileSync("tar", ["-xzf", tarball, "-C", staged]);
  const output = path.join(staged, ".cloudflare/output");
  fs.renameSync(path.join(output, "v1"), path.join(output, "v0"));
  const file = path.join(staged, "release.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(
    file,
    JSON.stringify({ ...manifest, buildOutputVersion: "v0", sha256: await hashReleaseTree(staged) }),
  );
  const v0 = path.join(workdir, "v0-release.tar.gz");
  execFileSync("tar", ["-czf", v0, "-C", staged, "."]);
  return v0;
}

/** `cf deploy --dry-run` of a gateway release, patched as for an install. */
async function dryRunGateway(tarball: string): Promise<string> {
  const release = await openRelease(tarball);
  const workdir = await makeCfTempDir("dry-run-gateway-");
  try {
    fs.cpSync(release.dir, workdir, { recursive: true });
    await patchGatewayBuildOutput(workdir, {
      d1Id: "11111111-2222-4333-8444-555555555555",
      oauthKvId: "0123456789abcdef0123456789abcdef",
      release: {
        version: release.manifest.version,
        sha256: release.manifest.sha256,
      },
      gatewayHost: "apps.example.com",
      appBaseDomain: "apps.example.com",
      wildcardZone: "example.com",
      appWorkers: ["every-acme-todo", "every-chef"],
      appHosts: ["todo.apps.example.com", "chef-globex.apps.example.com"],
    });

    const { output } = await cfDeploy({
      cf: createCfRunner({ accountId: ACCOUNT_ID }),
      cwd: workdir,
      workerName: "every-app-gateway",
      accountId: ACCOUNT_ID,
      message: "dry run",
      secrets: newGatewaySecrets({
        gatewayUrl: "https://apps.example.com",
        accountId: ACCOUNT_ID,
        deploymentMode: "self_hosted",
      }).secrets,
      interactive: false,
      attach: false,
      dryRun: true,
      cliCf: true,
    });
    return output;
  } finally {
    await release.cleanup();
    fs.rmSync(workdir, { recursive: true, force: true });
  }
}

const GATEWAY_BINDINGS = [
  "env.DB (every-app-gateway)",
  "env.OAUTH_KV (0123456789abcdef0123456789abcdef)",
  "env.APP__every-acme-todo (every-acme-todo)",
  "env.APP__every-chef (every-chef)",
  "env.AUTH_RATE_LIMIT_ACCOUNT",
  "env.EVERYAPP_RELEASE",
  "env.APP_BASE_DOMAIN",
  "--dry-run: exiting now.",
];

describe.runIf(process.env["EVERYAPP_CF_DRY_RUN"] === "1")(
  "cf deploy --prebuilt --dry-run",
  { timeout: 600_000 },
  () => {
    it("takes the gateway release, patched for an install", async () => {
      const output = await dryRunGateway(RELEASE);
      for (const binding of GATEWAY_BINDINGS) expect(output).toContain(binding);
    });

    it("takes a gateway release a cf beta built (Build Output v0), as everyapp upgrades it", async () => {
      const given = process.env["EVERYAPP_CF_DRY_RUN_V0_RELEASE"];
      const workdir = await makeCfTempDir("dry-run-v0-");
      try {
        const output = await dryRunGateway(given ?? (await asV0Release(RELEASE, workdir)));
        for (const binding of GATEWAY_BINDINGS) expect(output).toContain(binding);
      } finally {
        fs.rmSync(workdir, { recursive: true, force: true });
      }
    });

    it("takes the starter template, built and installed", async () => {
      const cf = createCfRunner({ accountId: ACCOUNT_ID });
      const inputs = {
        workerName: "every-acme-simple-todo",
        organizationId: "org-1",
        accountId: ACCOUNT_ID,
        gatewayUrl: "https://apps.example.com",
        identityPublicKeys: [PUBLIC_KEY],
        resources: {
          d1: {
            DB: {
              name: "every-acme-simple-todo",
              id: "11111111-2222-4333-8444-555555555555",
            },
          },
        },
      };

      await buildApp({ cwd: TEMPLATE, cf, verbose: false });
      // As the install engine does it: install and check, then write back.
      const installed = installBuiltWorkers(await readBuildOutput(TEMPLATE), inputs);
      await writeBuildOutput(
        TEMPLATE,
        [...installed].map(([directory, config]) => ({ directory, config })),
      );
      const { output } = await cfDeploy({
        cf,
        cwd: TEMPLATE,
        workerName: inputs.workerName,
        accountId: ACCOUNT_ID,
        message: "dry run",
        secrets: { GATEWAY_URL: inputs.gatewayUrl, EVERY_APP_ORG_ID: "org-1" },
        interactive: false,
        attach: false,
        dryRun: true,
      });

      for (const binding of [
        "env.DB (every-acme-simple-todo)",
        "env.EVERY_APP_GATEWAY (every-app-gateway#AppGateway)",
        "--dry-run: exiting now.",
      ]) {
        expect(output).toContain(binding);
      }
      expect(output).not.toContain("sentinel");
    });
  },
);
