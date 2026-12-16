// Dictation in main: the key (helper `dictation.key` events) through the tap-or-hold machine, a
// recording in the helper's memory, the engine, the clipboard and ⌘V. One dictation at a time;
// refused during a meeting recording. A failed transcription never switches engine by itself:
// it says so, and the clip stays in the helper's memory for "Try again" until quit.
// No Electron import (tested): the clipboard and the helper come in as functions.

import { EventEmitter } from "node:events";
import {
  keyLabel,
  MAX_DICTATION_MS,
  MIN_DICTATION_MS,
  SILENT_PEAK,
  TAP_MS,
  type DictationKeyChoice,
  type DictationRecord,
  type DictationSession,
  type DictationSnapshot,
  type DictationView,
} from "@shared/dictation";
import type { Settings } from "@shared/ipc";
import type { DictationKeyParam, HelperCommand, HelperCommands, HelperEvent } from "@shared/protocol";
import { dictationError, engineServer, resolveEngine, type LocalSpeechModels, type ResolvedEngine, type ScribeAccess } from "./engine";
import { IDLE, isHolding, nextKeyState, type KeyInput, type KeyState } from "./keyMachine";

export interface DictationDeps {
  request<C extends HelperCommand>(cmd: C, params?: HelperCommands[C]["params"]): Promise<HelperCommands[C]["result"]>;
  settings(): Settings;
  /** The person's own server's API key (encrypted store). */
  apiKey(): string | undefined;
  /** The speech models on this Mac (src/main/localModels). */
  models?: LocalSpeechModels;
  /** Scribe's app and a fresh token, for OpenAI through the Gateway. */
  scribe?: ScribeAccess;
  signedIn?: () => boolean;
  /** A meeting is being recorded: dictation is refused. */
  meetingActive(): boolean;
  writeClipboard(text: string): void;
  now?: () => number;
  log?: (line: string) => void;
  /** A finished (or failed) dictation, for the history. */
  onDictated?: (record: DictationRecord) => void;
}

/** How long a note stays up, and an error before it hides by itself (its clip is still kept). */
export const NOTE_MS = 2_500;
export const ERROR_MS = 15_000;

const NOT_ON = "Dictation is off. Turn it on in Settings → Dictation.";
export const MEETING_NOTE = "Scribe is recording a meeting. Dictate after it ends.";

interface Job {
  clipId: string;
  durationMs: number;
  startedAt: string;
  engine: ResolvedEngine;
  target: { bundleId: string; app: string };
}

export function keyParam(choice: DictationKeyChoice, custom: Settings["dictationCustomKey"]): DictationKeyParam | null {
  if (choice !== "custom") return { kind: choice };
  return custom ? { kind: "custom", keyCode: custom.keyCode, modifiers: custom.modifiers } : null;
}

export class DictationController extends EventEmitter<{ change: []; level: [number] }> {
  private key: KeyState = IDLE;
  private session: DictationSession = { phase: "idle" };
  private tap: DictationSnapshot["tap"] = "off";
  /** Bumped by every start and cancel, so a late answer for an old dictation is ignored. */
  private gen = 0;
  private starting: Promise<boolean> | undefined;
  private engine: ResolvedEngine | undefined;
  private server: Promise<unknown> | undefined;
  private target = { bundleId: "", app: "" };
  private startedAt = "";
  private failed: Job | undefined;
  private last: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private holdTimer: NodeJS.Timeout | undefined;
  private now: () => number;
  private log: (line: string) => void;
  private sentKey = "";
  /** The last dictation failed, with the engine it used (by label: another model or engine clears it). */
  private lastFailure?: { label: string; message: string };

  constructor(private readonly deps: DictationDeps) {
    super();
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? (() => {});
  }

  get snapshot(): DictationSnapshot {
    const settings = this.deps.settings();
    const engine = resolveEngine(settings, this.deps.models, this.deps.apiKey(), this.engineContext());
    return {
      enabled: settings.dictation,
      tap: this.tap,
      engine:
        "problem" in engine
          ? { problem: engine.problem }
          : {
              id: engine.id,
              label: engine.label,
              ...(this.lastFailure && this.lastFailure.label === engine.label ? { failed: this.lastFailure.message } : {}),
            },
      session: this.session,
      hasLast: this.last !== undefined,
      history: { count: 0, revision: 0 },
    };
  }

  private engineContext() {
    return { signedIn: this.deps.signedIn?.() ?? false };
  }

  get view(): DictationView {
    const s = this.deps.settings();
    return { session: this.session, keyLabel: keyLabel(s.dictationKey, s.dictationCustomKey) };
  }

  get active(): boolean {
    return this.session.phase === "recording" || this.session.phase === "processing";
  }

  get canRetry(): boolean {
    return this.failed !== undefined;
  }

