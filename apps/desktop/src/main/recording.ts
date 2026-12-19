// Starting and stopping a recording: create the meeting (on the Scribe signed in to, or in the
// library on this Mac), hand the helper the meeting id and a token, and follow the helper's state
// and transcript. Electron-free, for the tests.

import { EventEmitter } from "node:events";
import type { Attendee, CalendarEvent } from "@shared/api";
import type { RecordingSnapshot } from "@shared/ipc";
import type { HelperEvent, TranscriptSegment } from "@shared/protocol";
import type { TranscriptionServerParams } from "@shared/transcriptionServer";
import type { ApiClient } from "./api/client";
import type { AuthService } from "./auth/service";
import { errorMessage } from "./auth/oauth";
import { HelperRequestError, type HelperSupervisor } from "./helper/supervisor";

export interface StartOptions {
  title: string;
  startsAt?: string;
  calendarEventId?: string;
  attendees?: Attendee[];
}

/**
 * What the recording says when the helper gave up on some audio (error `fallback_backlog`). The
 * helper's own words are for a person's own server, which this app no longer offers, so they are
 * said again here: the audio that waited past 5 minutes, or the seconds the model wouldn't take.
 */
export function droppedAudioWarning(helperMessage: string): string {
  const seconds = /(\d+) s of audio couldn't be transcribed/.exec(helperMessage)?.[1];
  if (seconds) return `The speech model on this Mac couldn't write down ${seconds} ${seconds === "1" ? "second" : "seconds"} of audio.`;
  return "The speech model on this Mac fell more than 5 minutes behind, so the oldest audio wasn't written down.";
}

export interface RecordingEvents {
  change: [RecordingSnapshot];
  /** A recording ended with audio the speech model never wrote down (`droppedAudioWarning`):
   * main notifies the person, since the recording's own warning goes with it. */
  audioDropped: [string];
  /** The helper died mid-recording; main notifies the person. `meetingId` is being finished. */
  crashed: [{ meetingId?: string }];
  /** A stop couldn't save everything: keep it and replay it later (pending.ts). */
  unsaved: [{ meetingId: string; appUrl: string; segments: TranscriptSegment[]; needsFinish: boolean }];
}

const NO_LIBRARY = "Every App couldn't open its library on this Mac. Quit Every App and open it again.";

export class RecordingController extends EventEmitter<RecordingEvents> {
  private snapshot: RecordingSnapshot = { state: "idle" };
  /** Recordings cut short by a helper crash since launch (for diagnostics). */
  crashCount = 0;
  /** While offline or waiting for a new sign-in, failed posts are expected (the helper keeps them
   * and retries); main's banner says so, so they aren't shown as a recording error. */
  saveFailuresExpected: () => boolean = () => false;
  /** Why a recording can't start right now (a microphone test is running), or undefined. */
  startBlocked: () => string | undefined = () => undefined;
  /** Where the audio becomes text: the speech model's server on this Mac (transcription.ts). It
   * rejects when that isn't ready (a model not downloaded): the recording then doesn't start,
   * since its audio must not go anywhere else. */
  transcription: () => Promise<TranscriptionServerParams> = async () => {
    throw new Error("No speech model is set up.");
  };
  /** What must be up before a recording starts (the library's server for the recorder, when the
   * library on this Mac is in use). Rejects when it can't be: the recording then doesn't start. */
  prepare: () => Promise<void> = async () => {};
  private model: string | undefined;
  /** Where the recording under way keeps its meeting (`ApiClient.appUrl`): what it couldn't save
   * is kept for there, also when the app has moved to another place since (a Gateway connected
   * or disconnected while it stopped). */
  private appUrl: string | undefined;

  constructor(
    private readonly auth: AuthService,
    private readonly helper: HelperSupervisor,
    private readonly log: (...parts: unknown[]) => void = () => {},
  ) {
    super();
    helper.on("event", (event) => this.onHelperEvent(event));
    helper.on("exit", ({ wasRecording }) => {
      if (this.snapshot.state === "idle") return;
      const meetingId = this.snapshot.meetingId;
      const cutShort = wasRecording || !!meetingId;
      this.set({ state: "idle", error: cutShort ? "The recorder stopped unexpectedly. What it saved is kept." : undefined }, true);
      if (cutShort) {
        this.crashCount++;
        this.log(`recording ${meetingId ?? ""} cut short by a helper crash (${this.crashCount} since launch)`);
        this.emit("crashed", { meetingId });
      }
      // The helper didn't get to /finish: do it, so notes are written from what was posted.
      if (meetingId) void this.sameApi()?.finish(meetingId).catch((e) => this.log(`finish after crash failed: ${errorMessage(e)}`));
    });
  }

