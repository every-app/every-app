/**
 * App releases: an app's tenant-neutral Build Output, its migrations and a
 * release.json, packed by `everyapp release` (CI publishes it
 * on a GitHub release as {@link APP_RELEASE_TARBALL}) and deployed by
 * `everyapp install <github url | tarball>` with no checkout of the app:
 *
 *   release.json                    schema 1, kind "app": the app id, its
 *                                   version, toolchain, sha256, migration
 *                                   journal, evaluated manifest and the
 *                                   provider specs the app bundles
 *                                   (`providers`: .everyapp/providers/*.json,
 *                                   which `install` registers)
 *   .cloudflare/output/v1/...       the Build Output, placeholders and all
 *                                   (v0 from an app pinning a cf beta)
 *   migrations/                     the manifest's migrations directory,
 *                                   as it is (when there is one)
 *
 * The SHA-256 is lib/gateway/release.ts `hashReleaseTree` (the gateway's
 * reader, apps/every-app-gateway/src/server/deploy/release.ts, computes
 * it the same way). Packing refuses local state and a
 * Build Output that isn't a production build; opening checks what
 * `extractRelease` checks, then the manifest.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ManifestError, validateManifestStrict } from "@every-app/perimeter/manifest";
import type { InstalledRelease } from "@every-app/perimeter/registry";
import { cliVersion } from "@/lib/version";
import { privateTempDir } from "@/lib/cf/privateDir";
import { EveryAppError } from "@/lib/errors";
import { isNotFoundError } from "@/lib/file-operations";
import {
  BaseReleaseSchema,
  checkReleaseWorkers,
  extractRelease,
  hashReleaseTree,
  type ReleaseOrigin,
} from "@/lib/gateway/release";
import {
  LOCAL_MANIFEST_OPTIONS,
  migrationsDir,
  resolveMigrationBinding,
  type EveryAppCliManifest,
} from "@/lib/manifest";
import {
  readDrizzleConfig,
  readDrizzleMigrations,
  type DrizzleMigration,
  type DrizzleMigrationsTable,
} from "@/lib/migrations/drizzlePostgres";
import { CLI } from "@/lib/output/command";
import type { EventSink } from "@/lib/output/events";
import { fetchReleaseTarball, githubRepository, isUrl } from "@/lib/release/fetch";
import { readBundledProviderSpecs } from "./bundledProviders";
import { appSdkVersion } from "./sdkVersion";
import { BUILD_OUTPUT_PARENT, findBuildOutput, isProductionBuild } from "./buildOutput";

/** The asset an app's GitHub release carries. */
export const APP_RELEASE_TARBALL = "everyapp-release.tar.gz";
/** Where a release keeps the app's migrations; its manifest's `migrations.dir`. */
const RELEASE_MIGRATIONS_DIR = "migrations";
/** Never staged: what macOS leaves beside files. Tar readers see them as files. */
const OS_LITTER = /^(\.DS_Store|\._.*)$/;

const AppReleaseSchema = BaseReleaseSchema.extend({
  kind: z.literal("app"),
  appId: z.string().min(1),
  cliVersion: z.string(),
  sdkVersion: z.string().nullable(),
  manifest: z.record(z.string(), z.unknown()),
  /** The specs the app bundled (`.everyapp/providers/*.json`), for `install` to register. */
  providers: z.array(z.unknown()).max(50).optional(),
  drizzleMigrationsTable: z.object({ schema: z.string().min(1), table: z.string().min(1) }).optional(),
});
type AppReleaseManifest = z.infer<typeof AppReleaseSchema>;

export interface AppRelease {
  /** Extracted, private to this run: the Build Output root. */
  dir: string;
  release: AppReleaseManifest;
  /** release.json's manifest, validated as the app's own would be. */
  manifest: EveryAppCliManifest;
  origin: ReleaseOrigin;
  /** Delete the extracted release, and the download it came from. */
  cleanup(): Promise<void>;
}

/** The release as the registry records it: only a GitHub release names a repository. */
export function installedRelease({ origin, release }: AppRelease): InstalledRelease {
  const { sha256 } = release;
  return origin.kind === "github"
    ? { repoUrl: `https://github.com/${origin.repo}`, tag: origin.tag, sha256 }
    : { repoUrl: null, tag: null, sha256 };
}

/** "github.com/acme/todo (release v1.4.0)", a URL or a path. */
export function describeAppOrigin(origin: ReleaseOrigin): string {
  switch (origin.kind) {
    case "github":
      return `github.com/${origin.repo} (release ${origin.tag})`;
    case "url":
      return origin.url;
    case "file":
      return origin.path;
    case "checkout":
      return "this checkout";
  }
}

/**
 * The migrations directory the manifest names, relative to the app, when
 * it migrates a database; null when it doesn't.
 */
