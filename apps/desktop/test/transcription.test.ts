import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, type Settings } from "@shared/ipc";
import { AuthService } from "../src/main/auth/service";
import { SecretStore } from "../src/main/auth/store";
import { HelperSupervisor } from "../src/main/helper/supervisor";
import { validArgs } from "../src/main/ipcValidation";
import { RecordingController } from "../src/main/recording";
import { choseAnotherWay, parseSettingsPatch, readSettings, SettingsStore } from "../src/main/settings";
import { fetchSpeechModelAfterUpdate, recordingTranscription, standInSpeechServer, stopsFetchAfterUpdate, type LocalTranscription } from "../src/main/transcription";
import { FakeServer } from "./fakeServer";
import { fakeCipher, tempStore } from "./helpers";

const FAKE_HELPER = join(import.meta.dirname, "..", "scripts", "fake-helper.mjs");

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...patch });

describe("speech to text settings", () => {
  it("are one thing: the model on this Mac", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ localModel: "" });
    expect(parseSettingsPatch({ localModel: "cohere-transcribe-2.0-nano" })).not.toBeNull();
    expect(parseSettingsPatch({ localModel: "" })).toEqual({ localModel: "" });
    for (const bad of [
      { localModel: "../../etc/passwd" },
      { localModel: "x".repeat(201) },
      // The other ways to transcribe (0.2.2 and earlier) are no longer settings.
      { transcriber: "openai" },
      { transcriber: "server" },
      { transcriptionBaseUrl: "http://localhost:50060/v1" },
      { transcriptionModel: "large-v3" },
      { ownTranscription: true },
      { transcriptionKey: "sk-secret" },
    ]) {
      expect(parseSettingsPatch(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it("a settings file that chose OpenAI or the person's own server now uses the model on this Mac", () => {
    for (const old of [
      { transcriber: "openai", theme: "dark" },
      { transcriber: "server", transcriptionBaseUrl: "http://localhost:50060/v1", transcriptionModel: "large-v3", theme: "dark" },
      { ownTranscription: true, transcriptionBaseUrl: "http://localhost:50060/v1", theme: "dark" },
    ]) {
      const read = readSettings(old);
      expect(read).toEqual({ ...DEFAULT_SETTINGS, theme: "dark" });
      for (const gone of ["transcriber", "transcriptionBaseUrl", "transcriptionModel", "ownTranscription"]) expect(read).not.toHaveProperty(gone);
    }
    // The model the person picked is kept.
    expect(readSettings({ transcriber: "local", localModel: "whisper-small" })).toMatchObject({ localModel: "whisper-small" });
  });

  it("the key saved for the person's own server is dropped from the encrypted store", () => {
    const { store, path } = tempStore();
    writeFileSync(path, fakeCipher.encrypt(JSON.stringify({ version: 1, clients: {}, transcriptionKey: "sk-local-secret", credentials: { kind: "token", appUrl: "https://talk.example.com", token: "epat_1" } })));
    // Reading the file is enough: it is written again without the key, and the sign-in stays.
    store.load();
    expect(store.credentials).toMatchObject({ kind: "token", token: "epat_1" });
    expect(fakeCipher.decrypt(readFileSync(path))).not.toContain("sk-local-secret");
    const again = new SecretStore(path, fakeCipher);
    again.load();
    expect(again.credentials).toMatchObject({ token: "epat_1" });
  });

  it("a store that held only that key is removed", () => {
    const { store, path } = tempStore();
    writeFileSync(path, fakeCipher.encrypt(JSON.stringify({ version: 1, clients: {}, transcriptionKey: "sk-local-secret" })));
    store.load();
    expect(store.credentials).toBeUndefined();
    expect(existsSync(path)).toBe(false);
  });

  it("the window can list, download, cancel and delete models by id, nothing more", () => {
    expect(validArgs("localModels:get", [])).toBe(true);
    for (const channel of ["localModels:download", "localModels:cancel", "localModels:delete"] as const) {
      expect(validArgs(channel, ["cohere-transcribe-2.0-nano"])).toBe(true);
      for (const bad of [[], [1], ["../../etc"], ["a/b"], ["x".repeat(201)], ["a", "b"], [{ id: "x" }]]) expect(validArgs(channel, bad), `${channel} ${JSON.stringify(bad)}`).toBe(false);
    }
    // The person's own server and its key are gone: the window can't reach for them.
    for (const gone of ["transcription:setKey", "transcription:test"]) expect(validArgs(gone as never, [])).toBe(false);
  });
});

/** The models on this Mac, as a recording sees them. */
const onThisMac = (server: { baseUrl: string; model: string; apiKey: string } | Error, offered = ["cohere-transcribe-2.0-nano", "whisper-small"]): LocalTranscription => ({
  resolveModelId: (chosen) => (chosen && offered.includes(chosen) ? chosen : offered[0]),
  localTranscriptionServer: async (id) => {
    if (server instanceof Error) throw server;
    return { ...server, model: id };
  },
});

describe("what a recording hands the helper", () => {
  it("the server on this Mac with the chosen model, or the suggested one", async () => {
    const local = onThisMac({ baseUrl: "http://127.0.0.1:5555/v1", model: "", apiKey: "k" });
    expect(await recordingTranscription(settings({ localModel: "whisper-small" }), local)).toEqual({ baseUrl: "http://127.0.0.1:5555/v1", model: "whisper-small", apiKey: "k" });
    expect(await recordingTranscription(settings(), local)).toMatchObject({ model: "cohere-transcribe-2.0-nano" });
    expect(await recordingTranscription(settings({ localModel: "gone-from-the-catalog" }), local)).toMatchObject({ model: "cohere-transcribe-2.0-nano" });
  });

  it("refuses when the model isn't downloaded, or none can run here: the audio goes nowhere else", async () => {
    const notReady = new Error("Cohere Transcribe 2 Nano isn't downloaded yet. Download it in Settings → Speech to text.");
    await expect(recordingTranscription(settings(), onThisMac(notReady))).rejects.toThrow(notReady.message);
    await expect(recordingTranscription(settings(), onThisMac(notReady, []))).rejects.toThrow(/No speech model can run on this Mac/);
    await expect(recordingTranscription(settings())).rejects.toThrow(/No speech model can run on this Mac/);
  });
});

/** An OpenAI-compatible transcription server on 127.0.0.1. */
class FakeWhisper {
  server!: Server;
  baseUrl = "";
  status = 200;
  requests: { path: string; authorization?: string; contentType?: string; body: Buffer }[] = [];

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        this.requests.push({ path: req.url ?? "", authorization: req.headers.authorization, contentType: req.headers["content-type"], body: Buffer.concat(chunks) });
        res.writeHead(this.status, { "content-type": "application/json" });
        res.end(this.status === 200 ? JSON.stringify({ text: " Hello. " }) : JSON.stringify({ error: { message: "Invalid model" } }));
      });
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
    return this;
  }

  stop(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }
}

