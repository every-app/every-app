# EveryApp Demo

This standalone demo shows how the OpenSEO team uses EveryApp. The site is openseo.so. The contacts, outreach, meetings, links, traffic and rankings are fictional. No production data is loaded. The root URL opens the launcher with 12 apps. The Demo badge switches it to 24. Use the app name to switch apps. The Demo badge opens appearance settings and lets you replay the introduction. Reset demo restores the original workspace in all tabs on the same origin.

The [replay link](http://127.0.0.1:4821/#/intro) always opens the introduction without resetting the workspace. The four-step introduction covers the starter apps, customizing an existing app or building a new one, hosting and team access, and connecting a coding agent through MCP. A modal sits over the Gateway. Next, Back and the four progress bars move between topics. Open Gateway, Skip intro or Escape dismiss it. Setup instructions are on the last step.

**Set up EveryApp** on the last intro step opens the [quick start](https://everyapp.com/docs/quickstart) in a new tab.

## Design the launcher

This branch is for trying designs of the launcher, the page that opens first.

| To change                                      | Edit                                                                                                  |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| The page: title, search, grid and list         | `Library` in `src/ui/Gateway.tsx`                                                                     |
| An app's card                                  | `Tile` in `src/ui/Gateway.tsx`, styles in `src/ui/gateway.css`                                        |
| The sidebar                                    | `src/ui/navigation.tsx`, `src/ui/Shell.tsx` and `src/ui/shell.css`                                    |
| The added apps' names, descriptions and states | `src/data/moreApps.ts`                                                                                |
| Their icons                                    | `src/ui/app-icons`                                                                                    |
| Colors, type and shared components             | `../every-app-gateway/src/client/styles/optic` and `../every-app-gateway/src/client/components/optic` |

OpenAnalytics, OpenCRM, OpenMail, OpenScribe and OpenSEO have working screens. The other apps only fill out the launcher and open a placeholder. The icons don't match each other on purpose: people install apps from different makers and build their own. In the 24-app workspace, Invoices needs setup, Price Watch is deploying, Receipts is paused at its monthly cap and one app has a long name.

The cards are a copy of the real dashboard's (`../every-app-gateway/src/client/components/AppListItem.tsx`). The colors and components are shared with it, so a change to those files also changes the product.

## Run locally

From the Every App checkout root with the workspace dependencies installed, run the following on a Mac.

```fish
pnpm -C apps/demo dev
```

Open [the development server](http://127.0.0.1:4822/). It runs Vite with hot reload. The app imports components from the Gateway and desktop UI packages in this checkout. A filtered install should include `@every-app/demo...` and `every-app-gateway...`. The desktop app, a running Gateway, credentials and sibling product checkouts are unnecessary.

To try the static build with the network policy enabled, run these commands and open [the preview](http://127.0.0.1:4821/).

```fish
pnpm -C apps/demo build
pnpm -C apps/demo preview
```

Both servers listen on loopback. Vite exits if the chosen port is already occupied. The static files live in `apps/demo/dist`. Hash routes work without a server router.

## Explore

Start with the question in Mara’s email. Should her roundup link to the homepage or to a tool?

- **OpenMail** — Open “Which link for our free SEO tools roundup?” and review the suggested reply. Follow the meeting and contact links. Sending only adds a message to the demo mailbox.
- **OpenScribe** — Check the notes from Stack Weekly. Mara’s readers want to see who links to their site. The roundup goes live Tuesday. Try taking notes in the next traffic review and editing the simulated summary.
- **OpenCRM** — Find Mara on the Backlink outreach list. Check the stage of her roundup, add a follow-up or try **Customize with AI** to put overdue tasks first.
- **OpenAnalytics** — Open the Blue Hour referrals report to see how an existing link brings people to the backlink checker. Filter traffic by page or channel and follow the link to search data.
- **OpenSEO** — Explore the self-hosted app with openseo.so as its project. Review the Blue Hour link, track “backlink checker” or draft a brief. OpenSEO and OpenAnalytics use the same example data.
- **Build your own** — Choose the page to pitch and a reminder interval. Preview the Link tracker, add it to the workspace and prepare a pitch for Stack Weekly. Review the matching draft and CRM task. Mark the link live to update the deal and complete the follow-up.

## Explore settings

The launcher shows **All apps**, **App directory** and **Pinned**. Choose **Settings** near the bottom of its sidebar to open the workspace owner’s settings. On a phone, open the drawer from the top left. **Back to apps** restores the launcher. The demo follows the Gateway sidebar in changes #1282 and #1283.

- **Personal** includes linked accounts, agents, devices and access tokens. Open the Google Calendar details, remove OpenScribe’s access, then reconnect from Settings. The count in the sidebar clears and upcoming meetings return.
- **MCP examples** include Context, ElevenLabs, PostHog and Stripe. Inspect their simulated permissions in Linked accounts, or open **Installed apps → MCP apps → Use from your agent** for a sample question and answer.
- **Workspace** includes General, Members, Groups, Sign-in, Installed apps, Integrations, Usage & limits and Activity log. Integrations includes Providers, Member accounts and Event subscriptions. Try renaming the workspace, assigning an app to a group, setting a cap or filtering the audit history.
- **App settings** are separate. Turn Deals off and back on in CRM, edit a signature and try an incoming email in Mail, or run Scribe’s sample audio check. Open Site settings in Analytics to preview a dashboard. In SEO, the project menu opens General and Integrations. The Settings link opens personal preferences.
- **Gateway settings** is also in the account menu inside each app. Changes to the workspace, connected accounts, theme and site name carry across the demo. An older demo workspace is upgraded in place.

## Boundaries

The launcher and app shell use Gateway and Optic components. OpenScribe renders the Mac app’s React screens with browser data. The demo uses OpenMail’s search parser, OpenAnalytics reporting patterns and OpenSEO dashboard components and charts. Open **Demo → Software licenses** for the upstream notices. The Every App license comes from the repository root. The files in `licenses/` preserve the separate MIT notices from OpenAnalytics, OpenCRM and OpenSEO and the Apache 2.0 terms from OpenMail. The demo includes the parser’s Cloudflare copyright and marks its adaptation. The product views cover selected workflows. AI suggestions, app changes, search data, calls, sharing and integrations are deterministic simulations.

Changes live under `everyapp-demo:openseo:v1` in browser storage. The previous coffee workspace stays in its own key. The OpenSEO demo starts fresh and never imports or clears that workspace. If storage is unavailable, the current tab keeps its state until reload. Use fictional details only. The static build loads scripts, fonts and images locally. Its content security policy blocks form submissions and limits connections to the OpenAnalytics collection endpoint. The preview disables microphone, camera, screen capture and location access.

Settings show one fictional owner’s view. Provider setup, invitation links and access tokens use browser-only previews. No working credentials are created. Caps, role changes and audit entries illustrate configuration and do not control a live service. Mac permissions, startup, dictation, downloads and system shortcuts are simulated. Traffic and rankings are fixed examples. Removing a mailbox, site or project hides its sample data until restored.

## Demo usage

Only https://demo.everyapp.com reports usage to the separate EveryApp Demo site in OpenAnalytics. The fictional OpenAnalytics app inside the demo still runs locally. Do Not Track and Global Privacy Control disable reporting. A blocked collector does not interrupt the demo.

Each page load starts a fresh random visit ID. We post a page view for `/` and count each distinct milestone once per load, including across resets. The only referral reported is whether the visitor arrived from everyapp.com. We omit cookies, URL parameters, fragments, record IDs, form values, search terms and workspace contents. The collector receives normal HTTP request metadata.

- `intro_step` counts each screen by number. `intro_completed` means Open Gateway was clicked. Escape and Skip intro count as `intro_skipped`.
- `app_opened` identifies each distinct app by its built-in ID. `second_app_opened` marks the first switch to a different app.
- `demo_action` counts selected interactions such as opening an email from the inbox, opening a CRM row or meeting, choosing a saved report, checking backlinks, searching keywords, building a tracker or preparing a pitch. `demo_reset` counts confirmed resets.
- `setup_interest` counts the intro’s setup link. This measures interest only. Installation happens outside the demo.

## Verify

Run these commands from the repository root after building the demo. The usage test serves the compiled files in an isolated browser and intercepts every request, including simulated production traffic. The last two commands also need a running static preview and Playwright browsers. The browser test runs in new, isolated contexts, rejects unexpected requests and fails on browser errors or attempts to access recording devices, unexpected clipboard writes or service workers.

```fish
pnpm -C apps/demo types:check
pnpm -C apps/demo format:check
pnpm -C apps/demo test
node apps/demo/tests/usage.mjs
pnpm -C apps/demo test:browser
node .agents/skills/design-pass/scripts/check.mjs --base http://127.0.0.1:4821 --set apps/demo/tests/screens.mjs --widths 390,640,1280,1920 --theme light --focus
```

Repeat the layout check with `--theme dark`. The browser suite accepts `desktop`, `phone` and `webkit` as optional run names.

| Setting                | Purpose                                                  |
| ---------------------- | -------------------------------------------------------- |
| `DEMO_PROOF`           | Save browser screenshots in this directory.              |
| `DEMO_PREVIEW`         | Test another loopback or private tailnet preview.        |
| `DEMO_WEBKIT_PATH`     | Use an existing Playwright WebKit launcher.              |
| `DEMO_MOTION=1`        | Run with animations enabled. The default reduces motion. |
| `DEMO_SETTINGS_ONLY=1` | Check the Gateway and app settings journeys only.        |
| `DEMO_APPS_ONLY=1`     | Check the app settings journey only.                     |