function releasedMigrationsDir(manifest: EveryAppCliManifest): string | null {
  if (manifest.migrations?.dialect === "postgresql") return migrationsDir(manifest);
  const bindings = manifest.resources?.d1 ?? [];
  if (bindings.length === 0) return null;
  resolveMigrationBinding(bindings, manifest.migrations);
  return migrationsDir(manifest);
}

export async function checkReleaseMigrations(
  manifest: EveryAppCliManifest,
  dir: string,
  prisma: () => EveryAppError,
  action: "release" | "install" = "install",
): Promise<DrizzleMigration[] | null> {
  if (manifest.migrations?.engine === "prisma") throw prisma();
  if (manifest.migrations?.dialect !== "postgresql") return null;
  return readDrizzleMigrations(dir, action);
}

export function releaseDrizzleMigrationsTable(release: AppRelease): DrizzleMigrationsTable {
  const recorded = release.release.drizzleMigrationsTable;
  if (recorded) return recorded;
  throw new EveryAppError(
    "RELEASE_INVALID",
    `${release.manifest.id} ${release.release.version} doesn't say which table its drizzle config's migrations.table and migrations.schema name\nNothing was registered, migrated or uploaded.`,
    { fix: "ask the maintainer to publish a release with supported migrations" },
  );
}

const packsDrizzlePostgres = (manifest: EveryAppCliManifest) =>
  manifest.migrations?.dialect === "postgresql" && manifest.migrations.engine !== "prisma";

export async function checkReleaseDrizzleConfig(
  cwd: string,
  manifest: EveryAppCliManifest,
): Promise<DrizzleMigrationsTable | null> {
  if (!packsDrizzlePostgres(manifest)) return null;
  const config = await readDrizzleConfig(cwd, manifest.migrations?.config);
  const dir = migrationsDir(manifest);
  if (config.outDir !== path.resolve(cwd, dir)) {
    const out =
      config.out === undefined
        ? `isn't set, so it is ${JSON.stringify(path.relative(cwd, config.outDir))}`
        : `is ${JSON.stringify(config.out)}`;
    const named =
      manifest.migrations?.dir === undefined ? `isn't set, so it is ${JSON.stringify(dir)}` : `is ${JSON.stringify(dir)}`;
    throw new EveryAppError(
      "RELEASE_PACK_FAILED",
      `out in ${config.file} ${out}, but migrations.dir in everyapp.config.ts ${named}\ndrizzle-kit migrate applies the migrations in out, and a release carries the ones in migrations.dir.`,
      { fix: `name the same folder in both, then run ${CLI} release again` },
    );
  }
  return config.migrationsTable;
}

/** Files under `root`, relative and `/`-separated. */
async function listFiles(root: string): Promise<string[]> {
  return (await fsp.readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
    )
    .sort();
}

/** Nothing local or secret may ship. */
async function checkStagedFiles(stageDir: string): Promise<void> {
  const forbidden = (await listFiles(stageDir)).filter((file) => {
    const base = path.posix.basename(file);
    return (
      base.startsWith(".dev.vars") ||
      base.startsWith(".env") ||
      base.endsWith(".pem") ||
      /(^|\/)\.cloudflare\/(state|types)(\/|$)/.test(file) ||
      /(^|\/)\.(wrangler|everyapp)(\/|$)/.test(file)
    );
  });
  if (forbidden.length > 0) {
    throw new EveryAppError(
      "RELEASE_LOCAL_STATE",
      `Refusing to pack local state or secrets into the release:\n  ${forbidden.join("\n  ")}`,
    );
  }
}

async function readJournal(dir: string): Promise<Array<{ tag: string; when: number }>> {
  let text: string;
  try {
    text = await fsp.readFile(path.join(dir, "meta", "_journal.json"), "utf8");
  } catch (error) {
    if (isNotFoundError(error)) return [];
    throw error;
  }
  const journal = JSON.parse(text) as { entries?: Array<{ tag: string; when: number }> };
  return (journal.entries ?? []).map(({ tag, when }) => ({ tag, when }));
}