describe("an install that transcribed with OpenAI or its own server until this version", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "everyapp-settings-"));

  it("is known by its settings file; a new install and a file this version saved are not", () => {
    for (const old of [{ transcriber: "openai" }, { transcriber: "server" }, { ownTranscription: true }, { theme: "dark" }]) expect(choseAnotherWay(old)).toBe(true);
    for (const fine of [{ transcriber: "local" }, undefined, null, "x", []]) expect(choseAnotherWay(fine)).toBe(false);

    const path = join(dir(), "settings.json");
    const fresh = new SettingsStore(path);
    fresh.load();
    expect(fresh.movedToThisMac).toBe(false); // no file: a new install, which first run gives its model

    writeFileSync(path, JSON.stringify({ transcriber: "openai", theme: "dark" }));
    const store = new SettingsStore(path);
    expect(store.load()).toMatchObject({ theme: "dark", localModel: "" });
    expect(store.movedToThisMac).toBe(true);
    // Reading it saves it as this version's file at once: 0.2.2, opened on it after a step back,
    // reads "local" and keeps the audio on this Mac instead of sending it to OpenAI again.
    const read = () => JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    expect(read()).toMatchObject({ transcriber: "local", speechModelPending: true, theme: "dark" });
    // Until it is settled every launch sees it again, whatever else is saved meanwhile (main
    // saves launch-at-login at startup when macOS says otherwise).
    const again = new SettingsStore(path);
    again.load();
    again.set({ launchAtLogin: !again.value.launchAtLogin });
    expect(again.movedToThisMac).toBe(true);
    const third = new SettingsStore(path);
    third.load();
    expect(third.movedToThisMac).toBe(true);
    third.settleSpeech();
    expect(third.movedToThisMac).toBe(false);
    expect(read()).toMatchObject({ transcriber: "local", theme: "dark" });
    expect(read()).not.toHaveProperty("speechModelPending");
    const later = new SettingsStore(path);
    later.load();
    expect(later.movedToThisMac).toBe(false);
  });

  it("choosing a model ends it: a later launch downloads nothing by itself, not even the one chosen and then stopped", () => {
    const path = join(dir(), "settings.json");
    writeFileSync(path, JSON.stringify({ transcriber: "openai" }));
    const store = new SettingsStore(path);
    store.load();
    // The suggested model is coming in; the person picks a 4.7 GB one, starts it and stops it, then quits.
    store.set({ localModel: "Voxtral-Mini-4B-Realtime-2602" });
    expect(store.movedToThisMac).toBe(false);
    const next = new SettingsStore(path);
    next.load();
    expect(next.movedToThisMac).toBe(false);
    const m = models("partial");
    expect(fetchSpeechModelAfterUpdate({ moved: next.movedToThisMac, settings: next.value, models: m.models, settle: () => {}, useSuggested: () => {}, ask })).toBeUndefined();
    expect(m.calls).toEqual([]);
  });

  let reset = 0;
  /** The person's answer to "download it now?", and how often they were asked. */
  let answer = true;
  let asked: string[] = [];
  const ask = async (id: string) => {
    asked.push(id);
    return answer;
  };
  beforeEach(() => {
    reset = 0;
    answer = true;
    asked = [];
  });
  /** The suggested model in `state`, and a big one this install may have chosen once. */
  const models = (state: "absent" | "ready" | "partial", download: () => Promise<void> = async () => {}, big: "absent" | "ready" | "partial" = "absent") => {
    const model = { id: "cohere-transcribe-2.0-nano", status: { state } as { state: string } };
    const voxtral = { id: "Voxtral-Mini-4B-Realtime-2602", status: { state: big } as { state: string } };
    const calls: string[] = [];
    return {
      model,
      calls,
      models: {
        resolveModelId: (chosen: string | undefined) => (chosen === voxtral.id ? voxtral.id : model.id),
        snapshot: () => ({ models: [model, voxtral] }) as never,
        download: (id: string) => {
          calls.push(id);
          return download();
        },
      },
    };
  };

  it("is asked at launch, and on yes gets its speech model, so the next recording can start", async () => {
    const m = models("absent", async () => {
      m.model.status.state = "ready";
    });
    let settled = 0;
    const fetching = fetchSpeechModelAfterUpdate({ moved: true, settings: settings(), models: m.models, settle: () => settled++, useSuggested: () => reset++, ask });
    expect(fetching).toBe("cohere-transcribe-2.0-nano");
    await until(() => settled === 1);
    expect(asked).toEqual(["cohere-transcribe-2.0-nano"]);
    expect(m.calls).toEqual(["cohere-transcribe-2.0-nano"]);
  });

  it("asks before it downloads, and Not now downloads nothing and is asked again at the next launch", async () => {
    answer = false;
    const m = models("absent");
    let settled = 0;
    const offer = () => fetchSpeechModelAfterUpdate({ moved: true, settings: settings(), models: m.models, settle: () => settled++, useSuggested: () => reset++, ask });
    expect(offer()).toBe("cohere-transcribe-2.0-nano");
    await new Promise((r) => setTimeout(r, 10));
    expect(asked).toEqual(["cohere-transcribe-2.0-nano"]);
    expect(m.calls).toEqual([]);
    // Not settled: the move still needs its model.
    expect(settled).toBe(0);
    offer();
    await new Promise((r) => setTimeout(r, 10));
    expect(asked).toHaveLength(2);
    expect(m.calls).toEqual([]);
  });

  it("asks nothing when there is nothing to download", async () => {
    const here = models("ready");
    fetchSpeechModelAfterUpdate({ moved: true, settings: settings(), models: here.models, settle: () => {}, useSuggested: () => {}, ask });
    const other = models("absent");
    fetchSpeechModelAfterUpdate({ moved: false, settings: settings(), models: other.models, settle: () => {}, useSuggested: () => {}, ask });
    await new Promise((r) => setTimeout(r, 10));
    expect(asked).toEqual([]);
  });

  it("only the person stopping that download ends it: not another model's, not dismissing a failure", () => {
    const fetching = "cohere-transcribe-2.0-nano";
    expect(stopsFetchAfterUpdate(fetching, fetching, "downloading")).toBe(true);
    expect(stopsFetchAfterUpdate(fetching, fetching, "verifying")).toBe(true);
    // Offline at the first launch: Dismiss on the error hides it, and the next launch tries again.
    expect(stopsFetchAfterUpdate(fetching, fetching, "failed")).toBe(false);
    expect(stopsFetchAfterUpdate("parakeet-unified-en-0.6b", fetching, "downloading")).toBe(false);
    expect(stopsFetchAfterUpdate(fetching, undefined, "downloading")).toBe(false);
  });

  it("a download cut short (the app quit) is started again at the next launch", async () => {
    const m = models("partial");
    let settled = 0;
    fetchSpeechModelAfterUpdate({ moved: true, settings: settings(), models: m.models, settle: () => settled++, useSuggested: () => reset++, ask });
    await new Promise((r) => setTimeout(r, 10));
    expect(m.calls).toHaveLength(1);
    expect(settled).toBe(0);
  });

  it("never fetches a model the install once chose and doesn't have: the suggested one, and the old choice is dropped", async () => {
    // In 0.2.2: chose the 4.7 GB model, stopped its download, went to OpenAI. Then the update.
    const m = models("absent", async () => {
      m.model.status.state = "ready";
    }, "partial");
    let settled = 0;
    const fetching = fetchSpeechModelAfterUpdate({ moved: true, settings: settings({ localModel: "Voxtral-Mini-4B-Realtime-2602" }), models: m.models, settle: () => settled++, useSuggested: () => reset++, ask });
    expect(fetching).toBe("cohere-transcribe-2.0-nano");
    expect(reset).toBe(1);
    await until(() => settled === 1);
    expect(m.calls).toEqual(["cohere-transcribe-2.0-nano"]);
  });

  it("a chosen model that is on this Mac stays chosen, and nothing is fetched", () => {
    const m = models("absent", undefined, "ready");
    let settled = 0;
    expect(fetchSpeechModelAfterUpdate({ moved: true, settings: settings({ localModel: "Voxtral-Mini-4B-Realtime-2602" }), models: m.models, settle: () => settled++, useSuggested: () => reset++, ask })).toBeUndefined();
    expect(m.calls).toEqual([]);
    expect(reset).toBe(0);
    expect(settled).toBe(1);
  });

  it("dropping the old choice isn't the person choosing: the move goes on", () => {
    const path = join(dir(), "settings.json");
    writeFileSync(path, JSON.stringify({ transcriber: "openai", localModel: "Voxtral-Mini-4B-Realtime-2602" }));
    const store = new SettingsStore(path);
    store.load();
    store.useSuggestedModel();
    expect(store.value.localModel).toBe("");
    expect(store.movedToThisMac).toBe(true);
    const next = new SettingsStore(path);
    expect(next.load().localModel).toBe("");
    expect(next.movedToThisMac).toBe(true);
  });

  it("nothing is downloaded when the model is already here, or for any other install", () => {
    const here = models("ready");
    let settled = 0;
    fetchSpeechModelAfterUpdate({ moved: true, settings: settings(), models: here.models, settle: () => settled++, useSuggested: () => reset++, ask });
    expect(here.calls).toEqual([]);
    expect(settled).toBe(1);
    const other = models("absent");
    fetchSpeechModelAfterUpdate({ moved: false, settings: settings(), models: other.models, settle: () => settled++, useSuggested: () => reset++, ask });
    expect(other.calls).toEqual([]);
    expect(settled).toBe(1);
  });
});

