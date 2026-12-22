# Release Process

`@every-app/sdk`, `everyapp` and the Gateway are released together at one
version. The version is committed: it is in `packages/sdk/package.json`,
`packages/cli/package.json`, `apps/every-app-gateway/package.json` and the
SDK's `SDK_VERSION` (`packages/sdk/src/server/tools.ts`), and a test fails
when they disagree. A checkout says the newest release, and so does
everything built from it. The design is
[docs/design/2026-11-simplify-releases.md](../docs/design/2026-11-simplify-releases.md).

## Day to day: test `main`, then release

Commits land on private `main` for a day or two. During that time the
`everyapp` command on a maintainer's machine is the checkout's, and
everyapp.team runs the Gateway built from that checkout. Nothing is
published until the release. The commands are fish.

**Once per machine.** `everyapp` becomes a link to the checkout's launcher
(`packages/cli/bin/everyapp.js`), which works from any directory:

```fish
npm uninstall -g everyapp
mkdir -p ~/.local/bin; and ln -sf ~/workspaces/private-every-app/packages/cli/bin/everyapp.js ~/.local/bin/everyapp
fish_add_path ~/.local/bin
```

Keep that checkout on `main`; work on branches happens in worktrees.

**Use today's `main` CLI.** The next `everyapp` installs the dependencies
if the lockfile changed and rebuilds itself; `everyapp --version` names the
commit (`everyapp 0.3.0 (checkout 6afd18bb)`).

```fish
git -C ~/workspaces/private-every-app pull
```

**Put today's private `main` Gateway on everyapp.team.** From the clean
private checkout on `main`, run this yourself. No public release is needed.

```fish
cd ~/workspaces/private-every-app; and pnpm deploy:team
```

The command fast-forwards to private `origin/main`, reads live status,
summarizes changes since the live build when available, then runs the
checkout's `everyapp update --gateway https://everyapp.team` with its usual
prompts. To see the full commit list first, use `pnpm deploy:team --dry-run`. That still
updates your local checkout and checks live status and DNS. Only Gateway
apps can use proxied subdomains of everyapp.team. Move any other services
elsewhere before retrying. The next real run fetches and checks again.

The update can migrate the database and move existing apps to shared
wildcard DNS. Downgrading the code won't undo either. Afterward the
command checks the live Gateway against the checkout, checks active apps
are still bound at the same addresses and checks HTTPS. Redirects count
as reachable. Open an app signed in to check its features. A failed
verification leaves the update in place. The command reports the build
commit, which can predate `main` when the Gateway sources haven't changed.

**Go back to the last release.** The checkout's CLI deploys the newest
published Gateway release over the live one. `--downgrade` says the
rollback is meant. The code goes back; the database keeps its migrations,
which is the reason for the rule below.

```fish
everyapp update --gateway https://everyapp.team --release https://github.com/every-app/every-app --downgrade
```

To put the database back as well, to before its last migrating update
(this loses what was written since; it asks first):

```fish
everyapp db restore --gateway
```

For the released CLI itself, without changing the link: `npx
everyapp@latest <command>`.

**Cut the release.** See "Releasing" below.

```fish
pnpm release patch
# merge the pull request it opens, try it on a real Gateway (below), then, from any branch:
pnpm release ship
```

A release publishes the commit that merged that pull request, not
whatever `main` is when `ship` runs, so merging goes on while a release
runs: what lands after the release commit waits for the next release.

**The rule that makes this safe: until the release, a Gateway migration on
`main` only adds** (a table, a column, an index). Going back to the last
release leaves the migrations in place, and the released apps and CLIs
keep running against a Gateway that is ahead of them, so a migration that
drops or renames what the last release reads breaks both. Drop it in the
release after.

While everyapp.team runs a checkout's Gateway:

- An `everyapp` from before 0.4.0 pinned in an app (its `node_modules`)
  can redeploy an existing app, but can't bind a new app or hostname or
  delete one (`GATEWAY_RELEASE_UNAVAILABLE`): the live Gateway came from a
  checkout it doesn't have. Use the linked `everyapp` for those. From
  0.4.0 every `update` saves the Gateway's release in the account's R2
  bucket and any machine binds from there
  ([docs/design/2026-11-gateway-release-store.md](../docs/design/2026-11-gateway-release-store.md)).
- The apps keep their pinned `@every-app/sdk`. A Gateway ahead of an app's
  SDK is what every user has after updating their Gateway, so it has to
  work; nothing checks it but using the apps.
