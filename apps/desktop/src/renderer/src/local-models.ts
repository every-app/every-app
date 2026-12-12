// Settings → Speech to text → On this Mac: the models on offer and their downloads, from main's
// localModels:* channels. Downloads report a few times a second on the "localModels" channel.

import { useEffect, useState } from "react";
import type { LocalModelsSnapshot } from "@shared/localModels";
import type { LocalModelsProps } from "@every-app/desktop-ui";
import { bridge } from "./bridge";

/** The models, kept current while the page using them is open. */
export function useLocalModels(): LocalModelsSnapshot | undefined {
  const [models, setModels] = useState<LocalModelsSnapshot>();
  useEffect(() => {
    let live = true;
    const off = bridge.on("localModels", (next) => live && setModels(next));
    void bridge["localModels:get"]().then((first) => live && setModels((current) => current ?? first), () => {});
    return () => {
      live = false;
      off();
    };
  }, []);
  return models;
}

/** The model meetings use: the chosen one while it's on offer, else the suggested one. */
export function chosenModelId(snapshot: LocalModelsSnapshot | undefined, chosen: string | undefined): string | undefined {
  if (!snapshot) return undefined;
  return chosen && snapshot.models.some((m) => m.id === chosen) ? chosen : snapshot.recommendedId;
}

/** What the picker draws, from main's snapshot. */
export function localModelsView(snapshot: LocalModelsSnapshot | undefined, chosen: string | undefined): Pick<LocalModelsProps, "models" | "chosenId" | "engine"> {
  if (!snapshot) return {};
  const chosenId = chosenModelId(snapshot, chosen);
  return { models: snapshot.models, engine: snapshot.engine, ...(chosenId ? { chosenId } : {}) };
}
