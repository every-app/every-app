import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DictationHistory, HISTORY_LIMIT } from "../src/main/dictation/history";
import { DEFAULT_SETTINGS, type Settings } from "@shared/ipc";
import { dictationStatus, parseCustomKey, type DictationRecord } from "@shared/dictation";
import type { HelperCommand, HelperCommands } from "@shared/protocol";
import { IDLE, isHolding, nextKeyState, type KeyInput, type KeyState } from "../src/main/dictation/keyMachine";
import { dictationError, engineServer, NO_LOCAL_MODEL, NO_OPENAI, NO_SERVER, OPENAI_NOT_ON_SCRIBE, resolveEngine, type LocalSpeechModels, type ResolvedEngine } from "../src/main/dictation/engine";
import { DictationController, keyParam, MEETING_NOTE, NOTE_MS } from "../src/main/dictation/controller";
import { capsuleBounds, CAPSULE } from "../src/main/dictation/capsule";
import { parseSettingsPatch, readSettings } from "../src/main/settings";
import { recordKey } from "../ui/src/lib/keys";

function run(inputs: [KeyInput, number][]): { state: KeyState; outcomes: string[] } {
  let state: KeyState = IDLE;
  const outcomes: string[] = [];
  for (const [input, at] of inputs) {
    const next = nextKeyState(state, input, at);
    state = next.state;
    if (next.outcome) outcomes.push(next.hold ? `${next.outcome}:hold` : next.outcome);
  }
  return { state, outcomes };
}

describe("tap or hold", () => {
  it("holding past 400 ms is hold-to-talk: the release pastes", () => {
    expect(run([["down", 0], ["up", 1_500]])).toEqual({ state: IDLE, outcomes: ["start", "finish:hold"] });
  });

  it("a tap keeps recording until the next press", () => {
    const r = run([["down", 0], ["up", 150]]);
    expect(r).toEqual({ state: { phase: "toggled" }, outcomes: ["start"] });
    expect(run([["down", 0], ["up", 150], ["down", 5_000], ["up", 5_100]]).outcomes).toEqual(["start", "finish"]);
  });

  it("another key in the first 400 ms cancels (⌘C still copies); later it doesn't", () => {
    expect(run([["down", 0], ["other", 120]])).toEqual({ state: IDLE, outcomes: ["start", "cancel"] });
    expect(run([["down", 0], ["other", 900], ["up", 1_200]]).outcomes).toEqual(["start", "finish:hold"]);
  });

  it("a chord during a tapped dictation keeps it recording", () => {
    const r = run([["down", 0], ["up", 100], ["down", 3_000], ["other", 3_050], ["up", 3_200]]);
    expect(r).toEqual({ state: { phase: "toggled" }, outcomes: ["start"] });
  });

  it("Esc cancels either way, and does nothing when idle", () => {
    expect(run([["down", 0], ["escape", 2_000]]).outcomes).toEqual(["start", "cancel"]);
    expect(run([["down", 0], ["up", 100], ["escape", 2_000]]).outcomes).toEqual(["start", "cancel"]);
    expect(run([["escape", 0], ["up", 10], ["other", 20]])).toEqual({ state: IDLE, outcomes: [] });
  });

  it("knows when it's a hold", () => {
    expect(isHolding({ phase: "pressed", at: 0 }, 399)).toBe(false);
    expect(isHolding({ phase: "pressed", at: 0 }, 400)).toBe(true);
    expect(isHolding({ phase: "toggled" }, 9_000)).toBe(false);
  });
});

const nano = { id: "cohere-transcribe-2-nano", name: "Cohere Transcribe 2 Nano" };
const whisper = { id: "whisper-large-v3-turbo", name: "Whisper Large v3 Turbo" };
const own: Partial<Settings> = { transcriptionBaseUrl: "http://localhost:50060/v1", transcriptionModel: "large-v3" };

