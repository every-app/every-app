import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { DictationCard, HomeScreen } from "@every-app/desktop-ui";
import { keyLabel } from "@shared/dictation";
import { DICTATION_CARD_KEY } from "../dictation-setup";
import { useStartRecording } from "../actions";
import { comingUpFrom } from "../map";
import { useMeetingsWhere, useSyncNow } from "../store/react";
import { bridge, useAppState } from "../bridge";
import { connectCalendar, openCalendarSetup } from "../connectCalendar";
import { openGateway } from "../gateway";
import { coordinatedRecent, HOME_HYDRATION_TIMEOUT_MS, shouldStartReleased, shouldStartReserved } from "../homeHydration";

/** Start right away from this long before an event; earlier, open its notepad first. */
const SOON_MS = 10 * 60_000;
/** Home lists this many of the newest meetings. */
const RECENT = 40;
const every = () => true;

export function HomePage() {
  const state = useAppState();
  const navigate = useNavigate();
  const syncNow = useSyncNow();
  const start = useStartRecording();
  const recent = useMeetingsWhere(every, RECENT);
  const rec = state?.recording;
  const comingUp = comingUpFrom(state?.calendar, rec?.calendarEventId, rec?.meetingId, state?.auth.orgName);
  const [released, setReleased] = useState(() => shouldStartReleased(comingUp.status, recent.status === "ready"));
  const [reserveComingUp, setReserveComingUp] = useState(() => shouldStartReserved(comingUp.status, recent.status === "ready"));
  useEffect(() => {
    if (released) return;
    if (comingUp.status !== "loading") {
      setReleased(true);
      return;
    }
    const timer = setTimeout(() => {
      setReserveComingUp(true);
      setReleased(true);
    }, HOME_HYDRATION_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [comingUp.status, released]);
  const recentView = coordinatedRecent(comingUp.status, recent, released);
  // Once, for people already past onboarding: dictation is new. Gone once dismissed or set up.
  const [cardSeen, setCardSeen] = useState(() => localStorage.getItem(DICTATION_CARD_KEY) === "1");
  const seen = () => {
    localStorage.setItem(DICTATION_CARD_KEY, "1");
    setCardSeen(true);
  };
  const showCard = !cardSeen && state !== undefined && !state.settings.dictationSetUp;
  return (
    <HomeScreen
      notice={
        showCard ? (
          <DictationCard
            keyLabel={keyLabel(state.settings.dictationKey, state.settings.dictationCustomKey)}
            onSetUp={() => {
              seen();
              void navigate({ to: "/dictation/setup" });
            }}
            onDismiss={seen}
          />
        ) : undefined
      }
      comingUp={comingUp}
      recent={recentView}
      reserveComingUpHeight={reserveComingUp}
      onOpenMeeting={(id) => void navigate({ to: "/meetings/$id", params: { id } })}
      onTakeNotes={(event, { join }) => {
        const soon = new Date(event.start).getTime() - Date.now() <= SOON_MS;
        if (soon) void start({ calendarEventId: event.id, join });
        else void navigate({ to: "/upcoming/$eventId", params: { eventId: event.id } });
      }}
      onConnectCalendar={connectCalendar}
      onOpenCalendarSetup={openCalendarSetup}
      onConnectGateway={openGateway}
      onNewNote={() => void start({})}
      onRetry={() => {
        void bridge["calendar:refresh"]();
        syncNow();
      }}
    />
  );
}