  get state(): RecordingSnapshot {
    return this.snapshot;
  }

  get isActive(): boolean {
    return this.snapshot.state !== "idle";
  }

  /** The speech model the recording under way was started with (it mustn't be deleted meanwhile). */
  get speechModel(): string | undefined {
    return this.isActive ? this.model : undefined;
  }

  /** Where the recording under way keeps its meeting (the `appUrl` of the place it started on). */
  get place(): string | undefined {
    return this.isActive ? this.appUrl : undefined;
  }

  /**
   * A token for the recorder to go on posting with, from the app's sign-in now. Undefined when the
   * app has moved to another place since the recording started (a Gateway connected or
   * disconnected, another Gateway signed in to): that place's token is not this recording's to
   * have, and is never sent to the server it posts to. `fresh`: refreshed first (the last was refused).
   */
  async recorderToken(fresh = false): Promise<string | undefined> {
    const api = this.sameApi();
    if (!this.isActive || !api) return undefined;
    const token = fresh ? await this.auth.freshAccessToken() : await this.auth.accessToken();
    // The sign-in can change while the token is fetched.
    return this.isActive && this.sameApi() === api ? token : undefined;
  }

  static titleFor(event: CalendarEvent): StartOptions {
    return { title: event.title, startsAt: event.start, calendarEventId: event.id, attendees: event.attendees };
  }

