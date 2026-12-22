---
title: Everything a Gateway offers
description: "The page an agent reads to make the most of a Gateway for a person: apps and MCP apps, the one MCP address, Settings page by page, every CLI command by job, what to suggest next, and which other MCP servers to recommend."
---

## The shape

- **The Gateway**: the sign-in, the app launcher, **Settings** and the one MCP address `https://<gateway>/mcp`. Its state is a D1 database in the person's Cloudflare account. Setup, deploys, settings and status work under the Cloudflare login; the admin commands (`workspace`, `events`, `ai show|default`, `call`) call the Gateway's own tools as the signed-in person ([workspace](/docs/agent/workspace)). `everyapp status --json` is the one state query.
- **Apps**: each is its own Worker on `<app>.<app base domain>`, built from its `everyapp.config.ts` ([manifest](/docs/agent/manifest)) by `everyapp deploy`, or installed from a release with `everyapp install <GitHub URL>` ([deploy](/docs/agent/deploy)). An app gets only what its manifest declares, and every route is private unless listed under `public`. Build one with [Build an app](/docs/agent/build).
- **MCP apps**: tools the Gateway offers AI clients with no page and no Worker. DataForSEO is built in (`everyapp mcp on dataforseo`), and any MCP server can be added by URL (`everyapp mcp add <url>`). They're listed under "MCP apps" in Settings → Installed apps, not on the launcher. [mcp](/docs/agent/mcp#mcp-apps)
- **The App directory** (`/directory`, every member) links to [Explore](https://everyapp.com/explore). Find apps for the Gateway and skills for an agent. [Share a repository](https://everyapp.com/explore/submit) to list your own.
- **The one connector**: `https://<gateway>/mcp` serves every app and MCP app the caller can open, as `<app>_<tool>`, plus the built-ins named `everyapp_*`. When the catalog is large it lists compactly, and the agent finds tools with `everyapp_search_tools`. Owners and admins open every app; members open an app when it's available to everyone (the first deploy sets that from the manifest's `access: "everyone"`; `"admins"` is the default), granted to them, or held by one of their groups.

## Settings

Open **Settings** at the bottom of the sidebar. Everyone sees **Personal**. Owners and admins also see **Access tokens** under Personal and the **Workspace** section. See [workspace](/docs/agent/workspace) for CLI and MCP equivalents.

