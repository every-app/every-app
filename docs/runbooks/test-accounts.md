# Test Cloudflare accounts

The live tests (`packages/cli/test/provisioners/*.live.test.ts`, run with `EVERYAPP_LIVE_PROVISIONERS=1`) and end-to-end runs by hand install EveryApp into a real Cloudflare account, and `everyapp teardown` wipes everything they made. They need Cloudflare accounts that hold nothing else: `loop-1` and `loop-2`, named for the onboarding loop, which was deleted on 2026-11-02. This runbook creates them.

Three rules:

1. **A test account belongs to a separate Cloudflare user.** Not an extra account under your own login: a token minted by your user can see every account that user is a member of, and the teardown must have no path to a live account. Your live account (openseo.so, everyapp.team) is never eligible: list its id in `~/.config/everyapp/forbidden-accounts` (one id per line, `#` comments; or `EVERYAPP_FORBIDDEN_ACCOUNTS`), and the teardown and the live provisioner tests refuse it by id. No id ships in the code.
2. **A token's value never goes through chat or into the repository.** You create it in the dashboard and put it in the accounts file yourself (below).
3. **A live run happens only when Ben says yes to that specific run** (decided 2026-10-28). Nothing schedules or repeats the live tests, and a pull request asks for one only in the case below.

## One question, one run

A pull request needs a run here only when it can't be merged safely without knowing how Cloudflare behaves, and Cloudflare's docs don't say. #1307 is the example: Cloudflare refused the API token the change created, so no app could have deployed a pipeline, and the fake account in the tests couldn't show it. "It would be good to see it live" isn't a reason.

1. **Read Cloudflare's docs first**, and list every option they allow. #1307 needed a second run, and a question about a third, because the first didn't try them all.
2. **Ask Ben once per pull request**: the question, what each answer changes in the code, and what the run makes and deletes.
3. **Call Cloudflare directly** (`cf` or its API) with the smallest resources that answer it. Don't install a Gateway or deploy an app unless the question is about one.
4. **Try every option in the one run**, and say which worked.
5. **Stop at 15 minutes**, answered or not. Delete what the run made and check that it is gone.
6. **Write the answer** in the pull request and beside the code that depends on it, so nobody asks again. If it is still open, say so and let Ben decide. Don't run again.

## Accounts

One account is enough to run live tests one after another. Two let two runs go at the same time, each against its own account. The steps are the same for each; do them once per account.

## 1. Create the user and the account (10 minutes)

1. Make a new email address you control, e.g. `everyapp-loop-1@<your domain>` (an alias or a group that lands in your inbox works; the login's email also receives Cloudflare's verification mails and the one-time PIN mails when `access on` is tested).
2. Open https://dash.cloudflare.com/sign-up in a private browser window (so you are not signed in as yourself), sign up with that address and a new password from your password manager, and verify the email.
3. Turn on two-factor authentication for the new user (My Profile → Authentication) and store the TOTP secret with the password. It is a bot account; nobody types its code by hand.
4. Note the **account id**: Compute (Workers) → Overview shows it on the right, or any dashboard URL `dash.cloudflare.com/<account id>/…`. Keep the id; the teardown's allowlist takes it.

## 2. Workers Paid (2 minutes, but do it last, after step 7)

`everyapp setup` is meant to stop on a Free account before it creates anything, but whether it recognises a Free account is unverified (TODO.md, onboarding audit: a Free account may have no `workers_*` subscription row at all, and then setup only warns). A brand-new account is the one chance to find out, so leave it on Free until the token exists (step 5) and the check in step 7 passes. Then, still on Free:

1. Run `CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<id> cf accounts subscriptions get` and keep the output (it holds no secrets): its Workers rows go into `packages/cli/src/lib/cf/plan.test.ts`.
2. Run `setup` once against the Free account. It must stop on `upgrade_workers_paid` (exit 2) with nothing created; `pnpm everyapp teardown --account-id <id> --dry-run` should list nothing. If it installs instead, that is the first finding.

