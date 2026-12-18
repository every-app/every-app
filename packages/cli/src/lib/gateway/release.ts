/**
 * Gateway releases: the prebuilt Build Output, migrations and release.json
 * that apps/every-app-gateway/scripts/build-release.ts packs. It comes
 * from the checkout the CLI runs in (./checkoutRelease.ts); the CLI checks
 * its SHA-256 before using it. The same tarball format carries app
 * releases (lib/app/release.ts), which `everyapp install <url>` downloads.
 */
import { BUILD_OUTPUT_PARENT, buildOutputVersionsIn, upgradeBuildOutput } from "@/lib/app/buildOutput";
import { privateTempDir } from "@/lib/cf/privateDir";
import { EveryAppError } from "@/lib/errors";
import { isNotFoundError } from "@/lib/file-operations";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BUILD_OUTPUT_VERSIONS, isBuildOutputVersion } from "@every-app/perimeter/install";

export const RELEASE_TARBALL = "every-app-gateway-release.tar.gz";
/**
 * Where published Gateway releases are: a GitHub Release of this
 * repository per CLI version, tagged `gateway-v<version>` with a
 * {@link RELEASE_TARBALL} asset (.github/workflows/release.yml).
 */
export const GATEWAY_RELEASE_REPO = "https://github.com/every-app/every-app";

/** The tag of the Gateway release published with everyapp `cliVersion`. */
export function gatewayReleaseTag(cliVersion: string): string {
  return `gateway-v${cliVersion.replace(/^v/, "")}`;
}
/** What a release deploys: the Gateway, or an app (lib/app/release.ts). */
type ReleaseKind = "gateway" | "app";

/**
 * All a release of each kind holds at its top level. cf deploys from a
 * copy of it, so anything else there (a cloudflare.config.ts above all)
 * would be run.
 */
const RELEASE_ENTRIES: Record<ReleaseKind, ReadonlySet<string>> = {
  gateway: new Set([".cloudflare", "drizzle", "release.json"]),
  app: new Set([".cloudflare", "migrations", "release.json"]),
};

/** release.json's fields every kind of release has. */
export const BaseReleaseSchema = z.looseObject({
  schema: z.literal(1),
  /** What the release deploys; a Gateway when absent. */
  kind: z.string().optional(),
  version: z.string(),
  gitSha: z.string(),
  builtAt: z.string(),
  cfVersion: z.string(),
  buildOutputVersion: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  migrations: z.array(z.object({ tag: z.string(), when: z.number() })),
});

const ReleaseManifestSchema = BaseReleaseSchema.extend({
  /** When the Gateway's sources were last committed (ISO), if git said. */
  committedAt: z.string().optional(),
  pluginVersion: z.string(),
  configVersion: z.string(),
});
type ReleaseManifest = z.infer<typeof ReleaseManifestSchema>;

export interface GatewayRelease {
  /** Extracted, private to this run. */
  dir: string;
  tarball: string;
  manifest: ReleaseManifest;
  /** What it was built from. */
  source: ReleaseSource;
  /**
   * It came from the Gateway's saved releases in R2 (./releaseStore.ts), so
   * a deploy of it needn't save it again.
   */
  saved?: boolean;
  cleanup(): Promise<void>;
}

/** Where a release came from, as setup and the downgrade guard say it. */
export type ReleaseOrigin =
  | { kind: "checkout" }
  | { kind: "github"; repo: string; tag: string }
  | { kind: "url"; url: string }
  | { kind: "file"; path: string };

/** What a release was built from, as far as the CLI knows it. */
interface ReleaseSource {
  /**
   * `hashCheckoutTree` of the Gateway's sources it was built from; null
   * for a release that didn't come from this checkout.
   */
  treeSha256: string | null;
  /** Where it sits in the Gateway's history. */
  order: ReleaseOrder;
  origin: ReleaseOrigin;
}

/**
 * A Gateway as the downgrade guard compares it with the live one
 * (lib/gateway/apply.ts `olderThanInstalled`): a release this run opened,
 * or what the checkout's sources say before it is built.
 */
export interface CandidateRelease extends ReleaseSource {
  /** The Gateway package's version. */
  version: string;
  /** Its SHA-256, once it is built. */
  sha256?: string;
  /**
   * The checkout's commit, when the Gateway it builds isn't exactly its
   * version's release (checkoutRelease.ts `unreleasedCommit`).
   */
  commit?: CheckoutCommit;
  /**
   * How the checkout stands in git, for the guard on replacing a live
   * Gateway from it (lib/gateway/apply.ts `checkCheckout`); absent for a
   * release that isn't a checkout's, or a checkout git can't read.
   */
  checkout?: CheckoutState;
}

