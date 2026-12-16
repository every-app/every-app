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
- **The desktop app** owns sign-in (tokens encrypted with safeStorage), the tray, calendar reminders, call prompts and updates. It never holds an API key.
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
| `PUT /api/v1/meetings/:id/jottings`, `PUT …/notes` | the notepad (last write wins by `updatedAt`) and edited notes |
| `POST /api/v1/meetings/:id/transcription-token` | `{ value, expiresAt, model, sampleRate }`: an ephemeral OpenAI Realtime key |
| `POST /api/v1/meetings/:id/audio-chunk` | the fallback: a ≤ 30 s WAV, transcribed by the backend, audio dropped |
| `POST /api/v1/meetings/:id/segments` | transcript segments, at most 500 per post; a `seq` already stored is skipped |
| `POST /api/v1/meetings/:id/finish` | stop; the backend writes the notes in the background |
| `POST/DELETE /api/v1/meetings/:id/share…` | public links |
| folders, templates | `GET/POST /api/v1/folders`, `PATCH/DELETE …/:id`, `PUT/DELETE …/:id/meetings/:meetingId`; `GET/POST /api/v1/templates`, `GET/PATCH/DELETE …/:id`, `POST …/:id/duplicate` |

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
