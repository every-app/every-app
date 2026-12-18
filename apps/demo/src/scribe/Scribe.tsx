import { track } from "../usage";
import { signatureOf } from "../mail/actions";
import { calendarLinked, setConnection } from "../settings/workspace";
import { useEffect, useState } from "react";
import {
  FolderScreen,
  HomeScreen,
  MeetingScreen,
  SearchScreen,
  SharedScreen,
  TemplatesScreen,
  type CalendarEvent,
  type Folder,
  type MeetingTab,
  type TemplateDraft,
} from "@every-app/desktop-ui";
import { NotePencilIcon, WaveformIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Btn, ConfirmAction } from "@/client/components/optic";
import { ScribeSettings } from "./Settings";
import { uid, type Meeting } from "../data/model";
import { meeting } from "../data/meetings";
import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import { Field, FormDialog, field } from "../ui/shared";
import { compose } from "../mail/compose";
import {
  elapsed,
  finish,
  liveTranscript,
  searchMeetings,
  upcoming,
  writeNotes,
} from "./simulation";

const ready = <T,>(data: T) => ({ status: "ready" as const, data });
const openMeeting = (id: string) => {
  track("demo_action", { action: "open_meeting" });
  go("scribe/meeting/" + id);
};
function FolderDialog({
  folder,
  close,
}: {
  folder?: Folder;
  close: () => void;
}) {
  const s = useDemo();
  const [error, setError] = useState("");
  return (
    <FormDialog
      title={folder ? "Rename folder" : "New folder"}
      save={folder ? "Rename" : "Create folder"}
      onClose={close}
      onSave={(data) => {
        const name = field(data, "name");
        if (
          !name ||
          s.folders.some(
            (f) =>
              f.id !== folder?.id &&
              f.name.toLowerCase() === name.toLowerCase(),
          )
        )
          return setError("Use a unique folder name.");
        const id = folder?.id ?? uid();
        change((d) => {
          if (folder) {
            d.folders.find((f) => f.id === id)!.name = name;
            for (const m of d.meetings)
              for (const f of m.folders) if (f.id === id) f.name = name;
          } else
            d.folders.push({
              id,
              name,
              space: field(data, "space") === "team" ? "team" : "private",
              defaultTemplateId: null,
            });
        });
        close();
        go("scribe/folder/" + id, true);
      }}
    >
      <Field label="Folder name">
        <input
          autoFocus
          name="name"
          className="o-input"
          required
          defaultValue={folder?.name}
          maxLength={60}
        />
      </Field>
      {!folder && (
        <Field label="Visible to">
          <select className="o-input" name="space">
            <option value="private">Only me</option>
            <option value="team">{s.workspace.name}</option>
          </select>
        </Field>
      )}
      {error && (
        <p role="alert" className="demo-bad">
          {error}
        </p>
      )}
    </FormDialog>
  );
}

function Templates({ id }: { id?: string }) {
  const s = useDemo();
  const [remove, setRemove] = useState<string>();
  const template = s.templates.find((t) => t.id === remove);
  const select = (id: string) => go("scribe/templates/" + id);
  function save(id: string | null, draft: TemplateDraft) {
    const key = id ?? uid();
    change((d) => {
      if (id) Object.assign(d.templates.find((t) => t.id === id)!, draft);
      else d.templates.push({ id: key, ...draft, builtIn: false, mine: true });
    });
    select(key);
    toast("Template saved");
  }
  return (
    <>
      <TemplatesScreen
        templates={ready(s.templates)}
        selectedId={id ?? s.defaultTemplate}
        orgName={s.workspace.name}
        defaultTemplateId={s.defaultTemplate}
        onSelect={select}
        onNew={() => select("new")}
        onSave={save}
        onDelete={setRemove}
        onMakeDefault={(id) =>
          change((d) => {
            d.defaultTemplate = id;
          })
        }
        onDuplicate={(t) =>
          save(null, {
            name: t.name + " copy",
            instructions: t.instructions,
            visibility: "private",
          })
        }
      />
      {template && (
        <ConfirmAction
          title={"Delete “" + template.name + "”?"}
          confirmLabel="Delete template"
          onClose={() => setRemove(undefined)}
          onConfirm={() => {
            change((d) => {
              d.templates = d.templates.filter((t) => t.id !== remove);
              if (d.defaultTemplate === remove) d.defaultTemplate = "general";
              for (const f of d.folders)
                if (f.defaultTemplateId === remove) f.defaultTemplateId = null;
              for (const m of d.meetings)
                if (m.template.id === remove)
                  m.template = {
                    id: "general",
                    name: "General meeting",
                    chosen: false,
                  };
            });
            setRemove(undefined);
            go("scribe/templates", true);
          }}
        >
          Notes already written will stay as they are.
        </ConfirmAction>
      )}
    </>
  );
}