  /** Tell the helper which key to watch (or none), after a settings change or a helper restart.
   * `force` resends even if unchanged (a new helper knows nothing). */
  async syncKey(force = false): Promise<void> {
    const s = this.deps.settings();
    const key = s.dictation ? keyParam(s.dictationKey, s.dictationCustomKey) : null;
    const sent = JSON.stringify(key);
    if (!force && sent === this.sentKey) return;
    this.sentKey = sent;
    try {
      const { status } = await this.deps.request("dictation.key.set", { key });
      this.setTap(status);
      this.log(`dictation: key ${key ? key.kind : "off"}, tap ${status}`);
    } catch (error) {
      this.sentKey = "";
      this.log(`dictation: couldn't set the key (${(error as Error).message})`);
    }
    if (!key && this.active) void this.cancel();
  }

  /** The helper restarted (or died): anything it held is gone. */
  helperRestarted(): void {
    this.gen++;
    this.key = IDLE;
    this.starting = undefined;
    this.failed = undefined;
    this.tap = "off";
    if (this.active) this.setSession({ phase: "error", message: "The recorder restarted. Dictate that again.", canRetry: false });
    void this.syncKey(true);
  }

  helperEvent(event: HelperEvent): void {
    if (event.event === "dictation.key") this.keyInput(event.action);
    else if (event.event === "dictation.tap") this.setTap(event.status);
    else if (event.event === "dictation.level") {
      if (this.session.phase === "recording") this.emit("level", event.level);
    }
  }

  /** A meeting recording began: a dictation running now is dropped. */
  meetingStarted(): void {
    if (this.active) void this.cancel();
  }

  keyInput(input: KeyInput): void {
    if (!this.deps.settings().dictation) return;
    // Busy transcribing: a new press waits for that one to finish (no queue of dictations).
    if (this.session.phase === "processing" && this.key.phase === "idle" && input === "down") return;
    const now = this.now();
    const { state, outcome, hold } = nextKeyState(this.key, input, now);
    this.key = state;
    if (outcome === "start") void this.start();
    else if (outcome === "finish") void this.finish(hold ?? false);
    else if (outcome === "cancel") void this.cancel();
  }

  /** Start from the key (or a test). */
  async start(): Promise<void> {
    if (this.active) return;
    const settings = this.deps.settings();
    if (!settings.dictation) return this.refuse(NOT_ON);
    if (this.deps.meetingActive()) return this.refuse(MEETING_NOTE);
    const engine = resolveEngine(settings, this.deps.models, this.deps.apiKey(), this.engineContext());
    if ("problem" in engine) {
      this.key = IDLE;
      this.setSession({ phase: "error", message: engine.problem, canRetry: false });
      return;
    }
    const gen = ++this.gen;
    this.engine = engine;
    this.startedAt = new Date(this.now()).toISOString();
    this.target = { bundleId: "", app: "" };
    this.setSession({ phase: "recording", startedAt: this.startedAt, hold: false });
    // A local model starts loading while you talk.
    this.server = engineServer(engine, this.deps.models, this.deps.scribe);
    this.server.catch(() => {});
    this.clearTimers();
    this.timer = setTimeout(() => void this.finish(false), MAX_DICTATION_MS);
    this.holdTimer = setTimeout(() => {
      if (gen === this.gen && this.session.phase === "recording" && isHolding(this.key, this.now())) {
        this.setSession({ ...this.session, hold: true });
      }
    }, TAP_MS);
    this.starting = this.deps.request("dictation.start").then(
      (r) => {
        if (r.target) this.target = r.target;
        return true;
      },
      (error: Error & { code?: string }) => {
        if (gen !== this.gen) return false;
        this.key = IDLE;
        this.clearTimers();
        if (error.code === "meeting") this.note(MEETING_NOTE);
        else this.setSession({ phase: "error", message: error.message, canRetry: false });
        this.log(`dictation: couldn't start (${error.code ?? error.message})`);
        return false;
      },
    );
    this.log(`dictation: started (${engine.id})`);
  }

  /** Stop recording and paste what was said. */
  async finish(hold: boolean): Promise<void> {
    const gen = this.gen;
    if (this.session.phase !== "recording" || !this.starting) return;
    this.key = IDLE;
    this.clearTimers();
    if (!(await this.starting) || gen !== this.gen) return;
    const engine = this.engine!;
    let stop: { clipId: string; durationMs: number; peak?: number };
    try {
      this.setSession({ phase: "processing", startedAt: this.startedAt, durationMs: Math.max(0, this.now() - Date.parse(this.startedAt)) });
      stop = await this.deps.request("dictation.stop");
    } catch (error) {
      if (gen === this.gen) this.setSession({ phase: "error", message: (error as Error).message, canRetry: false });
      return;
    }
    if (gen !== this.gen) return;
    this.log(`dictation: stopped (${hold ? "hold" : "tap"}, ${stop.durationMs} ms)`);
    if (stop.durationMs < MIN_DICTATION_MS) {
      void this.deps.request("dictation.discard", { clipId: stop.clipId }).catch(() => {});
      this.setSession({ phase: "idle" });
      return;
    }
    if (stop.peak !== undefined && stop.peak < SILENT_PEAK) {
      void this.deps.request("dictation.discard", { clipId: stop.clipId }).catch(() => {});
      this.note("Didn't hear anything. Is the right microphone on?");
      return;
    }
    await this.transcribe({ clipId: stop.clipId, durationMs: stop.durationMs, startedAt: this.startedAt, engine, target: this.target }, gen);
  }

