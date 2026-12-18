// The dictation capsule's page (dictation.html, src/main/dictation/capsuleWindow.ts): draws what
// main pushes on "dictation", the meter from "dictation-level", and sends Try again and Close.

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { DictationCapsule } from "@every-app/desktop-ui";
import type { DictationView } from "@shared/dictation";
import "./dictation.css";

const bridge = window.everyapp;

function Capsule() {
  const [view, setView] = useState<DictationView>();
  const [level, setLevel] = useState(0);
  useEffect(() => {
    let pushed = false;
    const off = bridge.on("dictation", (v) => {
      pushed = true;
      setView(v);
    });
    void bridge["dictation:get"]().then((v) => {
      if (!pushed) setView(v);
    });
    const offLevel = bridge.on("dictation-level", setLevel);
    return () => {
      off();
      offLevel();
    };
  }, []);
  if (!view) return null;
  return (
    <div className="flex h-full items-end justify-center p-1">
      <DictationCapsule
        session={view.session}
        keyLabel={view.keyLabel}
        level={level}
        onRetry={() => void bridge["dictation:retry"]()}
        onDismiss={() => void bridge["dictation:dismiss"]()}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Capsule />
  </StrictMode>,
);
