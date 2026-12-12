import { parse } from "yaml";
import { z } from "zod";
import type { Source } from "./catalog";

export class Problem extends Error {}
type Reader = (path: string) => Promise<unknown>;
export function githubReader(token?: string): Reader {
  return async (path) => {
    const res = await fetch("https://api.github.com/repos/" + path, {
      headers: {
        "User-Agent": "EveryApp-Explore",
        Accept: "application/vnd.github+json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      redirect: "manual",
      signal: AbortSignal.timeout(9000),
    });
    if (res.status >= 300 && res.status < 400)
      throw new Problem("This repository moved. Use its current GitHub name.");
    if (res.status === 404) return null;
    if (res.status === 403 || res.status === 429)
      throw new Problem("GitHub is limiting requests. Try again later.");
    if (!res.ok)
      throw new Problem(
        "GitHub is unavailable or rate limited. Try again later.",
      );
    return res.json();
  };
}
const file = z.object({
  type: z.literal("file"),
  content: z.string().max(360000),
  encoding: z.literal("base64"),
});
function read(value: unknown) {
  const result = file.safeParse(value);
  if (!result.success) throw new Problem("Expected a text file under 256 KB.");
  return new TextDecoder().decode(
    Uint8Array.from(atob(result.data.content), (c) => c.charCodeAt(0)),
  );
}
const info = z.object({
  private: z.literal(false),
  full_name: z.string(),
  description: z.string().nullable(),
  name: z.string(),
  license: z.object({ spdx_id: z.string() }).nullable(),
});
const sha = z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) });
function flags(text: string) {
  const signals: string[] = [];
  if (/\b(curl|wget|fetch|https?:\/\/)\b/i.test(text))
    signals.push("Network requests or external links");
  if (/\b(exec|spawn|eval|bash|powershell|child_process|npx)\b/i.test(text))
    signals.push("Command execution or downloaded tools");
  if (/secret|token|api[_-]?key|credential|password/i.test(text))
    signals.push("Secrets or credentials");
  if (/\b(public|write|delete|admin|migrations)\b/i.test(text))
    signals.push("Public access or changes to data");
  return signals;
}
export async function inspect(
  input: Source,
  get: Reader,
  pinnedSkill?: string,
) {
  const { repo, folder, kind } = input;
  const parsed = info.safeParse(await get(repo));
  if (!parsed.success || parsed.data.full_name.toLowerCase() !== repo)
    throw new Problem("Enter the current name of a public GitHub repository.");
  const data = parsed.data;
  if (!data.license || ["NOASSERTION", "NONE"].includes(data.license.spdx_id))
    throw new Problem(
      "Add a recognizable open source license to the repository.",
    );
  if (kind === "apps") {
    const [doc, latest] = await Promise.all([
      get(repo + "/readme"),
      get(repo + "/releases/latest"),
    ]);
    if (!doc || !read(doc).trim())
      throw new Problem("Add a README describing the app and what it needs.");
    const release = z
      .object({
        tag_name: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,127}$/),
        assets: z.array(
          z.object({
            name: z.string(),
            size: z.number(),
            digest: z.string().nullable().optional(),
          }),
        ),
      })
      .safeParse(latest);
    if (
      !release.success ||
      !release.data.assets.some(
        (a) => a.name === "everyapp-release.tar.gz" && a.size > 0,
      )
    )
      throw new Problem(
        "Attach everyapp-release.tar.gz to the latest public release.",
      );
    const tag = release.data.tag_name;
    const digest =
      release.data.assets.find((a) => a.name === "everyapp-release.tar.gz")
        ?.digest ?? undefined;
    const commit = sha.parse(await get(repo + "/commits/" + tag)).sha;
    const [config, pkg] = await Promise.all(
      ["everyapp.config.ts", "package.json"].map((name) =>
        get(repo + "/contents/" + name + "?ref=" + commit),
      ),
    );
    const signals = flags(
      [config && read(config), pkg && read(pkg)].join("\n"),
    );
    if (!config) signals.push("No root everyapp.config.ts found");
    if (!pkg) signals.push("No root package.json found");
    else {
      let deps;
      try {
        deps = JSON.parse(read(pkg));
      } catch {
        signals.push(
          "Could not inspect package.json. Check dependencies manually.",
        );
      }
      if (
        deps?.scripts?.install ||
        deps?.scripts?.preinstall ||
        deps?.scripts?.postinstall
      )
        signals.push("Package installation scripts");
      if (
        Object.values({ ...deps?.dependencies, ...deps?.devDependencies }).some(
          (value) =>
            typeof value === "string" &&
            /^(git|https?:|file:|github:)/.test(value),
        )
      )
        signals.push("Dependencies outside the registry");
    }
    if (!digest) signals.push("GitHub did not report an asset checksum");
    return {
      review: { license: data.license.spdx_id, commit, digest, signals },
      name: data.name,
      description: data.description || "",
      version: release.data.tag_name,
    };
  }
  const commit = pinnedSkill
    ? { sha: pinnedSkill }
    : sha.parse(await get(repo + "/commits/HEAD"));
  const result = await get(
    repo +
      "/contents/" +
      (folder ? folder + "/" : "") +
      "SKILL.md?ref=" +
      commit.sha,
  );
  if (!result)
    throw new Problem(
      "No SKILL.md found in that folder. Check the path on the default branch.",
    );
  const instructions = read(result);
  const header = instructions.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!header)
    throw new Problem("Start SKILL.md with a YAML name and description.");
  let meta: unknown;
  try {
    meta = parse(header[1], { maxAliasCount: 0 });
  } catch {
    throw new Problem("Check the YAML at the top of SKILL.md.");
  }
  const skill = z
    .object({
      name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
      description: z.string().trim().min(1),
    })
    .safeParse(meta);
  if (!skill.success)
    throw new Problem(
      "SKILL.md needs a lowercase skill name and a description.",
    );
  return {
    review: {
      license: data.license.spdx_id,
      commit: commit.sha,
      signals: flags(instructions),
    },
    name: skill.data.name,
    description: skill.data.description.slice(0, 500),
    version: commit.sha,
  };
}
