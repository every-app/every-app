// Where a recording's audio becomes text: the speech model on this Mac (Settings → Speech to
// text), served to the helper on 127.0.0.1 by src/main/localModels. The audio goes nowhere else,
// so a recording whose model can't be used doesn't start. No Electron import (tested).

import type { Settings } from "@shared/ipc";
import type { TranscriptionServerParams } from "@shared/transcriptionServer";
import type { LocalModels } from "./localModels";

/** What a recording needs of the models on this Mac (LocalModels). */
export type LocalTranscription = Pick<LocalModels, "resolveModelId" | "localTranscriptionServer">;

export const NO_SPEECH_MODEL = "No speech model can run on this Mac, so Every App can't write down what is said.";

/** The server on this Mac to hand the helper for a recording, or an error in words for a person
 * (a model that isn't downloaded yet says so, with where to download it). */
export async function recordingTranscription(settings: Settings, local?: LocalTranscription): Promise<TranscriptionServerParams> {
  const modelId = local?.resolveModelId(settings.localModel);
  if (!local || !modelId) throw new Error(NO_SPEECH_MODEL);
  return local.localTranscriptionServer(modelId);
}

/**
 * At launch, for an install that transcribed with OpenAI or its own server until this version
 * (`SettingsStore.movedToThisMac`): it may have no speech model, and without one a recording
 * doesn't start. So the person is asked (`ask`) whether to download the suggested model now: it
 * is a large download they didn't start, and theirs to agree to. Never another model, since one
 * this install once chose and doesn't have (4.7 GB, say, tried and stopped before going to
 * OpenAI) is not the one to offer. That old choice is dropped (`useSuggested`), so recordings use
 * what is fetched. A chosen model that is here stays chosen.
 * Every launch asks again until the model is here, or until the person stops its download
 * (`settle`) or chooses a model themselves (`SettingsStore.set`). "Not now" is only that: the
 * next launch asks again, since nothing records without a model.
 * Answers the model it offers, if any.
 */
export function fetchSpeechModelAfterUpdate(deps: {
  moved: boolean;
  settings: Settings;
  models: Pick<LocalModels, "resolveModelId" | "snapshot" | "download">;
  settle: () => void;
  /** Drop the model chosen in Settings, so the suggested one is used. Not the person choosing. */
  useSuggested: () => void;
  /** Asks the person whether to download that model now. */
  ask: (id: string) => Promise<boolean>;
  log?: (line: string) => void;
}): string | undefined {
  if (!deps.moved) return undefined;
  const ready = (model: string | undefined): boolean => deps.models.snapshot().models.find((m) => m.id === model)?.status.state === "ready";
  const chosen = deps.models.resolveModelId(deps.settings.localModel);
  const id = deps.models.resolveModelId("");
  const here = (): boolean => ready(id);
  // Nothing to fetch: the model it chose is here already, or no model can run on this Mac.
  if (!id || ready(chosen)) {
    deps.settle();
    return undefined;
  }
  if (chosen !== id) deps.useSuggested();
  if (here()) {
    deps.settle();
    return undefined;
  }
  const notYet = (error: unknown) => deps.log?.(`speech: ${id} isn't here yet (${error instanceof Error ? error.message : String(error)})`);
  deps.log?.(`speech: this install transcribed another way before; asking to download ${id}`);
  deps.ask(id).then((yes) => {
    if (!yes) return deps.log?.(`speech: not now; ${id} is asked for again at the next launch`);
    deps.models.download(id).then(
      // A download also ends, unfinished, when the app quits: only a model that is here settles it.
      () => here() && deps.settle(),
      notYet,
    );
  }, notYet);
  return id;
}

/**
 * Whether a cancel from the window is the person stopping that download: then it isn't started
 * again at later launches. Only the model being fetched, and only while it is coming in: the same
 * button dismisses a download that failed (offline, say), which is no answer to "do you want it".
 */
export function stopsFetchAfterUpdate(cancelled: string, fetching: string | undefined, state: string | undefined): boolean {
  return cancelled === fetching && (state === "downloading" || state === "verifying");
}

/** A stand-in speech server for the e2e run and the screenshot driver, which have no model
 * downloaded (EVERYAPP_DESKTOP_E2E_SPEECH_URL=<base URL>). Only for the fake helper in a dev build,
 * which has no audio, and only on this machine: real audio never goes where an env var says. */
export function standInSpeechServer(env: NodeJS.ProcessEnv, run: { devBuild: boolean; fakeHelper: boolean }): TranscriptionServerParams | undefined {
  const baseUrl = env.EVERYAPP_DESKTOP_E2E_SPEECH_URL;
  if (!baseUrl || !run.devBuild || !run.fakeHelper) return undefined;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return undefined;
  }
  return url.protocol === "http:" && url.hostname === "127.0.0.1" ? { baseUrl, model: "e2e" } : undefined;
}