describe("the stand-in speech server for e2e runs", () => {
  it("is used only by the fake helper in a dev build, and only on this machine", () => {
    const env = { EVERYAPP_DESKTOP_E2E_SPEECH_URL: "http://127.0.0.1:8788/v1" };
    const fake = { devBuild: true, fakeHelper: true };
    expect(standInSpeechServer(env, fake)).toEqual({ baseUrl: "http://127.0.0.1:8788/v1", model: "e2e" });
    expect(standInSpeechServer({}, fake)).toBeUndefined();
    // A release build, and a dev build with the real helper (real audio), never use it.
    expect(standInSpeechServer(env, { devBuild: false, fakeHelper: true })).toBeUndefined();
    expect(standInSpeechServer(env, { devBuild: true, fakeHelper: false })).toBeUndefined();
    // Audio never goes off this machine because an env var says so.
    for (const elsewhere of ["https://speech.example.com/v1", "http://192.168.1.4:8788/v1", "http://localhost.example.com/v1", "not a url"]) {
      expect(standInSpeechServer({ EVERYAPP_DESKTOP_E2E_SPEECH_URL: elsewhere }, fake)).toBeUndefined();
    }
  });
});

describe("with the fake helper and a local server", () => {
  let whisper: FakeWhisper;
  let scribe: FakeServer;
  let helper: HelperSupervisor;

  beforeEach(async () => {
    whisper = await new FakeWhisper().start();
    scribe = await new FakeServer().start();
    helper = new HelperSupervisor({ path: FAKE_HELPER, freshToken: async () => "epat_good", env: { ...process.env, FAKE_HELPER_LINE_MS: "30", FAKE_HELPER_WORD_MS: "1" } });
    helper.start();
    await until(() => helper.state.status === "ready" && helper.state.permissions);
  });

  afterEach(async () => {
    await helper.stop();
    await whisper.stop();
    await scribe.stop();
  });

  const signedIn = async () => {
    const auth = new AuthService({ store: tempStore().store, openBrowser: () => {} });
    await auth.signInWithToken(scribe.origin, "epat_good");
    return auth;
  };

  it("a recording hands the helper the server on this Mac, and nothing else", async () => {
    const recording = new RecordingController(await signedIn(), helper);
    const url = new URL(whisper.baseUrl);
    recording.transcription = () => recordingTranscription(settings(), onThisMac({ baseUrl: whisper.baseUrl, model: "", apiKey: "per-launch-token" }));
    const modes: string[] = [];
    helper.on("event", (e) => e.event === "state" && modes.push(e.mode));
    await recording.start({ title: "On this Mac" });
    await until(() => recording.state.state === "recording" && modes.length > 0);
    expect(url.hostname).toBe("127.0.0.1");
    expect(whisper.requests).toHaveLength(1); // the helper checked the server before recording
    expect(whisper.requests[0]!.authorization).toBe("Bearer per-launch-token");
    expect(whisper.requests[0]!.body.includes("cohere-transcribe-2.0-nano")).toBe(true);
    // The model it started with is the one that can't be deleted meanwhile, whatever Settings says now.
    expect(recording.speechModel).toBe("cohere-transcribe-2.0-nano");
    await recording.stop();
    expect(recording.speechModel).toBeUndefined();
    // The helper's own name for "the server it was handed": never its OpenAI path.
    expect(modes.every((m) => m === "custom")).toBe(true);
  });

  it("a speech model that doesn't answer stops the start, and the meeting made for it is deleted", async () => {
    await whisper.stop();
    const recording = new RecordingController(await signedIn(), helper);
    recording.transcription = () => recordingTranscription(settings(), onThisMac({ baseUrl: whisper.baseUrl, model: "", apiKey: "k" }));
    await expect(recording.start({ title: "No answer" })).rejects.toThrow("The speech model on this Mac didn't answer. Try again, or choose another model in Settings → Speech to text.");
    expect(recording.state).toMatchObject({ state: "idle" });
    await until(() => scribe.deleted.length === 1);
    whisper = await new FakeWhisper().start();
  });

  it("a model that isn't downloaded stops the start before anything reaches Scribe", async () => {
    const recording = new RecordingController(await signedIn(), helper);
    const notReady = new Error("Cohere Transcribe 2 Nano isn't downloaded yet. Download it in Settings → Speech to text.");
    recording.transcription = () => recordingTranscription(settings(), onThisMac(notReady));
    await expect(recording.start({ title: "Not downloaded" })).rejects.toThrow(/isn't downloaded yet/);
    expect(scribe.meetings).toEqual([]);
    expect(recording.state.state).toBe("idle");
  });
});

async function until<T>(read: () => T | undefined | false, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