function git(cwd: string, args: string[]): string | null {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function runTar(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    // No AppleDouble (._*) entries: readers of the release refuse them.
    const tar = spawn("tar", args, {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    let stderr = "";
    tar.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    tar.once("error", reject);
    tar.once("close", (code) =>
      code === 0
        ? resolve()
        : reject(new EveryAppError("RELEASE_PACK_FAILED", `tar couldn't pack the release (exit ${code}): ${stderr.trim()}`)),
    );
  });
}

/**
 * Pack the app built in `cwd` (its Build Output already checked) into
 * `outFile` as an app release.
 */
export async function packAppRelease({
  cwd,
  manifest,
  outFile,
  cfVersion,
  builtAt = new Date(),
  drizzleMigrationsTable: checkedTable,
}: {
  cwd: string;
  manifest: EveryAppCliManifest;
  outFile: string;
  cfVersion: string;
  builtAt?: Date;
  drizzleMigrationsTable?: DrizzleMigrationsTable | null;
}): Promise<AppReleaseManifest> {
  let built;
  try {
    built = await findBuildOutput(cwd);
  } catch (error) {
    if (!(error instanceof EveryAppError)) throw error;
    throw new EveryAppError("RELEASE_PACK_FAILED", error.message, { data: error.data });
  }
  const { version: buildOutputVersion, dir: outputDir } = built;
  if (!(await isProductionBuild(outputDir))) {
    throw new EveryAppError(
      "RELEASE_PACK_FAILED",
      "The app's Build Output isn't a production build\nA release ships only one.",
      { fix: "build with `cf build --mode production` (plain `cf build` for a Vite app)" },
    );
  }
  const drizzleMigrationsTable = checkedTable === undefined ? await checkReleaseDrizzleConfig(cwd, manifest) : checkedTable;
  await checkReleaseMigrations(manifest, path.resolve(cwd, migrationsDir(manifest)), () =>
    new EveryAppError(
      "RELEASE_MIGRATIONS_UNSUPPORTED",
      `${manifest.id} uses Prisma migrations, which releases don't support`,
      { fix: "use supported migrations before publishing a release" },
    ),
    "release",
  );
  const migrations = releasedMigrationsDir(manifest);
  // The specs the app bundles ride in release.json: a spec names settings
  // and never holds a value, and `.everyapp/` itself never ships.
  const providers = (await readBundledProviderSpecs(cwd)).map(({ file, spec }) => {
    if (typeof spec === "string") {
      throw new EveryAppError("RELEASE_PACK_FAILED", `${file} isn't JSON\nA release carries the app's provider specs; fix or delete the file.`);
    }
    return spec;
  });

  const { dir: stageDir, cleanup } = await privateTempDir("app-release-stage-");
  try {
    const copy = (from: string, to: string) =>
      fsp.cp(from, path.join(stageDir, to), {
        recursive: true,
        dereference: true,
        filter: (source) => !OS_LITTER.test(path.basename(source)),
      });
    await copy(outputDir, path.join(BUILD_OUTPUT_PARENT, buildOutputVersion));
    const migrationsFrom = migrations ? path.resolve(cwd, migrations) : null;
    const hasMigrations =
      migrationsFrom !== null && fs.existsSync(migrationsFrom) && fs.statSync(migrationsFrom).isDirectory();
    if (hasMigrations) await copy(migrationsFrom, RELEASE_MIGRATIONS_DIR);
    await checkStagedFiles(stageDir);
    // Copying follows links, so check the actual files the installer will see.
    await checkReleaseWorkers(stageDir, outFile, "app");

    const packageJson = JSON.parse(
      await fsp.readFile(path.join(cwd, "package.json"), "utf8").catch(() => "{}"),
    ) as { version?: string };
    const sha = git(cwd, ["rev-parse", "HEAD"]);
    const dirty = sha !== null && Boolean(git(cwd, ["status", "--porcelain", "--", "."]));
    const release: AppReleaseManifest = {
      schema: 1,
      kind: "app",
      appId: manifest.id,
      version: packageJson.version ?? "0.0.0",
      gitSha: sha ? `${sha}${dirty ? "-dirty" : ""}` : "unknown",
      builtAt: builtAt.toISOString(),
      cfVersion,
      cliVersion,
      sdkVersion: appSdkVersion(cwd),
      buildOutputVersion,
      sha256: await hashReleaseTree(stageDir),
      migrations: hasMigrations ? await readJournal(path.join(stageDir, RELEASE_MIGRATIONS_DIR)) : [],
      ...(providers.length > 0 ? { providers } : {}),
      ...(drizzleMigrationsTable ? { drizzleMigrationsTable } : {}),
      // Its migrations, wherever the app keeps them, are migrations/ here.
      manifest: (manifest.migrations || hasMigrations
        ? {
            ...manifest,
            migrations: { engine: "drizzle", ...manifest.migrations, dir: RELEASE_MIGRATIONS_DIR },
          }
        : manifest) as Record<string, unknown>,
    };
    await fsp.writeFile(path.join(stageDir, "release.json"), `${JSON.stringify(release, null, 2)}\n`);
    await fsp.mkdir(path.dirname(outFile), { recursive: true });
    await fsp.rm(outFile, { force: true });
    await runTar(["-czf", outFile, "-C", stageDir, "."]);
    return release;
  } finally {
    await cleanup();
  }
}

/**
 * Open an app release and check it: what every release must be
 * (`extractRelease`), and a manifest that is valid, the app's, and keeps
 * its migrations in the release.
 */
export async function openAppRelease(
  tarball: string,
  { origin = { kind: "file", path: tarball } }: { origin?: ReleaseOrigin } = {},
): Promise<AppRelease> {
  const { dir, manifest: release, cleanup } = await extractRelease(tarball, "app", AppReleaseSchema);
  try {
    let manifest: EveryAppCliManifest;
    try {
      // The ids it lists are checked against the Gateway when it is deployed.
      manifest = validateManifestStrict(release.manifest, LOCAL_MANIFEST_OPTIONS);
    } catch (error) {
      if (!(error instanceof ManifestError)) throw error;
      throw refusedManifest(release, origin, tarball, error);
    }
    if (manifest.id !== release.appId) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} says it is ${release.appId}, but its manifest is ${manifest.id}'s.`,
      );
    }
    const dirName = manifest.migrations?.dir;
    if (dirName !== undefined && dirName !== RELEASE_MIGRATIONS_DIR) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball}'s manifest keeps its migrations in ${dirName}; a release keeps them in ${RELEASE_MIGRATIONS_DIR}/.`,
        { fix: "ask the maintainer to publish a release with supported migrations" },
      );
    }
    if (release.drizzleMigrationsTable !== undefined && !packsDrizzlePostgres(manifest)) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} records a Postgres migrations table, but its manifest doesn't say its migrations are drizzle on Postgres.`,
        { fix: "ask the maintainer to publish a release with supported migrations" },
      );
    }
    if (dirName === undefined && packsDrizzlePostgres(manifest)) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball}'s manifest doesn't say where its Postgres migrations are; a release keeps them in ${RELEASE_MIGRATIONS_DIR}/.`,
        { fix: "ask the maintainer to publish a release with supported migrations" },
      );
    }
    const opened = { dir, release, manifest, origin, cleanup };
    if (packsDrizzlePostgres(manifest)) releaseDrizzleMigrationsTable(opened);
    return opened;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/**
 * A manifest this CLI refuses, said to the person installing: they can't
 * change the release, its publisher can. Usually it predates a rule this
 * everyapp enforces, and a release built with this one passes.
 */
function refusedManifest(
  release: AppReleaseManifest,
  origin: ReleaseOrigin,
  tarball: string,
  error: ManifestError,
): EveryAppError {
  const named = origin.kind === "github" ? `${origin.repo} ${origin.tag}` : tarball;
  return new EveryAppError(
    "RELEASE_INVALID",
    `${named} (built with everyapp ${release.cliVersion}) is refused by this everyapp (${cliVersion}): ${error.message}`,
    {
      fix:
        origin.kind === "github"
          ? `ask the maintainers of https://github.com/${origin.repo} to rebuild and publish a release with everyapp ${cliVersion}`
          : `ask the maintainer to rebuild and publish a release with everyapp ${cliVersion}`,
      data: { builtWith: release.cliVersion, cliVersion },
    },
  );
}

