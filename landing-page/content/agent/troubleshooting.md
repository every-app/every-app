---
title: Troubleshooting by symptom
description: What to do when something is wrong and there's a symptom but no code, grouped by setup, domains, deploys, running apps, secrets, local dev, MCP and Access.
---

First run `everyapp status --json` and work through `data.fixes` ([status](/docs/agent/status)). When a command failed, its code is on [errors](/docs/agent/errors), and `data.fix` or `data.rerun` says what to do. The person's version of this page is [/docs/troubleshooting](/docs/troubleshooting).

## Setup and login

- **Stopped halfway** (any reason): run `everyapp setup` again; it resumes.
- **Owner link lost or expired**, or `NO_OWNER`: run `everyapp setup` again for a new link (the old one stops working).
- **Several Cloudflare accounts**: `choose_account`; pick one, or pass `--account-id`.
- **`GATEWAY_OUTDATED` from a command**: the Gateway's database is behind this everyapp; run `everyapp update`, then the command again. At a terminal the command offers to run the update for you; under `--json` or with `--yes` it never does.
- **Admin commands (`workspace`, `events`, `ai show|default`, `call`) open a browser or fail with `GATEWAY_REFUSED`**: they run as you through the Gateway. Sign in with `everyapp login --gateway <url>` (choose read & write and all apps) or set `EVERYAPP_TOKEN`; `GATEWAY_TOOL_ERROR` is the Gateway's own refusal (`data.code`).
- **Commands or flags these docs name don't exist**: an old `everyapp`. Run `npm install -g everyapp@latest`; check `everyapp --version`. `everyapp: command not found` means the npm global bin isn't on `PATH`.
- **Node too old or Bun**: `UNSUPPORTED_RUNTIME`. Install Node 22 or 24.
- **In a checkout, `pnpm install` refuses a frozen lockfile**, or `GATEWAY_BUILD_FAILED` after `git pull`: run `pnpm install` (after a lockfile change, `rm -rf node_modules` first).
- **The Gateway's address**: it can't move (`DOMAIN_CHANGE_UNSUPPORTED`); to change it, remove everything and set up again.
- **`UNSAFE_CF_DIRECTORY`**: don't run everyapp with `sudo`; fix `~/.everyapp`'s owner.

## Domains and TLS

Every app of a Gateway shares one address: a DNS record `*.<gateway host>` and the Gateway's own certificate, both made at setup. A new app needs neither, so it loads as soon as its deploy ends.

- **`DNS_RECORD_CONFLICT`** means a DNS record, wildcard, or another Worker already serves this hostname. Choose a free Gateway address.
- **`DNS_NAME_TAKEN`** means another service or record would conflict with an app address. Run `everyapp status --check-dns` before updating. Only Gateway apps can use proxied subdomains below the Gateway. Move other services first and remove their old records after verifying the move. For a new app with a name already in use, pick another id.
- **The Gateway's certificate never comes** (`CERT_PENDING` at setup for more than an hour): check the zone's CAA records allow Cloudflare's authorities. A domain that is new to Cloudflare can take up to a day.
- **`GATEWAY_UPDATE_REQUIRED`**. Ask the owner to run `everyapp update --gateway https://<gateway host>` and retry the original command. A pending switch also blocks later Gateway updates, including security fixes.
- **`APP_ROUTE_UNVERIFIED`**. The CLI could not confirm the expected Gateway version on the shared address. Check the proxied `AAAA` record at `*.<gateway host>`, certificate coverage and the Worker route `*.<gateway host>/*`. With Every App managing Access, the CLI temporarily allows one check path on an unused hostname and removes it before dropping individual domains. Use a login that can edit the Access application. A sign-in page alone never confirms the route. Fix the reported issue and rerun `everyapp update`, even if the release is current.
- **`APP_DOMAINS_CHANGED`**. Compare the Custom Domains in Cloudflare with the recorded list before retrying. If the final switch finished but saving its result failed, `everyapp update` verifies the same deployment and shared address before repairing the record automatically. Other differences need inspection. Avoid reattaching domains that now belong to another service.
- **`APP_DNS_UNCHECKED`**. This login cannot check a new name on a Gateway that already shares addresses. Ask the zone owner to check for a DNS record at the exact app name.
- **"No app here"**: the name is below the Gateway's but no app has it. Check the app id; `everyapp status` lists each app's address.
- **"Goes live on its first visit"** means open it once.

## Deploys

- **`SCHEMA_DRIFT`**: run `pnpm db:generate`, commit the migration, deploy again.
- **`MIGRATION_FAILED`**: nothing was uploaded; fix the migration. A failure after migrating says how to restore (`everyapp db restore`).
- **`APP_POLICY`**: build the Worker with `everyAppWorker()` and fix each listed problem.
- **`RESOURCE_NAME_TAKEN`, `WORKER_NAME_TAKEN`, `HOSTNAME_TAKEN`**: something else holds the app's names. Delete it, or give the app another id.
- **`DURABLE_OBJECT_REMOVED`, `WORKFLOW_REMOVED`**: the manifest dropped one. Restore it, or rerun with the flag after the person agrees to delete its data.
- **`APP_NOT_LIVE`**: run `everyapp status`, then deploy again.
- **`LEASE_HELD`**: another deploy or delete is running (`status` shows whose); retry when it's done.
- **`R2_NOT_ENABLED`**, **`SECRETS_STORE_MISSING`**: a one-time step in the Cloudflare dashboard, then rerun.
- **`HYPERDRIVE_ORIGIN_MISSING`**, **`POSTGRES_URL_MISSING`**: put the database URL in `.everyapp/secrets.env`.
- **A Worker was changed in the dashboard**: the deploy stops on `rerun_interactive`; the person confirms in a terminal.

