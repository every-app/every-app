---
name: design-pass
description: Iterate on the design of one page, one workflow (onboarding, sign-in, a first run) or the whole app with screenshots, measurements and an independent critic, until it looks professionally designed and consistent. Use when asked to improve how a page looks or feels, polish a flow, do a design pass or design review, fix "lazy" empty states, or check a UI change against the design language.
metadata:
  internal: true
---

# Design pass

The loop is: shoot every state, look, measure, fix at the system level, shoot again, get an
independent critique, log it. Judge with the vocabulary and rules in
`docs/design/design-language.md`; Optic (`apps/every-app-gateway/src/client/components/optic/README.md`) says what
the parts are. Read both before the first round.

Most rules are already in the components (`SectionMessage size="page"`, `StartSteps`, `DataGrid`
`loading`, `GateFrame`, the lead tokens) and the measurable ones are checked by a script. For one
new or changed screen, build it from those parts and run the check (step 3); that is usually
enough. Run the whole loop for an audit of a page, a workflow or the app.

A pass has a **scope**: a page (`/admin/users`), a workflow (claim → first app → invite a
teammate) or the app. Name it, and name the one job a person comes to it for. Everything below
is per scope.

## 0. Run the Gateway with made-up data

A local Gateway on port 3261 (the scripts' default), never a live one:

1. In `apps/every-app-gateway`, a `.dev.vars` (gitignored) with `BETTER_AUTH_SECRET`, a JWT key
   pair (`JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY`), `GATEWAY_URL=http://localhost:3261`,
   `GATEWAY_DEPLOYMENT_MODE=self_hosted` and placeholder provider keys; then
   `pnpm db:migrate:local`.
2. `pnpm exec vite dev --port 3261 --strictPort`.
3. Shoot the first-run states now, before anyone exists: `node scripts/setup-link.mjs` prints the
   claim link; claim it as an owner with an `example.com` address.
4. `node scripts/seed-local.mjs --many` fills the workspace: made-up people
   (`<role>@example.com`), apps in every state, groups, connections, tokens, events. It prints
   each person's password.
5. Sign each role in once and save its storage state as `<dir>/<role>.json` (owner, admin,
   member). Every tool takes `--auth <dir>`; a shot's `as` picks the role (`"none"` is signed out).

Never screenshot real people or a real workspace. A layout that mishandles a long seeded name is
still a bug; the fake text is not.

## 1. List the states, then write a shot set

Draw the state matrix from the design language for the scope: first visit, setup, loading,
partial, error per section, out of credits, populated (typical, long text, one row, hundreds),
filtered to nothing, open menus and dialogs. Then put them in `.agents/skills/design-pass/scripts/sets/<scope>.mjs`:

```js
export default [
  {
    name: "admin-users",
    path: "/admin/users",
    full: true,
    run: async (page) => {
      /* type, click, open the menu: get the state on screen */
    },
  },
  { name: "member-home", path: "/", as: "member" },
];
```

Existing sets: `survey` (every page once, as each role and signed out) and `dialogs` (menus,
dialogs and sheets). Extend a set rather than shooting by hand, so the next round repeats it.

## 2. Shoot, sheet, look

```bash
node .agents/skills/design-pass/scripts/shoot.mjs --set .agents/skills/design-pass/scripts/sets/<scope>.mjs --auth ~/.cache/gateway-design/auth \
  --out ~/.cache/gateway-design/<round>   # 1280 and 390, dark and light by default
node .agents/skills/design-pass/scripts/sheet.mjs --dir ~/.cache/gateway-design/<round> --match "-1280-dark" --cols 3 --out sheet.png
node .agents/skills/design-pass/scripts/sheet.mjs --before r0/x.png --after r3/x.png --out pair.png
```

Phone widths shoot as a touch phone (coarse pointer), so touch-only rules show. Shots wait for
skeletons to clear; a shot that still shows a skeleton is a loading state, not the design. Look
at the sheet for consistency between pages, then open single shots at full size for detail.

## 3. Critique in the design language's words

One finding per problem: the files, what is wrong **measured** (px, contrast, count), the
principle or term it breaks, and the fix. "The stepper has a gulf of evaluation: four bars, no
labels" beats "progress is unclear". Run the check first; it measures the rules a screenshot can't
prove (sideways scroll, overflow past a panel, more than one primary, text off the shared edge,
layout shift while loading, Tab stops without a ring) and exits non-zero on a failure:

```bash
node .agents/skills/design-pass/scripts/check.mjs --set .agents/skills/design-pass/scripts/sets/<scope>.mjs \
  --auth ~/.cache/gateway-design/auth --focus [--widths 390,640,1280,1920] [--only name] [--theme light]
```

Then measure what it doesn't cover instead of eyeballing:

```bash
node .agents/skills/design-pass/scripts/probe.mjs --url <url> --width 390 --overflow          # anything past its panel
node .agents/skills/design-pass/scripts/probe.mjs --url <url> --eval "<js returning JSON>"      # x offsets, sizes, styles
node .agents/skills/design-pass/scripts/zoom.mjs --url <url> --selector ".o-panel" --out z.png  # 3x crop for 1–2px detail
node .agents/skills/design-pass/scripts/zoom.mjs ... --css ".x{gap:8px}" --out b.png            # quick A/B before editing
node .agents/skills/design-pass/scripts/film.mjs --url <url> --every 100 --for 3000 --out film   # frames while it loads
```

Check every round, both themes:

- **The page is named** in every state; setup screens render inside the page.
- **One primary action** per view. Squint: the single solid accent button is the next step.
- **One text edge per panel.** Rows with a leading icon use `--o-lead-ic` + `--o-lead-gap`, so
  titles, messages and steps start at pad + 32. Measure it with probe.
- **States are designed.** First-run pages use `SectionMessage size="page"`; an empty table is
  its section's message, with no ghost rows (loading ghosts are fine). Never the centred icon
  tile + bold line + grey line + button.
- **Salience is earned.** Accent, green and red mark only something to act on or a real change
  (zero movement is neutral). Chart series, rank bands included, keep distinct high-contrast hues,
  never a one-hue ramp, even for ordered data; check contrast with the `dataviz` skill's validator.
- **Phones**: nothing past its panel (`--overflow`), search tools on their own line, long labels
  truncate.
- **Nothing moves when data lands.** `check.mjs` reports layout shift with what moved and by how
  much ("section.o-panel ↓96"); `film.mjs` shows how. A table's skeleton is `DataTable` with
  `isLoading`; a section that may appear holds its place; a query that decides whether a panel
  exists is waited for before the page shows.
- **Copy**: information scent (labels say where they go), no text that refers to something not on
  screen, orphans fixed with `text-wrap: pretty` (`balance` for two-line small print).

## 4. Fix at the lowest level that fixes every instance

Order: a token (`optic.css` `:root`), then a shared component (`SectionMessage`, `StartSteps`,
`DataTable`, `Section`, `Panel`, `btnClass`, the shadcn components Optic restyles), then the area stylesheet, then the page. When two
pages hand-build the same thing, move it into Optic and document it in its README, so the next
screen gets it for free. One fix in `SectionMessage`
reached 37 files; a page-level patch would have made 37 more patterns. Typecheck while editing
(`pnpm -C apps/every-app-gateway types:check`).

Gotchas met before:

- `light-dark()` takes colours only. For a shadow or layout difference per theme, select on
  `[data-theme="everyapp"]` (light) / `[data-theme="everyapp-dark"]`, or put `light-dark()` on the
  colour inside the shadow.
- A flex child that should shrink needs `min-width: 0` on every level, down to the text that
  truncates.
- An error code mapped to a generic message ("Please check your input") can land where there is no
  input. Check what the user did before showing a message that blames them.
- Before "fixing" odd data, check whether the seed caused it (an app that can't open locally, a
  count from seeded rows). Note it instead.
- Copy changes are product decisions: make them, and list them for the owner to approve.
- A shot set's `run` is called with more than the page; wrap helpers (`(page) => fn(page)`) so an
  extra argument doesn't land in a parameter with a default.
- An absolutely positioned pseudo-element (the 44px touch hit area) still counts as scrollable
  overflow: at the end of a table row it made phones scroll 2px sideways. `findOverflow` misses
  pseudo-elements; the page-scroll line in `check.mjs` catches it.
- On phones the sidebar is a drawer: open it (`Toggle sidebar`) before shooting its menus.
- Every Gateway table renders twice (the table, and cards under `md`): pick controls with
  `locator("visible=true")`.
- The app shell scrolls inside itself: a `full: true` shot grows the window to the inner
  scroller, so a full-page shot isn't just the first screen.
- A critic working from shots taken mid-load reviews skeletons. Shots wait for `.o-skeleton`,
  `.o-ghost` and `[aria-busy]` to clear; still check the timestamps before handing a folder over.

## 5. Reshoot, compare, repeat

Shoot the same set into the next round's folder, build before/after pairs, and look again. A
round ends when the shots show nothing a careful designer would flag at 1280 and 390 in both
themes.

## 6. Get an independent critic

After a round that changed a lot, start a fresh agent (not one that saw your reasoning) with only:
the design language, the round's shot folder, the previous critique, and the log's last round. Ask
for a table of the previous findings (fixed / partly / not fixed with evidence), at most 15 new
ranked findings with measurements and fixes, and up to five things to keep. It writes
`critique/r<N>.md` and edits no code. Act on it, then verify each fix in the next shots. Disagree
in the log when a finding is wrong (seed artefact, a rule that doesn't apply).

## 7. Log every round

Append to the pass's log (`~/.cache/gateway-design/LOG.md` or next to the shots): per round, what
changed, the principle behind it, and the commit. Commit once per round with a message that names
the changes. Add a line to "Decisions on record" in the design language when a round settles a
pattern others must follow.

## 8. Hand over

- A draft PR, never merged without the design owner's sign-off. The body lists, per page, what
  changed for users, and the copy changes to approve.
- A review page: before beside after at 1280 dark (and 390 where the phone changed), at most three
  bullets each, then what was not checked.
- Typecheck, `pnpm format:check` and `pnpm knip` in the Gateway, and one scoped test run for files with tests.
