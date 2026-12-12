# Private previews of Every App for Mac

A preview is one commit built as the real Every App, published to a feed only this Mac can reach. Use it to run unreleased work (a stack of open pull requests, say) on your everyday install, and to try updates through the real updater, without a public release.

```sh
pnpm preview publish --commit <rev>   # from apps/desktop: build <rev> (default HEAD) and publish it
pnpm preview install                  # once: switch /Applications/Every App.app to previews
pnpm preview status
```

## What a preview is

- **The release app's identity**: `Every App`, `com.everyapp.desktop`, `everyapp://`, the same storage name (README.md, "Identity"). Settings, the sign-in, pending uploads and the mic and system-audio grants carry over, both ways.
- **Signed by the same Developer ID team as releases**, hardened runtime, release fuses, notarized and stapled. `publish` refuses an identity whose team isn't the installed app's: Squirrel.Mac refuses an update signed by another team, and the saved sign-in's Keychain key wouldn't open.
- **Version `<next patch>-preview.<UTC time>`**, e.g. `0.1.10-preview.20261208211141` from a commit at 0.1.9. It's newer than the release it was built from and older than the next one, and every later preview is newer than an earlier one. The commit is in Info.plist as `EveryAppCommit`.
- **The committed files of `<rev>` only.** It's built in a temporary `git worktree` under `~/.everyapp-desktop-preview/work/`, which is removed afterwards. Your checkout, its uncommitted edits and its branches are left alone.
- **One architecture**: this Mac's (`--arch x64` for an Intel one). No DMG; `install` installs from the update zip.
- **Notarized with the release credentials**: `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, from the environment or `~/.everyapp-desktop-release.env` (docs/release.md, "Once"). `--no-notarize` skips it; the app still runs here, since nothing it downloads is quarantined.

## The feed

`http://127.0.0.1:47823/mac-preview`, baked into every preview (`app-update.yml`). It's `updates/index.ts`, the public feed's Worker, run by Node over a folder (`updates/local-server.mjs`):

| What | Where |
| --- | --- |
| Feed files | `~/.everyapp-desktop-preview/feed/mac-preview/` (`latest-mac.yml` and the zips) |
| Every published manifest | `~/.everyapp-desktop-preview/feed/history/<version>.latest-mac.yml` |
| Builds | `~/.everyapp-desktop-preview/builds/<version>/` (zip, blockmap, `latest-mac.yml`, `preview.json`) |
| Server | launchd agent `com.everyapp.desktop.preview-feed` (`~/Library/LaunchAgents/`), a copy of both files in `~/.everyapp-desktop-preview/server/`, log `server.log` |

It listens on 127.0.0.1 only, so nothing off this Mac can read it, and nothing is uploaded anywhere. `publish` writes the zip first and `latest-mac.yml` last, refuses a version that isn't newer than the feed's, and never puts different bytes under a published name. `publish` and `install` start the server when it isn't answering; `pnpm preview server stop` removes it.

Public releases are untouched: `release-mac.sh`, the bucket and `updates.everyapp.com` don't know about previews, and a preview never looks at the public feed.

## Switching this Mac to previews, and back

`pnpm preview install [<version>]` (default: the newest build):

1. refuses while a meeting is recording (from `main.log`), and changes nothing;
2. quits Every App (if it runs), moves the installed app to `~/.everyapp-desktop-preview/backups/<time>-<version>/`, puts the preview in `/Applications`, checks its signature, and opens it again if it was running.

From then on the app updates itself from the preview feed: at launch, every 6 hours, or Every App → Check for Updates…, then Restart to Update (never during a recording).

Back to the release: `pnpm preview restore` puts the newest backup back the same way (or name one: `pnpm preview restore <backup folder>`). The restored release follows the public feed again. Anything a preview added to the profile (a dictation history, new settings) is ignored by the older app, and settings it doesn't know are dropped the next time it saves settings.

## Rollback

- **A bad preview, before it spreads:** `pnpm preview rollback <earlier version>` points the feed back at it. A copy that already updated stays (the updater never downgrades): publish a fix, or `pnpm preview install <earlier version> --force`.
- **Back to the public release:** `pnpm preview restore`, above.

## Checking an update end to end

1. `pnpm preview publish --commit <rev>` and `pnpm preview install`.
2. `pnpm preview publish --commit <rev>` again (a later stamp is a newer version).
3. In Every App: Check for Updates…, then Restart to Update. `main.log` says `updater: Found version …`, then `update … downloaded`. After the restart, About shows the new version, and Settings and the sign-in are as they were.