| Settings page | Route | What it does |
|---|---|---|
| Personal → **Linked accounts** | `/connections/accounts` | Reconnect or disconnect your accounts and manage app permissions and your Composio link. |
| Personal → **Agents** | `/connections/agents` | Connect or revoke AI assistants. |
| Personal → **Devices** | `/connections/devices` | Sign out of native apps and linked development projects. |
| Personal → **Access tokens** | `/admin/tokens` | Personal access tokens: read-only (the default) or full access, all apps or one app, 7, 30 or 90 days or a year; shown once. |
| Workspace → **General** | `/admin/general` | Rename the workspace and review or turn off data sharing. |
| **Members** | `/admin/users` | Invite (by email, or an invite link when the Gateway can't send mail), roles, password reset links, deactivate, reactivate, delete. Invite-only. |
| **Groups** | `/admin/groups` | A set of members with the same apps. |
| **Sign-in** | `/admin/sign-in` | The ways in: passwords, Cloudflare Access, the sign-in providers. Read-only; `everyapp signin` changes them. |
| **Installed apps** | `/admin/apps` | Every app and MCP app; **Manage access**, **Available to everyone**, edit, delete; **Install app** (install a release); **Add MCP server**. |
| Integrations → **Providers** | `/admin/providers` | API and OAuth providers, their keys or clients; **Add OAuth provider**; Composio on or off for the organization. |
| Integrations → **Member accounts** | `/admin/member-accounts` | Review or disconnect accounts linked by members. |
| Integrations → **Event subscriptions** | `/admin/events` | Webhooks and email alerts. [events](/docs/agent/events) |
| **Usage & limits** | `/admin/usage` | Calls and cost per app, member and provider; **Default monthly cap** and each app's **Monthly cap** in dollars, **Paused** apps and **Raise**; the AI default. |
| **Activity log** | `/admin/activity` | Every tool call by AI clients, allowed or blocked; the **Audit** toggle shows the audit log. |

## The CLI by job

All run as `everyapp …` (with `--json` for an agent); every flag is on [cli](/docs/agent/cli).

| Job | Command |
|---|---|
| Log in to Cloudflare; sign in to a Gateway for the admin commands | `everyapp login`; `everyapp login --gateway <url>` (or `EVERYAPP_TOKEN`) |
| Install, repair or update the Gateway | `everyapp setup --domain <host>`; `everyapp update` ([setup](/docs/agent/setup)) |
| Know the state of everything | `everyapp status --json` ([status](/docs/agent/status)) |
| Make an app | `everyapp create my-app`, then [Build an app](/docs/agent/build) |
| Run it locally | `everyapp dev` in its directory; `everyapp dev token` for scripts; `everyapp dev link` and `everyapp dev unlink` for linked dev ([dev](/docs/agent/dev)) |
| Put it online | `everyapp deploy` in its directory |
| Set up an app that says Needs setup | `everyapp configure <app>` |
| Set or list keys | `everyapp secret set NAME`, `everyapp secret unset NAME`, `everyapp secret list [<app>]` |
| Install or publish a release | `everyapp install <GitHub URL>`; `everyapp release` |
| Let the Gateway install apps itself | `everyapp deploy-token add`, `everyapp deploy-token remove` |
| Take an app off | `everyapp delete <id>` (`--purge` only when the person asks) |
| An app's database | `everyapp db query "<sql>"`, `everyapp db migrate`, `everyapp db restore` |
| Offer an MCP app | `everyapp mcp on dataforseo`, `everyapp mcp add <url>`, `everyapp mcp connect <id>`, `everyapp mcp off <id>`, `everyapp mcp remove <id>`, `everyapp mcp list`, `everyapp mcp show <id>`, `everyapp mcp refresh <id>`, `everyapp mcp tool <id> <tool>` |
| The model apps get | `everyapp ai show`, `everyapp ai default <provider>[/<model>]`, `everyapp ai gateway on`, `everyapp ai gateway off` ([ai](/docs/agent/ai)) |
| API and OAuth providers | `everyapp provider add <id\|spec>`, `everyapp provider list`, `everyapp provider show <id>`, `everyapp provider remove <id>`, `everyapp provider presets`, `everyapp provider connections`, `everyapp provider disconnect <id>` ([providers](/docs/agent/providers)) |
| People's accounts with no OAuth app (Composio) | `everyapp workspace composio on`, `everyapp workspace composio off`, `everyapp workspace composio show`; each person: `everyapp provider link composio`, `everyapp provider unlink composio` ([setup/composio](/docs/agent/setup/composio)) |
| The daily usage report to Every App | `everyapp telemetry` (shows the exact report), `everyapp telemetry off`, `everyapp telemetry on`. On by default; turning it off or on is the person's choice, so ask before `on` ([usage reports](/docs/telemetry)) |
| Events out | `everyapp events add <url>`, `everyapp events list`, `everyapp events remove <id>`, `everyapp events enable <id>`, `everyapp events disable <id>`, `everyapp events test <id>`, `everyapp events deliveries`, `everyapp events redeliver <id>`, `everyapp events types` |
| An app's email addresses | `everyapp email show`, `everyapp email set`, `everyapp email unset` ([email](/docs/agent/email)) |
| Cloudflare Access | `everyapp access on`, `everyapp access off`, `everyapp access show` ([access](/docs/agent/access)) |
| Sign-in providers | `everyapp signin add <id>`, `everyapp signin list`, `everyapp signin show <id>`, `everyapp signin remove <id>` |
| The workspace | `everyapp workspace …` ([workspace](/docs/agent/workspace)); any Gateway tool by name: `everyapp call <tool> [json]`, `everyapp call --list` |
| Read an agent docs page, online or off | `everyapp docs <page>` (`everyapp docs` lists them) |
| Try a release as a new user would, before publishing it | A second Gateway: `everyapp setup --name <name>`, then `everyapp install <file> --gateway <name>` ([below](#a-second-gateway)) |
| Remove a second Gateway | `everyapp teardown --account-id <id> --gateway <name> --dry-run`, only when the person asks ([below](#remove-a-second-gateway)) |
| Empty a dedicated test account | `everyapp teardown --account-id <id> --dry-run`: refuses any account not on `EVERYAPP_TEST_ACCOUNTS`; never a person's Gateway |

Not a command: making a personal access token (Settings → Access tokens), and connecting an AI client (the client's own `mcp add`; [mcp](/docs/agent/mcp#connecting-clients)).

## A second Gateway

A Cloudflare account can hold several Gateways, each with its own Worker, database, owner, members, keys and apps. Builders use a second one to install their app as a new user would before they publish it. On their own Gateway, `install` replaces the copy they already run under that id, and their keys and data hide what a new user would hit.

What it needs: no second plan (Workers Paid is $5 a month per account, and its usage counts toward the same one), and no second domain. Any free hostname under one of the account's domains works if it isn't below the first Gateway: `staging.example.com` beside `apps.example.com`. A first Gateway at the bare domain already answers every name under it (`DNS_RECORD_CONFLICT`), so then use another domain.

1. In CI and scripts that already deploy, add `--gateway https://<first gateway host>` or set `EVERYAPP_GATEWAY_URL` first. With two Gateways, a `--json` or unattended run that names neither stops on `choose_account`. At a terminal the person is asked once per folder.
2. Ask the person, then in a new, empty directory outside any git checkout (the Gateway picked at a terminal is remembered for the whole checkout) run `everyapp setup --name staging --domain staging.example.com --json`. The name is 1 to 16 lowercase letters or digits, and not `app`, `gateway` or `activate`. It hands off like [the first setup](/docs/agent/setup#the-setup), owner link included.
3. In the app's directory, `everyapp release` writes `everyapp-release.tar.gz` and publishes nothing. `everyapp install <file> --dry-run` checks it with no Gateway and no login.
4. Back in the empty directory, `everyapp install <file> --gateway staging --json`. Not in the app's directory: `install` reads `.everyapp/secrets.env` from where it runs, and the developer's own values there would hide a missing one. A Postgres app needs `POSTGRES_DATABASE_URL` in that file in the empty directory, and `install` migrates that database: the person puts in a new, empty one, never the live one.
5. The person runs `everyapp configure <id> --gateway staging` in that directory. Then check that the app leaves **Needs setup** and works with an empty database. To try an update, pack a new version and install it over this one.

The first Gateway's name for `--gateway` is `every-app-gateway`.

### Remove a second Gateway

It can stay for the next release. When the person asks to remove it, `teardown --gateway <name>` deletes that Gateway, its apps and their data, and nothing of another Gateway's in the account. It takes an API token, never the Cloudflare login. The person creates the token and sets `CLOUDFLARE_API_TOKEN` in their own terminal (bash and zsh: `read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN`; fish: `read -s -x CLOUDFLARE_API_TOKEN`).

The token's permissions, limited to that account and the second Gateway's domain:

- Account: Account Settings (Read), Workers Scripts, D1, Workers KV Storage, Workers R2 Storage, Queues, Access: Apps and Policies (Edit), and Access: Organizations, Identity Providers, and Groups (Read).
- Account, only for what the app uses: Hyperdrive, Vectorize, AI Gateway, Secrets Store, Workers Pipelines (Edit).
- An app with Basin or Pipelines also has API tokens that `everyapp` made for it, and the dry run doesn't warn that the token can't remove them. Either add Account API Tokens (Edit), which can change every token in the account, or leave it out and the person finishes in the dashboard: they revoke the tokens the run lists as kept (Account API tokens), then delete the app's bucket and the `every-app-gateway-staging` D1 database, which it keeps with them.
- Zone: Zone and Zone Settings (Read), DNS, Workers Routes, SSL and Certificates, Email Routing Rules (Edit).

They run it in that terminal, first with `--dry-run`, which only reads:

```sh
everyapp teardown --account-id <id> --gateway staging --dry-run
```

The list should name `every-app-gateway-staging` and that Gateway's apps. `TEARDOWN_READ_FAILED` names a kind the token can't list. That kind is left in the account, so add the permission if the app uses it. Then the same command without `--dry-run` asks them to type `every-app-gateway-staging`. An app's R2 bucket that still holds files is kept and listed: they empty it in the dashboard and run it again. Keep `--gateway` on every run: without it, `teardown` means the default Gateway. Never pass `--confirm` yourself unless they explicitly asked.

## What to suggest next

`everyapp status --json` lists at most four suggestions in `data.next`: an AI key (`AI_KEY`), an MCP app whose key is set (`PROVIDER_OFFER`) or whose key is missing (`PROVIDER_KEY`), Cloudflare Access (`ACCESS_OFF`), people to invite (`INVITE`), an AI client to connect (`CONNECT_AI`), a first app (`CREATE_APP`), email (`EMAIL_UNSET`). Offer each once while it's true, never more than four, and never one the person can't act on. A member gets one suggestion only: connect an AI client (`everyapp_whoami` says the role). To see which apps the team uses most, check `everyapp workspace usage --json`.

## Other MCP servers to recommend

A server the whole team should reach goes on the Gateway as an MCP app (`everyapp mcp add <url>`), so the Gateway holds its key, or each member connects their own account for an OAuth server. In each person's own client, recommend two:

- The Gateway's connector, `https://<gateway>/mcp`. Every member should have it.
- Cloudflare's, `https://mcp.cloudflare.com/mcp`, for the operator: reading the account (DNS, Workers, D1, Access, logs, billing) beyond what `everyapp status` and `access show` report. It's not for changing what everyapp manages: a Worker changed outside everyapp needs a person's confirmation before the next deploy.

Not needed: a GitHub server (`everyapp install` downloads releases anonymously; use `gh`), Cloudflare's separate docs server, or a docs MCP for EveryApp (these pages are Markdown at `https://everyapp.com/docs/agent/<page>.md`).