/** Whether a checkout's Gateway is what its main branch holds. */
export interface CheckoutState {
  /** HEAD's short hash. */
  hash: string;
  /** The Gateway's sources have changes git hasn't committed. */
  uncommitted: boolean;
  /**
   * The remote's main branch (`origin/main`) when HEAD isn't on it: a
   * branch, or commits not pushed. Null when HEAD is on it, or when the
   * checkout has no such branch to compare with.
   */
  notOn: string | null;
}

/** The commit a checkout is at, and whether the Gateway's sources changed since. */
export interface CheckoutCommit {
  /** HEAD's short hash. */
  hash: string;
  uncommittedChanges: boolean;
}

/**
 * A release as a person reads it: its version, or when the version alone
 * doesn't say what it is, its commit ("commit 981c72da", "commit 981c72da
 * with uncommitted changes").
 */
export function releaseName({ version, commit }: Pick<CandidateRelease, "version" | "commit">): string {
  if (!commit) return version;
  return `commit ${commit.hash}${commit.uncommittedChanges ? " with uncommitted changes" : ""}`;
}

const ReleaseOriginSchema: z.ZodType<ReleaseOrigin> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("checkout") }),
  z.object({ kind: z.literal("github"), repo: z.string(), tag: z.string() }),
  z.object({ kind: z.literal("url"), url: z.string() }),
  z.object({ kind: z.literal("file"), path: z.string() }),
]);

/**
 * Whether a release is one Every App published: downloaded from a GitHub
 * Release of {@link GATEWAY_RELEASE_REPO}. Only these Gateways send usage
 * reports (the deploy stamps `EVERYAPP_RELEASE.published`): a build from a
 * checkout, a fork's release, a URL and a file never do.
 */
export function isPublishedRelease(origin: ReleaseOrigin): boolean {
  return origin.kind === "github" && `https://github.com/${origin.repo}`.toLowerCase() === GATEWAY_RELEASE_REPO.toLowerCase();
}

/** An origin as the install row keeps it (JSON); null for anything else. */
export function parseReleaseOrigin(json: unknown): ReleaseOrigin | null {
  if (typeof json !== "string") return null;
  try {
    const parsed = ReleaseOriginSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** "this checkout", "every-app/every-app release gateway-v0.3.0", a URL or a path. */
export function describeOrigin(origin: ReleaseOrigin): string {
  switch (origin.kind) {
    case "checkout":
      return "this checkout";
    case "github":
      return `${origin.repo} release ${origin.tag}`;
    case "url":
      return origin.url;
    case "file":
      return origin.path;
  }
}

/**
 * SHA-256 over every file under `root` except release.json: each file's
 * relative path and the SHA-256 of its contents, in path order. The same as
 * the release builder's `hashTree`.
 */
export async function hashReleaseTree(root: string): Promise<string> {
  const files = (
    await fsp.readdir(root, { recursive: true, withFileTypes: true })
  )
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(root, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/"),
    )
    .filter((file) => file !== "release.json");
  return hashFiles(root, files);
}

/**
 * SHA-256 over `files` (relative to `root`, `/`-separated): each one's path
 * and the SHA-256 of its contents, in path order. A file listed but gone
 * counts as one with no contents.
 */
export async function hashFiles(
  root: string,
  files: readonly string[],
): Promise<string> {
  const hash = createHash("sha256");
  for (const file of [...files].sort()) {
    let content: Buffer;
    try {
      content = await fsp.readFile(path.join(root, file));
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      hash.update(`${file}\0-\n`);
      continue;
    }
    hash.update(`${file}\0${createHash("sha256").update(content).digest("hex")}\n`);
  }
  return hash.digest("hex");
}

function extractTarGz(tarball: string, dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tar = spawn("tar", ["-xzf", tarball, "-C", dir], { stdio: "ignore" });
    tar.once("error", reject);
    tar.once("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`tar couldn't extract ${tarball} (exit ${code})`)),
    );
  });
}

/**
 * Refuse a release that holds anything but regular files and directories.
 * The system `tar` creates a symbolic link with whatever target the archive
 * names (`../../.ssh/id_ed25519`, `/etc/passwd`); a module listed in
 * worker.config.json that is such a link would put the operator's own file
 * into the Worker's bundle cf uploads, and a hard link would do the same
 * for any file cf can reach. Neither is a regular file, so neither counts
 * in the SHA-256 release.json records: the publisher's hash can't vouch
 * for them, and the archive is refused as a whole.
 */