Only then: Compute (Workers) → Plans → **Workers Paid** ($5 a month, then usage) → add a card. Teardown never cancels the subscription. Turn on billing usage notifications for the account (Notifications → Billing) so a runaway agent shows up as mail, not as next month's invoice; the token has no spending ceiling inside the account.

## 3. Buy a domain (5 minutes)

The Gateway needs an active zone in the account. Domain Registration → Register Domains: pick the cheapest name you will recognise, e.g. `everyapp-loop1.com` (a .com is about $10 a year; some TLDs are cheaper). A domain bought here is an active zone at once, nameservers included. Teardown never deletes the zone, only records the CLI created in it.

## 4. The workers.dev subdomain: don't pick it yet

Whether a fresh account's first Worker upload needs a `workers.dev` name is unverified (TODO.md, onboarding audit: cf demands one for Workers that define Workflows, and the Gateway defines none). Leave it unset so the first run records what really happens. If `setup` stops on `register_workers_subdomain` (exit 2), pick it once in the dashboard (Compute (Workers) → Workers & Pages → the "Set up a subdomain" prompt) or with `PUT /accounts/{id}/workers/subdomain` (the token's Workers Scripts: Edit covers it; the name is `everyapp-loop<n>`), note cf's exact error text, and run again. Teardown never removes it, so only the first run per account exercises this hand-off.

## 5. Create the API token (5 minutes)

Prefer an **account-owned token**, which belongs to the account and to no person: in the test account, Manage Account → **Account API Tokens** → **Create Token** → Custom token → "Get started" (its value starts with `cfat_`; `cf` verifies it at the account endpoint). A user token from My Profile → API Tokens works too, with the same permissions.

Permissions (the least that lets `setup`, `create` then `deploy`, `access on`, `email set` and the teardown run; derived from the cf commands the CLI calls):

| Scope   | Permission                                               | Access | Needed by                                                                       |
| ------- | -------------------------------------------------------- | ------ | ------------------------------------------------------------------------------- |
| Account | Account Settings                                         | Read   | `cf auth whoami` listing the account; `accounts get`                            |
| Account | Billing                                                  | Read   | the Workers Paid check (`accounts subscriptions get`)                           |
| Account | Workers Scripts                                          | Edit   | the Gateway and app Workers, their secrets, versions, Custom Domains, Workflows; also `PUT /accounts/{id}/workers/subdomain` (Workers Scripts Write covers it, verified in the API reference) |
| Account | D1                                                       | Edit   | the Gateway's database and each app's                                           |
| Account | Workers KV Storage                                       | Edit   | the OAuth KV namespace and each app's                                           |
| Account | Workers R2 Storage                                       | Edit   | app buckets (and listing them for teardown)                                     |
| Account | Hyperdrive                                               | Edit   | Postgres apps; teardown lists and deletes configs                               |
| Account | Vectorize                                                | Edit   | apps' Vectorize indexes (`resources.vectorize`); teardown lists and deletes them; the live test `packages/cli/test/provisioners/vectorize.live.test.ts` passed with loop-1's token on 2026-10-24 |
| Account | Access: Apps and Policies                                | Edit   | `access on` / `access off`, teardown                                            |
| Account | Access: Organizations, Identity Providers, and Groups    | Edit   | the Zero Trust team and the one-time PIN provider                               |
| Account | Email Routing Addresses                                  | Edit   | `email set --inbound`                                                           |
| Zone    | Zone                                                     | Read   | finding the zone for `--domain`                                                 |
| Zone    | DNS                                                      | Edit   | DNS checks before install; the apps' wildcard record (`*.<gateway host>`); teardown removes it |
| Zone    | Workers Routes                                           | Edit   | the Gateway's Custom Domain and its apps' wildcard route                        |
| Zone    | SSL and Certificates                                     | Edit   | waiting for and deleting hostname certificate packs                             |
| Zone    | Email Routing Rules                                      | Edit   | `email set --inbound`, teardown                                                 |
| Zone    | Zone Settings                                            | Read   | zone status                                                                     |

