# App releases: a repository anyone can install from

An app that lives in its own repository (OpenSEO, OpenCRM, OpenAnalytics,
OpenMail, or yours) is installed on a Gateway with
`pnpm everyapp install https://github.com/<owner>/<repo>`, which downloads
`everyapp-release.tar.gz` from the repository's latest GitHub release
(`landing-page/content/agent/deploy.md`, "Releases"). A repository
that publishes no release answers `NO_RELEASE`. This runbook is how a
repository gets to publish one on every push, and how its clone builds with
no EveryApp checkout beside it. It was set up for the four launch apps on
2026-10-24 and verified live on the test account loop-1 (a fresh
clone's release of OpenAnalytics installed and went live; OpenCRM's stopped
on `R2_NOT_ENABLED`, the account having never enabled R2).

## What an app repository needs

1. **The CLI and the SDK, resolvable from a clone.** The
   `link:../private-every-app/...` paths the ports used only resolve on a
   machine with that checkout beside the app: a stranger's `pnpm install`
   left dangling symlinks, and `pnpm dev` failed with
   `everyapp: command not found`. The two packages are on npm under
   `latest`, released together at one version (`.github/RELEASE.md`), and
   an app pins the exact version:

   ```json
   "dependencies":    { "@every-app/sdk": "0.3.0" },
   "devDependencies": { "everyapp": "0.3.0" }
   ```

   Exact, not a range: a release is built from what the lockfile says, and
   a range would float. The pin moves when the app needs something from a
   newer version, not at every release (`.github/RELEASE.md`, "When an app
   re-pins"). A repository with pnpm's
   `minimumReleaseAge` must list `everyapp` in `minimumReleaseAgeExclude`
   (OpenCRM and OpenSEO do; `@every-app/*` covers the SDK), or a fresh
   publish waits out the window.

   There is no fallback to tarballs: when the published version predates
   something the app needs (an SDK export, a CLI check), the answer is a
   new release (`.github/RELEASE.md`), not packages packed from a checkout (vendoring was retired on
   2026-10-26; a vendored Mission Control had shipped code that was never
   committed). The CLI in the app runs `dev`,
   `db migrate` and `release` on its own (its bundle inlines the SDK, the
   perimeter and the toolbus; its other imports are its declared
   dependencies). Since the setup-from-release work (2026-10-26) it also
   runs `create`, `setup`, `update`, `deploy` and `install` with no
   checkout: the template is packed into the package, and the Gateway
   comes from the published release for its version
   (`.github/RELEASE.md`). A checkout's own CLI (`pnpm everyapp` there,
   or `node ../every-app/packages/cli/bin/everyapp.js deploy` from the
   app's directory) deploys the checkout's Gateway instead.

2. **A Release workflow.** `release.yml` in the app's `.github/workflows`
   (`starter/.github/workflows/release.yml`, about 30 lines) runs
   `pnpm install --frozen-lockfile`, then one step,
   `pnpm exec everyapp release --publish` with `GITHUB_TOKEN`, and keeps the
   tarball as a run artifact. The CLI decides the rest from GitHub's
   variables (`packages/cli/src/commands/release/publish.ts`;
   `landing-page/content/agent/deploy.md`, "release --publish"): a pull
   request publishes nothing (the build is the check); a push to the default
   branch publishes a GitHub release tagged `v<package.json version>`, or
   `v<version>-<yyyymmdd>-<sha7>` when that tag is taken; a pushed `v*` tag
   releases under its own name; a manual run (`workflow_dispatch`)
   publishes a draft. The notes name the commit, the install command
   (`everyapp install https://github.com/<owner>/<repo>`) and the tarball's
   SHA-256. No secret and no Cloudflare account: the release is
   tenant-neutral, and the Gateway that installs it fills in the account.
   The job needs `contents: write` (the file sets it). `--publish` needs an
   `everyapp` newer than `0.3.0-rc.3`; an app pinned to rc.3 keeps its old
   118-line workflow until its pin moves. To see what a run would publish
   without publishing, set the `GITHUB_*` variables by hand and run
   `pnpm everyapp release --publish --dry-run`.

   Why it isn't a reusable workflow or a composite action in this
   repository: this repository's Actions access level is `none`
   (`gh api repos/every-app/private-every-app/actions/permissions/access`),
   so no other repository can call one from here, and a third-party
   developer's never could. The logic lives in the CLI each app already
   depends on, and the workflow file stays a short template.

## One command sets both up

From an EveryApp checkout, with the app's repository cloned beside it:

```sh
pnpm pack-for-app ../open-crm --npm 0.3.0 --workflow
```

`scripts/pack-for-app.mjs` with `--npm <version>` points the app's
`package.json` at that exact published version of both packages (each in
the dependency section it already lives in), deletes any `vendor/` tarballs
an older version of the script left (and `vendor/README.md`), copies `starter/.github/workflows/release.yml` into the app's
`.github/workflows` as `release.yml` with `--workflow`, and runs
`pnpm install` in the app so its lockfile records the pin. Commit
`package.json`, `pnpm-lock.yaml` and the workflow (and `vendor/`'s removal).

`--npm` takes an exact version or a caret range (`^0.3.0`, what
`everyapp create` writes); `--no-install` skips the install.

## Unreleased platform code in an app: `pnpm link`, never vendor

**Never vendor the SDK or the CLI into an app.** No `vendor/` tarballs and no
`file:` or `link:` specifiers in a committed `package.json`. An app always
pins a published version (`--npm` above). Ben's rule, 2026-11-02.

To try a platform branch in an app on your machine, link the checkout's
packages. This is local only:

```sh
cd ../private-every-app && pnpm install
pnpm -C packages/sdk build && pnpm -C packages/cli build   # the SDK first: the CLI bundles it
cd ../workout
pnpm link ../private-every-app/packages/sdk ../private-every-app/packages/cli
```

`pnpm link` writes a `link:` override into the app's `pnpm-workspace.yaml`
and changes `pnpm-lock.yaml`. **Don't commit either.** Rebuild the package
after a platform edit; the link picks it up. To go back:

```sh
git checkout pnpm-workspace.yaml pnpm-lock.yaml && pnpm install
```

With both linked, the app's `everyapp` is the checkout's launcher, which
rebuilds a stale SDK and CLI before each command, and `deploy` takes the
checkout's Gateway. The CLI says nothing about the SDK's version
(`SDK_VERSION_MISMATCH`) while the SDK is linked. Other apps keep their
pinned release. A committed link can't install without the checkout beside
the app, so the app's CI fails rather than ships it.

To ship it, release from the platform checkout (`pnpm release patch`,
`.github/RELEASE.md`), then pin it in the app with
`pnpm pack-for-app <app> --npm <version>` and merge that. Apps that don't
need it keep their pins.

The app's default branch is what the workflow releases from. A repository
whose default branch isn't `main` (OpenMail's is `everyapp` until it is
renamed) lists it under `on.push.branches` too; the job publishes only when
the pushed branch is the repository's default.

## Checking a release before anyone installs it

- The pull request's "everyapp release" check is the build: it fails where
  `pnpm everyapp release` would (install, `cf build`, the app policy, the
  schema check).
- The reader `install` uses is `openAppRelease` in
  `packages/cli/src/lib/app/release.ts`; the tarball's name and layout
  (`release.json`, `.cloudflare/output/v1/` (`v0/` from a cf beta, which
  it upgrades to v1), `migrations/`) are what
  `extractRelease` checks. `pnpm everyapp install ./everyapp-release.tar.gz`
  from an EveryApp checkout installs a downloaded asset without GitHub.
- `everyapp install` fetches the **public** repository's latest release, so
  a fix merged in the private repository reaches people only once its main
  is pushed to the public one (by hand, a fast-forward, once the Leak Check
  on main is green; docs/design/2026-11-simplify-releases.md), whose release
  workflow then publishes. `pnpm everyapp install <public repo url>
  --dry-run` says whether this CLI would install what is out there;
  `pnpm release ship` runs it on every public app after a release.
- Downloads from GitHub are anonymous, so a private repository's releases
  answer 404 (`NO_RELEASE`) even to its own members: the URL form only works
  once the repository is public. Until then, download the asset with
  `gh release download <tag> -p everyapp-release.tar.gz` and install the file.

## What the apps' Workers need in the account

Three of the four launch apps bind an R2 bucket named after the app's Worker
(`bindings.r2({ name: worker.name })` in their `cloudflare.config.ts`). The
deploy makes the bucket when it doesn't exist (`ensureAppBuckets` in `packages/perimeter/src/install/resources.ts`,
since 2026-10-24; before that the upload failed with
`[10085] R2 bucket '<name>' not found`), but an account that never enabled
R2 can't have one made by the API: the deploy stops with `R2_NOT_ENABLED`,
and the person enables R2 once in the dashboard (R2 Object Storage → Get
started), then runs the command again. OpenAnalytics binds no R2 and
installs on a fresh account as it is.

## The alternatives, for the record

- **Vendored tarballs** were the launch-week default (2026-10-24, before
  anything was published): zero steps for anyone, but 560 KB of binaries
  per repository, refreshed by hand, and built from whatever the checkout
  held, committed or not. Retired on 2026-10-26, briefly back as
  `--vendor` on 2026-11-02, and removed the same day: Ben ruled apps never
  vendor; link locally, publish to ship.
- **A git dependency on the platform repository**
  (`github:every-app/every-app#<sha>&path:/packages/sdk`): pnpm resolves it
  but ships only `package.json` and `README.md` (the package's `files` is
  `dist`, which nothing builds), tried on 2026-10-24. Unusable without a
  build step pnpm doesn't run.
- **A sibling checkout** (`link:../every-app/...`): what the ports had,
  renamed; works only with the checkout beside the app, and the workflow
  would clone and install the whole platform on every run.