  /** Esc, or a chord: drop the recording. */
  async cancel(): Promise<void> {
    const wasRecording = this.session.phase === "recording";
    const starting = this.starting;
    this.gen++;
    this.key = IDLE;
    this.clearTimers();
    this.starting = undefined;
    if (this.session.phase !== "idle") this.setSession({ phase: "idle" });
    if (wasRecording && starting && (await starting)) {
      await this.deps.request("dictation.cancel").catch(() => {});
      this.log("dictation: cancelled");
    }
  }

  /** "Try again": the kept clip, the same engine. */
  async retry(): Promise<void> {
    const job = this.failed;
    if (!job || this.active) return;
    const gen = ++this.gen;
    this.server = engineServer(job.engine, this.deps.models, this.deps.scribe);
    this.server.catch(() => {});
    this.setSession({ phase: "processing", startedAt: job.startedAt, durationMs: job.durationMs });
    await this.transcribe(job, gen);
  }

  /** Closes an error or a note. */
  dismiss(): void {
    if (this.session.phase === "error" || this.session.phase === "note") {
      this.clearTimers();
      this.setSession({ phase: "idle" });
    }
  }

  /** Copy last dictation. False when there's none. */
  copyLast(): boolean {
    if (this.last === undefined) return false;
    this.deps.writeClipboard(this.last);
    return true;
  }

  /** Signed out: the last text goes too. */
  forget(): void {
    this.last = undefined;
    this.emit("change");
  }

  private async transcribe(job: Job, gen: number): Promise<void> {
    let text: string;
    try {
      const server = (await this.server) as Awaited<ReturnType<typeof engineServer>>;
      if (gen !== this.gen) return;
      ({ text } = await this.deps.request("dictation.transcribe", { clipId: job.clipId, transcription: server }));
    } catch (error) {
      if (gen !== this.gen) return;
      const e = error as Error & { code?: string };
      const gone = e.code === "no_clip";
      this.failed = gone ? undefined : job;
      // The helper's own words (an HTTP status, the server's text) go to the log, not the person.
      this.log(`dictation: transcription failed (${job.engine.id}, ${e.code ?? "error"}): ${e.message}`);
      this.record(job, "", "failed");
      const message = dictationError(job.engine.id, e.message);
      this.lastFailure = { label: job.engine.label, message };
      this.setSession({ phase: "error", message, canRetry: !gone });
      this.timer = setTimeout(() => this.dismiss(), ERROR_MS);
      return;
    }
    if (gen !== this.gen) return;
    this.failed = undefined;
    this.lastFailure = undefined;
    text = text.trim();
    if (!text) {
      this.note("Didn't catch anything.");
      return;
    }
    this.deps.writeClipboard(text);
    this.last = text;
    let pasted = false;
    try {
      ({ pasted } = await this.deps.request("dictation.paste"));
    } catch (error) {
      this.log(`dictation: paste failed (${(error as Error).message})`);
    }
    this.record(job, text, pasted ? "pasted" : "clipboard");
    this.log(`dictation: ${pasted ? "pasted" : "left on the clipboard"}`);
    if (gen !== this.gen) return;
    if (pasted) this.setSession({ phase: "idle" });
    else this.note("Copied. Press ⌘V to paste.");
  }

  private record(job: Job, text: string, delivered: DictationRecord["delivered"]): void {
    this.deps.onDictated?.({
      v: 1,
      id: job.clipId,
      createdAt: job.startedAt,
      durationMs: job.durationMs,
      text,
      segments: text ? [{ t0: 0, t1: job.durationMs, text }] : [],
      engine: job.engine.id,
      target: job.target,
      delivered,
      attachments: [],
    });
  }

  private refuse(message: string): void {
    this.key = IDLE;
    this.note(message);
  }

  private note(message: string): void {
    this.clearTimers();
    this.setSession({ phase: "note", message });
    this.timer = setTimeout(() => this.dismiss(), NOTE_MS);
  }

  private clearTimers(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.timer = undefined;
    this.holdTimer = undefined;
  }

  private setTap(status: DictationSnapshot["tap"]): void {
    if (status === this.tap) return;
    this.tap = status;
    this.emit("change");
  }

  private setSession(session: DictationSession): void {
    this.session = session;
    this.emit("change");
  }
}
