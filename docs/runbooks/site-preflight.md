# Site preflight: everyapp.com before and after a deploy

The landing page (`landing-page/`: the home page, the user docs at `/docs`, the agent docs at `/docs/agent`, `/llms.txt` and `/llms-full.txt`) is deployed by the `Deploy website` workflow when a merge to `main` changes it or a release ships ([below](#the-deploy-workflow)), and by hand only by Ben. The docs on the site are the released CLI's, not `main`'s. This runbook is the check that runs before a deploy, against the local build (the workflow runs it too), and again right after it, against the live site. Both runs are the same script, `landing-page/scripts/preflight.js`; it has no dependencies and takes the site's origin as its argument.

## The deploy workflow

`.github/workflows/deploy-website.yml` runs on a push to `main` that changes `landing-page/**` outside the docs, the workflow file or `scripts/website-docs.mjs`; when `pnpm release ship` has released a version (it lets the workflow read npm latest so a delayed run cannot roll back the docs); and never on a pull request.

The docs describe the CLI people install, so they come from its release: the user docs (`landing-page/content/docs`), the agent docs (`landing-page/content/agent`) and `docs/security.md` (the build mirrors it into the agent docs) are those of the commit the Release workflow tagged `gateway-v<version>` on every-app/every-app, for the version npm's `everyapp@latest` names unless the run was given one. Everything else (the home page, the blog, the site's code) is `main`'s. A docs change on `main` therefore goes live with the next release, and a merge that changes only docs deploys nothing. A docs-only fix between releases goes out with a release: `pnpm release patch`, merge, `pnpm release ship` (`.github/RELEASE.md`). Ship passes its version as a minimum. If npm latest still points to an earlier release, retry the failed workflow once npm catches up. A newer release takes precedence. The notice names the version and commit its docs came from.

The workflow checks that npm lists both packages at that version and fetches the matching public Gateway tag before replacing any files. If a check fails, the live site stays unchanged. Wait for the release to finish, then retry. After a failed or interrupted release, follow the recovery steps in `.github/RELEASE.md`.

**While npm latest is still 0.4.4**, an automatic site build keeps the docs on `main` so the live Plausible and Umami guides stay available. Until the next CLI release, a site change can therefore pick up newer docs too. An explicit rollback still uses the requested tag. Remove the 0.4.4 exception and its test after the first newer release.

The workflow then installs the site's dependencies, builds, runs the preflight below against the build, and uploads with `wrangler deploy`; a failed preflight stops it before the upload. Only `every-app/private-every-app` on `main` deploys: the public copy of the repository carries the file and skips the job. A pull request that changes `landing-page/**` or `docs/security.md` gets preflight with both its own docs and the docs a normal deployment would select, without the upload, from `.github/workflows/site-preflight.yml`.

It needs two values in the repository's `production` environment, which is restricted to `main`:

- the secret `CLOUDFLARE_API_TOKEN`: a token for the account that holds the Worker, with Account > Workers Scripts > Edit and Account > Account Settings > Read on that account, Zone > Workers Routes > Edit on the `everyapp.com` zone, and User > User Details > Read and User > Memberships > Read (the "Edit Cloudflare Workers" template, minus KV, R2 and Tail);
- the variable `CLOUDFLARE_ACCOUNT_ID`.

The Worker binds its static assets and the SQLite-backed Explore Durable Object. The first migration creates that class. See [Explore](#explore) for reviewer configuration.

To deploy by hand (to refresh the star counts and the share card on `/openscribe`, which are fixed at build time), and to watch it:

```bash
gh workflow run deploy-website.yml --repo every-app/private-every-app --ref main
gh run watch --repo every-app/private-every-app --exit-status
```

Add `-f version=<version>` to serve another release's docs (an older one, to roll the docs back). Deploy through the workflow, not with `pnpm -C landing-page run deploy` from a checkout: that uploads the checkout's own docs, which describe a CLI that isn't released yet.

To roll back, use the Cloudflare dashboard > Workers > `every-app-landing-page` > Deployments, or revert the commit on `main` (the revert deploys on merge). The redirect Worker (`landing-page/redirect`) is not part of the workflow.

## Before the deploy: the local build

From a checkout of `main` with nothing uncommitted:

```bash
pnpm install --frozen-lockfile
pnpm -C landing-page build
pnpm -C landing-page exec vite preview --port 4322 --strictPort </dev/null &   # without </dev/null the shell suspends it
pnpm -C landing-page preflight            # crawls http://localhost:4322
```

Expected: `0 errors, 0 warnings`, after lines like `41 HTML pages, 3251 internal links`, `39 Markdown twins` and `/llms-full.txt is 1.56 MB` (the counts grow with the docs). The script exits 1 on any error, so a shell `&&` chain stops there. An error is something a visitor or a coding agent would hit; fix it on `main` first and build again. A warning is cosmetic (a page missing from the sitemap, a docs page without a description); fix it or go on.

## After the deploy: the live site

```bash
pnpm -C landing-page preflight https://everyapp.com --external
```

Expected: `0 errors`. With `--external` the script also fetches every link that leaves the site (Cloudflare's docs, GitHub, the Discord invite, nodejs.org); a failure there is a warning with the page it came from, since other sites have bad days. A `403` or `429` means the site refused a script, not that the link is broken: open it in a browser.

Then by hand, since a script can't:

- `curl -sI https://www.everyapp.com/docs` and `curl -sI https://everyapp.dev/docs` answer `301` with `location: https://everyapp.com/docs` (the redirect Worker in `landing-page/redirect`, deployed separately with `pnpm -C landing-page deploy:redirect`; it rarely changes).
- Open `https://everyapp.com/` and `https://everyapp.com/docs` on a phone, or in a window about 390 px wide: the hero wraps, the docs sidebar collapses into the menu, nothing overflows sideways. Switch the docs between light and dark with the toggle at the top of the sidebar; the home page is dark by design.
- On `https://everyapp.com/docs/quickstart`, the **Copy the agent prompt** button copies `landing-page/content/docs/setup-prompt.txt` word for word, and the setup prompt under "The full prompt" is one code block with a copy button, and what it copies is `landing-page/content/docs/setup-prompt.txt` word for word.
- The search box on any docs page finds "Access".
- Leave an address in the home page's "Keep me posted" form: it answers "Thanks. We'll keep you posted." (it writes to the `waitlist_signups` table of the landing page's D1 database, which `pnpm -C landing-page deploy` migrates first).
- Paste `https://everyapp.com/` and one docs page into a link preview debugger (Slack, X, or opengraph.xyz): the title and the description show, with the home card (`/og/home.png`) for the home page and a card with the page's title (`/og/docs/<page>.png`) for the docs page.
- The browser console on the home page and on `/docs` shows no errors (the analytics `collect` request may show as cancelled when the page is left; that is the beacon, not an error).

## What the script checks

- `/robots.txt` answers and names `/sitemap.xml`; the sitemap lists only pages on this site.
- Every page in the sitemap, `/privacy`, and every page reached by following links from `/` answers `200` as HTML, has a `<title>`, a description, `og:title`, `og:url` and a canonical link under `https://everyapp.com`, and the canonical names the page itself.
- Every internal link resolves with a `200` and no redirect, and a link with an anchor points at an `id` the target page has (the table of contents, cross-page anchors, the error codes). Every page that was crawled is in the sitemap.
- Every docs page's Markdown twin (`/docs/quickstart.md`, `/docs/agent/index.md`) answers `200` as `text/markdown`, starts with its title line, carries no MDX comment or unexpanded include, and its own links resolve.
- `/llms.txt` answers as plain text with a "User guides" and an "Agent docs" section, lists every docs page, and every URL in it resolves. `/llms-full.txt` carries every user page and every agent page outside `repo/` and the setup guides (`setup/<guide>`), none of the mirrored repository documents, and no MDX comment.
- `/docs/internal`, `/docs/internal.md`, an unknown agent page and an unknown path answer `404`. The old docs slugs (`/docs/quickstart`, `/docs/introduction`, `/docs/reference/cli`) redirect to their new pages.
- No page says what the site must no longer say: the private repository's name, `TODO(publishing)`, the old CLI verbs (`gateway deploy`, `--bundle-only`, the `workflow` group), "waitlist" on the home page; and as warnings, `examples/`, the mobile app and Postiz presented as current on the home page or the user docs.
- Every `github.com/every-app/every-app/blob/main/<path>` link on the site names a file the checkout the script runs from has.

Add a check to the script when a deploy teaches us a new way for the site to be wrong; the list above is the contract.

## Explore

Anyone can browse at `/explore` and `/explore/skills`. Until reviewer sign-in and a Slack webhook are configured, `/explore/submit` points visitors to the GitHub contribution guide and the listing API refuses imports and submissions with HTTP 503. The catalog, existing receipts and reviewer access keep working independently. The public author is the repository owner. A suggestion never grants ownership or publishes a listing. The curated examples stay visible until unlisted. Only published listings appear in the public catalog, image routes and sitemap.

### Opening on-site submissions

1. Create a [Cloudflare Access application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/) covering both `everyapp.com/explore/admin` and `everyapp.com/explore/admin/*`. Use one application audience for both paths. Allow only the reviewer group. Keep the rest of the site public.
2. On the `every-app-landing-page` Worker, set `EXPLORE_ACCESS_TEAM` to the team name before `.cloudflareaccess.com` and `EXPLORE_ACCESS_AUD` to that application's audience tag. Use Worker secrets so they persist independently of site builds. Without both, the dashboard, private screenshots and moderation API deny access.
3. Set `EXPLORE_GITHUB_TOKEN` to a read-only public repository token. Anonymous requests work at lower limits and a shared address can exhaust them quickly. Never grant access to private repositories.
4. Set `EXPLORE_SLACK_WEBHOOK` last. This enables the form when the Access settings are present. Set it to a dedicated [incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/) for the private review channel. Messages include the kind of submission and a link to the queue. Delivery failures leave submissions pending and retry with backoff. Remove this setting to pause new submissions. The dashboard shows a warning and outstanding alerts stay queued.

### Review a submission

Open `/explore/admin`. A proposed update leaves the last approved version online. Inspect the repository, release or skill instructions, requested access, dependencies and install scripts. Automated checks read metadata and flag patterns in the root configuration and package manifest or SKILL.md. They do not run submitted code, inspect the binary or certify safety. Check the listing, costs, screenshot and attribution. Confirm both checks before approval. Approval rechecks the source and refuses changed releases. Use **Published** to unlist any entry, including curated examples.

A submitter keeps a private status link. Request changes or reject with a short note that they can read there. Anyone holding the link can respond to a change request. Only reviewers see the optional contact address, which is removed on decision. No automatic email is sent. Reviewed submission records expire after 30 days. Publications are separate.

Community app commands use the reviewed GitHub release tag, which a maintainer could still replace. Gateways without support for tagged URLs can use the terminal command. Skills use a commit SHA. Curated app examples without a tag keep their existing latest-release behavior.

### Verify

After building, run `pnpm -C landing-page test:explore` for the local Worker, storage, Access signatures, GitHub fixtures and simulated Slack. At launch, check anonymous submission, the private notification and receipt, reviewer approval, installation on a test Gateway and unlisting. Only then point Awesome EveryApp submissions at Explore.
