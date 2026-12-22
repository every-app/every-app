// The meeting card's page (meetingPrompt.html, src/main/calendar/promptWindow.ts): draws the cards
// main pushes on "meetingPrompt" and sends back what was clicked.

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MeetingPrompt } from "@every-app/desktop-ui";
import { PROMPT, type MeetingPromptView } from "@shared/meetingPrompt";
import "./meetingPrompt.css";

const bridge = window.everyapp;

function Cards() {
  const [view, setView] = useState<MeetingPromptView>({ cards: [] });
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let pushed = false;
    const off = bridge.on("meetingPrompt", (v) => {
      pushed = true;
      setView(v);
    });
    void bridge["meetingPrompt:get"]().then((v) => {
      if (!pushed) setView(v);
    });
    const clock = setInterval(() => setNow(new Date()), 1000);
    return () => {
      off();
      clearInterval(clock);
    };
  }, []);
  return (
    <div className="h-full overflow-y-auto" style={{ padding: PROMPT.inset }}>
      {view.cards.map((card, i) => (
        <MeetingPrompt
          key={`${card.id}.${card.start}`}
          {...card}
          now={now}
          style={{ height: PROMPT.cardHeight, marginTop: i === 0 ? 0 : PROMPT.gap }}
          onAct={(action) => void bridge["meetingPrompt:act"](card.id, action)}
        />
      ))}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Cards />
  </StrictMode>,
);