async function refuseLinksAndSpecialFiles(
  dir: string,
  tarball: string,
  kindName: string,
): Promise<void> {
  const entries = await fsp.readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(dir, file).split(path.sep).join("/");
    if (entry.isSymbolicLink() || !(entry.isFile() || entry.isDirectory())) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} isn't ${kindName}: ${relative} is a link or a special file, not a regular file.`,
      );
    }
    if (entry.isFile() && (await fsp.lstat(file)).nlink > 1) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} isn't ${kindName}: ${relative} is a hard link, not a regular file.`,
      );
    }
  }
}

/** A path cf may read as a module: relative, inside the bundle, one plain segment at a time. */
function isBundlePath(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !path.isAbsolute(value) &&
    !/[\\\0-\x1f]/.test(value) &&
    value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

/**
 * Check every Worker before packing or accepting a release, including on a dry run.
 * cf reads modules from disk and can also read a local schema or override
 * upload metadata (including bindings) through the Worker's unsafe field.
 */
export async function checkReleaseWorkers(dir: string, tarball: string, kind: ReleaseKind): Promise<void> {
  for (const version of await buildOutputVersionsIn(dir)) {
    await checkWorkerConfigs(path.join(dir, BUILD_OUTPUT_PARENT, version, "workers"), tarball, RELEASE_NAMES[kind].a);
  }
}

async function checkWorkerConfigs(workers: string, tarball: string, kindName: string): Promise<void> {
  let names: string[];
  try {
    names = await fsp.readdir(workers);
  } catch (error) {
    if (isNotFoundError(error) || (error as NodeJS.ErrnoException).code === "ENOTDIR") return;
    throw error;
  }
  for (const name of names) {
    let config: unknown;
    try {
      config = JSON.parse(
        await fsp.readFile(path.join(workers, name, "worker.config.json"), "utf8"),
      );
    } catch (error) {
      if (isNotFoundError(error)) continue;
      throw error;
    }
    if (config !== null && typeof config === "object" && Object.hasOwn(config, "unsafe")) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} isn't ${kindName}: its ${name} Worker sets unsafe.`,
      );
    }
    const manifest = (
      config as {
        manifest?: { mainModule?: unknown; modules?: unknown };
      } | null
    )?.manifest;
    const listed = [
      manifest?.mainModule,
      ...Object.keys(
        manifest?.modules && typeof manifest.modules === "object" ? manifest.modules : {},
      ),
    ].filter((value) => value !== undefined);
    const outside = listed.find((value) => !isBundlePath(value));
    if (outside !== undefined) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} isn't ${kindName}: its ${name} Worker lists a module outside its bundle: ${String(outside)}.`,
      );
    }
  }
}

const RELEASE_NAMES: Record<ReleaseKind, { a: string; the: string }> = {
  gateway: { a: "a gateway release", the: "Gateway release" },
  app: { a: "an app release", the: "App release" },
};

/**
 * Extract a release of `kind` into a private temp dir and check what every
 * release must be: only that kind's own files, a release.json of that kind
 * that `schema` reads, in a Build Output format this CLI deploys, whose
 * SHA-256 is the one release.json records. A v0 Build Output (a release
 * published before cf 1.0) is then upgraded to v1 in the extracted copy,
 * which is what the CLI's cf deploys: `dir` always holds v1.
 */