  static nowTitle(now = new Date()): string {
    return `Meeting at ${now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  }

  async start(options: StartOptions): Promise<void> {
    if (this.isActive) throw new Error(`Scribe is already taking notes for “${this.snapshot.title}”.`);
    const blocked = this.startBlocked();
    if (blocked) throw new Error(blocked);
    // One sign-in for the whole start: the meeting is made, and the recorder posts, where the app
    // was when it was asked. If a Gateway is connected or disconnected meanwhile, nothing starts.
    const api = this.auth.api;
    if (!api) throw new Error("Sign in to Scribe first.");
    const stillThere = () => {
      if (!this.auth.api) throw new Error("You're signed out. Sign in again.");
      if (this.auth.api !== api) throw new Error("Every App changed where it keeps your meetings while this one was starting. Start it again.");
    };
    await this.prepare();
    const transcription = await this.transcription();
    if (this.isActive) throw new Error(`Scribe is already taking notes for “${this.snapshot.title}”.`);
    stillThere();
    this.model = transcription.model;
    this.appUrl = api.appUrl;
    this.set({ state: "starting", title: options.title, calendarEventId: options.calendarEventId, error: undefined }, true);
    let meetingId: string | undefined;
    try {
      await this.ensureMic();
      stillThere();
      if (!this.auth.recorderBase) throw new Error(NO_LIBRARY);
      meetingId = await api.createMeeting({
        title: options.title,
        startsAt: options.startsAt ?? new Date().toISOString(),
        calendarEventId: options.calendarEventId,
        attendees: options.attendees?.length ? options.attendees : undefined,
      });
      this.set({ meetingId });
      const accessToken = await this.auth.accessToken();
      if (!accessToken) throw new Error("You're signed out. Sign in again.");
      // Read together, with nothing awaited between: the token and the address are one sign-in's.
      stillThere();
      const apiBase = this.auth.recorderBase;
      if (!apiBase) throw new Error(NO_LIBRARY);
      const { startedAt } = await this.helper.request("record.start", {
        meetingId,
        apiBase,
        accessToken,
        transcription,
      });
      this.set({ state: "recording", startedAt });
      this.log(`recording ${meetingId}`);
    } catch (error) {
      // Cancelled (stopped while still starting: a normal outcome, nothing captured, no /finish) or
      // failed: either way the meeting has no recording behind it. Delete it, so it doesn't sit in
      // the list as "recording" or as an empty meeting.
      if (meetingId) void this.discard(api, meetingId);
      if (error instanceof HelperRequestError && error.code === "cancelled") {
        this.log(`start of ${meetingId ?? "a meeting"} cancelled by a stop`);
        this.set({ state: "idle" }, true);
        return;
      }
      // The helper speaks of "your transcription server": say it is the model on this Mac.
      if (error instanceof HelperRequestError && error.code === "transcription_server") {
        this.log(`local transcription server refused at start: ${errorMessage(error)}`);
        error = new Error("The speech model on this Mac didn't answer. Try again, or choose another model in Settings → Speech to text.");
      }
      this.auth.handleError(error, api);
      this.set({ state: "idle", error: errorMessage(error) }, true);
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.snapshot.state !== "recording" && this.snapshot.state !== "starting") return;
    this.set({ state: "stopping", stopping: true, stoppingSince: new Date().toISOString() });
    try {
      const meetingId = this.snapshot.meetingId;
      const { segments, cancelled, finished, unsaved } = await this.helper.request("record.stop");
      this.log(cancelled ? "stopped before the recording started (cancelled)" : `stopped; ${segments} segments${unsaved?.length ? `, ${unsaved.length} unsaved` : ""}${finished === false ? ", not finished" : ""}`);
      const leftovers = Array.isArray(unsaved) ? unsaved : [];
      const appUrl = this.appUrl ?? this.auth.api?.appUrl ?? this.auth.state.appUrl;
      if (!cancelled && meetingId && appUrl && (leftovers.length || finished === false)) {
        // The helper skips /finish whenever it hands segments back, so those always need it.
        this.emit("unsaved", { meetingId, appUrl, segments: leftovers, needsFinish: finished === false || leftovers.length > 0 });
      }
      const dropped = this.snapshot.warning;
      this.set({ state: "idle", error: undefined }, true);
      if (dropped && !cancelled) this.emit("audioDropped", dropped);
    } catch (error) {
      // Already stopped on its own: nothing to do.
      if (error instanceof HelperRequestError && error.code === "not_recording") return this.set({ state: "idle" }, true);
      this.set({ state: "idle", error: errorMessage(error) }, true);
      throw error;
    }
  }

  /** `api`: where the meeting was made (the app may have moved on since). */
  private async discard(api: ApiClient, meetingId: string): Promise<void> {
    try {
      await api.deleteMeeting(meetingId);
      this.log(`deleted meeting ${meetingId}: its recording never started`);
    } catch (error) {
      this.log(`couldn't delete meeting ${meetingId} after a failed start: ${errorMessage(error)}`);
    }
  }

  /** The API of the place the recording started on, if the app is still there. */
  private sameApi() {
    const api = this.auth.api;
    return api && api.appUrl === this.appUrl ? api : undefined;
  }

  /** Asks for the mic before the first recording (never from inside capture). */
  private async ensureMic(): Promise<void> {
    let status = await this.helper.refreshPermissions();
    if (status.mic === "undetermined") status = await this.helper.requestPermission("mic");
    if (status.mic === "denied") {
      throw new Error("Microphone access is off for Every App. Turn it on in System Settings → Privacy & Security → Microphone.");
    }
  }

  private onHelperEvent(event: HelperEvent): void {
    switch (event.event) {
      case "state":
        if (event.recording) {
          this.set({ state: this.snapshot.state === "stopping" ? "stopping" : "recording", mic: event.mic, system: event.system, transcription: event.transcription });
        } else if (this.snapshot.state === "recording") {
          this.set({ state: "idle" }, true);
        }
        break;
      case "transcript.segment":
        this.set({ lastLine: event.text });
        break;
      case "error":
        // save_failed: segments didn't reach the Worker (the helper retries); say so.
        if (event.fatal || (event.code === "save_failed" && !this.saveFailuresExpected())) this.set({ error: event.message });
        // fallback_backlog: the speech model left some audio untranscribed; keep going. The helper
        // speaks of "your transcription server", so the words are ours.
        else if (event.code === "fallback_backlog") {
          this.log(`audio left untranscribed: ${event.message}`);
          this.set({ warning: droppedAudioWarning(event.message) });
        }
        break;
    }
  }

  /** `reset` drops everything from the last recording first. */
  private set(patch: Partial<RecordingSnapshot>, reset = false): void {
    const base: RecordingSnapshot = reset ? { state: "idle" } : this.snapshot;
    this.snapshot = { ...base, ...patch };
    this.emit("change", this.snapshot);
  }
}
