// Setting speech and dictation up from the window: Accessibility, read live; the speech model
// (shared with meetings, Settings → Speech to text); and the props for first run's speech and
// dictation steps and the "Set up dictation" page, which are the same components.

import { useEffect, useState } from "react";
import type { DictationSetupProps, SpeechModelProps, TrySessionView } from "@every-app/desktop-ui";
import { modelProgress } from "@every-app/desktop-ui";
import { keyLabel, type DictationSession } from "@shared/dictation";
import type { AppSnapshot, SettingsPatch } from "@shared/ipc";
import type { LocalModelsSnapshot } from "@shared/localModels";
import { cleanError } from "./api";
import { bridge } from "./bridge";
import { chosenModelId } from "./local-models";
import { notify } from "./notice";
import { grantPermission, uiPermissions } from "./settings-logic";

/** Home's dictation card was shown and dismissed (or the person went through the setup). */
export const DICTATION_CARD_KEY = "everyapp.dictationCardSeen";

/** Accessibility for Every App, read every 1.5 s while shown and at once when the window comes
 * back to the front (the person turned it on in System Settings and came back): macOS has no event
 * for it, and the step should turn green by itself. */
export function useAccessibility(active = true): "granted" | "denied" | "unknown" {
  const [trusted, setTrusted] = useState<boolean>();
  useEffect(() => {
    if (!active) return;
    let live = true;
    const read = () =>
      void bridge["dictation:accessibility"]().then(
        (r) => live && setTrusted(r.trusted),
        () => {},
      );
    const onVisible = () => document.visibilityState === "visible" && read();
    read();
    const timer = setInterval(read, 1_500);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active]);
  return trusted === undefined ? "unknown" : trusted ? "granted" : "denied";
}

const failed = (e: unknown) => notify(cleanError(e), "error");

export function micOf(state: AppSnapshot): "granted" | "needed" {
  return uiPermissions(state.permissions).mic === "granted" ? "granted" : "needed";
}

export const openAccessibility = () => void bridge["dictation:requestAccessibility"]().catch(failed);

export function allowMic(state: AppSnapshot): void {
  void grantPermission(bridge, "mic", uiPermissions(state.permissions).mic).then(({ hint }) => hint && notify(hint), failed);
}

/** The speech model as the setup draws it: the chosen one, else the suggested one. */
export function speechModelProps(state: AppSnapshot, models: LocalModelsSnapshot | undefined): SpeechModelProps {
  const id = chosenModelId(models, state.settings.localModel);
  const model = models?.models.find((m) => m.id === id);
  return {
    ...(model ? { model } : {}),
    ...(models ? {} : { loading: true }),
    onCancelDownload: (modelId) => void bridge["localModels:cancel"](modelId).catch(failed),
  };
}

/** Leaving the speech step: start the model's download if it isn't here or under way. */
export function confirmSpeech(speech: SpeechModelProps): void {
  const model = speech.model;
  if (model && model.status.state !== "ready" && model.status.state !== "downloading" && model.status.state !== "verifying") {
    void bridge["localModels:download"](model.id).catch(failed);
  }
}

function trySession(session: DictationSession): TrySessionView {
  if (session.phase === "note" || session.phase === "error") return { phase: session.phase, message: session.message };
  return { phase: session.phase };
}

/** Why the try box can't work yet, when speech to text isn't ready: the download's progress, or
 * the engine's own reason. */
function speechWaiting(state: AppSnapshot, models: LocalModelsSnapshot | undefined): string | undefined {
  if (state.dictation.engine.id) return undefined;
  const id = chosenModelId(models, state.settings.localModel);
  const model = models?.models.find((m) => m.id === id);
  if (model) {
    const p = modelProgress(model);
    if (p.failed) return `The download of ${model.name} stopped: ${p.failed}`;
    if (p.percent !== undefined) return `Downloading ${model.name}… ${p.percent}%. Try it when it's done.`;
  }
  return state.dictation.engine.problem;
}

/** The dictation setup's props (first run's last step, and "Set up dictation"). */
export function dictationSetupProps(args: {
  state: AppSnapshot;
  models: LocalModelsSnapshot | undefined;
  accessibility: "granted" | "denied" | "unknown";
  set: (patch: SettingsPatch) => Promise<unknown>;
  /** Show the speech model's step (not in first run, which had it a step earlier). */
  speech?: SpeechModelProps;
  numbered?: boolean;
  done: () => void;
}): DictationSetupProps {
  const { state, set } = args;
  const mic = micOf(state);
  return {
    accessibility: args.accessibility,
    mic,
    keyChoice: state.settings.dictationKey,
    keyLabel: keyLabel(state.settings.dictationKey, state.settings.dictationCustomKey),
    ...(args.speech ? { speech: args.speech, onSpeechContinue: () => confirmSpeech(args.speech!) } : {}),
    speechReady: !!state.dictation.engine.id,
    speechWaiting: speechWaiting(state, args.models),
    listening: state.settings.dictation && state.dictation.tap === "live",
    session: trySession(state.dictation.session),
    numbered: args.numbered,
    onOpenAccessibility: openAccessibility,
    onAllowMic: () => allowMic(state),
    onKeyChange: (dictationKey) => void set({ dictationKey }).catch(failed),
    onStart: () => void set({ dictation: true, dictationSetUp: true }).catch(failed),
    onDone: args.done,
    onSkip: args.done,
  };
}
