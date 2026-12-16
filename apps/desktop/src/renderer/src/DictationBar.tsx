// With Every App's window in front, dictation shows as a bar at the bottom of the window instead
// of the capsule (main hides the capsule then). Same content: src/main/dictation/.

import { useEffect, useState } from "react";
import { DictationCapsule } from "@every-app/desktop-ui";
import { keyLabel } from "@shared/dictation";
import { bridge, useAppState } from "./bridge";

export function DictationBar() {
  const state = useAppState();
  const [level, setLevel] = useState(0);
  useEffect(() => bridge.on("dictation-level", setLevel), []);
  const session = state?.dictation?.session;
  if (!state || !session || session.phase === "idle") return null;
  return (
    <div className="absolute inset-x-0 bottom-0 z-30">
      <DictationCapsule
        variant="bar"
        session={session}
        keyLabel={keyLabel(state.settings.dictationKey, state.settings.dictationCustomKey)}
        level={level}
        onRetry={() => void bridge["dictation:retry"]()}
        onDismiss={() => void bridge["dictation:dismiss"]()}
        onCancel={() => void bridge["dictation:cancel"]()}
      />
    </div>
  );
}