Resources: **Account Resources → Include → the test account only**. **Zone Resources → Include → All zones from an account → the test account**. No client IP filter. TTL: an end date 90 days out (section 8 for rotation). Continue to summary → Create Token → copy it once.

The template deliberately has no user-scope permission (no API Tokens, Memberships or User Details), so the token can neither see another account nor roll itself: rotation is by hand (section 8). On the first real token, confirm `CLOUDFLARE_API_TOKEN=<token> cf auth whoami` prints `tokenValid: true`, `authSource: "CLOUDFLARE_API_TOKEN environment variable"` and exactly one account; the teardown and the live harness both require that exact shape.

If a run fails with `CLOUDFLARE_TOKEN_REJECTED` or a cf `auth` error naming a resource, the table above is missing a permission: add it to the token in the dashboard (Edit) and note the row here.

## 6. Write the accounts file, never through the agent

The live harness (`packages/cli/test/provisioners/live.ts`) reads each account from a file outside the repository, `~/.config/everyapp/onboarding-loop/accounts.json`, mode 600 (the directory keeps the deleted loop's name, so the file Ben already has keeps working). Write it yourself in a terminal (the agent never sees the values):

```sh
mkdir -p ~/.config/everyapp/onboarding-loop && chmod 700 ~/.config/everyapp/onboarding-loop
cat > ~/.config/everyapp/onboarding-loop/accounts.json <<'EOF'
{
  "accounts": [
    {
      "name": "loop-1",
      "accountId": "<the account id from step 1>",
      "zone": "everyapp-loop1.com",
      "email": "everyapp-loop-1@<your domain>",
      "token": "<the token from step 5>"
    }
  ]
}
EOF
chmod 600 ~/.config/everyapp/onboarding-loop/accounts.json
```

Only `accounts.json` is still read from that directory. The deleted loop left other files there: `providers.env` (its Anthropic, OpenAI, Cursor and OpenCode keys), `confirm-<id>` files, `locks/` and `runs-archive/`. Delete them, and roll those provider keys if you want:

```sh
rm -rf ~/.config/everyapp/onboarding-loop/{providers.env,providers.json,confirm-*,locks,runs-archive}
```

The **teardown allowlist** is separate from this file and holds no secrets: set `EVERYAPP_TEST_ACCOUNTS=<account id>,<account id>` in the environment of the teardown command, or write the ids one per line to `~/.config/everyapp/test-accounts`. You set it yourself, deliberately, each time. The teardown refuses any account id not on the list, refuses an account on the forbidden list (`EVERYAPP_FORBIDDEN_ACCOUNTS` or `~/.config/everyapp/forbidden-accounts`) even if the allowlist names it, and refuses a token that can see any account outside the list, is not a `CLOUDFLARE_API_TOKEN` environment token, or is not valid.

The **second confirmation** is the account id: typed at the terminal, or passed again as `--confirm <id>` for a run without one. There is no `--yes`.

## 7. Check it (1 minute)

From the checkout, with the token in the environment of this one command:

```sh
CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<id> pnpm everyapp status --json
```

A fresh account answers with an error saying no Gateway was found in that account (there is none yet). Any `auth` or `forbidden` error means a permission is missing (step 5).

## 8. Rotating a token

The token cannot roll itself (that needs API Tokens: Write at user scope, which the template leaves out on purpose). If a value ever reaches a transcript, a log or a file you don't own, rotate by hand: sign in as the test user → My Profile → API Tokens → Roll (same id and permissions, new value) → paste the new value into accounts.json.

## Running the teardown

From the checkout, with the token and the allowlist in the environment of the one command (you set them yourself, each time). Look first, then delete:

```sh
# What would go: reads only, exit 0, data.plan lists every kind.
EVERYAPP_TEST_ACCOUNTS=<id> CLOUDFLARE_API_TOKEN=<token> pnpm everyapp teardown --account-id <id> --dry-run --json

# At a terminal: shows the inventory, then asks you to type the account id.
EVERYAPP_TEST_ACCOUNTS=<id> CLOUDFLARE_API_TOKEN=<token> pnpm everyapp teardown --account-id <id>

# Without a terminal (a script): the id again as --confirm. There is no --yes.
EVERYAPP_TEST_ACCOUNTS=<id> CLOUDFLARE_API_TOKEN=<token> pnpm everyapp teardown --account-id <id> --confirm <id> --json
```

`--account-id` is required and never read from `CLOUDFLARE_ACCOUNT_ID`. Before it reads anything but `cf auth whoami`, the command refuses: `TEARDOWN_INVALID_ACCOUNT_ID` (not 32 hex characters), `TEARDOWN_ACCOUNT_FORBIDDEN` (the id above, whatever the lists say), `TEARDOWN_NOT_ALLOWLISTED` (the id isn't in `EVERYAPP_TEST_ACCOUNTS` or `~/.config/everyapp/test-accounts`), `TEARDOWN_NEEDS_TOKEN` (no `CLOUDFLARE_API_TOKEN`), `TEARDOWN_TOKEN_TOO_BROAD` (the token sees an account outside the list), `TEARDOWN_ACCOUNT_NOT_VISIBLE` (the token doesn't list the account) and `TEARDOWN_CONFIRM_MISMATCH` (`--confirm` names another id than `--account-id`); an allowlist entry that isn't an account id is a `TEARDOWN_ALLOWLIST_IGNORED` warning. Under `--json` without `--confirm` it stops after the inventory with `TEARDOWN_CONFIRMATION_REQUIRED`, whose `data.rerun` carries `--confirm <id>` and `data.authorize: true`. A kind that can't be listed (a permission the token lacks, say) is a `TEARDOWN_READ_FAILED` warning: the other kinds are still deleted and the kind is said kept. A service the account never enabled (Access or R2 answering 403 with their "not enabled" codes, as a fresh account does) is not that: the run says so as a skipped step and counts zero of the kind. A failure on one resource is a `TEARDOWN_DELETE_FAILED` warning; the resource is listed under `kept` with its place in the dashboard (an R2 bucket with objects in it, say: empty it, then run again). A certificate pack Cloudflare refuses but no longer lists (it removes a hostname's pack with its Custom Domain, and refuses a delete while doing so) is counted as removed, not kept. A run on an account with nothing left says so and exits 0.

Deletion order: the Access applications and policy; Email Routing rules to `every-*` Workers (the catch-all drops mail again; routing is turned off once no rule and no catch-all of anyone else's needs it, which removes its MX records); Workflows; Workers (apps, their helpers, the Gateway's last, each deleted with its references since the Gateway and the apps bind each other; Custom Domains go with them); the hostnames' certificate packs (never the zone's Universal pack); Pipelines (each pipeline, then its sink, then its stream); the apps' D1 databases; KV namespaces; R2 buckets; Hyperdrive configs; the Custom Domain records (A, AAAA, CNAME) left at exactly the published names; and last the Gateway's D1 database, the inventory's source, held back only while a DNS record, or a Pipelines resource an app recorded, was kept, so the next run finds them again (a kept certificate pack never holds it: the next install must start from an empty account, and Cloudflare removes the pack with its Custom Domain anyway).

Seen on the first live wipe (2026-10-24, a test account with a Gateway and one app): deleting the Gateway Worker dropped its Custom Domain and left no DNS record at the gateway host; Cloudflare removed the hostname's certificate pack with the Custom Domain, so the pack's delete answered `[1406] Bad response certificate service` and the zone listed only its Universal pack a minute later; and `cf ssl certificate-packs list` hides every pack that isn't active unless passed `--status all`, which the teardown passes when it checks a refused pack (it looks once right after the refusal and, if the pack is still listed as it was, once more after a short wait). The fresh account answered 403 with the "not enabled" codes for Access and R2. Still to verify: what `cf email-routing rules catch-all get` answers on a zone where routing was never configured.

## What teardown leaves in place

The zone, the Workers Paid subscription, the workers.dev subdomain, the Zero Trust team (Cloudflare has no API to delete one; its applications and policy are removed, its identity providers stay) and the user itself. Anything whose name doesn't start with `every-` and that no app recorded in the Gateway's database is never touched. In DNS, only A, AAAA and CNAME records at the published names go (what a Workers Custom Domain creates; `everyapp` writes no other record): a zone's MX, TXT, CAA and the rest at those names are someone else's and are listed under `kept`, as are Email Routing's own records while routing stays on for a rule or catch-all that isn't EveryApp's. R2 buckets created in the EU or FedRAMP jurisdiction aren't listed (cf lists the default jurisdiction alone): delete those in the dashboard. Everything else that `everyapp` created is removed.

## Live facts

### loop-1 after the provisioners probes (2026-10-25)

- The resource-kind live tests (`packages/cli/test/provisioners/*.live.test.ts`, run with `EVERYAPP_LIVE_PROVISIONERS=1`, skipped otherwise) and the two research probes of 2026-10-24 ran on loop-1 and deleted everything they made (`every-provisioners-*` Workers, queues, Vectorize indexes and AI Gateways); `workers list`, `queues list`, `vectorize list`, `ai-gateway gateways list`, `secrets-store stores list`, `kv namespaces list` and `d1 list` all answered `[]` afterwards. The account holds no Secrets Store, so the Secrets Store live test stops at `SECRETS_STORE_MISSING` until someone makes a store in its dashboard (a person's action; the CLI can't).
- The token in `accounts.json` is NOT the least-privilege template of step 5: it is an account-owned token carrying nearly every account and zone permission group (Queues, Vectorize, AI Gateway, Secrets Store, Workers AI, Browser Rendering, Images, Email Sending, Account Analytics included), plus **Account API Tokens Write** and **Billing Write**, so a leaked copy could mint tokens inside the account. No probe hit a permission error, so the rows the new kinds need are not proven minimal; by permission name they are Queues Edit, Vectorize Edit, AI Gateway Edit, Secrets Store Edit and Workers Scripts Edit. Roll it to the template after launch week (section 8) and add those rows.
- cf reads a `.cloudflare/cache/cloudflare-account.json` it finds in the working directory or a parent, and `/tmp` holds one for whoever ran cf there: anything that runs cf against a test account runs it from a private directory (the CLI's runner does), never from under `/tmp`.
- Whoami prints `scopes` and an `expiresAt` from a stored OAuth profile even when it authenticated with the environment token; the gate to trust is `authSource` naming `CLOUDFLARE_API_TOKEN`, `tokenValid: true` and exactly one account.

### loop-1 is no longer a never-enabled account (2026-10-25)

- Its Zero Trust team `everyapp-loop1.cloudflareaccess.com` exists since 2026-10-24T23:25Z (created by API for the Access live check; the API cannot delete a team, and `teardown` never tries).
- It carries two identity providers: the one-time PIN that `access on` added, and a `cloudflare` provider (`restrict_to_account_members: true`) that the public-surface thread's CLI lane added at about 2026-10-25T00:02Z to check that a Cloudflare provider can be created by API on a team the API created (dashboard-created teams get one automatically; API-created ones do not). `teardown` removes Access applications and policies, not identity providers, so every later `access on` on loop-1 finds both and lists both in `allowed_idps`.
- A check that needs a never-enabled account, or a team with the PIN only, needs the second test account.
- Token rule, applied to that lane's read of `accounts.json`: a process on this machine reading the file in-process and passing the value only through a child's environment is inside the file's threat model (anyone running as Ben can read it); rotation is for the value reaching a transcript, a stream or a file it does not own. Not rolled for that.