function newMeeting(s: ReturnType<typeof useDemo>, e?: CalendarEvent) {
  const m = meeting(
    uid(),
    e?.title ?? "OpenSEO team check-in",
    e ? Date.parse(e.start) : Date.now(),
    s.contacts.find((c) => c.id === e?.id),
  );
  m.eventId = e?.id;
  const template =
    s.templates.find((t) => t.id === s.defaultTemplate) ?? s.templates[0];
  m.template = { id: template.id, name: template.name, chosen: false };
  return m;
}
function start(s: ReturnType<typeof useDemo>, m: Meeting) {
  const prefs = s.preferences.scribe;
  if (!s.workspace.devices.some((device) => device.app === "scribe")) {
    toast("Sign in to the demo Mac to start a sample recording.", {
      action: { label: "Devices", onClick: () => go("connections/devices") },
    });
    return;
  }
  if (prefs.transcriber === "local" && !prefs.modelReady) {
    toast("Choose a speech model before recording.", {
      action: { label: "Settings", onClick: () => go("scribe/settings") },
    });
    return;
  }
  let id = m.id;
  change((d) => {
    const current = d.meetings.find((t) => t.status === "recording");
    if (current) {
      id = current.id;
      return;
    }
    const now = Date.now();
    d.meetings.unshift({
      ...m,
      startsAt: m.eventId ? m.startsAt : new Date(now).toISOString(),
      timerStartedAt: now,
    });
  });
  openMeeting(id);
}

