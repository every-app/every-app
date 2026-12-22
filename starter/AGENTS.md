# Agent instructions

An EveryApp app: a private web app on the person's Cloudflare account, behind their EveryApp Gateway.

- To build or change this app, read the build-every-app skill first: `.agents/skills/build-every-app/SKILL.md`. It points at the build and patterns pages of the agent docs.
- Before running everyapp (deploy, secrets, the database, the Gateway), read the everyapp skill: `.agents/skills/everyapp/SKILL.md`.
- Both are links into `node_modules/everyapp/skills/`, the skills of the CLI this app pins. A broken link means `pnpm install` hasn't run; where links don't work, read `node_modules/everyapp/skills/<name>/SKILL.md`. Never edit them: the app's own skills go under another name.
- The skills are short and point at the agent docs, which change without an upgrade: https://everyapp.com/llms.txt lists every page, `https://everyapp.com/docs/agent/<page>.md` is one as Markdown, and `pnpm everyapp docs <page>` prints one offline.
- The Gateway signs people in: no login, session or cookie of the app's own. Read the user only as `context.user` behind `ensureUserMiddleware`, or the `user` a tool handler receives.
- Every query is scoped: by `user.id`, as `src/server/todos.ts` does, or by the organization for rows the team shares.
- The look is a starting point: build with it, and change it when the person wants another. Pages sit in `AppShell` and start with `PageHeader` (`src/client/components/`), and use the components in `src/client/components/ui/` (shadcn's `base-nova` style on Base UI, copied in as files). They are built on Base UI, not Radix: compose with the `render` prop, not `asChild`. Need one that isn't there? `pnpm dlx shadcn@4.21.4 add <name>`: `components.json` keeps it in the same style.
- One part is required, whatever the look: a visible way back to EveryApp. `AppShell` has it, the "All apps" link. If you replace `AppShell`, keep that link.
- Colours come from the tokens in `src/client/styles/app.css` (`bg-card`, `text-muted-foreground`, `border-border`, `text-primary`), which switch with light and dark. For other colours, change the tokens: a raw colour in a component, such as `bg-white` or `text-neutral-500`, stays the same in dark mode. Restyle the components rather than hand-writing `.card` or `.button` classes, so one edit reaches every screen. The app uses the system font; to use another, set it in `app.css`.
- `pnpm dev` to try it, `pnpm test` and `pnpm types:check` before a pull request, `pnpm run deploy` to ship: it stops for the person's yes to run this app's code, and with it you add `--trusted-project`. Never `cf deploy` or `wrangler deploy`.
- When identity, public routes, tools, secrets or queries change, review the diff against https://everyapp.com/docs/agent/security-review.md (`/security-review` in Claude Code).