/** Models on this Mac: `ready` are downloaded; the first one listed is the suggested one. */
function fakeModels(offered: { id: string; name: string }[], ready: string[]): LocalSpeechModels {
  return {
    resolveModelId: (chosen) => (chosen && offered.some((m) => m.id === chosen) ? chosen : offered[0]?.id),
    readyModelIds: () => ready,
    modelName: (id) => offered.find((m) => m.id === id)?.name ?? id,
    localTranscriptionServer: async (id) => ({ baseUrl: "http://127.0.0.1:50061/v1", model: id }),
  };
}

describe("the engine (the same choice as meetings)", () => {
  const s = (patch: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...patch });
  const out = { signedIn: false };
  const signedIn = { signedIn: true };

  it("On this Mac: the chosen model if it's on offer, else the suggested one, once downloaded", () => {
    const models = fakeModels([nano, whisper], [nano.id, whisper.id]);
    expect(resolveEngine(s({ transcriber: "local" }), models, undefined, out)).toMatchObject({ id: "local", modelId: nano.id, label: "On this Mac · Cohere Transcribe 2 Nano" });
    expect(resolveEngine(s({ transcriber: "local", localModel: whisper.id }), models, undefined, out)).toMatchObject({ modelId: whisper.id });
    expect(resolveEngine(s({ transcriber: "local", localModel: "gone" }), models, undefined, out)).toMatchObject({ modelId: nano.id });
    expect(resolveEngine(s({ transcriber: "local" }), fakeModels([nano], []), undefined, out)).toEqual({ problem: NO_LOCAL_MODEL });
  });

  it("never another engine than the one chosen", () => {
    const models = fakeModels([nano], [nano.id]);
    expect(resolveEngine(s({ ...own, transcriber: "server" }), models, undefined, signedIn)).toMatchObject({ id: "ownServer", params: { baseUrl: "http://localhost:50060/v1", model: "large-v3" } });
    expect(resolveEngine(s({ transcriber: "server" }), models, undefined, signedIn)).toEqual({ problem: NO_SERVER });
    expect(resolveEngine(s({ transcriber: "openai" }), models, undefined, out)).toEqual({ problem: NO_OPENAI });
  });

  it("OpenAI through the Gateway, at Scribe's dictation route", async () => {
    const engine = resolveEngine(s({ transcriber: "openai" }), undefined, undefined, signedIn);
    expect(engine).toMatchObject({ id: "openai" });
    const scribe = async () => ({ appUrl: "https://scribe.example.com", accessToken: "at_1" });
    await expect(engineServer(engine as ResolvedEngine, undefined, scribe)).resolves.toEqual({
      baseUrl: "https://scribe.example.com/api/v1/dictation",
      model: "gpt-4o-mini-transcribe",
      apiKey: "at_1",
    });
    await expect(engineServer(engine as ResolvedEngine, undefined, async () => undefined)).rejects.toThrow();
  });

  it("failures name the engine in use and never show an HTTP status", () => {
    // A Scribe without the dictation route: TanStack Start answers the API path as a page, 406.
    const old406 = "Your transcription server answered HTTP 406: Only HTML requests are supported here.";
    expect(dictationError("openai", old406)).toBe(OPENAI_NOT_ON_SCRIBE);
    expect(dictationError("openai", "Your transcription server has no /audio/transcriptions at that address, or doesn't know the model (HTTP 404).")).toBe(OPENAI_NOT_ON_SCRIBE);
    expect(dictationError("openai", "Your transcription server refused the API key (HTTP 401).")).toMatch(/Gateway refused the sign-in/);
    expect(dictationError("openai", "Your transcription server at scribe.example.com isn't answering.")).toMatch(/Couldn't reach your Gateway/);
    expect(dictationError("ownServer", "Your transcription server refused the API key (HTTP 403): no.")).toMatch(/^Your own server refused the API key/);
    expect(dictationError("local", "Your transcription server answered HTTP 500.")).toMatch(/speech model on this Mac/);
    for (const engine of ["openai", "ownServer", "local"] as const) {
      for (const raw of [old406, "Your transcription server answered HTTP 500: boom."]) {
        const said = dictationError(engine, raw);
        expect(said).not.toMatch(/HTTP|\d{3}|transcription server|Only HTML/);
      }
    }
  });
});

