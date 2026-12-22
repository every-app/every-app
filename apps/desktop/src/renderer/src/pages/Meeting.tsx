import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import type { MeetingDetail } from "@shared/contract";
import { EmptyState, ErrorState, MeetingScreen, ScreenBody, useElapsed, type LiveState, type MeetingTab } from "@every-app/desktop-ui";
import { CalendarXIcon } from "@phosphor-icons/react";
import { copyLink, draftKey, useRun, useStartRecording, useStopRecording } from "../actions";
import { cleanError, keys, meOptions } from "../api";
import { isGone } from "../store/sync";
import { useEdits, useFolders, useMeeting, useTemplates } from "../store/react";
import { useJottings } from "../jottings";
import { useRecordingElapsed } from "../useRecordingElapsed";
import { meetingForView, recordingHereOf } from "../meeting-view";
import { transcriptWantedFor, wantTranscript } from "../recording";
import { transcriptionNoteOf } from "../connection";
import { liveLevels, mergeSegments, partialOf, useLiveTranscript } from "../live";
import { accountFrom } from "../map";
import { notify } from "../notice";
import { useAppState } from "../bridge";
import { onThisMac } from "../gateway";

export function MeetingPage({ id, tab }: { id: string; tab?: MeetingTab }) {
  const state = useAppState();
  const navigate = useNavigate();
  const run = useRun();
  const edit = useEdits();
  const client = useQueryClient();
  const stop = useStopRecording();
  // From the local copy, at once; a fetch behind it brings the page up to date.
  const page = useMeeting(id);
  const folders = useFolders();
  const templates = useTemplates();
  const me = useQuery(meOptions);
  const rec = state?.recording;
  const recordingHere = recordingHereOf(rec, id);
  // The stored page, or (recording here, nothing fetched yet) the recording snapshot: never an error
  // page over a notepad someone is typing in.
  const meeting = meetingForView(page.meeting, rec, id, state?.auth.email ?? null);
  const [jottings, setJottings] = useJottings(id, page.meeting?.jottings, !!page.meeting);
  const transcript = useLiveTranscript();
  const elapsedMs = useRecordingElapsed(recordingHere ? rec : undefined);
  // Main sets `stopping`/`stoppingSince` from Stop until everything is saved; it doesn't tick.
  const stopping = recordingHere && (rec.stopping === true || rec.state === "stopping");
  const stoppingMs = useElapsed(stopping ? (rec.stoppingSince ?? null) : null);

  // Only when a line is saved or committed: not at every word still being spoken.
  const saved = meeting?.segments;
  const spoken = recordingHere && transcript.meetingId === id ? transcript.segments : undefined;
  const segments = useMemo(() => (saved && spoken ? mergeSegments(saved, spoken) : saved), [saved, spoken]);

  const [finishing, setFinishing] = useState(false);
  // The recorder bar's Transcript button on another page led here: the screen opens with the live
  // transcript (it reads this once, as it mounts), and the request is spent.
  const openTranscript = transcriptWantedFor(id);
  const shownYet = !!meeting;
  useEffect(() => {
    if (shownYet) wantTranscript(null);
  }, [id, shownYet]);
  if (!meeting && (page.pending || !page.error)) return <Loading />;
  if (!meeting) {
    const message = isGone(page.error) ? "This meeting was deleted, or you no longer have access to it." : cleanError(page.error);
    return (
      <ScreenBody width="doc">
        <ErrorState panel message={message} onRetry={page.refetch} />
      </ScreenBody>
    );
  }

  const live: LiveState | null = recordingHere
    ? {
        recording: {
          meetingId: id,
          title: meeting.title,
          startedAt: rec.startedAt ?? meeting.startsAt,
          mic: rec.mic ?? "ok",
          system: rec.system ?? "ok",
        },
        levels: liveLevels,
        partial: transcript.meetingId === id ? partialOf(transcript) : { me: "", them: "" },
        elapsedMs,
      }
    : null;
  const shown: MeetingDetail = segments && segments !== meeting.segments ? { ...meeting, segments } : meeting;
  // On this Mac: nobody to share with, no page in a browser, and the notes are the person's own.
  const local = onThisMac(state);
  const appUrl = local ? "" : (state?.auth.appUrl?.replace(/\/$/, "") ?? "");
  const shareUrl = (linkId: string) => `${appUrl}/s/${linkId}`;
  // The meeting's page in the web app, which signs the reader in and checks they may read it.
  const teamUrl = appUrl ? `${appUrl}/meetings/${id}` : undefined;

  return (
    <MeetingScreen
      key={id}
      // The tab lives in the URL, so ?tab=… (a search result) switches it on this page too.
      tab={tab ?? "notes"}
      onTabChange={(next) =>
        void navigate({ to: "/meetings/$id", params: { id }, search: next === "notes" ? {} : { tab: next }, replace: true })
      }
      meeting={shown}
      writtenNotes={!local}
      sharing={!local}
      phase={recordingHere ? "during" : "after"}
      jottings={jottings}
      onJottingsChange={setJottings}
      live={live}
      defaultTranscriptOpen={recordingHere && openTranscript}
      // The helper's own words: audio the speech model never wrote down.
      warning={recordingHere ? (rec.warning ?? null) : null}
      transcription={recordingHere ? transcriptionNoteOf(state) : null}
      stopping={stopping}
      stoppingMs={stopping ? stoppingMs : undefined}
      folders={folders.status === "ready" ? folders.data : []}
      templates={templates.status === "ready" ? templates.data.templates : []}
      orgName={accountFrom(me.data, state?.auth)?.orgName ?? "Team"}
      onStop={() => void stop()}
      onRetitle={(title) => void run(() => edit.retitle(id, title), "Couldn't rename it.")}
      onSaveNotes={(markdown) => void run(() => edit.editNotes(id, markdown), "Couldn't save the notes.")}
      onFinish={
        meeting.mine && meeting.status === "recording" && !recordingHere
          ? () => {
              setFinishing(true);
              void run(() => edit.finish(id), "Couldn't finish it.").finally(() => setFinishing(false));
            }
          : undefined
      }
      finishing={finishing}
      onRetryNotes={() =>
        void run(() => edit.setTemplate(id, meeting.template.id || null), "Couldn't start the notes again.")
      }
      onChangeTemplate={(templateId) =>
        void run(async () => {
          if (await edit.setTemplate(id, templateId)) notify("Rewriting the notes…");
        }, "Couldn't change the template.")
      }
      onToggleFolder={(folderId, filed) =>
        void run(async () => {
          if (await edit.setFiled(id, folderId, filed)) notify("Shared with the team.");
        }, "Couldn't change the folder.")
      }
      onSetVisibility={(visibility) => void run(() => edit.setVisibility(id, visibility), "Couldn't change who sees it.")}
      onCreateShareLink={() =>
        void run(async () => {
          const link = await edit.createShareLink(id);
          const copied = await copyLink(link.url);
          notify(copied ? "Link made and copied." : "Link made. Copy it from the box above.");
        }, "Couldn't make a link.")
      }
      onRevokeShareLink={(linkId) => void run(() => edit.revokeShareLink(id, linkId), "Couldn't turn off the link.")}
      onCopyShareLink={(linkId) =>
        void copyLink(shareUrl(linkId)).then((copied) =>
          copied ? notify("Link copied.") : notify("Couldn't copy the link.", "error"),
        )
      }
      onDelete={
        // Not while this Mac is recording it: stop first.
        meeting.mine && !recordingHere
          ? async () => {
              try {
                // Home first, so this page isn't still asking for a meeting that's gone.
                await edit.remove(id, () => navigate({ to: "/", replace: true }));
              } catch (error) {
                throw new Error(`Couldn't delete it. ${cleanError(error)}`.trim());
              }
              client.removeQueries({ queryKey: keys.meeting(id) });
              notify("Meeting deleted.");
            }
          : undefined
      }
      shareUrl={shareUrl}
      teamUrl={teamUrl}
      onCopyTeamLink={async () => {
        const copied = teamUrl ? await copyLink(teamUrl) : false;
        if (!copied) notify("Couldn't copy the link.", "error");
        return copied;
      }}
    />
  );
}

