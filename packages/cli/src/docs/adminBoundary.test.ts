import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const src = fileURLToPath(new URL("../", import.meta.url));

// ADR-0003. Keep the operator surface explicit. New admin commands go
// through gatewayApi. Remove entries as operator commands move there too.
const direct = [
  "access/index.ts", "ai/index.ts", "appGateway.ts", "configure/index.ts",
  "db/index.ts", "db/queryOutput.ts", "db/restore.ts", "delete/index.ts",
  "deploy/deployApp.ts", "deploy/index.ts", "deploy/steps/bundledProviders.ts",
  "deploy/steps/waitForLive.ts", "deployToken/index.ts", "email/index.ts",
  "install/index.ts", "provider/index.ts", "provider/oauth.ts", "secret/index.ts",
  "setup/deployGateway.ts", "setup/runSetup.ts", "signin/index.ts",
  "status/index.ts", "status/next.ts", "status/problems.ts", "status/reads.ts",
  "status/render.ts", "workspace/links.ts",
];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

it("keeps direct database access out of new admin commands", () => {
  const root = join(src, "commands");
  const files = sources(root).filter((file) =>
    /\/lib\/(?:cf\/d1|gateway\/(?:registry|providers|connect|install))["']|\bdb\.run\(/.test(readFileSync(file, "utf8")),
  );
  expect(files.map((file) => relative(root, file)).sort()).toEqual([...direct].sort());
});

it("keeps MCP commands out of Cloudflare and the Gateway registry", () => {
  for (const file of sources(join(src, "commands/mcp"))) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(
      /\/lib\/(?:cf\/|gateway\/(?!setup-link["']))|@every-app\/perimeter|\b(?:planRemoteMcp\w+|discoverMcpOAuth|mcpOAuthProviderSpec)\b/,
    );
  }
});