## Running apps

- **401 from an app**: read the body. The Gateway's own answers are `{ "error", "reason" }`. `unauthenticated` from the app itself after a key rotation means apps must be redeployed with the new key (`IDENTITY_KEY_UNKNOWN`).
- **403 `no_app_access`** (in a browser, the page "You can't open <app>", which names the signed-in account): the person can't open the app. Grant it in Settings → Installed apps, or `everyapp workspace app access <app> --add <email>`.
- **A route meant to be public gets 401 or a redirect**: it isn't in the manifest's `public` (or the method isn't); add it and deploy. Behind Access, the deploy updates Access; after `ACCESS_UPDATE_FAILED`, run `everyapp access on`.
- **403 `csrf_denied`**: a state-changing request from another origin, or a script without `Origin`. **403 `server_fn_denied`**: a server function called by a navigation or from another site.
- **An AI or capability call refused**: read `x-everyapp-error`. `*_not_configured` means set the key (`everyapp configure <app>`); `capability_not_requested` or `provider_not_allowed` means add it to the manifest and deploy; `integration_not_connected` means the person opens the app's Connect link, which leads to the provider, to the Gateway's page that allows the app, or (for a provider served through Composio) to the Gateway's Composio page; `app_monthly_cap_exceeded` means the app is paused at its cap (raise it in Settings → Usage & limits).
- **A call to an OAuth provider is refused only where Composio is on** (`invalid_integration_route`, or `integration_body_invalid` for a body that isn't JSON): through Composio a call needs a JSON body and a URL one of the provider's services owns. [setup/composio](/docs/agent/setup/composio#limits)
- **Email not sent**: see the codes on [email](/docs/agent/email). Not received: `everyapp email show` and `status` (`EMAIL_ROUTE_*`).
- **The app shows Needs setup**: `everyapp configure <app>`.
- **A removed person still gets in for a moment**: identity tokens live up to two minutes; deactivate (not just remove) to end sessions at once.

## Secrets

- **`SECRET_NOT_DECLARED`**: the name isn't a Gateway setting or one the app declares. Fix the name, or declare it and deploy first.
- **A value is set but the app doesn't see it**: it went to the Gateway (a Gateway setting) instead of the app, or the app reads another name. `everyapp secret list <app>` shows where each lives.
- **Works in production, not in dev**: put the value in the app's `.dev.vars`, or use `everyapp dev --gateway <url>`.

## Local dev

- **`DEV_PORT_IN_USE`**: run the `rerun`, which uses the next free port.
- **The dev server doesn't start**: `DEV_SERVER_FAILED` (read its output) or `DEV_SERVER_TIMEOUT` (it must listen on `PORT`).
- **`Binding … needs to be run remotely`**: Workers AI, Vectorize and Artifacts need `remoteBindings: true` and `cf auth login`.
- **Claude Code still lists old tools**: reconnect the server (`/mcp` → reconnect); the dev catalog refreshes every 2 seconds.
- More on [dev](/docs/agent/dev#pitfalls).

## MCP clients

- **A client can't connect or loops on sign-in**: check `MCP_OAUTH_ENABLED` and `MCP_DCR_ENABLED` aren't off, and, behind Access, run `everyapp access on` to put its bypassed paths back.
- **A personal token gets 401 or `token_scope`**: it's revoked, expired, read-only on a write tool, or bound to another app. Make a new one in Settings → Access tokens.
- **Tools missing**: hidden by risk (a read-only connection sees no write tools), the person can't open the app, or the app needs setup. `everyapp workspace activity` shows blocked calls with the reason.
- **An MCP app added by URL shows Needs setup**: its key isn't set (`everyapp secret set <ID>_MCP_TOKEN`), its `<id>-mcp` provider row changed since (set the key again), or it's an OAuth server nobody has connected yet (`everyapp mcp connect <id>` prints and opens the link). `everyapp mcp list` names the command for each under `Next:` (`data.next`). A registration from before 2026-11-02: `mcp remove`, then `mcp add`.
- **A call answers `Connect your <Provider> account to use this tool: <url>`**: that member opens the link once. Each member connects their own account.

## Cloudflare Access

- **Locked out**: [access recovery](/docs/agent/access#recovery).
- **"You don't have an account on this gateway yet"**: invite them; Access asks the Gateway, so nothing else is needed.
- **Apps send people back to sign in**: the apps' Access application changed; `everyapp access on` writes its AUD again.
- **The 51st person is blocked**: Zero Trust Free covers 50 seats.
- **"An account with this email already exists"**: sign in once with the password to link it.

## When to escalate

An `UNEXPECTED` error is a bug: rerun with `--verbose` and report the stack trace (with no secrets) at https://github.com/every-app/every-app/issues, or ask in the Discord the CLI's help names.