function Loading() {
  return (
    <ScreenBody width="doc">
      <div aria-busy aria-label="Loading" className="o-mtg-loading">
        <span className="o-ghost" style={{ width: "50%", height: 24 }} />
        <span className="o-mtg-loading-chips">
          <span className="o-ghost" style={{ width: 128, height: 28 }} />
          <span className="o-ghost" style={{ width: 112, height: 28 }} />
        </span>
        <span className="o-ghost" style={{ width: "92%" }} />
        <span className="o-ghost" style={{ width: "80%" }} />
        <span className="o-ghost" style={{ width: "60%" }} />
      </div>
    </ScreenBody>
  );
}

/** A calendar event before its call: a notepad for the agenda, and Start recording. */
export function UpcomingPage({ eventId }: { eventId: string }) {
  const state = useAppState();
  const start = useStartRecording();
  const [draft, setDraft] = useState(() => localStorage.getItem(draftKey(eventId, state?.auth.appUrl)) ?? "");
  const event = state?.calendar.events.find((e) => e.id === eventId);
  if (!state) return <Loading />;
  if (!event) {
    return (
      <ScreenBody width="doc">
        <EmptyState panel icon={CalendarXIcon} title="This event isn't on your calendar anymore">
          It may have moved or been cancelled.
        </EmptyState>
      </ScreenBody>
    );
  }
  const attendees = event.attendees.map((a) => ({ email: a.email ?? null, name: a.name ?? null, self: a.self ?? false }));
  const pseudo: MeetingDetail = {
    id: `event:${event.id}`,
    title: event.title,
    startsAt: event.start,
    endsAt: event.end ?? null,
    status: "recording",
    visibility: "private",
    ownerUserId: "",
    ownerEmail: state.auth.email ?? null,
    attendeeCount: attendees.length,
    mine: true,
    attendees,
    folders: [],
    template: { id: "", name: "Default template", chosen: false },
    segments: [],
    notes: null,
    jottings: null,
    shareLinks: [],
  };
  return (
    <MeetingScreen
      meeting={pseudo}
      phase="before"
      jottings={draft}
      onJottingsChange={(text) => {
        setDraft(text);
        localStorage.setItem(draftKey(eventId, state?.auth.appUrl), text);
      }}
      folders={[]}
      templates={[]}
      orgName={state.auth.orgName ?? "Team"}
      onStart={() =>
        void start({ calendarEventId: event.id, join: !!event.conferenceUrl }, draft).then((started) => {
          if (started) localStorage.removeItem(draftKey(eventId, state?.auth.appUrl));
        })
      }
    />
  );
}

