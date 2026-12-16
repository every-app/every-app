/**
 * Every code the CLI can put in an event, read from the source, which the
 * errors page of the agent docs is generated from (errorsPage.ts): the
 * literal codes commands raise, the ones the reporter gives, cf's kinds,
 * the argument parser's, the registry's rules, the warnings, what
 * `status` reports as fixes, and what a hosted Gateway's deploy API
 * answers.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArgumentErrorCode } from "@/argumentErrors";
import { ProblemCode } from "@/commands/status/problems";
import { ReportCode } from "@/lib/errors";

const SRC = fileURLToPath(new URL("..", import.meta.url));
const GATEWAY_DEPLOY = fileURLToPath(
  new URL("../../../../apps/every-app-gateway/src/server/deploy", import.meta.url),
);
const SHARED_INSTALL = fileURLToPath(
  new URL("../../../perimeter/src/install", import.meta.url),
);
const REGISTRY = fileURLToPath(new URL("../../../perimeter/src/registry", import.meta.url));

/** The registry's rules (`RegistrationErrorCode`), which the CLI and the deploy API re-raise. */
function registryCodes(): string[] {
  const text = readFileSync(path.join(REGISTRY, "registration.ts"), "utf8");
  const union = text.match(/type RegistrationErrorCode =([\s\S]*?);/)?.[1] ?? "";
  const codes = [...union.matchAll(/"([A-Z_0-9]+)"/g)].map((match) => match[1]!);
  if (codes.length === 0) {
    throw new Error(
      "No registry codes read: `type RegistrationErrorCode =` in packages/perimeter/src/registry/registration.ts changed shape; update registryCodes() in packages/cli/src/docs/codes.ts.",
    );
  }
  return codes;
}

function sourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        // src/docs is this generator; commands/docs is a command like any other.
        if (entry !== "test" && entry !== "__fixtures__" && !(entry === "docs" && dir === root)) walk(full);
      } else if (full.endsWith(".ts") && !full.endsWith(".test.ts")) {
        files.push(full);
      }
    }
  };
  walk(root);
  return files.sort();
}

function collect(
  files: string[],
  pattern: RegExp,
  into: Map<string, Set<string>>,
  root: string,
): void {
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(pattern)) {
      const code = match[1]!;
      const sites = into.get(code) ?? new Set<string>();
      sites.add(path.relative(root, file).split(path.sep).join("/"));
      into.set(code, sites);
    }
  }
}

/** Literal and conditional codes in the first argument of an error constructor. */
function collectThrownCodes(files: string[], into: Map<string, Set<string>>, root: string): void {
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const call of text.matchAll(/(?:new (?:EveryAppError|InstallationError|DeployError)|unauthorized)\(\s*([^,]+),/g)) {
      for (const literal of call[1]!.matchAll(/"([A-Z][A-Z_0-9]+)"/g)) {
        const sites = into.get(literal[1]!) ?? new Set<string>();
        sites.add(path.relative(root, file).split(path.sep).join("/"));
        into.set(literal[1]!, sites);
      }
    }
  }
}

interface CodeInventory {
  /** `new EveryAppError("CODE"`, the literal fallbacks (`?? "CODE"`) and codes passed as an option (`code: "CODE"`). */
  errors: Map<string, Set<string>>;
  /** The `warning` events' codes. */
  warnings: Map<string, Set<string>>;
  /** What lib/output/report.ts gives: ReportCode, cf's kinds, the manifest's. */
  reporter: string[];
  argument: string[];
  status: string[];
  /** The registry's rules, which the CLI and the deploy API re-raise. */
  registry: string[];
  /** The hosted deploy API's codes, by file under the gateway's server/deploy. */
  hostedApi: Map<string, Set<string>>;
}

function cfKinds(): string[] {
  const text = readFileSync(path.join(SRC, "lib", "cf", "errors.ts"), "utf8");
  const union = text.match(/type CfErrorKind =([\s\S]*?);/)?.[1] ?? "";
  return [...union.matchAll(/"([a-z_0-9]+)"/g)].map((match) => match[1]!);
}

export function codeInventory(): CodeInventory {
  const files = sourceFiles(SRC);
  const errors = new Map<string, Set<string>>();
  collectThrownCodes([...files, ...sourceFiles(SHARED_INSTALL)], errors, SRC);
  collect(files, /\?\? "([A-Z]+_[A-Z_0-9]+)"/g, errors, SRC);
  // A code passed as an option to the helper that raises it (`runLogged(…,
  // { code: "GATEWAY_BUILD_FAILED" })` in lib/gateway/checkoutRelease.ts). The
  // underscore keeps a Node code compared in passing (`code: "ENOTFOUND"`) out.
  collect(files, /\bcode: "([A-Z]+_[A-Z_0-9]+)"/g, errors, SRC);
  // A code chosen before the raise: `const code = kind === "x" ? "A_B" : "C_D";`.
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const statement of text.matchAll(/\bcode\s*=\s*([^;]+);/g)) {
      for (const literal of statement[1]!.matchAll(/"([A-Z]+_[A-Z_0-9]+)"/g)) {
        const sites = errors.get(literal[1]!) ?? new Set<string>();
        sites.add(path.relative(SRC, file).split(path.sep).join("/"));
        errors.set(literal[1]!, sites);
      }
    }
  }
  const warnings = new Map<string, Set<string>>();
  // The install engine (perimeter app-install.ts) says the deploy's warnings too.
  collect(
    [...files, ...sourceFiles(SHARED_INSTALL)],
    /type: "warning",\s*code: "([A-Z][A-Z_0-9]+)"/g,
    warnings,
    SRC,
  );
  // Codes an enum names and a command raises or says through it
  // (`TeardownCode` in lib/teardown/guards.ts): a member whose comment starts
  // with "Warning:" is a warning, the rest are raised as errors.
  const teardown = readFileSync(path.join(SRC, "lib", "teardown", "guards.ts"), "utf8");
  for (const member of teardown.matchAll(
    /\/\*\* (Warning: )?[^*]*\*\/\s*\n\s*[A-Za-z]+ = "([A-Z][A-Z_0-9]+)"/g,
  )) {
    const into = member[1] ? warnings : errors;
    const sites = into.get(member[2]!) ?? new Set<string>();
    sites.add("lib/teardown/guards.ts");
    into.set(member[2]!, sites);
  }
  const hostedApi = new Map<string, Set<string>>();
  // MCP tool refusals arrive in GATEWAY_TOOL_ERROR.data.code. Keep the
  // error page useful as commands move out of the CLI.
  collect([path.join(GATEWAY_DEPLOY, "..", "errors.ts")], /"(REMOTE_MCP_[A-Z_]+)"/g, errors, SRC);
  const gateway = sourceFiles(GATEWAY_DEPLOY);
  collectThrownCodes(gateway, hostedApi, GATEWAY_DEPLOY);
  collect(gateway, /(?:code|error): "([A-Z][A-Z_0-9]+)"/g, hostedApi, GATEWAY_DEPLOY);
  return {
    errors,
    warnings,
    reporter: [
      ...Object.values(ReportCode),
      "INVALID_MANIFEST",
      "CF_TIMEOUT",
      "CF_OUTPUT",
      ...cfKinds().map((kind) => `CF_${kind.toUpperCase()}`),
    ],
    argument: Object.values(ArgumentErrorCode),
    status: Object.values(ProblemCode),
    registry: registryCodes(),
    hostedApi,
  };
}
