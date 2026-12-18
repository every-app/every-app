# Scribe: the meeting-notes feature and its backend

Scribe is the desktop app's first feature: it reminds you when a meeting starts, records it (system audio plus the microphone), transcribes it live, and its backend turns the transcript into notes with a template you pick. This page is the part of Scribe's spec (from every-app/open-scribe's `docs/SPEC.md`, written when Scribe was called Talk) that the desktop app depends on. The backend's data model, web app, folders, templates and sharing are documented in its own repository.

## Architecture

```
Google Calendar ──(held token)──┐
OpenAI (Realtime, chat) ──(key)─┤
                                ▼
                     ┌────────────────────┐
                     │  Every App Gateway  │  sign-in, identity, keys, OAuth
                     └─────────┬──────────┘
                               │ identity JWT / brokered calls
                     ┌─────────▼──────────┐
                     │  Scribe backend     │  meetings, transcripts, notes, sharing,
                     │  (Worker + D1)      │  /api/v1 for the desktop app, update feed
                     │  app id: scribe     │
                     └─────────▲──────────┘
       HTTPS, bearer token     │                    ▲  WebSocket, ephemeral key
      ┌────────────────────────┴───────────────┐    │
      │ Every App.app (Electron, apps/desktop)  │    │
      │  renderer: window, notepad, transcript  │    │
      │  main: sign-in, tray, reminders, updates│    │
      │        │ JSON lines over stdio          │    │
      │  everyapp-helper (Swift, mac/): mic +   │────┘ audio straight to OpenAI
      │  system audio, Realtime, segments, call │
      │  detection                              │
      └─────────────────────────────────────────┘
```

- **The Scribe backend** is an Every App app (app id `scribe`, which was `talk`; TanStack Start on a Worker, D1) in every-app/open-scribe's `web/`. It holds all data and every key-bearing call. It serves the browser and `/api/v1`, which the desktop app calls, plus (for now) the private update feed. The desktop names the app id it calls in one place, `src/shared/features.ts`, and that is still `talk`.
- **The desktop app** owns sign-in (tokens encrypted with safeStorage), the tray, calendar reminders, call prompts and updates. It never holds an API key. It keeps a copy of the meetings, folders and templates you can read, so the window opens without waiting for the backend ("The local copy" below).
- **`everyapp-helper`** (`mac/`) is a headless Swift process inside the app (`Contents/MacOS/everyapp-helper`), driven over stdin/stdout (`desktop-plan.md`, "Helper protocol (v1)"). It captures the mic and system audio, streams them to OpenAI with a short-lived key the backend mints, posts transcript segments to the backend, and watches which apps use the mic to detect calls. TCC charges its capture to the app.
- Audio is never stored. It goes to OpenAI for transcription (or, in the fallback, through the backend to OpenAI), unless the person points the app at their own server ("Your own transcription server" below): then it goes only there.

## Signing in: Sign in with Every App

The person types Scribe's **app URL**, the one they use in the browser (`https://talk.<base>`). The app signs in through the Gateway as an OAuth public client and gets a token bound to that one app. The platform's side is [native sign-in](../../../landing-page/content/agent/native.md).

1. **Discover from the app.** `GET {origin}/.well-known/oauth-protected-resource` names the Gateway (`resource` = the origin, `authorization_servers[0]`). Then `GET {gateway}/.well-known/oauth-authorization-server` gives the authorize, token, revocation and registration endpoints.
2. **Register once per install** as a public client: `token_endpoint_auth_method: "none"`, `redirect_uris: ["http://127.0.0.1/callback"]` (loopback, any port), `client_name: "Every App"`.
3. **Authorize** in the system browser with `code_challenge` (S256), a one-use `state` and `resource={origin}`. No `scope`: the binding is by resource.
4. **Exchange** at the token endpoint with the verifier and the same `resource`: an access token good for an hour and a refresh token (30 days sliding, rotated on use).
5. **Call** `https://talk.<base>/api/v1/...` with `Authorization: Bearer <access token>`. The member who consented is the caller (`chan: "api"`, `act.sub: "oauth:<id>"`). Refresh before expiry or on a 401; `invalid_grant` means sign in again.
6. **Sign out** revokes the refresh token.

The backend lists `/api/v1/**` as a bearer route (`public: [{ path: "/api/v1/**", bearer: true }]`), so behind Cloudflare Access the calls aren't sent to Access's login page.

**Fallback:** a personal access token (Settings → Access tokens → New token, bound to the app), pasted into the sign-in screen and sent as `Authorization: Bearer epat_…`. In `everyapp dev`'s stub mode any bearer is the dev user.

## The API the desktop calls

The window and the helper call only `/api/v1` (no server functions). The contract is the backend's `web/src/api/contract.ts`; `src/shared/contract.ts` here is a types-only copy, and `src/main/api/routes.ts` lists the routes the window may call. Every route answers JSON with `cache-control: no-store`; errors are `{ error, message? }`, and a row the caller may not see is 404.

| Route | Does |
| --- | --- |
| `GET /api/v1/me` | `{ user: { id, email, orgName }, google: { connected, connectUrl } }` |
| `GET /api/v1/calendar/upcoming?hours=24` | `{ events: [{ id, title, start, end, attendees, conferenceUrl, location }], connected }`; 409 with `connectUrl` when Google isn't connected, and `calendar` saying why when there is nothing to connect; 502 with `error` and `problem` when the events can't be read |
| `GET/PATCH /api/v1/settings` | the default template |
| `GET/POST /api/v1/meetings`, `GET/PATCH/DELETE /api/v1/meetings/:id` | meetings (list newest first with `folderId`, `shared`, `mine`, `q`, `cursor`, `limit`) |
| `GET /api/v1/search?q&limit&cursor` | full-text search over titles, notes, transcripts and your own jottings |
| `GET /api/v1/sync?have` | everything the local copy holds, in one answer: `{ version, viewer: { id }, meetings, folders, templates, settings }`. Each meeting row carries its `folderIds` and a `version` that changes when its page (`GET /meetings/:id`) would. Sent back as `have`, an unchanged `version` answers `{ version, unchanged: true }`. 404 from a Scribe before 2026-12 |
| `PUT /api/v1/meetings/:id/jottings`, `PUT …/notes` | the notepad (last write wins by `updatedAt`) and edited notes |
| `POST /api/v1/meetings/:id/transcription-token` | `{ value, expiresAt, model, sampleRate }`: an ephemeral OpenAI Realtime key |
| `POST /api/v1/meetings/:id/audio-chunk` | the fallback: a ≤ 30 s WAV, transcribed by the backend, audio dropped |
| `POST /api/v1/meetings/:id/segments` | transcript segments, at most 500 per post; a `seq` already stored is skipped |
| `POST /api/v1/meetings/:id/finish` | stop; the backend writes the notes in the background |
| `POST/DELETE /api/v1/meetings/:id/share…` | public links |
| folders, templates | `GET/POST /api/v1/folders`, `PATCH/DELETE …/:id`, `PUT/DELETE …/:id/meetings/:meetingId`; `GET/POST /api/v1/templates`, `GET/PATCH/DELETE …/:id`, `POST …/:id/duplicate` |

## The local copy

The window draws meetings, folders and templates from a copy on this Mac, and the backend only brings that copy up to date. A page opens at once, offline too, and nothing is fetched because a tab was clicked.

- **Where**: TanStack DB collections in the window (`src/renderer/src/store`): `meetings` (the rows, with the folders each is in), `folders`, `templates`, `details` (a meeting's page: notes, transcript, your jottings, links) and `meta`. Main keeps them in one SQLite file, `userData/store/<hash of the app's address>.sqlite` (`src/main/localStore`, on Electron's built-in `node:sqlite`). The window reaches it through one bridge call, `store:persist`, which main refuses unless someone is signed in (`store:begin` gives each store in the window its number).
- **It belongs to one sign-in.** Main deletes the folder on sign-out, before a new sign-in's credentials are kept (so signing in again after an expiry, as the same person or another, starts empty), and at launch when nobody is signed in. An expired sign-in keeps it while the app stays on screen asking to sign in again. The window makes a new store for each sign-in (main counts them in `AuthSnapshot.signIn` and puts them in place one at a time, so two at the same address are still two, also when they were confirmed at the same moment), and main serves only the newest store: an answer that arrives late for the last person is refused, not written into the next person's file. The window's calls to Scribe carry their store's number too (`apiFor` in `api.ts`), and main sends none for a store whose sign-in is over, so a request that waited in the window while someone else signed in never goes out with the new person's sign-in. A token refresh or a refusal that comes back for a sign-in that has since been replaced changes nothing: it isn't stored over the new one and doesn't sign the new person out (`handleError` in `auth/service.ts`). Between that delete and the moment the new sign-in is in place, main serves no store at all, so a window that still shows the last person can't write into the emptied file. A browser sign-in that has only started deletes nothing: cancelled, the sign-in before it goes on with its copy. Signing out while a confirmed sign-in is being put in place (it waits its turn, or the last copy is being deleted) is the person's last word: that sign-in is not kept, and nobody is signed in, also when the delete then fails. If a delete fails, nothing is opened until one succeeds (the window keeps that run's copy in memory), and a new sign-in is refused with a message rather than kept beside the last person's file; the sign-in that stays gets a new number, so the window starts a store for it again. The same when the new sign-in can't be written to the Keychain: the one before it stays, in memory and on disk. A copy whose `viewer.id` differs from the sync's is thrown away as well.
- **Not encrypted by the app.** It is text on the disk, protected by the Mac's own disk encryption and file permissions, like the unsaved transcripts in `userData/pending`. A meeting that leaves the copy (deleted, or no longer shared with you) leaves the file: SQLite overwrites deleted rows (`secure_delete`), and the two places the TanStack package keeps a second copy of a row (its log of writes and its table of deleted rows) are cut to the last write and emptied after each write. SQLite's own log beside the file (`-wal`) is folded into the file and emptied whenever a row was deleted, and when the file is opened, which also clears what a crash left behind (`test/local-store.test.ts` reads the bytes of every file in the folder, while the app runs and after it quits). If the file can't be opened, or what a crash left behind can't be cleared from it, it is started again, and if that fails too the window keeps the copy in memory for that run. A sync waits for the stored pages to load, so a page whose meeting is gone is not missed. If the pages can't be read in a run, that run carries on in memory too (as the same sign-in, so a notepad's unsaved text is kept, and a notepad opened again carries on from it, also before the copy in memory has synced and said who signed in) and starts no new write to the file (an edit Scribe was still answering at that moment may be stored when the answer comes), so a meeting that goes after that stays in the file until the first sync of a later run that can read it removes it.
- **Sync** (`store/sync.ts`): `GET /api/v1/sync` when the window opens, every 5 s while it is in front (every 60 s while the last sync failed, every 5 min behind or closed to the menu bar), when it comes back to the front or back online, and right after an edit or a recording. With `have`, an unchanged copy costs one small answer; Scribe still reads the person's lists to give it. A Scribe without the route (it answers 404, or 406 to a request for JSON) is asked for the lists instead, every 5 min: `/me`, `/meetings` page by page, `/folders`, each folder's meetings and `/templates`. One place runs the sync (`store/react.tsx`); opening a page never starts one, and never asks `/me` either.
- **Meeting pages**: after a sync, the pages of the newest 100 meetings that are missing or whose `version` moved are fetched two at a time. An older meeting's page is fetched when it is opened and then kept (up to 300 pages; the ones fetched longest ago go first). Opening a meeting shows the stored page. Nothing is fetched for it when its `version` is the one the last sync gave; otherwise it is fetched behind the stored page, and every 4 s while it records or its notes are written. A Scribe without `/sync` gives no versions, so there a page is fetched each time it is opened. A page whose meeting has left the lists says "This meeting was deleted, or you no longer have access to it."
- **Edits** (`store/edits.ts`): renaming, who sees it, folders, edited notes, turning off a link, a folder's name and template, deleting a folder or template and the default template show at once and are put back with a message if the backend refuses. What only the backend can answer (a new folder's or template's id, a new link, new notes after a template change, finishing, deleting a meeting) waits for it. An answer that was on its way while an edit was made is dropped and asked for again, so a sync never undoes what was just typed. So is an answer that a sync asked for later has overtaken, and an "unchanged" for a version the copy has left meanwhile (it is looked at in turn, behind an answer that is still being stored): an older answer never puts back what a newer one took away. Changes to the copy take turns, and an edit keeps its turn until the backend has answered and its answer is stored: one made while another is still on its way shows once that one is answered (a request gives up after 30 s), and one still waiting when the copy is closed is never sent. TanStack DB stores a changed row whole, so without the turns a refused edit would stay stored under one accepted on top of it, and a slow edit would undo a notepad save that landed meanwhile. The notepad keeps the text typed last: an older page that arrives after a save doesn't replace it. Closing a notepad or the window sends what was typed at once, also while an older save is still on its way; when saves fail, the text typed last is the one kept and sent again. A notepad opened again while its text is still unsaved (offline) starts from that text, not from the older one in the copy, also before its page has loaded. A recording's notepad is on screen before the meeting's page has loaded, when the window hasn't seen what is saved yet (the notes written before the call; after signing in again during a recording, everything typed so far): text typed then is held and goes after the saved text when the page arrives, not over it, with the time it was typed (`Notepad` in `unsavedJottings.ts`). Text that a sign-in which ended couldn't save comes into the open notepad when the new copy learns who signed in, before it is sent again: it leads over the saved text, and what was typed in the notepad since goes after it (typed into a notepad that showed nothing yet, it waits for that; an edit of text the page already showed is saved as typed, and joined whole, so the start the two share is there twice; a notepad emptied meanwhile gets the text back). The two joined count as typed just after both, so Scribe keeps them whichever save lands last. The copy knows the notepad text Scribe last took at once, in memory, before its write to the page has had its turn and before the page is there: a page stored or opened meanwhile has it. So the notes written before a call, saved as its recording starts, are on the page when it opens, also when the page kept ready was read before the save landed. Notepad text that couldn't be saved (offline, an expired sign-in) is held in memory and sent when the person who typed it is signed in to the same Scribe again: a saver sends only through the sign-in that is live, and only once that sign-in's copy says it is that person on that Scribe. A notepad opened before the copy knew who was signed in sends only through the sign-in it was opened in, until the copy says who that is; if that sign-in ends first, its text is never sent, and it is dropped at the next sign-in (`unsavedJottings.ts`). Who a sign-in is, is what its copy last said: a copy that replaces the first one under the same sign-in (the pages couldn't be read) is that person before it has synced, and text typed under a sign-in whose copy first named someone else (a file that wasn't theirs, which the first sync throws away) is held for the person the sync names.
- **Limits**: there is no push, so someone else's change shows at the next sync (they run every 5 s with the window in front). A meeting that stops being shared with you stays readable from the copy until then. The notepad opens from the copy, so text typed in the moment before a newer one from another Mac arrives replaces it (Scribe keeps the one typed last). Text typed before a recording's page has loaded goes out as it is when it can't wait for the page: the notepad closes (another page, a sign-in), the window unloads, or 5 s have passed (Stop writes the notes from what is saved). It then replaces saved notes the window hadn't shown yet, as every keystroke did before the copy. Search still asks the backend.
- **How big**: 300 pages of hour-long meetings (900 transcript lines each) are a 55 MB file. Measured in one Node process on the Linux dev box, through the same request path: that file and 2,000 meeting rows load in about 0.4 s, and storing one such page takes about 3 ms. The lists are asked for before the pages, so they don't wait for them. Not measured on a Mac.

## Meeting reminders and links

1. Every 5 minutes, and on wake, the app asks `/api/v1/calendar/upcoming`. Not connected → it shows "Connect Google Calendar", which opens `connectUrl` in the browser. That link ends on Scribe's `/mac/calendar-connected`, which opens `everyapp://scribe`; the window reads the calendar again whenever it comes back to the front.

   **When Google can't be connected**, Home's "Coming up" card and Settings' Google Calendar row say what is wrong and who does what next, from the same snapshot (`calendarTrouble` in `src/renderer/src/calendar.ts`; the words are `ui/src/lib/calendar-copy.ts`). Scribe's `calendar` object carries the reason (`reason`: `not_configured`, `not_listed`, `no_gateway`), the Gateway's own sentence (`setup`), whether the person is an owner or admin (`admin`) and, for an admin, the Gateway's Providers page (`providersUrl`); a 502's `problem` carries `reason` (`reconnect`, `scope`, `api_disabled`, `not_configured`, `not_listed`, `unreachable`), `detail` and `connectUrl`. A member is told to ask an owner or admin; an admin is told where (Settings → Integrations → Providers, with **Open Providers**). A Scribe from before 2026-12 sends none of these: "not available" then reads as "not set up, an owner or admin adds Google", never as a Connect button.

   **A click always shows something** (`CalendarService.connect`, `src/main/calendar/connect.ts`). With no link in hand the app asks Scribe once more; if there is still nothing to open, a notice says why (nothing to connect, already connected, no link, the browser wouldn't open). Once the browser opens, the card says "Finish connecting in your browser" and the app asks Scribe every 4 seconds for up to 5 minutes. Connected → the card shows the meetings. Back in the window without a connection, or 5 minutes gone → "Google Calendar isn't connected yet", with who looks at a browser error, and **Try again**; finishing late within the 5 minutes still counts. The Gateway's connect pages never call the app, so a refusal there (declined consent, a wrong client, a redirect URI Google doesn't know) is seen only as "back without a connection": the browser shows what it was.
2. The lead time (default one minute) before each event that has other attendees or a call link, it notifies: **Join & take notes** (when there's a link) and **Take notes**.
3. A meeting that started without notes gets one nudge in its first minutes. A meeting Scribe is already taking notes for gets neither.
4. `everyapp://scribe/record` (from the Scribe web app) takes notes now; `everyapp://scribe/record?event=<id>&title=…&start=…[&join=1]` takes notes for that event. Any web page can open such a link, so the app always asks before recording or joining. Only a meeting in its own calendar list can be joined. (The web app still opens `talk://record`; it has to move to the new link.)

## While it records

One indicator at a time, plus the menu bar icon (which shows recording state as always):

- **The recorder bar**, at the bottom of the main window on every page (Home, another meeting, Templates, Settings): the timer, the microphone and call-audio levels, **Transcript** and **Stop**. On the recording meeting's own page, Transcript opens the live transcript beside the notes. On any other page the bar also names the meeting; clicking it anywhere but its buttons goes back to that meeting, and Transcript goes there with the transcript open. Nothing about the recording is in the sidebar.
- **The floating recorder** (the pill in the corner of the screen; Settings, "Show the floating recorder while recording") shows only while the main window is not in front: another app is frontmost, or the window is minimised, hidden, closed or on another Space. Bring the window to the front and the pill hides at once; leave it and the pill is back a quarter of a second later (so a sheet or a quick ⌘-Tab doesn't blink it). The pill never takes focus itself, so using it doesn't count as leaving the window.

The rule is `mainWindowInFront` and `shouldShowPill` in `src/main/pill.ts` (pure; `test/pill.test.ts`): recording (`starting`, `recording` or `stopping`), the setting on, and the main window not both on screen and focused. The bar is `RecorderBar` in `ui/src/screens/recording.tsx`, drawn by the meeting's page for its own recording and by `AppFrame` everywhere else.

## A recording left running

A recording goes on until someone stops it, so a forgotten one would record whatever comes after the meeting. Setting: "Stop a recording I forgot" (`autoStop`), on by default.

**You left the call:** the call app (Zoom, Meet in a browser, …) let go of the microphone, and the other side has been quiet for 30 seconds. Scribe stops without asking, like Granola, and a notification says so ("You left the call in Google Chrome. Your notes are being written."). It needs "Ask to record calls" on, and the other side heard at least once (system audio working). Sound in those 30 seconds starts them over; sound that comes back later is another call, and the rules below apply to it. Leaving the call also stops a recording that is asking, or that was told **Keep recording**.

Otherwise Scribe asks **Still recording?** when a recording looks forgotten, and stops it when nobody answers. It asks when:

| Sign | Asks after |
| --- | --- |
| The other side (system audio) was heard earlier and has gone quiet | 5 minutes of quiet |
| The calendar meeting's end time passed 5 minutes ago, and the other side is quiet | 2 minutes of quiet |
| Nobody on either side has said anything (no transcript line) | 10 minutes |

- The question is a notification with **Keep recording** and **Stop now**; clicking the notification itself keeps recording. With notifications off for Every App it is a dialog instead.
- No answer in 3 minutes: the recording stops the way Stop does (the transcript is saved and the notes are written), with a notification saying so. Nothing is discarded.
- **Keep recording** means no question for 30 minutes, then 60, then 120 at most.
- The question goes away by itself when the meeting plainly goes on: the other side makes sound again, a call app takes the microphone, or the calendar meeting is extended.
- While a call app Every App knows holds the microphone, it never asks: you presenting to a muted room, or a break in a workshop, is still a call. This needs "Ask to record calls" on; without it (or in an app Every App doesn't know) only the quiet and calendar rules apply.
- "Sound from the other side" is 3 seconds with sound out of 10, so a message ding doesn't count as a meeting. Music or a video playing after the meeting does count, so such a recording is caught only by the 10-minute rule once the room is silent.
- A meeting in the room with no call has no other side: only the calendar end and the 10-minute rule apply to it.
- While transcription is reconnecting, "nobody has spoken" can't be told and isn't counted. If the system audio tap failed, the quiet rules are off.

The rules are `StillRecordingWatch` in `src/main/stillRecording.ts` (pure, the time is passed in; `test/stillRecording.test.ts`). To try it without waiting, a dev build takes `EVERYAPP_DESKTOP_STILL_RECORDING_SPEEDUP=10` (every wait ten times shorter), and the fake helper takes `FAKE_HELPER_QUIET_AFTER_MS=20000` (the other side goes quiet 20 seconds in).

## Live transcription

1. On start, the app asks the backend for a transcription token; the backend mints an ephemeral OpenAI Realtime key through the Gateway (`gpt-live-transcribe`, PCM 24 kHz, two hours).
2. The helper opens `wss://api.openai.com/v1/realtime?intent=transcription` with that key. Client-side voice detection commits a turn after 600 ms of silence or at 30 s.
3. Two sessions: the microphone (speaker `me`) and system audio (speaker `them`).
4. Segments are posted every ten seconds and on stop. Past 2 hours the helper asks for a new key and reconnects.
5. Finish: the backend writes the notes from the jottings, the transcript and the template.

**Fallback:** when the token route answers `ai_route_not_allowed`, the helper sends 30-second WAV chunks to `/audio-chunk` instead. Near-live, no key on the Mac.

## Settings → Transcription

Three ways, one chosen at a time (setting `transcriber`):

| Choice | Setting | Where the audio goes | Transcript |
| --- | --- | --- | --- |
| **OpenAI through Scribe** (default) | `openai` | OpenAI, through the Realtime key Scribe's backend mints (above) | word by word |
| **On this Mac** | `local` | nowhere: a model downloaded to the Mac transcribes it (below) | every 20 to 30 s |
| **My own server** | `server` | the person's OpenAI-compatible server (below) | every 20 to 30 s |

A settings file from before "On this Mac" had a switch, `ownTranscription`; `true` reads as `server`.

## Transcription on this Mac

Settings → Transcription → **On this Mac** transcribes meetings with a speech model on the Mac, through [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp), the engine Handy uses. The person picks a model and downloads it once; **Cohere Transcribe 2 Nano** (Apache 2.0, 528 MB, 14 languages) is suggested. The list is the [Handy model catalog](https://models.handy.computer) (`@handy-computer/models`): speech-to-text models it curates, that the bundled engine can run, minus non-commercial licences (`cc-by-nc-*`). Each shows its size, languages, the catalog's accuracy grade for the Mac's first language, its licence (linking to its page on Hugging Face) and hints such as "English only" or "Too slow for meetings on this Mac".

1. **Download**: from Hugging Face at the revision the catalog pins, the catalog's default quantization, into `~/Library/Application Support/<app>/models/<id>/<revision>/`. It resumes after a cancel, a quit or a dropped connection, retries a failure that may pass (three times), checks there's room first (the file plus 512 MB), and is accepted only when its size and SHA-256 match the catalog. Delete removes the folder.
2. **A recording**: main starts a server on `127.0.0.1` (a random port and an API key made at each launch) and hands it to the helper exactly as it would the person's own server (below). So everything there applies: the start check, 20 to 30 s chunks, audio kept and retried for about 5 minutes per side if transcription stops answering. The meeting page says "On this Mac" instead of "Your server".
3. **The engine**: one model loaded at a time, in its own process (an Electron utility process), loaded when a recording starts, kept for 5 minutes after the last request, then unloaded. Requests queue: the two sides' chunks take turns. Apple silicon runs the model on the GPU (Metal), an Intel Mac on the CPU; a model the GPU won't load is loaded again on the CPU. Silence is answered without the model, which would make words up from it.

**The audio never leaves the Mac.** As with the person's own server there is no fallback to OpenAI or to `/audio-chunk`, and a recording whose model isn't downloaded doesn't start ("Cohere Transcribe 2 Nano isn't downloaded yet. Download it in Settings → Transcription, or choose another way to transcribe."). **The transcript text still goes to Scribe's backend, which writes the notes from it**, and Settings says so.

Dictation (voice typing) uses the same models, downloads and engine (`src/main/localModels/index.ts`: `LocalModels`).

## Your own transcription server

Settings → Transcription → **My own server** sends meeting audio to an OpenAI-compatible server the person runs (a Whisper server on the Mac, on the local network, or anywhere over https) instead of to OpenAI.

| Field | Holds |
| --- | --- |
| Server address | the base URL, usually ending in `/v1`, e.g. `http://localhost:50060/v1`. https to anywhere; plain http only to this Mac or the local network (localhost, `*.local`, private and Tailscale IPv4 ranges) |
| Model | the model name the server expects, sent as `model` |
| API key | optional; sent as `Authorization: Bearer` only when set. Kept encrypted with the sign-in (`signin.bin`, safeStorage, its key in the Keychain), never in `settings.json`, and never sent back to the window |
| Test | the helper posts one second of silence to the server, exactly as a recording would, and says how long the answer took or why there was none |

What happens in a recording:

1. The helper checks the server first. If it refuses the request (a bad key, a wrong address or model) or nothing is listening, the recording doesn't start and says why. A server that is only slow (a model still loading) is let through.
2. No Realtime key is asked for. Each side's audio is cut as the fallback cuts it (up to 30 s, at a turn's end once 20 s have gathered, silence dropped) and each chunk is posted as a 16 kHz WAV to `<address>/audio/transcriptions` with `file`, `model`, `response_format=json` and `language`. Redirects aren't followed.
3. The text that comes back is posted to `/segments` like any live turn (through the echo check), and `/finish` writes the notes. So the transcript arrives every 20 to 30 seconds, and there's no word-by-word preview.
4. If the server stops answering mid-meeting, the audio waits in memory (about 5 minutes of speech per side) and the same chunk is retried until it answers; the meeting page, and the recording bar on every other page, say "Your transcription server isn't answering. Audio is kept for up to 5 minutes." (the floating recorder says it too) Past that, the oldest waiting audio is dropped, with a warning. On stop, audio the server still won't take after two more tries is given up, and the stop says how much.

**The audio never goes anywhere else.** With this choice there is no fallback to OpenAI or to the backend's `/audio-chunk`: not when the server is down, and not when the setting is incomplete (the recording then refuses to start). **The transcript text still goes to Scribe's backend, and the backend's AI model (OpenAI, through the Gateway) writes the notes from it.** Settings says so under the choices.

Servers known to serve this endpoint: WhisperKit's local server (`argmax-cli serve`, `/v1/audio/transcriptions`) and speaches (`/v1/audio/transcriptions`). whisper.cpp's `whisper-server` serves `/inference` unless started with `--inference-path`. Ollama and LM Studio don't transcribe.

## Permissions (macOS)

| Permission | Why | How |
| --- | --- | --- |
| Microphone | your voice | `NSMicrophoneUsageDescription` ("Scribe transcribes your side of a meeting…") |
| System Audio Recording Only | the other side of the call | a Core Audio process tap, `NSAudioCaptureUsageDescription`; no Screen Recording prompt |
| Notifications | reminders | asked from Settings and onboarding |

The app must be a signed `.app` at a stable path with a stable identity (ad hoc signing loses TCC grants every rebuild), with the hardened runtime and `com.apple.security.device.audio-input`. macOS 15 or later.