export async function extractRelease<T extends z.infer<typeof BaseReleaseSchema>>(
  tarball: string,
  kind: ReleaseKind,
  schema: z.ZodType<T>,
): Promise<{ dir: string; manifest: T; cleanup(): Promise<void> }> {
  const names = RELEASE_NAMES[kind];
  const { dir, cleanup } = await privateTempDir(`${kind}-release-`);
  try {
    await extractTarGz(tarball, dir);
    await refuseLinksAndSpecialFiles(dir, tarball, names.a);
    await checkReleaseWorkers(dir, tarball, kind);
    const json: unknown = JSON.parse(
      await fsp.readFile(path.join(dir, "release.json"), "utf8"),
    );
    const said = (json as { kind?: unknown } | null)?.kind ?? "gateway";
    if (said !== kind) {
      const other = said === "app" || said === "gateway" ? RELEASE_NAMES[said].a : `a ${String(said)} release`;
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} is ${other}, not ${kind === "gateway" ? "a Gateway release" : names.a}.`,
      );
    }
    const unexpected = (await fsp.readdir(dir)).filter(
      (entry) => !RELEASE_ENTRIES[kind].has(entry),
    );
    if (unexpected.length > 0) {
      throw new EveryAppError("RELEASE_INVALID", `${tarball} holds more than ${names.a}: ${unexpected.join(", ")}.`);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} isn't a valid ${names.the.toLowerCase()}\nIts release.json is malformed: ${parsed.error.issues[0]?.message}`,
      );
    }
    const manifest = parsed.data;
    if (!isBuildOutputVersion(manifest.buildOutputVersion)) {
      throw new EveryAppError("RELEASE_UNSUPPORTED", `${names.the} ${manifest.version} needs a newer everyapp`, {
          fix: "update everyapp (in a checkout: git pull), then run this again",
          data: {
            buildOutputVersion: manifest.buildOutputVersion,
            supported: [...BUILD_OUTPUT_VERSIONS],
          },
        });
    }
    const actual = await hashReleaseTree(dir);
    if (actual !== manifest.sha256) {
      throw new EveryAppError(
        "RELEASE_CORRUPT",
        `${names.the} ${manifest.version} doesn't match its checksum\nThe download may be damaged. Download it again.`,
        { data: { expected: manifest.sha256, actual } },
      );
    }
    const versions = await buildOutputVersionsIn(dir);
    if (versions.length !== 1 || versions[0] !== manifest.buildOutputVersion) {
      throw new EveryAppError(
        "RELEASE_INVALID",
        `${tarball} isn't ${names.a}: its release.json says Build Output ${manifest.buildOutputVersion}, but it holds ${versions.length ? versions.join(", ") : "none"}.`,
      );
    }
    await upgradeBuildOutput(dir);
    return { dir, manifest, cleanup };
  } catch (error) {
    await cleanup();
    if (error instanceof SyntaxError || isNotFoundError(error)) {
      throw new EveryAppError("RELEASE_INVALID", `${tarball} isn't ${names.a}: ${(error as Error).message}`);
    }
    throw error;
  }
}

/** Open a Gateway release and check it (see {@link extractRelease}). */
export async function openRelease(
  tarball: string,
  /**
   * Where it came from (the file itself, unless said), and what a checkout
   * says of it; without one, release.json orders it.
   */
  from: {
    origin: ReleaseOrigin;
    treeSha256?: string | null;
    committedAt?: number | null;
  } = { origin: { kind: "file", path: tarball } },
): Promise<GatewayRelease> {
  const { dir, manifest, cleanup } = await extractRelease(
    tarball,
    "gateway",
    ReleaseManifestSchema,
  );
  const order = releaseOrder(manifest);
  const source = {
    treeSha256: from.treeSha256 ?? null,
    order: { ...order, committedAt: from.committedAt ?? order.committedAt },
    origin: from.origin,
  };
  return { dir, tarball, manifest, source, cleanup };
}

/**
 * Where a release sits in the gateway's history. Not its version: the
 * gateway package's version doesn't change with every commit, so an older
 * checkout's release can carry the same one. Nor when it was built: an
 * old checkout builds today, and the build cache hands back a release built
 * days ago. By its newest migration first (drizzle's journal timestamps
 * only grow along the history, and gateway migrations only add), then by
 * when its sources were last committed (checkoutRelease.ts), which is the
 * same on every machine at the same commit.
 */
export interface ReleaseOrder {
  /** `when` of the newest migration in the release's journal. */
  schema: number;
  /**
   * When the Gateway's sources were last committed, ms since the epoch:
   * the checkout's, or for a release without one, its release.json's (the
   * build time, from a builder that couldn't ask git).
   */
  committedAt: number;
}

/** A release's order from its manifest alone. */
function releaseOrder(
  manifest: Pick<ReleaseManifest, "migrations" | "builtAt" | "committedAt">,
): ReleaseOrder {
  return {
    schema: newestMigration(manifest.migrations),
    committedAt:
      Date.parse(manifest.committedAt ?? "") || Date.parse(manifest.builtAt) || 0,
  };
}

/** `when` of the newest migration in a drizzle journal. */
export function newestMigration(
  migrations: ReadonlyArray<{ when: number }>,
): number {
  return Math.max(0, ...migrations.map((entry) => entry.when));
}

/** Negative when `a` is the older release. */
export function compareReleaseOrder(a: ReleaseOrder, b: ReleaseOrder): number {
  return a.schema - b.schema || a.committedAt - b.committedAt;
}
