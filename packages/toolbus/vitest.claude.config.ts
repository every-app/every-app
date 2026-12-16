import { defineConfig } from "vitest/config";
import tsConfigPaths from "vite-tsconfig-paths";

// `pnpm test:claude-code`: a real `claude -p` against a local ToolBus
// (claude-code/*.claude.ts). Needs the claude CLI, logged in, and spends real
// tokens, so it refuses to start without EVERYAPP_LIVE_CLAUDE=1
// (claude-code/require-live.ts, a global setup: knip loads this file too).
export default defineConfig({
  plugins: [
    tsConfigPaths({
      projects: ["./tsconfig.json"],
    }),
  ],
  test: {
    environment: "node",
    include: ["claude-code/**/*.claude.ts"],
    globalSetup: ["claude-code/require-live.ts"],
    fileParallelism: false,
    testTimeout: 110 * 60_000,
    hookTimeout: 60_000,
  },
});
