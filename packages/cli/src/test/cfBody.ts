import path from "node:path";
import type { RecordedCfCall } from "@/lib/cf/fakeCf";

/**
 * The JSON a call's `--body` carries, or null without one: `@<file>` names
 * one of the call's files (what the CLI passes, and what FakeCf records),
 * or the JSON itself (what cf 1.0 receives once the runner's preload has
 * read the file: lib/cf/runner.ts `argFilesPreload`, the built-CLI test).
 */
export function bodyJson<T = unknown>(call: RecordedCfCall): T | null {
  const body = flag(call.args, "--body");
  if (body === undefined || body === "") return null;
  if (body.startsWith("@")) {
    const text = call.files[path.basename(body.slice(1))];
    return text === undefined ? null : (JSON.parse(text) as T);
  }
  return JSON.parse(body) as T;
}

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}
