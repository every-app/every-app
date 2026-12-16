# Optic: Every App for Mac's interface

> Copied from OpenSEO (every-app/private-open-seo) at
> bc69d61b17e9894445cfccedd7fc14d402431b32, plus two fixes not yet in OpenSEO
> (light `--o-slab-solid` #ffffff; phone drawer border colour); keep in step
> with it. The Gateway carries the same copy
> (`apps/every-app-gateway/src/client/components/optic`), and its README holds
> the rules word for word: read it before building a screen. This file only
> maps them onto the desktop's files and adds what a Mac window needs.

Every App for Mac wears the same finish, type and accent as OpenSEO and the
Gateway, so every Every App app looks like one product. Only the components the
desktop screens use are copied; copy another from OpenSEO at the same SHA when
a screen needs it, and add it to `index.ts`.

## Files

- `src/styles/optic.css`, `optic/workspace.css`, `optic/auth.css`: OpenSEO's
  stylesheets. Desktop changes are marked `Desktop:` (the fonts load from
  `styles/fonts/`, since the window's policy is `font-src 'self'`).
- `src/styles/optic/mac.css`: the window (sidebar on the ground, the page on
  an inset canvas, as in OpenSEO's AppShell), the title bar, the recorder bar,
  banners, notices and the floating recorder.
- `src/styles/optic/screens.css`: the desktop's own screens (Home's Coming up,
  the notes lists, search, ⌘K, a meeting, templates, Settings, first run).
- `src/components/optic`: `Panel`, `PanelHead`, `SectionMessage`, `PageHead`,
  `DataGrid`, `GlassDialog`, `ConfirmAction`, `Seg`, `Switch`, `Spinner`,
  `Btn`. The shadcn components in `src/components/ui` are restyled by
  `optic.css`, so a leftover one still matches. The app imports them from
  `@every-app/desktop-ui/optic`.
- Icons are Phosphor (`@phosphor-icons/react`), as in OpenSEO.

## Mac rules

1. **The window is Mac's.** Traffic lights, the hiddenInset title bar and its
   drag regions, the native menus and the title bar's Back stay. Anything
   clickable inside a drag region needs `no-drag`.
2. **The page sits in `ScreenBody`** (`src/screens/parts.tsx`): `.o-page` >
   `.o-scroll` > `.o-content`, with the page's title from `ScreenTitle`. The
   page owns its scroll.
3. **The floating recorder is always dark.** It floats over other apps, so
   `.o-pill` and `.o-pill-panel` set `color-scheme: dark`, which resolves every
   Optic token to its dark value. Check its text at 3:1 on its own face.
4. **Destructive actions sit behind ⋯** and confirm with `ConfirmAction`,
   naming the thing ("Delete “Weekly sync”?").
5. **No pill or badge for the normal state**; a status word with a dot
   (`.o-mac-ok`) when it needs saying at all.

## Checking a screen

Run the playground (`pnpm -C apps/desktop/ui playground`) and the design-pass
skill's check on the desktop sets before calling a screen done:

```sh
node .agents/skills/design-pass/scripts/check.mjs --set .agents/skills/design-pass/scripts/sets/desktop-survey.mjs \
  --base http://127.0.0.1:5188 --widths 720,1100 --focus [--only home] [--theme light]
```

`desktop-dialogs.mjs` opens the menus, popovers and confirmations. Add a
scene to `playground/scenes.tsx` and its id to `desktop-survey.mjs` for a new
state.