function MeetingView({ saved, route }: { saved?: Meeting; route: Route }) {
  const s = useDemo();
  const [before, setBefore] = useState(() => newMeeting(s));
  const [ms, setMs] = useState(0);
  const m = saved ?? before;
  const phase = !saved
    ? "before"
    : m.status === "recording"
      ? "during"
      : "after";
  const call = liveTranscript(m, ms);
  const contact = s.contacts.find((c) => c.id === m.contactId);
  const thread = s.threads.find(
    (t) => t.contactId === m.contactId && m.contactId,
  );
  const tab = route.query.get("tab");
  useEffect(() => {
    if (phase !== "during") return;
    const update = () => setMs(elapsed(m));
    update();
    const tick = window.setInterval(update, 180);
    return () => clearInterval(tick);
  }, [m.startsAt, m.timerStartedAt, phase]);
  function update(fn: (m: Meeting) => void) {
    if (!saved) {
      const copy = structuredClone(before);
      fn(copy);
      setBefore(copy);
    } else
      change((d) => {
        const current = d.meetings.find((a) => a.id === m.id);
        if (current) fn(current);
      });
  }
  function stop() {
    const template =
      s.templates.find((t) => t.id === m.template.id) ?? s.templates[0];
    update((current) => finish(current, template));
    toast.success("Sample transcript and summary ready");
  }
  function selectTemplate(id: string) {
    const template = s.templates.find((t) => t.id === id)!;
    update((current) => {
      current.template = { id, name: template.name, chosen: true };
      if (phase === "after") {
        const summary = current.segments
          .filter((line) => line.speaker === "them")
          .map((line) => line.text)
          .join(" ");
        writeNotes(
          current,
          template,
          summary,
          current.action ?? "Review the call.",
          new Date().toISOString(),
        );
      }
    });
    if (phase === "after") toast("Demo notes rewritten");
  }
  const simCopy = () => {
    toast("Demo only. No public link was copied.");
    return false;
  };
  return (
    <div className="scribe-meeting">
      <div className="scribe-banner">
        <WaveformIcon size={16} aria-hidden />
        {phase === "after" ? (
          <>
            <span>Demo recording · {m.segments.length} transcript entries</span>
            {contact && (
              <button
                className="demo-link"
                onClick={() => go("crm/contacts/" + contact.id)}
              >
                {contact.name} in OpenCRM
              </button>
            )}
            {thread && (
              <button
                className="demo-link"
                onClick={() => go("mail/" + thread.folder + "/" + thread.id)}
              >
                Email thread
              </button>
            )}
            {contact && m.action && (
              <button
                className="demo-link"
                onClick={() =>
                  compose({
                    to: contact.email,
                    subject: m.title,
                    body:
                      "Hi " +
                      contact.name.split(" ")[0] +
                      ",\n\nThanks for your time. Here’s a recap of our call.\n\n" +
                      (m.notes?.markdown
                        .replace(/^## /gm, "")
                        .replaceAll("**", "") ?? "") +
                      "\n\n" +
                      signatureOf(s),
                  })
                }
              >
                Draft recap
              </button>
            )}
          </>
        ) : (
          <span>
            Simulated call · Your microphone stays off. Stop to see the full
            sample transcript and summary.
          </span>
        )}
      </div>
      <MeetingScreen
        meeting={phase === "during" ? { ...m, segments: call.segments } : m}
        phase={phase}
        folders={s.folders}
        templates={s.templates}
        orgName={s.workspace.name}
        parent={
          <a href="#/scribe/home" className="o-crumb-link">
            Home
          </a>
        }
        live={
          phase === "during"
            ? {
                recording: {
                  meetingId: m.id,
                  title: m.title,
                  startedAt: m.startsAt,
                  mode: "realtime",
                  mic: "ok",
                  system: "ok",
                },
                levels: {
                  mic: 0.4 + 0.3 * Math.sin(ms / 300),
                  system: 0.35 + 0.32 * Math.cos(ms / 500),
                },
                partial: call.partial,
                elapsedMs: ms,
              }
            : null
        }
        jottings={m.jottings?.markdown ?? ""}
        onJottingsChange={(markdown) =>
          update((current) => {
            current.jottings = {
              markdown,
              updatedAt: new Date().toISOString(),
            };
          })
        }
        onSaveNotes={(markdown) => {
          update((current) => {
            if (current.notes) {
              current.notes.markdown = markdown;
              current.notes.editedAt = new Date().toISOString();
            }
          });
          toast("Notes saved");
        }}
        onStart={() => start(s, m)}
        onStop={stop}
        onRetitle={(title) =>
          update((current) => {
            current.title = title;
          })
        }
        onChangeTemplate={selectTemplate}
        onToggleFolder={(id, filed) =>
          update((current) => {
            current.folders = current.folders.filter((f) => f.id !== id);
            const folder = s.folders.find((f) => f.id === id);
            if (filed && folder) {
              current.folders.push(folder);
              if (folder.space === "team") current.visibility = "team";
            }
          })
        }
        onSetVisibility={(visibility) => {
          update((current) => {
            current.visibility = visibility;
            if (visibility === "private")
              current.folders = current.folders.filter(
                (f) => f.space === "private",
              );
          });
          toast("Sharing simulated in this browser");
        }}
        onCreateShareLink={() => {
          update((current) => {
            current.shareLinks = [
              { id: uid(), createdAt: new Date().toISOString() },
            ];
          });
          toast("Demo link only. No one else can open it.");
        }}
        shareUrl={(id) => "Demo only · " + id.slice(0, 8)}
        onCopyShareLink={simCopy}
        onRevokeShareLink={() =>
          update((current) => {
            current.shareLinks = [];
          })
        }
        onDelete={
          phase === "after"
            ? async () => {
                change((d) => {
                  d.meetings = d.meetings.filter((a) => a.id !== m.id);
                });
                go("scribe/home", true);
                toast("Meeting deleted");
              }
            : undefined
        }
        tab={tab === "transcript" || tab === "jottings" ? tab : "notes"}
        onTabChange={(next: MeetingTab) => route.setQuery({ tab: next })}
        defaultTranscriptOpen={phase === "during" && window.innerWidth > 900}
      />
    </div>
  );
}

export function Scribe({ route }: { route: Route }) {
  const s = useDemo();
  const { page, id, query } = route;
  const [modal, setModal] = useState<"rename" | "delete" | null>(null);
  const folder = s.folders.find((f) => f.id === id);
  const live = s.meetings.find((m) => m.status === "recording");
  const q = query.get("q") ?? "";
  const saved = s.meetings.find((m) => m.id === id);
  const list = s.meetings.filter((m) => m.mine);
  if (page === "new" || (page === "meeting" && saved))
    return (
      <MeetingView
        key={id ?? "new"}
        saved={page === "new" ? undefined : saved}
        route={route}
      />
    );
  if (page === "templates") return <Templates id={id} />;
  if (page === "search")
    return (
      <SearchScreen
        query={q}
        onQueryChange={(q) => route.setQuery({ q })}
        results={
          q.trim()
            ? ready({ results: searchMeetings(s.meetings, q), hasMore: false })
            : { status: "idle" }
        }
        onOpen={(r) => go("scribe/meeting/" + r.meeting.id + "?tab=" + r.field)}
      />
    );
  if (page === "shared")
    return (
      <SharedScreen
        orgName={s.workspace.name}
        meetings={ready(
          s.meetings.filter((m) => !m.mine && m.visibility === "team"),
        )}
        onOpenMeeting={openMeeting}
      />
    );
  if (page === "settings") return <ScribeSettings />;
  if (page === "folder" && folder)
    return (
      <>
        <FolderScreen
          folder={ready(folder)}
          meetings={ready(
            s.meetings.filter((m) => m.folders.some((a) => a.id === folder.id)),
          )}
          templates={s.templates}
          orgName={s.workspace.name}
          onOpenMeeting={openMeeting}
          onRename={() => setModal("rename")}
          onDelete={() => setModal("delete")}
          onSetDefaultTemplate={(value) => {
            change((d) => {
              d.folders.find((f) => f.id === folder.id)!.defaultTemplateId =
                value;
            });
            toast("Folder template updated");
          }}
        />
        {modal === "rename" && (
          <FolderDialog folder={folder} close={() => setModal(null)} />
        )}
        {modal === "delete" && (
          <ConfirmAction
            title={"Delete “" + folder.name + "”?"}
            confirmLabel="Delete folder"
            onClose={() => setModal(null)}
            onConfirm={() => {
              change((d) => {
                d.folders = d.folders.filter((f) => f.id !== id);
                for (const m of d.meetings)
                  m.folders = m.folders.filter((f) => f.id !== id);
              });
              setModal(null);
              go("scribe/home", true);
            }}
          >
            The meetings in this folder will stay in Notes.
          </ConfirmAction>
        )}
      </>
    );
  const events = upcoming(s);
  return (
    <>
      <HomeScreen
        now={new Date(events[0].start)}
        recent={ready(list)}
        comingUp={ready(
          calendarLinked(s.workspace)
            ? { state: "ok", events }
            : { state: "disconnected", reconnect: false },
        )}
        onTakeNotes={(event) => {
          if (live) openMeeting(live.id);
          else start(s, newMeeting(s, event));
        }}
        onOpenMeeting={openMeeting}
        onConnectCalendar={() => {
          if (
            !s.workspace.providers.some((p) => p.id === "google" && p.ready)
          ) {
            go("admin/providers");
            return;
          }
          change((d) => setConnection(d.workspace, "calendar", true));
        }}
        notice={
          <div className="demo-tools scribe-home">
            <span className="demo-actions demo-soft">
              <WaveformIcon aria-hidden size={16} />
              Mac app demo · Sample calls only. Your microphone stays off.
            </span>
            <Btn
              onClick={() => (live ? openMeeting(live.id) : go("scribe/new"))}
              icon={<NotePencilIcon />}
            >
              {live ? "Resume recording" : "New note"}
            </Btn>
          </div>
        }
      />
      {query.get("new") === "folder" && (
        <FolderDialog close={() => route.setQuery({ new: undefined })} />
      )}
    </>
  );
}
