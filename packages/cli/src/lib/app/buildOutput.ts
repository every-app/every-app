/**
 * The Build Output `cf build` writes, the app's and the Gateway release's
 * alike: a root `config.json` saying how it was built, and a directory per
 * Worker under `workers/` (`default` for the main one), each with its
 * `worker.config.json` and `bundle/`.
 *
 * It is `.cloudflare/output/v1` from cf 1.0 and `v0` from the cf betas
 * (@every-app/perimeter/install build-output.ts). An app builds and deploys
 * with its own cf (lib/cf/bin.ts), which may still be a beta, so an app's
 * is read at whichever version it has, and written back at the same one.
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  BUILD_OUTPUT_ROOT,
  CURRENT_BUILD_OUTPUT_VERSION,
  DEFAULT_WORKER,
  isBuildOutputVersion,
  upgradeRootConfig,
  upgradeWorkerConfig,
  type BuildOutputVersion,
} from "@every-app/perimeter/install";
import { EveryAppError } from "@/lib/errors";
import { isNotFoundError } from "@/lib/file-operations";

/** The main Worker's directory under `workers/`: the install engine's. */
export { DEFAULT_WORKER };

/** Never a Build Output version: what macOS leaves beside files. */
const OS_LITTER = /^(\.DS_Store|\._.*)$/;

/** Where the Build Output's version directories are, relative to the root it was built in. */
export const BUILD_OUTPUT_PARENT = path.join(...BUILD_OUTPUT_ROOT.split("/"));

/** The Build Output under a root: its version and its directory. */
interface BuildOutputLocation {
  version: BuildOutputVersion;
  /** `<root>/.cloudflare/output/<version>`. */
  dir: string;
}

/**
 * The version directories under `root`'s `.cloudflare/output`, as they are
 * (none when there is no Build Output).
 */
export async function buildOutputVersionsIn(root: string): Promise<string[]> {
  try {
    return (await fs.readdir(path.join(root, BUILD_OUTPUT_PARENT))).filter((entry) => !OS_LITTER.test(entry));
  } catch (error) {
    if (isNotFoundError(error)) return [];
    throw error;
  }
}

/**
 * The Build Output built under `root`: its one version directory. A build
 * leaves one (cf cleans the directory first); none, or several, or one this
 * everyapp doesn't read is INVALID_BUILD_OUTPUT.
 */
export async function findBuildOutput(root: string): Promise<BuildOutputLocation> {
  const versions = await buildOutputVersionsIn(root);
  const [version] = versions;
  if (versions.length !== 1 || !isBuildOutputVersion(version)) {
    throw new EveryAppError(
      "INVALID_BUILD_OUTPUT",
      versions.length === 0
        ? `There is no Build Output in ${path.join(root, BUILD_OUTPUT_PARENT)}\nThe build wrote none.`
        : versions.length > 1
          ? `There are several Build Outputs in ${path.join(root, BUILD_OUTPUT_PARENT)}: ${versions.join(", ")}\nDelete the directory and build again.`
          : `The Build Output in ${path.join(root, BUILD_OUTPUT_PARENT)} is ${version}, which this everyapp doesn't read\nUpdate everyapp.`,
      { data: { versions } },
    );
  }
  return { version, dir: path.join(root, BUILD_OUTPUT_PARENT, version) };
}

/**
 * Make the Build Output under `root` one the CLI's cf (1.0) deploys: a v0
 * one (a release published before cf 1.0) moves to v1, its root
 * `config.json` and each Worker's `worker.config.json` upgraded. It changes
 * the tree in place, so only ever on a private copy whose checksum was
 * already checked (lib/gateway/release.ts `extractRelease`).
 */
export async function upgradeBuildOutput(root: string): Promise<BuildOutputLocation> {
  const found = await findBuildOutput(root);
  if (found.version === CURRENT_BUILD_OUTPUT_VERSION) return found;
  const dir = path.join(root, BUILD_OUTPUT_PARENT, CURRENT_BUILD_OUTPUT_VERSION);
  await fs.rename(found.dir, dir);
  const upgraded = { version: CURRENT_BUILD_OUTPUT_VERSION, dir };
  const rootConfig = path.join(dir, "config.json");
  await rewriteJson(rootConfig, upgradeRootConfig);
  for await (const { file } of builtWorkers(root)) {
    await rewriteJson(file, upgradeWorkerConfig);
  }
  return upgraded;
}

async function rewriteJson(file: string, change: (json: unknown) => unknown): Promise<void> {
  const json: unknown = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, `${JSON.stringify(change(json), null, 2)}\n`);
}

/** The Build Output's Workers directory under `root`. */
export async function workersDir(root: string): Promise<string> {
  return path.join((await findBuildOutput(root)).dir, "workers");
}

/**
 * Each Worker in the Build Output under `cwd`, read as it is reached: its
 * directory's name, the directory, and its parsed worker.config.json.
 */
export async function* builtWorkers<Config = Record<string, unknown>>(
  cwd: string,
): AsyncGenerator<{ name: string; directory: string; file: string; config: Config }> {
  const workers = await workersDir(cwd);
  for (const entry of await fs.readdir(workers, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(workers, entry.name);
    const file = path.join(directory, "worker.config.json");
    const config = JSON.parse(await fs.readFile(file, "utf8")) as Config;
    yield { name: entry.name, directory, file, config };
  }
}

/** Whether the Build Output at `dir` is a production build, not a preview. */
export async function isProductionBuild(dir: string): Promise<boolean> {
  const rootConfig = JSON.parse(
    await fs.readFile(path.join(dir, "config.json"), "utf8"),
  ) as { buildContext?: { mode?: string; isPreview?: boolean } };
  return rootConfig.buildContext?.mode === "production" && !rootConfig.buildContext.isPreview;
}
