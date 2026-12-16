/**
 * A gateway release for tests, packed by the gateway's own release builder
 * from the worker.config.json `cf build` wrote for the gateway (a committed
 * fixture) and the gateway's real migrations.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll } from "vitest";
import { openRelease, type CandidateRelease } from "@/lib/gateway/release";
import { GATEWAY_MIGRATIONS_DIR } from "./sqliteD1";

const BUILDER = "../../../../apps/every-app-gateway/scripts/build-release.ts";
const WORKER_CONFIG_FIXTURE = fileURLToPath(
  new URL("../lib/gateway/__fixtures__/gateway-worker.config.json", import.meta.url),
);

interface Builder {
  stageRelease(options: {
    gatewayDir: string;
    stageDir: string;
    build: Record<string, string>;
  }): { sha256: string };
}

interface ReleaseOptions {
  version?: string;
  /** Two builds of one version differ by it. */
  builtAt?: string;
  /** Appended after the real migrations, e.g. one that fails. */
  extraMigration?: { file: string; sql: string };
  /**
   * The Build Output's format: v1 (cf 1.0, the default), or v0, as the
   * releases a cf beta built (every Gateway's live one before 1.0).
   */
  buildOutputVersion?: "v0" | "v1";
}

/**
 * Packed releases by their options, for this test file. Packing runs the
 * builder and spawns `tar`, and most tests start by installing a Gateway,
 * so each set of options is packed once and every call gets its own copy:
 * a new file in a new directory, which the caller may change or delete.
 */
const packed = new Map<string, Promise<string>>();

/** Every directory made here, removed once the test file is done (they once piled up by the thousand in the temp directory). */
const made: string[] = [];
afterAll(() => {
  packed.clear();
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-release-"));
  made.push(dir);
  return dir;
}

export async function buildGatewayRelease(options: ReleaseOptions = {}): Promise<string> {
  const key = JSON.stringify(options);
  let tarball = packed.get(key);
  if (!tarball) {
    tarball = packGatewayRelease(options);
    packed.set(key, tarball);
  }
  const copy = path.join(tempDir(), "every-app-gateway-release.tar.gz");
  fs.copyFileSync(await tarball, copy);
  return copy;
}

async function packGatewayRelease({
  version = "0.2.0",
  builtAt = "2026-10-12T00:00:00.000Z",
  extraMigration,
  buildOutputVersion = "v1",
}: ReleaseOptions): Promise<string> {
  const work = tempDir();
  const source = path.join(work, "gateway");
  const output = path.join(source, ".cloudflare/output", buildOutputVersion);
  const worker = path.join(output, "workers/default");
  fs.mkdirSync(path.join(worker, "bundle"), { recursive: true });
  fs.writeFileSync(
    path.join(output, "config.json"),
    JSON.stringify({ buildContext: { isPreview: false, mode: "production" } }),
  );
  fs.copyFileSync(WORKER_CONFIG_FIXTURE, path.join(worker, "worker.config.json"));
  fs.writeFileSync(
    path.join(worker, "bundle/index.js"),
    `export {} // ${version} built ${builtAt}`,
  );
  fs.writeFileSync(path.join(worker, "bundle/index.js.map"), "{}");
  fs.cpSync(GATEWAY_MIGRATIONS_DIR, path.join(source, "drizzle"), {
    recursive: true,
  });
  if (extraMigration) {
    fs.writeFileSync(
      path.join(source, "drizzle", extraMigration.file),
      extraMigration.sql,
    );
  }

  const builder = (await import(/* @vite-ignore */ BUILDER)) as Builder;
  const stageDir = path.join(work, "stage");
  builder.stageRelease({
    gatewayDir: source,
    stageDir,
    build: {
      version,
      gitSha: "test",
      builtAt,
      ...(buildOutputVersion === "v1"
        ? { cfVersion: "1.0.0", pluginVersion: "2.0.1", configVersion: "1.0.0" }
        : {
            cfVersion: "1.0.0-beta.14",
            pluginVersion: "2.0.0-beta.sha-91c870c02",
            configVersion: "0.24.1",
          }),
    },
  });
  const tarball = path.join(work, "every-app-gateway-release.tar.gz");
  execFileSync("tar", ["-czf", tarball, "-C", stageDir, "."]);
  return tarball;
}

/**
 * What a checkout that builds this release says of itself without
 * building it (lib/gateway/checkoutRelease.ts `checkoutSource`): no tree
 * hash, ordered by the release's build time.
 */
export async function releaseSource(tarball: string): Promise<CandidateRelease> {
  const release = await openRelease(tarball);
  try {
    return { ...release.source, origin: { kind: "checkout" }, version: release.manifest.version };
  } finally {
    await release.cleanup();
  }
}