describe("dictation status (Settings and the setup)", () => {
  const live = { enabled: true, tap: "live" as const, engine: { id: "local" as const, label: "On this Mac · Nano" } };

  it("ready only with Accessibility, the mic, an engine and the key heard", () => {
    expect(dictationStatus(live, "granted", "granted")).toEqual({ ready: true, prerequisites: true });
    expect(dictationStatus({ ...live, tap: "noAccess" }, "granted", "granted").ready).toBe(false);
  });

  it("off says nothing; on and broken says the one thing and its fix", () => {
    expect(dictationStatus({ ...live, enabled: false }, "denied", "needed")).toEqual({ ready: false, prerequisites: false });
    const failed = { ...live, engine: { ...live.engine, failed: "OpenAI couldn't write that down. Try again." } };
    expect(dictationStatus(failed, "granted", "granted")).toEqual({
      ready: false,
      prerequisites: true,
      problem: { message: "OpenAI couldn't write that down. Try again.", fix: "speech" },
    });
    expect(dictationStatus(live, "denied", "granted").problem).toEqual({ message: "Accessibility is off, so Every App can't hear the key.", fix: "accessibility" });
    expect(dictationStatus(live, "granted", "needed").problem?.fix).toBe("mic");
    expect(dictationStatus({ ...live, engine: { problem: NO_LOCAL_MODEL } }, "granted", "granted").problem).toEqual({ message: NO_LOCAL_MODEL, fix: "speech" });
  });
});

describe("dictation settings", () => {
  it("are off until set up, Right ⌘", () => {
    expect(readSettings({})).toMatchObject({ dictation: false, dictationSetUp: false, dictationKey: "rightCommand", dictationCustomKey: null });
  });

  it("dictation that was on before its setup existed counts as set up", () => {
    expect(readSettings({ dictation: true })).toMatchObject({ dictation: true, dictationSetUp: true });
    expect(readSettings({ dictation: false, dictationSetUp: false })).toMatchObject({ dictationSetUp: false });
  });

  it("a custom key needs ⌘, ⌃ or ⌥ and isn't the record shortcut", () => {
    expect(parseSettingsPatch({ dictationCustomKey: { keyCode: 49, modifiers: ["alt"], label: "⌥Space" } })).not.toBeNull();
    expect(parseSettingsPatch({ dictationCustomKey: { keyCode: 0, modifiers: [], label: "A" } })).toBeNull();
    expect(parseSettingsPatch({ dictationCustomKey: { keyCode: 0, modifiers: ["shift"], label: "⇧A" } })).toBeNull();
    expect(parseCustomKey({ keyCode: 15, modifiers: ["ctrl", "alt", "cmd"], label: "⌃⌥⌘R" })).toBeNull();
    expect(parseCustomKey({ keyCode: 15, modifiers: ["ctrl", "alt", "cmd"], label: "x", extra: 1 })).toBeNull();
    expect(parseSettingsPatch({ dictationEngine: "openai" })).toBeNull();
  });

  it("records a chord from the window's key press", () => {
    const e = { code: "Space", metaKey: false, ctrlKey: false, altKey: true, shiftKey: false };
    expect(recordKey(e)).toEqual({ keyCode: 49, modifiers: ["alt"], label: "⌥Space" });
    expect(recordKey({ ...e, altKey: false, code: "KeyA" })).toHaveProperty("problem");
    expect(recordKey({ code: "KeyR", metaKey: true, ctrlKey: true, altKey: true, shiftKey: false })).toHaveProperty("problem");
    expect(recordKey({ ...e, code: "AltRight" })).toBeNull();
  });

  it("the helper gets the key, or none", () => {
    expect(keyParam("fn", null)).toEqual({ kind: "fn" });
    expect(keyParam("custom", null)).toBeNull();
    expect(keyParam("custom", { keyCode: 49, modifiers: ["alt"], label: "⌥Space" })).toEqual({ kind: "custom", keyCode: 49, modifiers: ["alt"] });
  });
});

