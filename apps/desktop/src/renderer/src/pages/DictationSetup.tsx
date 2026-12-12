// "Set up dictation" (from Settings, Home's card and the Dictation page): the same steps as first
// run's last one, plus how speech becomes text when it isn't settled yet.

import { useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { DictationSetupScreen } from "@every-app/desktop-ui";
import type { Transcriber } from "@shared/ipc";
import { useAppState } from "../bridge";
import { useDeviceSettings } from "../device-settings";
import { DICTATION_CARD_KEY, dictationSetupProps, initialTranscriber, speechChoiceProps, useAccessibility } from "../dictation-setup";
import { useLocalModels } from "../local-models";

export function DictationSetupPage() {
  const state = useAppState();
  const models = useLocalModels();
  const accessibility = useAccessibility();
  const { set } = useDeviceSettings();
  const router = useRouter();
  const [choice, setChoice] = useState<Transcriber>();
  // Decided once, when the page opens: whether speech to text needs choosing (the step list
  // mustn't change under the person once they pick something that works).
  const askSpeech = useRef<boolean | undefined>(undefined);
  if (!state) return null;
  askSpeech.current ??= !state.dictation.engine.id;
  const value = choice ?? initialTranscriber(state, models);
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
        // Already working (e.g. set up for meetings): no need to ask again.
        ...(askSpeech.current ? { speech: speechChoiceProps(state, models, value, setChoice) } : {}),
        done,
      })}
    />
  );
}
