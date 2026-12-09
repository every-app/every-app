#!/usr/bin/env node
/**
 * Lets the root scripts that run every package's tests at once (`pnpm test`,
 * `pnpm test:integration`) run only in CI. Many agents share one dev box, and
 * a full parallel run there starves the others for IO, so locally a change
 * tests its own files, one package at a time. GitHub Actions sets CI=true,
 * and its jobs call each package's script directly anyway (pr-checks.yml,
 * integration.yml). Only CI=true or CI=1 counts as CI; anything else refuses.
 *
 *   "test": "node scripts/ci-only.mjs && pnpm -r --no-bail --parallel run test"
 */
if (!/^(true|1)$/i.test(process.env.CI ?? "")) {
  const script = process.env.npm_lifecycle_event || "test";
  console.error(
    `pnpm ${script} runs every package at once, so it runs only in CI. Test the files you changed: pnpm -C <package> exec vitest run --silent=true <files>`,
  );
  process.exit(1);
}