describe("the capsule", () => {
  it("sits at the bottom middle of the work area", () => {
    expect(capsuleBounds({ x: 0, y: 25, width: 1440, height: 800 })).toEqual({ x: 480, y: 25 + 800 - CAPSULE.height - 24, width: CAPSULE.width, height: CAPSULE.height });
  });
});

/** A helper that answers dictation commands from a script. */
class FakeHelper {
  calls: { cmd: HelperCommand; params: unknown }[] = [];
  transcribe: () => Promise<{ text: string; ms: number }> = async () => ({ text: " Hello there. ", ms: 300 });
  start: () => Promise<HelperCommands["dictation.start"]["result"]> = async () => ({ startedAt: "", target: { bundleId: "com.apple.Notes", app: "Notes" } });
  durationMs = 2_000;
  pasted = true;
  request = async <C extends HelperCommand>(cmd: C, params?: HelperCommands[C]["params"]): Promise<HelperCommands[C]["result"]> => {
    this.calls.push({ cmd, params });
    const answer = async (): Promise<unknown> => {
      switch (cmd) {
        case "dictation.key.set":
          return { status: "live" };
        case "dictation.start":
          return this.start();
        case "dictation.stop":
          return { clipId: "c1", durationMs: this.durationMs };
        case "dictation.transcribe":
          return this.transcribe();
        case "dictation.paste":
          return { pasted: this.pasted };
        default:
          return {};
      }
    };
    return (await answer()) as HelperCommands[C]["result"];
  };
  cmds() {
    return this.calls.map((c) => c.cmd);
  }
}

