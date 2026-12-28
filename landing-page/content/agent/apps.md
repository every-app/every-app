---
title: The open apps
description: The open source apps EveryApp publishes, for an agent installing one for a person. Each app's id, repository, what it needs set, its public routes, who can open it, and whether it needs R2.
---

These apps run behind a Gateway as the person's own. The user page for each is under [/docs/apps](/docs/apps).

## Installing one

1. `everyapp install <repository URL> --json`, from any directory. It deploys the repository's latest release and registers the app under its id. `R2_NOT_ENABLED`: the person enables R2 once in the Cloudflare dashboard, then rerun. For `NO_RELEASE` or `RELEASE_INVALID` naming an older everyapp, ask the maintainer to [publish a new release](/docs/agent/deploy#releases).
2. `everyapp configure <id>`: asks for every setting the app's manifest declares that isn't set, Gateway keys and the app's own, each where it belongs. `everyapp secret list <id>` shows exactly what the deployed manifest declares and what's set. [secrets](/docs/agent/secrets)
3. `everyapp status --json`: the app leaves **Needs setup** once its required settings are set.
4. To update, run `install` again with the repository URL, which takes the latest release (a `/releases/tag/<tag>` URL, as Explore gives for community apps, installs that tag again). It deploys over the app with the same id and [keeps what a redeploy keeps](/docs/agent/deploy#what-a-redeploy-keeps): the address, data, secrets, settings and who can open it. Before it migrates an existing D1 database it saves a restore point (`everyapp db restore <id>`); for Postgres, the way back is the database provider's backups. If the person deployed their own changed copy of the app, `install` replaces that code without asking, so ask them first.

A Gateway key serves every app that lists it: one `OPENROUTER_API_KEY` or `EMAIL_FROM` covers them all. Each key has a setup guide ([setup/openrouter](/docs/agent/setup/openrouter), [setup/dataforseo](/docs/agent/setup/dataforseo), [setup/context](/docs/agent/setup/context), [setup/email](/docs/agent/setup/email), [setup/google](/docs/agent/setup/google), [setup/microsoft-365](/docs/agent/setup/microsoft-365)).

| id | Name | Repository | R2 | Who opens it after install |
|---|---|---|---|---|
| `openseo` | OpenSEO | https://github.com/every-app/open-seo | yes | every member |
| `crm` | OpenCRM | https://github.com/every-app/open-crm | yes | every member |
| `openhawk` | OpenHawk | https://github.com/every-app/openhawk | yes | owners and admins |
| `scribe` | OpenScribe | https://github.com/every-app/open-scribe | yes | every member |
| `analytics` | OpenAnalytics | https://github.com/every-app/open-analytics | no | every member |
| `openmail` | OpenMail | https://github.com/every-app/open-mail | yes | every member |
| `repolens` | RepoLens | not public yet | no | owners and admins |

## OpenSEO (`openseo`)

Keyword research, rank tracking and site audits. It needs an AI key (OpenRouter) and SEO data from either `DATAFORSEO_API_KEY` (the value is `login:password` from the DataForSEO dashboard) or a treg team token (`everyapp provider add treg`). Context.dev (JavaScript-heavy pages) and Google (Search Console and GA4, connected per person) are optional. No public routes. Its tools are served on the Gateway's `/mcp` as `openseo_<tool>`.

## OpenCRM (`crm`)

Companies, contacts and deals, with mail, meetings and website visits filed on them. Nothing is required to open it. Optional: Google Workspace and Microsoft 365 clients so members can connect their mail and calendar (read only), with the app's own `TOKEN_ENCRYPTION_KEY` (32+ random characters) set before anyone connects, and Context.dev or treg (`everyapp provider add treg`) to enrich the contacts and companies a member selects. Public routes `GET /t/*` and `POST /t/e` serve website tracking on the organization's own site.

## OpenHawk (`openhawk`)

Product analytics, session replays and error tracking, compatible with the PostHog SDKs and API. Nothing is required in `configure`, but the install differs from the other apps:

- **It needs a Cloudflare API token.** The Cloudflare login can't create the keys OpenHawk uses, so the install stops with `CF_AUTH`. The person creates the token from the link in [OpenHawk's self-hosting guide](https://github.com/every-app/openhawk/blob/main/docs/self-hosting.md) and sets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the terminal the command runs in.
- **It needs everyapp 0.5.2 or newer.** An older one refuses the release with `RELEASE_INVALID`. Update the CLI instead of asking for a new release.
- **It asks to allow a key.** With `--json` it stops with `CONFIRMATION_REQUIRED`. Tell the person that the key can change the data catalogs of every app in the account, and run the supplied `rerun` (`--allow-account-wide-key`) only if they agree. [Pipelines](/docs/agent/deploy#pipelines)
- **The browser installer refuses it.** Use the CLI, for updates too.
- **Only owners and admins open it at first.** An admin gives others access in Settings → Installed apps.

For more than 5 million events a month, the person installs it from a clone [with PlanetScale](https://github.com/every-app/openhawk/blob/main/docs/self-hosting-with-planetscale.md) instead, and updates it from that clone. Never run `install` over a PlanetScale install: the release uses D1. Public routes take events and recordings from the PostHog SDKs (`/e`, `/i/**`, `/batch`, `/s`, `/capture`, `/track`, `/engage`, `/flags`, `/flags/definitions`, `/decide`, `/array/*/config*`, `/static/**`), and `/api/**` answers calls that carry a personal API key.

## OpenScribe (`scribe`)

AI meeting notes for Mac. In the app it is called Scribe, and its id is `scribe` (it was `talk`, which a Gateway that had it keeps serving). It needs an OpenAI key (`OPENAI_API_KEY`): it transcribes meetings and writes the notes. Google Calendar (`google-workspace`, `calendar.readonly`, connected per person) is optional, for meeting reminders. Meetings are recorded by Every App for Mac, which signs in with the Gateway's address or the app's URL (`https://scribe.<app base domain>`, or `https://talk.<app base domain>` on a Gateway that has it under the old id) and calls its bearer route `/api/v1/**`; `GET /s/:token` serves a shared meeting page.

## OpenAnalytics (`analytics`)

Web analytics on your own Cloudflare account, with no cookies. Nothing to set: the deploy generates the app's own `MAIN_SECRET` (changing it later splits visitor counts). The Gateway's sender (`EMAIL_FROM`) is optional, for emailed reports. Public routes serve the tracking script (`GET /script.js`), the collector (`POST /collect`) and shared dashboards (`/share/**`). The snippet is `<script defer src="https://analytics.<app base domain>/script.js?siteId=<id>"></script>`.

## OpenMail (`openmail`)

An email inbox with an AI assistant. It needs the workspace's default AI model and the Gateway's sender. After installing:

```sh
everyapp configure openmail
everyapp email set --sender '*@example.com' --inbound '*@example.com'
```

The second command routes the domain's mail to the app (a `*@` catch-all only on a zone's apex) and offers to turn Email Routing on. Each sending domain must be onboarded to Email Sending. [email](/docs/agent/email)

## RepoLens (`repolens`)

Keeps the GitHub traffic history GitHub drops after 14 days. Its repository isn't public yet: someone with access clones it, runs `pnpm install` and `everyapp deploy` in it, then `everyapp configure repolens`. It needs the app's own `GITHUB_TOKEN` (repo scope, or fine-grained Administration, Contents and Metadata read). Public route `GET /badge/*/*.svg`. It captures every six hours. A fresh install opens to the deployer, owners and admins; grant others in Settings → Installed apps.
