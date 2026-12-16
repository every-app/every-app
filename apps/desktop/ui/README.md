# @every-app/desktop-ui

The Every App desktop app's React 19 + Tailwind 4 components and screens
(`apps/desktop`). It came from Talk's `packages/ui`; the Scribe web app keeps
its own copy in its repository, so the two now change separately.

- `src/components/optic`: Optic, OpenSEO's design system, which every screen is
  built from. Read its `README.md` before building or changing a screen. The app
  imports it from `@every-app/desktop-ui/optic`.
- `src/components/ui`: the shadcn components (on Base UI), which Optic restyles.
- `src/styles/app.css`: the theme (Tailwind plus Optic's stylesheets).
  `src/styles/desktop.css` adds the Mac window and the desktop's screens
  (`optic/mac.css`, `optic/screens.css`). Import `@every-app/desktop-ui/styles.css`.
- `src/screens`: the desktop screens. They're data-agnostic: they take
  `Loadable<T>` values and callbacks, and they never fetch. The router and
  query layer in `apps/desktop/src/renderer` wire them up.
- `src/types.ts`: the shapes the screens draw. They mirror the `/api/v1`
  contract and the helper protocol structurally.

## Playground

```sh
pnpm --filter @every-app/desktop-ui playground    # http://127.0.0.1:5188
pnpm --filter @every-app/desktop-ui screenshots   # with the playground running
```

The playground renders every screen and state with mock data at Mac window
sizes, in light and dark mode. `?scene=<id>&theme=dark&bare` renders one scene
full-window; without `theme` it follows the system. That's what
`scripts/screenshots.mjs` captures into `screenshots/` at 1200×800 (not
committed).

Before calling a screen done, run the design-pass skill's check on it with the
playground up. The desktop's shot sets live with the skill, in
`.agents/skills/design-pass/scripts/sets/desktop-*.mjs`:

```sh
node .agents/skills/design-pass/scripts/check.mjs --set .agents/skills/design-pass/scripts/sets/desktop-survey.mjs \
  --base http://127.0.0.1:5188 --widths 720,1100 --focus --only <scene>
```

## Using it from an app

Tailwind must scan this package's sources. Add
`@source "<path to>/apps/desktop/ui/src";` next to your `@import
"@every-app/desktop-ui/styles.css"` (desktop.css already sources itself when it's imported
directly).