describe("the controller", () => {
  let helper: FakeHelper;
  let settings: Settings;
  let clipboard: string[];
  let records: DictationRecord[];
  let meeting: boolean;
  let now: number;
  const models = fakeModels([nano], [nano.id]);
  const make = () =>
    new DictationController({
      request: helper.request,
      settings: () => settings,
      apiKey: () => undefined,
      models,
      meetingActive: () => meeting,
      writeClipboard: (t) => clipboard.push(t),
      now: () => now,
      onDictated: (r) => records.push(r),
    });
  const settle = () => new Promise((r) => setImmediate(r));

  beforeEach(() => {
    helper = new FakeHelper();
    settings = { ...DEFAULT_SETTINGS, dictation: true, transcriber: "local" };
    clipboard = [];
    records = [];
    meeting = false;
    now = 1_000_000;
  });
  afterEach(() => vi.useRealTimers());

  it("hold, talk, release: transcribed on this Mac, pasted, the clipboard keeps the text", async () => {
    const d = make();
    d.keyInput("down");
    expect(d.view.session.phase).toBe("recording");
    now += 3_000;
    d.keyInput("up");
    await settle();
    await settle();
    expect(helper.cmds()).toEqual(["dictation.start", "dictation.stop", "dictation.transcribe", "dictation.paste"]);
    expect(helper.calls[2]!.params).toEqual({ clipId: "c1", transcription: { baseUrl: "http://127.0.0.1:50061/v1", model: nano.id } });
    expect(clipboard).toEqual(["Hello there."]);
    expect(d.view.session).toEqual({ phase: "idle" });
    expect(records).toMatchObject([{ v: 1, text: "Hello there.", engine: "local", delivered: "pasted", target: { app: "Notes" }, durationMs: 2_000 }]);
    expect(d.copyLast()).toBe(true);
  });

  it("without Accessibility the words wait on the clipboard", async () => {
    helper.pasted = false;
    const d = make();
    await d.start();
    await d.finish(false);
    expect(d.view.session).toEqual({ phase: "note", message: "Copied. Press ⌘V to paste." });
    expect(records[0]!.delivered).toBe("clipboard");
  });

  it("a chord cancels and nothing is transcribed", async () => {
    const d = make();
    d.keyInput("down");
    now += 100;
    d.keyInput("other");
    await settle();
    await settle();
    expect(helper.cmds()).toEqual(["dictation.start", "dictation.cancel"]);
    expect(d.view.session.phase).toBe("idle");
  });

  it("a failure keeps the clip for Try again and never switches engine", async () => {
    helper.transcribe = async () => {
      throw Object.assign(new Error("Your transcription server at 127.0.0.1:50061 isn't answering."), { code: "transcription_server" });
    };
    const d = make();
    await d.start();
    await d.finish(false);
    expect(d.view.session).toEqual({ phase: "error", message: "The speech model on this Mac couldn't write that down. Try again.", canRetry: true });
    expect(records[0]!.delivered).toBe("failed");
    expect(d.snapshot.engine.failed).toBe("The speech model on this Mac couldn't write that down. Try again.");
    helper.transcribe = async () => ({ text: "Second time.", ms: 10 });
    await d.retry();
    expect(d.snapshot.engine.failed).toBeUndefined();
    expect(clipboard).toEqual(["Second time."]);
    const transcribes = helper.calls.filter((c) => c.cmd === "dictation.transcribe");
    expect(transcribes.map((c) => (c.params as { clipId: string }).clipId)).toEqual(["c1", "c1"]);
    expect(d.canRetry).toBe(false);
  });

  it("is refused during a meeting, with a note that goes away", async () => {
    vi.useFakeTimers();
    meeting = true;
    const d = make();
    d.keyInput("down");
    expect(d.view.session).toEqual({ phase: "note", message: MEETING_NOTE });
    expect(helper.cmds()).toEqual([]);
    vi.advanceTimersByTime(NOTE_MS);
    expect(d.view.session.phase).toBe("idle");
  });

  it("with no engine it says how to set one up", async () => {
    settings = { ...settings, transcriber: "server" };
    const d = make();
    await d.start();
    expect(d.view.session).toMatchObject({ phase: "error", canRetry: false });
    expect(helper.cmds()).toEqual([]);
  });

  it("drops a clip too short to have words", async () => {
    helper.durationMs = 100;
    const d = make();
    await d.start();
    await d.finish(false);
    expect(helper.cmds()).toEqual(["dictation.start", "dictation.stop", "dictation.discard"]);
    expect(d.view.session.phase).toBe("idle");
  });

  it("doesn't send silence (a model may make words up)", async () => {
    const d = make();
    helper.request = (async (cmd: HelperCommand, params?: unknown) => {
      helper.calls.push({ cmd, params });
      if (cmd === "dictation.stop") return { clipId: "c1", durationMs: 2_000, peak: 0.001 };
      return cmd === "dictation.start" ? { startedAt: "" } : {};
    }) as FakeHelper["request"];
    const quiet = new DictationController({ request: helper.request, settings: () => settings, apiKey: () => undefined, models, meetingActive: () => false, writeClipboard: (t) => clipboard.push(t) });
    await quiet.start();
    await quiet.finish(false);
    expect(helper.cmds()).toEqual(["dictation.start", "dictation.stop", "dictation.discard"]);
    expect(quiet.view.session).toMatchObject({ phase: "note" });
    expect(d.view.session.phase).toBe("idle");
  });

  it("does nothing while off, and tells the helper the key", async () => {
    settings = { ...settings, dictation: false };
    const d = make();
    d.keyInput("down");
    expect(helper.cmds()).toEqual([]);
    await d.syncKey();
    expect(helper.calls.at(-1)).toEqual({ cmd: "dictation.key.set", params: { key: null } });
    settings = { ...settings, dictation: true, dictationKey: "rightOption" };
    await d.syncKey();
    expect(helper.calls.at(-1)).toEqual({ cmd: "dictation.key.set", params: { key: { kind: "rightOption" } } });
    expect(d.snapshot.tap).toBe("live");
  });

  it("a mic refusal is said, and the key machine is ready again", async () => {
    helper.start = async () => {
      throw Object.assign(new Error("Every App needs the microphone."), { code: "mic_denied" });
    };
    const d = make();
    d.keyInput("down");
    await settle();
    expect(d.view.session).toMatchObject({ phase: "error", message: "Every App needs the microphone." });
    d.keyInput("up");
    expect(helper.cmds()).toEqual(["dictation.start"]);
  });
});

