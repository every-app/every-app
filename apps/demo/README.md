# EveryApp Demo

This is a standalone browser simulation of Finch & Fern Coffee, a fictional roaster. Open the root URL for the introduction, or skip straight to any app. Use the app name to switch apps. The Demo badge opens appearance settings and lets you replay the introduction. Reset demo restores the original workspace in all tabs on the same origin.

The [replay link](http://127.0.0.1:4821/#/intro) always opens the introduction without resetting the workspace. The four-step introduction covers the starter apps, customizing an existing app or building a new one, hosting and team access, and connecting a coding agent through MCP. A modal sits over the Gateway. Next, Back and the four progress bars move between topics. Open Gateway, Skip intro or Escape dismiss it. Setup instructions are available on the last step and in the Gateway.

**Set up EveryApp** on the last intro step and **Quick start guide** in the workspace open the [quick start](https://everyapp.com/docs/quickstart) in a new tab. **Copy prompt** copies the same text as the homepage, imported at build time from `landing-page/content/docs/setup-prompt.txt`. It never runs the prompt. You can read the full prompt in the guide or select it manually if clipboard access is blocked. Pasting it into a coding agent outside the demo starts a separate setup conversation. The current prompt asks about installing four of the five demo apps. It leaves out OpenMail.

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

- **OpenMail** — Open Mara’s email about the second café. Review her earlier messages, jump to the meeting notes or her contact, and edit a suggested reply. Send only adds a message to the demo mailbox.
- **OpenScribe** — Take notes on an upcoming call. Follow the sample transcript while typing, then stop to see an editable summary. Search meetings, group notes in folders or change templates.
- **OpenCRM** — Add a follow-up, update a deal and try **Customize with AI** in Deals. Preview the next task under each open deal and optionally put overdue follow-ups first. Complete a task to see the order change.
- **OpenAnalytics** — Filter traffic to the wholesale page, change the date range and save a report. Follow the link to the searches behind those visits.
- **OpenSEO** — Research a phrase, track its rank, review opportunities or save a content brief. Both reporting apps use the same fictional site and traffic data.
- **Build your own** — Choose a roast, follow-up interval and draft preference. Preview the sample queue from open wholesale deals and add the tracker to the workspace. Marking a sample sent updates the contact in OpenCRM and can schedule a follow-up and prepare a draft in OpenMail. Marking it tasted completes that follow-up.

## Explore settings

The launcher shows **All apps**, **App directory** and **Pinned**. Choose **Settings** near the bottom of its sidebar to open the workspace owner’s settings. On a phone, open the drawer from the top left. **Back to apps** restores the launcher. The demo follows the Gateway sidebar in changes #1282 and #1283.

- **Personal** includes linked accounts, agents, devices and access tokens. Open the Google Calendar details, remove OpenScribe’s access, then reconnect from Settings. The count in the sidebar clears and upcoming meetings return.
- **MCP examples** include Context, ElevenLabs, PostHog and Stripe. Inspect their simulated permissions in Linked accounts, or open **Installed apps → MCP apps → Use from your agent** for a sample question and answer.
- **Workspace** includes General, Members, Groups, Sign-in, Installed apps, Integrations, Usage & limits and Activity log. Integrations includes Providers, Member accounts and Event subscriptions. Try renaming the workspace, assigning an app to a group, setting a cap or filtering the audit history.
- **App settings** are separate. Turn Deals off and back on in CRM, edit a signature and try an incoming email in Mail, or run Scribe’s sample audio check. Open Site settings in Analytics to preview a dashboard. In SEO, the project menu opens General and Integrations. The Settings link opens personal preferences.
- **Gateway settings** is also in the account menu inside each app. Changes to the workspace, connected accounts, theme and site name carry across the demo. An older demo workspace is upgraded in place.

## Boundaries

The launcher and app shell use Gateway and Optic components. OpenScribe renders the Mac app’s React screens with browser data. The demo uses OpenMail’s search parser, OpenAnalytics reporting patterns and OpenSEO dashboard components and charts. Open **Demo → Software licenses** for the upstream notices. The Every App license comes from the repository root. The files in `licenses/` preserve the separate MIT notices from OpenAnalytics, OpenCRM and OpenSEO and the Apache 2.0 terms from OpenMail. The demo includes the parser’s Cloudflare copyright and marks its adaptation. The product views cover selected workflows. AI suggestions, app changes, search data, calls, sharing and integrations are deterministic simulations.

All changes live under `everyapp-demo:v3` in browser storage. If storage is unavailable, the current tab keeps its state until reload. Use fictional details only. The static build loads scripts, fonts and images locally and blocks network connections and form submissions through a content security policy. The preview disables microphone, camera, screen capture and location access. There is no backend or live service client.

Settings show one fictional owner’s view. Provider setup, invitation links and access tokens use browser-only previews. No working credentials are created. Caps, role changes and audit entries illustrate configuration and do not control a live service. Mac permissions, startup, dictation, downloads and system shortcuts are simulated. Traffic and rankings are fixed examples. Removing a mailbox, site or project hides its sample data until restored.

## Verify

Run the first three commands from the repository root. The last two also need a running static preview and Playwright browsers. The browser test runs in new, isolated contexts, rejects unexpected requests and fails on browser errors or attempts to access recording devices, unexpected clipboard writes or service workers. The setup test intercepts the explicit copy, checks the whole prompt against the homepage file and simulates denied access.

```fish
pnpm -C apps/demo types:check
pnpm -C apps/demo format:check
pnpm -C apps/demo test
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
