// The global setup of vitest.claude.config.ts: the `*.claude.ts` files drive a
// real `claude -p` and spend tokens, so nothing starts without
// EVERYAPP_LIVE_CLAUDE=1.
export default function requireLiveClaude(): void {
  if (process.env["EVERYAPP_LIVE_CLAUDE"] === "1") return;
  console.error(
    "These tests drive a real claude -p and spend tokens: run them with EVERYAPP_LIVE_CLAUDE=1.",
  );
  process.exit(1);
}
