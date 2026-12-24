# EveryApp

A private web app on Cloudflare behind your EveryApp Gateway. The Gateway signs people in; the app gets who they are. It starts as a todo list whose first screen shows who you are and what the app was allowed. Each person sees only their own todos: every query in `src/server/todos.ts` takes the signed-in user's id, and what an app shares between people is up to the app. Tell your coding agent what it should become: the notes it reads are in `AGENTS.md`.

## What's here

The todo list is the example; the rest is the plumbing that makes it an EveryApp app. Replace the example, keep the plumbing.

- The example: `src/routes/index.tsx` (the page), `src/serverFunctions/` (what the page calls, each behind the signed-in user: the todos, and in `home.ts` the first screen's facts), `src/server/todos.ts` and its test (the queries), `src/db/schema.ts` and `drizzle/` (the table and its migrations), `src/tools.ts` (the same todos as tools for AI clients), `src/routes/health.ts` (a JSON endpoint without a page; private, like every route not named under `public` in `everyapp.config.ts`).
- The plumbing: `everyapp.config.ts` (what the app is and what the Gateway allows it), `cloudflare.config.ts` (builds the Worker from it), `src/entry.worker.ts` (wraps the app in `everyApp()`, which verifies what the Gateway sent and serves the tools), `src/db/index.ts`, `src/env.d.ts`, `vite.config.ts`, `drizzle.config.ts`.
- The shell: `src/routes/__root.tsx`, `src/router.tsx`, `src/serverFunctions/gateway.ts` (the app's name and where the Gateway is, for the frame). `src/routeTree.gen.ts` is generated.
- The look, the one OpenSEO and the EveryApp Gateway have. Change it as you like, but keep a visible way back to EveryApp (the "All apps" link in `AppShell`): `src/client/components/ui/` (shadcn components on Base UI, as files you own, with shadcn's MIT notice in `LICENSE`; `pnpm dlx shadcn@4.21.4 add <name>` adds another in the same style, from `components.json`), `src/client/components/` (`AppShell`, the sidebar and the frame every page sits in; `PageHeader`; `CopyButton`; the light, dark or system pick), `src/client/styles/app.css` (the colours, light and dark, the corners, the shadows and the font), `public/fonts/` (Instrument Sans, under the SIL Open Font License in `OFL.txt`: keep that file beside the fonts) and `src/client/lib/theme.ts` (the pick, shared with the launcher and every other app).
- The skills: `.agents/skills/` and `.claude/skills/` hold links `everyapp create` makes to the CLI's own `everyapp` (runs the commands) and `build-every-app` (how to build one, with patterns from real apps), in `node_modules/everyapp/skills/`, so they always match the CLI the app pins. Your coding agent reads them, with `AGENTS.md`.

## Run it

```sh
pnpm install   # done by `everyapp create`; needed after a fresh clone
pnpm dev
```

Open the address it prints. You're signed in as a test user. Ctrl+C stops it.

## Put it online

```sh
pnpm run deploy
```

It prints the app's address and who can open it. Run it again for every change you want live.

The first deploy puts the app's Worker, its D1 database and its hostname with a certificate in your Cloudflare account, then redeploys the Gateway so it serves the app (upgrading the Gateway when your EveryApp checkout is newer than the one online). No Gateway yet? It offers to install one first. Later deploys change only the app. What it all costs: https://everyapp.com/docs/how-it-works#what-it-costs.

## Use it from Claude, ChatGPT or Cursor

Its tools are served by your Gateway at `https://<your gateway>/mcp`: https://everyapp.com/docs/connect-ai