describe("the history", () => {
  const cipher = {
    isAvailable: () => true,
    encrypt: (plain: string) => Buffer.from(Buffer.from(plain).toString("base64")),
    decrypt: (data: Buffer) => Buffer.from(data.toString(), "base64").toString(),
  };
  const record = (id: string, text = `text ${id}`, delivered: DictationRecord["delivered"] = "pasted"): DictationRecord => ({
    v: 1,
    id,
    createdAt: "2026-12-09T08:00:00.000Z",
    durationMs: 1_000,
    text,
    segments: [{ t0: 0, t1: 1_000, text }],
    engine: "local",
    target: { bundleId: "com.tinyspeck.slackmacgap", app: "Slack" },
    delivered,
    attachments: [],
  });
  const path = () => join(mkdtempSync(join(tmpdir(), "everyapp-dictations-")), "dictations.bin");

  it("keeps the newest 50, encrypted, 0600, and reads them back", () => {
    const p = path();
    const h = new DictationHistory(p, cipher);
    for (let i = 0; i < 55; i++) h.add(record(`d${i}`));
    expect(h.list()).toHaveLength(HISTORY_LIMIT);
    expect(h.list()[0]!.id).toBe("d54");
    expect(readFileSync(p, "utf8")).not.toContain("text d54");
    expect(statSync(p).mode & 0o777).toBe(0o600);
    const again = new DictationHistory(p, cipher);
    again.load();
    expect(again.list().map((r) => r.id)).toEqual(h.list().map((r) => r.id));
  });

  it("a Try again that worked replaces its failure; Copy last skips failures", () => {
    const h = new DictationHistory(path(), cipher);
    h.add(record("a"));
    h.add(record("b", "", "failed"));
    expect(h.newest?.id).toBe("a");
    h.add(record("b", "fixed"));
    expect(h.list().map((r) => [r.id, r.text])).toEqual([["b", "fixed"], ["a", "text a"]]);
  });

  it("delete, clear (the file goes), and memory-only for a dev build", () => {
    const p = path();
    const h = new DictationHistory(p, cipher);
    h.add(record("a"));
    h.add(record("b"));
    h.remove("a");
    expect(h.list().map((r) => r.id)).toEqual(["b"]);
    const rev = h.revision;
    h.clear();
    expect(h.revision).toBe(rev + 1);
    expect(existsSync(p)).toBe(false);
    const dev = new DictationHistory(path(), { ...cipher, isAvailable: () => false }, true);
    dev.add(record("x"));
    expect(dev.list()).toHaveLength(1);
  });

  it("keeps the last committed records when encryption fails", () => {
    let available = true;
    const p = path();
    const h = new DictationHistory(p, { ...cipher, isAvailable: () => available });
    h.add(record("a"));
    h.add(record("b"));
    const revision = h.revision;
    available = false;
    expect(() => h.add(record("c"))).toThrow(/save/);
    expect(() => h.remove("b")).toThrow(/save/);
    expect(h.list().map((r) => r.id)).toEqual(["b", "a"]);
    expect(h.revision).toBe(revision);
    const again = new DictationHistory(p, cipher);
    again.load();
    expect(again.list()).toEqual(h.list());
  });

  it("clears disk without reading history when retention is off", () => {
    const p = path();
    new DictationHistory(p, cipher).add(record("a"));
    const decrypt = vi.fn(cipher.decrypt);
    const h = new DictationHistory(p, { ...cipher, decrypt });
    h.load(false);
    expect(decrypt).not.toHaveBeenCalled();
    expect(h.list()).toEqual([]);
    expect(existsSync(p)).toBe(false);
  });

  it("reports an unsuccessful clear and forgets the in-memory copy", () => {
    const p = path();
    const h = new DictationHistory(p, cipher);
    h.add(record("a"));
    rmSync(p);
    mkdirSync(p);
    expect(() => h.clear()).toThrow(/delete/);
    expect(h.list()).toEqual([]);
    expect(() => h.clear()).toThrow(/delete/);
  });

  it("an unreadable file starts a new history", () => {
    const p = path();
    writeFileSync(p, "garbage");
    const h = new DictationHistory(p, cipher);
    h.load();
    expect(h.list()).toEqual([]);
  });
});