- A worktree whose branch adds a migration can't talk to everyapp.team
  (`GATEWAY_OUTDATED`) and must not update it. Try it on a sandbox:
  `pnpm e2e` ([docs/runbooks/e2e.md](../docs/runbooks/e2e.md)).

## Releasing

1. `pnpm release <patch|minor|major|x.y.z>` (`scripts/release.mjs`) writes
   the next version into those four places, commits `Release <version>` on
   a new branch `release/<version>`, pushes it and opens its pull request
   (`--no-push` stops after the commit). Merge it. Merging publishes
   nothing. It refuses when the public `main` has commits the private one
   doesn't (a pull request merged on every-app/every-app), and prints the
   merge commit that brings them in: the release commit has to have them,
   or `ship`'s push isn't a fast-forward. A squash leaves them out.
   Plain semver: `patch` for anything, `minor` for a breaking change
   (pre-1.0).
2. `pnpm release ship`, after the merge, at a terminal, from any branch:
   it reads `origin/main`, not the checkout. It publishes the release
   commit, the commit on `origin/main` that set the version (the merged
   pull request), and never what merged after it. It shows the version,
   the release commit, what will be published, the commits the public
   `main` doesn't have up to the release commit, and under "Waiting" the
   ones after it, which go out with the next release. It checks that the
   Leak Check on the release commit is green (when a later push to `main`
   cancelled that run, the nearest later commit's run counts: it scans
   everything the public `main` doesn't have, the release commit
   included) and that the push is a fast-forward, asks, and on yes pushes
   the release commit to every-app/every-app's `main`. `--dry-run` shows
   the same and pushes nothing.
   That push is the release: the public Release workflow
   (`.github/workflows/release.yml`) sees a version that isn't released
   yet. It builds, checks that the built CLI says the version, creates the
   Gateway release `gateway-v<version>` at that commit (the
   `every-app-gateway-release.tar.gz` a CLI with no checkout downloads),
   and publishes `@every-app/sdk` and then `everyapp` to npm under `latest`
   by trusted publishing (no npm token; provenance). `ship` watches that
   run. If the release fails, run `pnpm release ship` again to look up
   the original run ID. After fixing the cause, rerun that run and wait
   for it to finish. GitHub uses the original commit and skips published
   parts. A later push cannot finish a partial release. Before npm
   publication the workflow checks that the Gateway tag still points to
   the release commit.
3. `ship` links to the workflow summary. A separate read-only job builds
   the CLI at the release commit and checks each public app's latest
   release. The summary names any incompatible apps and gives their re-pin
   commands. A failed compatibility check leaves the release intact.
4. After confirming the Gateway release and both npm packages, `ship`
   starts a website deploy for npm latest. If npm latest still points to an
   older version, retry the failed deploy after it catches up. If you interrupted
   `ship` or reran a failed workflow, run `pnpm release ship` again.
   Once publication is complete it prints the recovery command. Check
   the website runs first to avoid deploying twice. The recovery command
   uses the latest published version so an old retry cannot roll back the
   docs. See `docs/runbooks/site-preflight.md` for a deliberate rollback.

Only Ben runs `ship`: it makes commits public and publishes to npm, and
neither can be taken back. The push it makes by hand is `git push
git@github.com:every-app/every-app.git <release commit>:refs/heads/main`.

- **npm can take several minutes to list a version** after the publish
  step succeeds (0.3.1, the first release `ship` made); `ship` waits on
  the workflow, which waits for npm.
- **It pushes over SSH.** `ssh -T git@github.com` must greet you by name on
  the machine that runs it.
- **Re-pinning an app is by hand**, with `pnpm pack-for-app <app> --npm
  <version>`. `ship` opens no pull requests in the app repositories.
- **`ship` checks nothing on a real Gateway.** The days on everyapp.team
  above and the sandbox run below are the check before a release.

## Try the release on a real Gateway

Pull requests don't run live tests, so this is where a release meets real
Cloudflare. Do it once, after the release pull request merges and before
`ship`. Ben runs it, or asks an agent to. It needs a machine with
`~/.config/everyapp/e2e.json`
([docs/runbooks/e2e.md](../docs/runbooks/e2e.md)) and a checkout of the
release commit. `<last>` is the last release's commit or its
`gateway-v<version>` tag.

