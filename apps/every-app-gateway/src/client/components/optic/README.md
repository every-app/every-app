# Optic: the Gateway's interface

> Copied from OpenSEO (every-app/private-open-seo) at
> bc69d61b17e9894445cfccedd7fc14d402431b32, plus two fixes not yet in OpenSEO
> (light `--o-slab-solid` #ffffff; phone drawer border colour); keep in step
> with it. OpenSEO's
> `src/client/components/optic/README.md` and
> `docs/maintainers/design-language.md` are the source; this copy keeps their
> rules word for word and only maps them onto the Gateway's files. Gateway
> changes to the copied CSS and components are marked `Gateway:`.

Optic is the finish the whole Gateway wears (the same finish, type and
accent as OpenSEO, so every Every App app looks like one product), plus the
components and rules that make pages feel like one product. The Gateway keeps
its own name and mark; everything else matches OpenSEO.

## What it should feel like

A calm, precise work tool. The page is a canvas inset from the sidebar's
ground, and panels on it are flat: a face one step up and a hairline, no sheen.
In dark the step is bigger, with a lit top edge and a soft shadow, so panels
part from the canvas. The glass is kept for what is chosen or floats: glass
lozenges for the selected tab or segment, a glass strip for the focused row,
and frosted glass for the search bar, tips, menus and dialogs. Nothing
refracts: frost is one blur and one tint from edge to edge, with a lit rim
(`o-lens`). The material is there, but craft comes first: nothing collides,
nothing jumps, every edge lines up. Judge dark mode at 2x first,
because flaws show most there.

## Rules the owner has called out (do not repeat these mistakes)

1. **No layout shift while editing.** Controls that change what a table shows
   (filters, sliders, toggles inside a sheet) edit a draft. The table updates
   when the sheet is applied or closed, with a live count on the apply button
   ("Show 25 of 149 keywords").
2. **Hints and notes keep their spacing.** A hint under a field sits 10px below
   it, aligned with the field's text, never jammed against it. Margins on `p`
   must not be wiped by resets.
3. **Inline controls are centred and never doubled up.** A clear button sits on
   the field's vertical centre; once a value is chosen it replaces the chevron
   instead of sitting after it.
4. **Every column earns its place.** Drop columns that repeat what the page
   already shows elsewhere or that add noise (the 12-month sparkline was cut).
5. **The page title and the search bar are one composition.** Title (and open
   searches as tabs) on one row; the search bar spans the full content width
   below it, aligned with the panels.
6. **Selection fills its container.** A selected row is a flush strip with a
   2px leading edge; the selected segment is a glass lozenge inside its
   container's padding. The current sidebar row is a flat fill with the icon
   in the accent, and the page's title names the same view.
7. **Nothing covers content at rest.** The selection bar lives in a dock that
   opens below the scroll area only while rows are selected.
8. **Text is never in `--o-ink-4`.** That shade is for decoration only;
   secondary text is `--o-ink-2`, tertiary `--o-ink-3`.
9. **One job, one progress sign.** A running job (a check, a run, a crawl)
   shows its progress once: a `JobMeter` in the place of the button that
   started it. Everything else waits quietly (dashes, small pending dots,
   "Not searched yet") and fills in place as results land. No spinner per
   cell, pin or panel, and no banner repeating the meter.
10. **The way back leads the title row.** A page inside an area (one audit,
    one business, one report) uses `PageHead` with `parent`: "Site Audit ›
    openseo.so". The parent link sits where the area's title sat on the page
    you came from. Never a back button among the actions or a small link
    above the title. Actions on the right act on the object only.
11. **A skeleton is the thing it stands for.** Loading shows the real
    component with ghost content (`DataGrid` with `loading`), and a section
    that will appear holds its place. A list that usually starts empty loads
    as its empty message's shape (`GhostMessage` in the workspace layout).
    When a query decides whether a panel exists at all, the page waits for it
    rather than reflowing when it lands.
    `check.mjs` measures this: nothing may move once the page has painted.
12. **One shape for first runs and setup screens.** `Panel` +
    `SectionMessage size="page"`: an inline icon, the title, a sentence or
    two, then the action on the text edge, and `StartSteps` when the feature
    takes a few steps. No centred icon tiles, no centred art. A setup screen
    renders inside its page, under the page's title (`GateFrame`).
13. **Text shares one edge.** In a panel, text starts at the pad; after a
    leading icon it starts at pad + `--o-lead-ic` + `--o-lead-gap` (32px).
    Heads, messages, steps, tiles and list rows all use the lead box, so the
    edges line up down the page. A `SectionMessage` brings its own padding:
    put it straight in a panel or a flush body, never inside another pad.
    Above the panels, the page title, breadcrumb, actions and view tabs sit
    flush with the panels' outer edges (full content width).
14. **One primary button per view.** The next step is primary; every other
    action is secondary or quiet. A dialog is its own view.

## Tokens and classes

All styling is in `src/client/styles/optic.css` and `src/client/styles/optic/*.css`
(copied from OpenSEO), active under `html[data-finish="optic"]`, which
`OpticFinish` sets in the app shell and on every page outside it. Use the
tokens, never raw colours:

- Space: 4px scale. Gutter 24, gap between panels 16, panel padding 20, cell 12.
- Radii: panels 14 (`--o-r-panel`), controls 9 (`--o-r-ctl`), small 6, tick 4.
  Nested radii are concentric.
- Type: Instrument Sans (`public/fonts`, preloaded in `__root.tsx`), one scale:
  12 (labels, hints), 13 (body), 15 (panel titles, inputs), 20 (object
  titles), 24 (page titles, big numbers).
- Ink: `--o-ink` primary, `--o-ink-2` secondary, `--o-ink-3` tertiary.
- Surfaces: `--o-ground` (sidebar) < `--o-canvas` (the page) < `--o-slab`
  (flat panels, edged with `--o-slab-edge`; in dark also `--o-slab-lip` and
  `--o-slab-shade`). Glass faces above them:
  `--o-raised` (buttons, chips) < `--o-bar-face` (search, bands) <
  `--o-float-face` (menus, dialogs).
- One accent (`--o-accent`, OpenSEO's blue), plus semantic good/warn/bad/info.

Shared shadcn popovers, menus, comboboxes, selects, tooltips, dialogs, alert
dialogs, sheets and toasts are restyled as glass automatically, and the shadcn
`Button` maps its variants onto the Optic buttons. Prefer them over custom
popups. Shared form fields get the Optic well by default.

Icons are Phosphor (`@phosphor-icons/react`), bold, as in OpenSEO; brand logos
(`ProviderIcon`) stay on `react-icons`.

## Components (`@/client/components/optic`)

| Need                                                | Use                                                                    |
| --------------------------------------------------- | ---------------------------------------------------------------------- |
| Page scroll and title                               | `PageFrame`, `PageHead` (via `Page`, `PageHeader` in `PageHeader.tsx`) |
| A Manage workspace or Your connections page         | `WorkspacePage`, `NavSeg` (`optic/workspace`)                          |
| A panel with its head (title, count, hint, actions) | `Section` (`optic/workspace`), or `Panel`, `PanelHead`                 |
| A setting: name and description left, control right | `Row` (`optic/workspace`)                                              |
| Empty, error, waiting, done                         | `SectionMessage` (`tone`: ok, warn, bad)                               |
| First visit: what it does and the first action      | `Panel` + `SectionMessage size="page"`                                 |
| The steps a feature takes, under that message       | `StartSteps`                                                           |
| Any table                                           | `DataTable` (`components/table`), drawn as an Optic table              |
| A list while it loads that usually starts empty     | `GhostMessage` (`optic/workspace`)                                     |
| A dialog: a short form or a guided step             | `GlassDialog`, or the shadcn `Dialog`                                  |
| Asking before a destructive action                  | `ConfirmAction`, or `ConfirmDialog`                                    |
| A button with a pending state                       | `Btn` (`btnClass` for a link)                                          |
| Copy text                                           | `CopyButton`                                                           |
| Segmented control with a sliding lozenge            | `Seg`                                                                  |
| Checkbox, switch, spinner                           | `Checkbox`, `Switch`, `Spinner`                                        |
| Numbers                                             | `fmtInt`, `fmtCompact`, `fmtDecimal`                                   |

Buttons are plain elements with classes: `o-btn` plus `o-btn-primary` (one per
view), `o-btn-secondary`, `o-btn-quiet`; sizes `o-sm` (28px), default (32px),
`o-lg` (40px); `o-icon-btn` for square icon buttons. `o-btn-danger` (red text)
opens a destructive confirmation and `o-btn-destroy` (solid red) confirms it.

## Page anatomy

```
PageFrame
  head: PageHead            title, description, actions (scrolls away)
  children: panels          summary first, then the main table or list
```

Summary before detail: open each page with what matters, then the evidence.
Every list ends in an action. Destructive actions sit in the row's ⋯ menu and
ask first, naming the thing.

## States: enumerate them, then screenshot every one

Before calling a page done, list its states and capture each in dark at 2x,
then light. At minimum:

- First visit / empty (no data yet, nothing searched, feature not set up)
- Loading (first load), and loading more / refetching with data on screen
- Partial (part of the page has data, part is still coming)
- Error per section (and out of credits where a call is paid), with data kept
  on screen when a refetch fails
- Populated with typical data, with very long text (long keyword, long URL,
  long project name), with one row, with hundreds of rows
- Filtered, filtered to nothing, sorted each way, paged
- Hover, focus (keyboard), selected, current row
- Every menu, popover, combobox, dialog and toast open
- Widths 1920, 1280, 640 (a laptop at 200% zoom) and 390; dark and light

Look at every image. Hunt for 1–2px misalignments, controls not on the same
centre line, doubled icons, cramped hints, text in the wrong shade, layout that
jumps when something changes, wrapping at narrow widths, and anything covered.

## Check before you ship

`node .agents/skills/design-pass/scripts/check.mjs --set .agents/skills/design-pass/scripts/sets/survey.mjs --auth ~/.cache/gateway-design/auth --focus`
(with a seeded local Gateway on :3261; the design-pass skill says how) checks
every page at 390 and 1280 for the rules a screenshot can't prove: the page
scrolling sideways, anything sticking out of its panel, more than one primary
button, panel text off the shared edge, layout shift while data loads, and Tab
stops without a focus ring. Add your page to a shot set
(`.agents/skills/design-pass/scripts/sets/`) and run it on that set with
`--only`. It exits non-zero on a failure.

A full design pass (screenshots of every state, an independent critique, the
fixes) is the `design-pass` skill; the vocabulary and the decisions on record
are in `docs/design/design-language.md`.
