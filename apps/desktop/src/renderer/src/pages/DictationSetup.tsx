// "Set up dictation" (from Settings, Home's card and the Dictation page): the same steps as first
// run's last one, plus the speech model's step when it isn't downloaded yet.

import { useRouter } from "@tanstack/react-router";
import { useRef } from "react";
import { DictationSetupScreen } from "@every-app/desktop-ui";
import { useAppState } from "../bridge";
import { useDeviceSettings } from "../device-settings";
import { DICTATION_CARD_KEY, dictationSetupProps, speechModelProps, useAccessibility } from "../dictation-setup";
import { useLocalModels } from "../local-models";

export function DictationSetupPage() {
  const state = useAppState();
  const models = useLocalModels();
  const accessibility = useAccessibility();
  const { set } = useDeviceSettings();
  const router = useRouter();
  // Decided once, when the page opens: whether the speech model's step shows (the step list
  // mustn't change under the person once the download finishes).
  const askSpeech = useRef<boolean | undefined>(undefined);
  if (!state) return null;
  askSpeech.current ??= !state.dictation.engine.id;
  const done = () => {
    localStorage.setItem(DICTATION_CARD_KEY, "1");
    router.history.back();
  };
  return (
    <DictationSetupScreen
      {...dictationSetupProps({
        state,
        models,
        accessibility,
        set,
        // Already here (e.g. downloaded for meetings): no need for the step.
        ...(askSpeech.current ? { speech: speechModelProps(state, models) } : {}),
        done,
      })}
    />
  );
}