```fish
# What existing users do: install the last release, then update it.
pnpm e2e up --from <last> --name relold
pnpm e2e update relold
pnpm e2e down relold

# What new users do: install this one, add a public app, remove it.
pnpm e2e up --name relnew
pnpm e2e exec relnew -- pnpm exec everyapp install https://github.com/every-app/open-analytics --gateway relnew
pnpm e2e exec relnew -- pnpm exec everyapp delete analytics --purge --yes --gateway relnew
pnpm e2e down relnew
```

`up` and `update` end with a health check: the owner signs in and the
starter app opens. Look for a step that fails, takes minutes longer than
the others, or leaves something behind after `delete --purge`. In October
2026 these checks found a release that couldn't be set up, an 8-minute
first deploy and storage that a purge left behind. Fix what stops people
before `ship`; the rest becomes a follow-up. Sandboxes leave Cloudflare
Access off, so this doesn't cover it.

## When an app re-pins

A release doesn't make the apps re-pin. Each app pins the exact `everyapp`
and `@every-app/sdk` it was built with and keeps working on a newer
Gateway: the pins of the public apps differ, and 0.3.1 installed all of
them. Re-pin an app (`docs/runbooks/app-releases.md`) when:

- it wants a new SDK export, or an SDK fix that runs in its Worker;
- a newer CLI refuses its published release (`RELEASE_INVALID`), which is
  what the workflow's compatibility check finds;
- its `release.yml` needs a newer `everyapp release --publish`.

Never because the Gateway moved.

## Gateway releases

A Gateway deploy (`everyapp setup`, `everyapp update`, and the rebind an
app's `deploy` or `delete` runs) takes the Gateway from one of three
places, in this order (`packages/cli/src/lib/gateway/source.ts`):

1. `--release <url|path>` on `setup` or `update`: that release. A
   github.com repository URL means its latest release
   (`/releases/tag/<tag>`: that one), any other HTTPS URL a tarball to
   download, anything else a local `every-app-gateway-release.tar.gz`.
2. A checkout, when everyapp runs from one (`pnpm everyapp`): the release
   it builds from `apps/every-app-gateway`
   (`packages/cli/src/lib/gateway/checkoutRelease.ts`), kept under the
   checkout's `node_modules/.cache/everyapp/` by the tree hash of its
   sources. A checkout behind the live Gateway is told to `git pull`, and
   one with uncommitted Gateway changes or at a commit that isn't on
   `origin/main` doesn't replace a live Gateway without `--unmerged`.
3. The published release of every-app/every-app for the CLI's own
   version: the GitHub Release tagged `gateway-v<version>`, or when there
   is none yet, the newest stable one (`/releases/latest`), said so.

A downloaded release lands in a private temp dir and is checked against
the SHA-256 its own `release.json` records before anything is deployed.
`setup` and `update` refuse to put a Gateway older than the live one over
it (`GATEWAY_DOWNGRADE`); `--downgrade` is the rollback, which puts the
older code back and leaves the database's migrations where they are.
Every other command refuses a Gateway whose database is older than the
CLI's (`GATEWAY_OUTDATED`; `update` brings it up, and a person at a terminal is
offered that update on the spot), and an app's deploy warns when its `@every-app/sdk` isn't the CLI's version
(`SDK_VERSION_MISMATCH`; not for an SDK linked from a checkout).

The Release workflow builds `every-app-gateway-release.tar.gz` with
`apps/every-app-gateway/scripts/build-release.ts` and publishes it on a
GitHub Release of every-app/every-app, where the CLI downloads it
anonymously. A version with a prerelease suffix is published as a GitHub
prerelease, so `/releases/latest` stays the newest stable one.

`checkoutRelease.ts` compares the checkout with the `gateway-v<version>`
tag of the Gateway's package.json version to tell an unreleased commit from
a release.

The CLI reads its version from its own package.json at run time
(`packages/cli/src/lib/version.ts`). Never import `version` from
package.json in the CLI: tsup inlines it at build time, which is how
0.3.0-rc.6 shipped saying 0.3.0.

From a checkout, `everyapp --version` adds the commit (`everyapp 0.3.0
(checkout 6afd18bb)`), and the launcher (`packages/cli/bin/everyapp.js`)
keeps the checkout runnable after a `git pull`: it installs the
dependencies when `pnpm-lock.yaml` changed since the last install (`pnpm
install --frozen-lockfile`, recorded by the lockfile's hash under
`node_modules/.cache/everyapp/`), then rebuilds the CLI when its sources
changed. `EVERYAPP_AUTO_INSTALL=0` or `CI` turns the install off. A
published everyapp has no source beside it and does neither.