/**
 * The release `source` names (`everyapp install <source>`), downloaded and
 * opened: a GitHub repository's latest release (or `/releases/tag/<tag>`),
 * a tarball's HTTPS URL, or a local tarball. A repository that publishes
 * none needs a release from its maintainer.
 */
export async function fetchAppRelease(
  source: string,
  { out, fetch: fetchImpl }: { out: EventSink; fetch?: typeof fetch },
): Promise<AppRelease> {
  const repo = isUrl(source) ? githubRepository(source) : null;
  let fetched;
  try {
    fetched = await fetchReleaseTarball(source, {
      asset: APP_RELEASE_TARBALL,
      what: "the app",
      step: "app.release",
      missing: `${source} is neither a URL nor a file\nPass a GitHub repository URL (https://github.com/<owner>/<repo>), a release tarball's URL, or a downloaded ${APP_RELEASE_TARBALL}.`,
      out,
      fetch: fetchImpl,
    });
  } catch (error) {
    if (repo && error instanceof EveryAppError && error.code === "RELEASE_NOT_FOUND") {
      throw new EveryAppError(
        "NO_RELEASE",
        `Couldn't find a public ${APP_RELEASE_TARBALL} for ${repo.repo} ${repo.tag ? `release ${repo.tag}` : "(latest release)"}`,
        {
          fix: `ask the maintainer to run everyapp release and attach ${APP_RELEASE_TARBALL} to the GitHub release. In GitHub Actions, they can use everyapp release --publish.`,
        },
      );
    }
    throw error;
  }
  try {
    const opened = await openAppRelease(fetched.tarball, { origin: fetched.origin });
    return {
      ...opened,
      cleanup: async () => {
        await opened.cleanup();
        await fetched.cleanup();
      },
    };
  } catch (error) {
    await fetched.cleanup();
    throw error;
  }
}
