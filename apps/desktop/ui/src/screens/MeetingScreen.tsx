import { cn } from "cn";
import {
  CalendarBlankIcon,
  CaretRightIcon,
  CheckIcon,
  CopyIcon,
  DotsThreeIcon,
  FolderIcon,
  LayoutIcon,
  LinkIcon,
  NotePencilIcon,
  PencilSimpleIcon,
  UsersIcon,
  WarningCircleIcon,
  WarningIcon,
  WaveformIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Markdown } from "../components/Markdown";
import { useLozenge } from "../components/optic/controls";
import { ConfirmAction } from "../components/optic/Dialog";
import { Panel, SectionMessage } from "../components/optic/Panel";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../components/ui/popover";
import { Switch } from "../components/ui/switch";
import { shortDate, timeOfDay } from "../lib/dates";
import type { Live } from "../lib/live";
import type {
  Folder,
  Levels,
  LiveRecording,
  MeetingDetail,
  PartialTranscript,
  Space,
  Template,
} from "../types";
import { Notepad } from "./Notepad";
import { ownerLabel } from "./parts";
import { Elapsed, RecordDot, RecorderBar } from "./recording";
import { Transcript } from "./Transcript";

/** "local_down": the speech model on this Mac isn't answering. */
export type TranscriptionNote = "local_down";

/** What the live view says about transcription. */
export const transcriptionText: Record<TranscriptionNote, string> = {
  local_down:
    "The speech model on this Mac isn't answering. Audio is kept for up to 5 minutes.",
};

/** While a Stop finishes saving (it can take a while when the speech model fell behind). */
export const FINISHING_TEXT = "Finishing the transcript…";

export type MeetingPhase = "before" | "during" | "after";
export type MeetingTab = "notes" | "jottings" | "transcript";

export interface LiveState {
  recording: LiveRecording;
  levels: Live<Levels>;
  partial: PartialTranscript;
  elapsedMs: Live<number>;
}

export interface MeetingScreenProps {
  meeting: MeetingDetail;
  /** before: not recording yet; during: this window is recording it; after: ended. */
  phase: MeetingPhase;
  /** The notepad text (controlled; the caller saves it). */
  jottings: string;
  onJottingsChange: (markdown: string) => void;
  live?: LiveState | null;
  /** A quiet note above the controls while recording (e.g. the speech model fell behind and audio was dropped). */
  warning?: string | null;
  /** "local_down" while the speech model on this Mac isn't answering (the audio is kept). Null when live. */
  transcription?: TranscriptionNote | null;
  /** Stop was pressed and the recording is finishing (audio still waiting for the speech model can take a while). */
  stopping?: boolean;
  /** How long it's been finishing; shown once it's more than a few seconds. */
  stoppingMs?: number;
  folders: Folder[];
  templates: Template[];
  orgName: string;
  onRetitle?: (title: string) => void;
  onStart?: () => void;
  onStop?: () => void;
  onSaveNotes?: (markdown: string) => void;
  onRetryNotes?: () => void;
  /**
   * The meeting says "recording" but this Mac isn't recording it (another device, or a recording
   * that stopped without finishing). Given for the owner: offers to finish it and write notes.
   */
  onFinish?: () => void;
  finishing?: boolean;
  onChangeTemplate?: (templateId: string) => void;
  onToggleFolder?: (folderId: string, filed: boolean) => void;
  onSetVisibility?: (visibility: Space) => void;
  onCreateShareLink?: () => void;
  onRevokeShareLink?: (linkId: string) => void;
  onCopyShareLink?: (linkId: string) => void;
  /** The public URL for a share link id. */
  shareUrl?: (linkId: string) => string;
  /**
   * The meeting's page in the web app: the link for teammates. It opens only for a signed-in
   * member, and only while the meeting is shared with the team, so it is offered only then.
   */
  teamUrl?: string;
  /** Copies `teamUrl`; resolves false when the clipboard refused. */
  onCopyTeamLink?: () => boolean | void | Promise<boolean | void>;
  /**
   * Deletes the meeting for good, after the owner confirms. Offered for the owner's meetings
   * unless this window is recording it (stop first). The caller leaves the page when it resolves;
   * when it rejects, the error's message is shown in the dialog, which stays open.
   */
  onDelete?: () => Promise<void>;
  /**
   * False when nothing writes notes from the transcript: no Gateway is connected and the meeting
   * is in the library on this Mac. The Notes tab is then the person's own notes (what they jotted
   * down, theirs to edit), so "Your jottings" isn't a tab of its own and there is no template.
   */
  writtenNotes?: boolean;
  /** False when there is nobody to share with (no Gateway is connected): Share isn't offered. */
  sharing?: boolean;
  /** Uncontrolled starting values, mostly for the playground. */
  defaultTab?: MeetingTab;
  /**
   * The open tab, when the caller keeps it (the app keeps it in the URL, so a link to
   * ?tab=jottings switches tabs even on the meeting already open). With `onTabChange`.
   */
  tab?: MeetingTab;
  onTabChange?: (tab: MeetingTab) => void;
  defaultTranscriptOpen?: boolean;
  defaultShareOpen?: boolean;
  defaultEditing?: boolean;
  /**
   * The way back, as Optic's crumb leading the head ("Home › title"). Unset, the window's title
   * bar has the Back arrow instead (the app's choice; the playground shows both).
   */
  parent?: ReactNode;
}

export function MeetingScreen(props: MeetingScreenProps) {
  const { meeting, phase } = props;
  const [transcriptOpen, setTranscriptOpen] = useState(
    props.defaultTranscriptOpen ?? false,
  );
  const [ownTab, setOwnTab] = useState<MeetingTab>(props.defaultTab ?? "notes");
  const controlled = props.tab !== undefined && !!props.onTabChange;
  const setTab = (next: MeetingTab) =>
    controlled ? props.onTabChange!(next) : setOwnTab(next);
  const written = props.writtenNotes !== false;
  const shown = meeting.mine && written ? tabs : tabs.filter((t) => t.id !== "jottings");
  const asked = controlled ? props.tab! : ownTab;
  // Someone else's meeting has no jottings tab (nor has one whose notes are the person's own): a
  // link to it opens Notes.
  const tab = shown.some((t) => t.id === asked) ? asked : "notes";
  const drawer = phase === "during" && transcriptOpen;
  return (
    <div className="o-mtg" data-phase={phase}>
      <div className="o-page">
        <div className="o-scroll">
          <div className="o-mtg-col">
            <Header {...props} />
            <div className="o-content">
              <div className="o-mtg-bar">
                <DateChip meeting={meeting} />
                <FolderChip {...props} />
                {written && <TemplateChip {...props} />}
                {meeting.visibility === "team" && (
                  <span className="o-mtg-chip" title="Shared with the team">
                    <UsersIcon aria-hidden />
                    <span className="o-mtg-chip-text">{props.orgName}</span>
                  </span>
                )}
              </div>
              {phase === "after" && (
                // The views on a row of their own, so a view switch doesn't
                // read as one of the meeting's properties.
                <div className="o-mtg-views">
                  <SegTabs tabs={shown} value={tab} onChange={setTab} />
                </div>
              )}
              {phase === "after" ? (
                <div
                  role="tabpanel"
                  aria-label={shown.find((t) => t.id === tab)?.label}
                >
                  <AfterBody {...props} tab={tab} />
                </div>
              ) : (
                <Panel as="article" className="o-mtg-doc o-mtg-pad">
                  <Notepad
                    value={props.jottings}
                    onChange={props.onJottingsChange}
                    autoFocus={phase === "during"}
                    label="Your notes"
                    placeholder={
                      phase === "before"
                        ? "Jot down an agenda or questions to ask…"
                        : written
                          ? "Write notes as you go. Scribe fills in the rest from the transcript."
                          : "Write notes as you go. They are kept with the transcript."
                    }
                    className="o-mtg-notepad"
                  />
                </Panel>
              )}
            </div>
          </div>
        </div>
        {phase !== "after" && (
          <ControlBar
            {...props}
            transcriptOpen={transcriptOpen}
            onToggleTranscript={() => setTranscriptOpen(!transcriptOpen)}
          />
        )}
      </div>
      {drawer && props.live && (
        <TranscriptDrawer
          live={props.live}
          meeting={meeting}
          note={props.transcription ?? null}
          onClose={() => setTranscriptOpen(false)}
        />
      )}
    </div>
  );
}

/** The meeting's views as Optic's segmented control, with tab semantics. */
function SegTabs({
  tabs: shown,
  value,
  onChange,
}: {
  tabs: { id: MeetingTab; label: string }[];
  value: MeetingTab;
  onChange: (tab: MeetingTab) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const lz = useRef<HTMLSpanElement>(null);
  useLozenge(box, lz, value);
  return (
    <div
      ref={box}
      role="tablist"
      aria-label="Meeting views"
      className="o-seg o-sm"
      onKeyDown={(event) => {
        const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const at = shown.findIndex((t) => t.id === value);
        const next = shown[(at + step + shown.length) % shown.length];
        if (!next) return;
        onChange(next.id);
        box.current
          ?.querySelector<HTMLButtonElement>(`[data-value="${next.id}"]`)
          ?.focus();
      }}
    >
      <span ref={lz} className="o-lz o-thick o-cast" aria-hidden />
      {shown.map((t) => {
        const on = t.id === value;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            data-value={t.id}
            data-lz-on={on ? "" : undefined}
            onClick={() => onChange(t.id)}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

function Header(props: MeetingScreenProps) {
  const { meeting, phase } = props;
  const actions =
    phase === "after" ? (
      meeting.mine ? (
        <>
          {props.sharing !== false && <SharePopover {...props} />}
          {props.onDelete && (
            <MeetingMenu meeting={meeting} onDelete={props.onDelete} />
          )}
        </>
      ) : (
        <span className="o-mtg-by">Shared by {ownerLabel(meeting)}</span>
      )
    ) : null;
  const title = <Title meeting={meeting} onRetitle={props.onRetitle} />;
  if (props.parent) {
    return (
      <header className="o-trail-head o-mtg-trail">
        <div className="o-trail">
          <nav className="o-crumbs" aria-label="Breadcrumb">
            {props.parent}
            <CaretRightIcon aria-hidden />
          </nav>
          <h1>{title}</h1>
        </div>
        {actions ? <div className="o-trail-actions">{actions}</div> : null}
      </header>
    );
  }
  return (
    <header className="o-page-head o-mtg-head">
      <div className="o-page-head-text">
        <h1>{title}</h1>
      </div>
      {actions ? <div className="o-page-head-actions">{actions}</div> : null}
    </header>
  );
}

function Title({
  meeting,
  onRetitle,
}: {
  meeting: MeetingDetail;
  onRetitle?: (title: string) => void;
}) {
  const [title, setTitle] = useState(meeting.title);
  useEffect(() => setTitle(meeting.title), [meeting.title]);
  if (!meeting.mine || !onRetitle) return <>{meeting.title}</>;
  const save = () => {
    const next = title.trim();
    if (!next || next === meeting.title) return setTitle(meeting.title);
    onRetitle(next);
  };
  return (
    <input
      data-slot="title-input"
      aria-label="Title"
      className="o-mtg-title"
      title={meeting.title}
      value={title}
      maxLength={255}
      onChange={(event) => setTitle(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setTitle(meeting.title);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

function DateChip({ meeting }: { meeting: MeetingDetail }) {
  const guests = meeting.attendees;
  const when = (
    <>
      <CalendarBlankIcon aria-hidden />
      {shortDate(meeting.startsAt)}, {timeOfDay(meeting.startsAt)}
      {guests.length > 0 && (
        <>
          <UsersIcon aria-hidden className="o-mtg-chip-gap" />
          {guests.length}
        </>
      )}
    </>
  );
  if (guests.length === 0) return <span className="o-mtg-chip">{when}</span>;
  return (
    <Popover>
      <PopoverTrigger
        className="o-mtg-chip"
        aria-label={`${shortDate(meeting.startsAt)}, ${timeOfDay(meeting.startsAt)}, ${guests.length} guests`}
      >
        {when}
      </PopoverTrigger>
      <PopoverContent align="start" className="o-mtg-pop w-80">
        <PopoverTitle>Guests</PopoverTitle>
        <ul className="o-mtg-guests">
          {guests.map((guest, i) => (
            <li key={i}>
              {guest.name ?? guest.email ?? "Guest"}
              {guest.name && guest.email && <span> · {guest.email}</span>}
              {guest.self && <span> (you)</span>}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function FolderChip({
  meeting,
  folders,
  orgName,
  onToggleFolder,
}: MeetingScreenProps) {
  const filed = new Set(meeting.folders.map((folder) => folder.id));
  const first = meeting.folders[0];
  const label = !first
    ? "Add to folder"
    : meeting.folders.length === 1
      ? first.name
      : `${first.name} +${meeting.folders.length - 1}`;
  if (!onToggleFolder) {
    return first ? (
      <span className="o-mtg-chip">
        <FolderIcon aria-hidden />
        <span className="o-mtg-chip-text">{label}</span>
      </span>
    ) : null;
  }
  const groups = [
    { label: "My notes", items: folders.filter((f) => f.space === "private") },
    { label: orgName, items: folders.filter((f) => f.space === "team") },
  ].filter((group) => group.items.length > 0);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="o-mtg-chip">
        <FolderIcon aria-hidden />
        <span className="o-mtg-chip-text">{label}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        {groups.length === 0 && (
          <p className="o-mtg-menu-note">
            No folders yet. Make one with New folder in the sidebar.
          </p>
        )}
        {groups.map((group, i) => (
          <DropdownMenuGroup key={group.label}>
            {i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{group.label}</DropdownMenuLabel>
            {group.items.map((folder) => (
              <DropdownMenuCheckboxItem
                key={folder.id}
                checked={filed.has(folder.id)}
                onCheckedChange={(checked) =>
                  onToggleFolder(folder.id, checked)
                }
              >
                {folder.name}
              </DropdownMenuCheckboxItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TemplateChip({
  meeting,
  phase,
  templates,
  onChangeTemplate,
}: MeetingScreenProps) {
  const content = (
    <>
      <LayoutIcon aria-hidden />
      <span className="o-mtg-chip-role">Template:</span>
      <span className="o-mtg-chip-text">{meeting.template.name}</span>
    </>
  );
  if (!meeting.mine || !onChangeTemplate || meeting.status === "processing") {
    return (
      <span
        className="o-mtg-chip"
        title="The template the notes are written with"
      >
        {content}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="o-mtg-chip">{content}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {phase === "after"
              ? "Rewrite the notes with"
              : "Write the notes with"}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={meeting.template.id}
            onValueChange={(id: string) => onChangeTemplate(id)}
          >
            {templates.map((template) => (
              <DropdownMenuRadioItem key={template.id} value={template.id}>
                {template.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SharePopover({
  meeting,
  orgName,
  onSetVisibility,
  onCreateShareLink,
  onRevokeShareLink,
  onCopyShareLink,
  shareUrl,
  teamUrl,
  onCopyTeamLink,
  defaultShareOpen,
}: MeetingScreenProps) {
  const [turningOff, setTurningOff] = useState<string | null>(null);
  const link = meeting.shareLinks[0];
  const team = meeting.visibility === "team";
  const shared = team || Boolean(link);
  return (
    <>
      <Popover defaultOpen={defaultShareOpen}>
        <PopoverTrigger render={<Button variant="outline" />}>
          {shared ? <UsersIcon aria-hidden /> : <LinkIcon aria-hidden />}
          {shared ? "Shared" : "Share"}
        </PopoverTrigger>
        <PopoverContent align="end" className="o-mtg-pop o-share w-80">
          <div className="o-share-sec">
            <div className="o-share-row">
              <span className="o-share-text">
                <span className="o-share-label">{orgName}</span>
                <span className="o-share-desc">
                  {team ? "Everyone on the team can read it" : "Only you"}
                </span>
              </span>
              <Switch
                aria-label="Share with the team"
                checked={team}
                onCheckedChange={(checked) =>
                  onSetVisibility?.(checked ? "team" : "private")
                }
              />
            </div>
            {team && teamUrl && (
              <>
                <div className="o-share-link">
                  <input
                    readOnly
                    aria-label="Team link"
                    data-slot="share-url"
                    value={teamUrl}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <CopyLink onCopy={onCopyTeamLink} />
                </div>
                <span className="o-share-desc">
                  Only signed-in members of {orgName} can open this link. They
                  see the notes and the transcript.
                </span>
              </>
            )}
          </div>
          <div className="o-share-sec">
            {/* Laid out as the team link: what it is and its switch-like
                action on one row, then the link and Copy link. */}
            <div className="o-share-row">
              <span className="o-share-text">
                <PopoverTitle className="o-share-label">Public link</PopoverTitle>
                <span className="o-share-desc">
                  Anyone with this link can read the notes and the transcript,
                  without signing in.
                </span>
              </span>
              {link && (
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => setTurningOff(link.id)}
                >
                  Turn off
                </Button>
              )}
            </div>
            {link ? (
              <div className="o-share-link">
                <input
                  readOnly
                  aria-label="Public link"
                  data-slot="share-url"
                  value={shareUrl?.(link.id) ?? link.id}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <CopyLink onCopy={() => onCopyShareLink?.(link.id)} />
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="self-start"
                onClick={onCreateShareLink}
              >
                <LinkIcon aria-hidden />
                Create link
              </Button>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {turningOff ? (
        <ConfirmAction
          title={`Turn off the public link to “${meeting.title}”?`}
          confirmLabel="Turn off"
          onClose={() => setTurningOff(null)}
          onConfirm={() => {
            onRevokeShareLink?.(turningOff);
            setTurningOff(null);
          }}
        >
          Anyone who has the link can't open the notes any more. You can create
          a new link after.
        </ConfirmAction>
      ) : null}
    </>
  );
}

/** The "…" menu beside Share: delete, behind a confirmation. Same words as Scribe's web app. */
function MeetingMenu({
  meeting,
  onDelete,
}: {
  meeting: MeetingDetail;
  onDelete: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
                variant="ghost"
                size="icon"
                className="o-mac-more"
                aria-label="More actions"
              />
          }
        >
          <DotsThreeIcon weight="bold" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-40">
          <DropdownMenuItem
            variant="destructive"
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
          >
            Delete meeting
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {open ? (
        <ConfirmAction
          title={`Delete “${meeting.title}”?`}
          confirmLabel="Delete"
          pending={deleting}
          onClose={() => setOpen(false)}
          extra={
            error ? (
              <p role="alert" className="o-error-strip">
                <WarningCircleIcon aria-hidden />
                <span>{error}</span>
              </p>
            ) : null
          }
          onConfirm={async () => {
            setDeleting(true);
            setError(null);
            try {
              await onDelete();
            } catch (cause) {
              setError(
                cause instanceof Error && cause.message
                  ? cause.message
                  : "Couldn't delete it.",
              );
            } finally {
              setDeleting(false);
            }
          }}
        >
          The notes, transcript and public links go too. This can't be undone.
        </ConfirmAction>
      ) : null}
    </>
  );
}

/** "Copy link" for the team link; says "Copied" for a moment once the clipboard has it. */
/** "Copy link", then "Copied" for two seconds: the same on the team link and the public link. */
function CopyLink({ onCopy }: { onCopy?: () => unknown }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={async () => {
        const ok = await onCopy?.();
        if (ok !== false) setCopied(true);
      }}
    >
      {copied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      <span aria-live="polite">{copied ? "Copied" : "Copy link"}</span>
    </Button>
  );
}

const tabs: { id: MeetingTab; label: string }[] = [
  { id: "notes", label: "Notes" },
  { id: "jottings", label: "Your jottings" },
  { id: "transcript", label: "Transcript" },
];

function AfterBody(props: MeetingScreenProps & { tab: MeetingTab }) {
  const { meeting, tab } = props;
  if (tab === "jottings") {
    return (
      <Panel as="article" className="o-mtg-doc o-mtg-pad">
        <Notepad
          value={props.jottings}
          onChange={props.onJottingsChange}
          label="Your jottings"
          placeholder="You didn't jot anything down during this meeting."
          className="o-mtg-notepad"
        />
      </Panel>
    );
  }
  if (tab === "transcript") {
    return (
      <Panel as="article" className="o-mtg-doc o-mtg-pad">
        <Transcript segments={meeting.segments} speakers={meeting.speakers} />
      </Panel>
    );
  }
  return <NotesPanel {...props} />;
}

/** A spinner in a message's icon slot, for the one job that is running. */
function Waiting() {
  return <span className="o-spin" aria-hidden />;
}

function NotesPanel({
  meeting,
  onSaveNotes,
  onRetryNotes,
  onFinish,
  finishing,
  defaultEditing,
  writtenNotes,
}: MeetingScreenProps) {
  const written = writtenNotes !== false;
  const [draft, setDraft] = useState<string | null>(
    defaultEditing ? (meeting.notes?.markdown ?? "") : null,
  );
  if (meeting.status === "recording") {
    return (
      <Panel as="article" className="o-mtg-doc">
        <StillRecording
          meeting={meeting}
          onFinish={onFinish}
          finishing={finishing}
          written={written}
        />
      </Panel>
    );
  }
  if (meeting.status === "processing") {
    return (
      <Panel as="article" className="o-mtg-doc">
        <SectionMessage
          compact
          icon={Waiting}
          title={
            meeting.notes
              ? "Rewriting the notes…"
              : "Writing your notes from your jottings and the transcript…"
          }
        />
        <div className="o-mtg-ghosts" aria-busy aria-hidden>
          <span className="o-ghost" style={{ width: 128 }} />
          <span className="o-ghost" style={{ width: "92%" }} />
          <span className="o-ghost" style={{ width: "80%" }} />
          <span className="o-ghost o-mtg-ghost-gap" style={{ width: 112 }} />
          <span className="o-ghost" style={{ width: "75%" }} />
          <span className="o-ghost" style={{ width: "66%" }} />
        </div>
      </Panel>
    );
  }
  if (!meeting.notes && draft === null) {
    // Nothing writes notes here, and none were jotted down: the person can write their own.
    if (!written && meeting.status !== "failed") {
      return (
        <Panel as="article" className="o-mtg-doc">
          <SectionMessage
            compact
            icon={NotePencilIcon}
            title="No notes for this meeting."
            actions={
              meeting.mine &&
              onSaveNotes && (
                <Button size="sm" onClick={() => setDraft("")}>
                  Write notes
                </Button>
              )
            }
          >
            What was said is under Transcript.
          </SectionMessage>
        </Panel>
      );
    }
    return (
      <Panel as="article" className="o-mtg-doc">
        {meeting.status === "failed" ? (
          <SectionMessage
            compact
            tone="bad"
            icon={WarningCircleIcon}
            title="The notes couldn't be written."
            actions={
              onRetryNotes && (
                <Button variant="outline" size="sm" onClick={onRetryNotes}>
                  Try again
                </Button>
              )
            }
          />
        ) : (
          <SectionMessage compact icon={NotePencilIcon} title="No notes yet." />
        )}
      </Panel>
    );
  }
  if (draft !== null) {
    return (
      <Panel as="article" className="o-mtg-doc o-mtg-editing">
        <Notepad
          value={draft}
          onChange={setDraft}
          autoFocus
          label="Edit notes"
          className="o-mtg-notepad o-mtg-pad"
        />
        <div className="o-mtg-doc-foot">
          <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              onSaveNotes?.(draft);
              setDraft(null);
            }}
          >
            Save
          </Button>
        </div>
      </Panel>
    );
  }
  const notes = meeting.notes;
  if (!notes) return null;
  return (
    <Panel as="article" className="o-mtg-doc o-mtg-pad o-mtg-reading">
      {meeting.status === "failed" && (
        <div className="o-ws-note o-ws-note-warn" role="alert">
          <WarningIcon aria-hidden />
          <div className="o-ws-note-text">
            The notes couldn't be rewritten. These are the earlier ones,
            written with {meeting.template.name}.
          </div>
          {onRetryNotes && (
            <div className="o-ws-note-action">
              <Button variant="outline" size="sm" onClick={onRetryNotes}>
                Try again
              </Button>
            </div>
          )}
        </div>
      )}
      {meeting.mine && onSaveNotes && (
        <Button
          variant="ghost"
          size="sm"
          className="o-mtg-edit"
          onClick={() => setDraft(notes.markdown)}
        >
          <PencilSimpleIcon aria-hidden />
          Edit
        </Button>
      )}
      <div data-selectable>
        <Markdown text={notes.markdown} />
      </div>
      {notes.editedAt && <p className="o-mtg-edited">Edited</p>}
    </Panel>
  );
}

const SILENT: Levels = { mic: 0, system: 0 };

/** The bar before the recording's first snapshot arrives: no title, both channels fine. */
const NOT_LIVE: LiveRecording = {
  meetingId: "",
  title: "",
  startedAt: "",
  mic: "ok",
  system: "ok",
};

function ControlBar({
  phase,
  live,
  onStart,
  onStop,
  transcriptOpen,
  onToggleTranscript,
  warning,
  transcription,
  stopping,
  stoppingMs,
}: MeetingScreenProps & {
  transcriptOpen: boolean;
  onToggleTranscript: () => void;
}) {
  const drawerOpen = phase === "during" && transcriptOpen;
  return (
    <div className="o-mac-float o-mtg-float">
      {phase === "during" && (stopping || (transcription && !drawerOpen)) && (
        <p role="status" className="o-mac-float-note">
          <span className="record-pulse o-mac-wait-dot" />
          {stopping ? (
            <>
              {FINISHING_TEXT}
              {stoppingMs !== undefined && stoppingMs >= 5_000 && (
                <span className="o-tnum">
                  {" "}
                  · <Elapsed ms={stoppingMs} />
                </span>
              )}
            </>
          ) : (
            transcriptionText[transcription!]
          )}
        </p>
      )}
      {phase === "during" && warning && (
        <p role="status" className="o-mac-float-note">
          <WarningIcon aria-hidden className="o-mac-warn-ic" />
          {warning}
        </p>
      )}
      {phase === "before" ? (
        <div className="o-mac-recbar o-lens o-mtg-startbar">
          <span className="o-mtg-startbar-text">Not recording</span>
          <Button size="sm" onClick={onStart}>
            <span className="o-mac-rec-dot o-mtg-start-dot" />
            Start recording
          </Button>
        </div>
      ) : (
        <RecorderBar
          recording={live?.recording ?? NOT_LIVE}
          levels={live?.levels ?? SILENT}
          elapsedMs={live?.elapsedMs ?? 0}
          stopping={stopping}
          onStop={onStop}
          transcriptOpen={transcriptOpen}
          onTranscript={onToggleTranscript}
        />
      )}
    </div>
  );
}

function TranscriptDrawer({
  live,
  meeting,
  note,
  onClose,
}: {
  live: LiveState;
  meeting: MeetingDetail;
  note: TranscriptionNote | null;
  onClose: () => void;
}) {
  return (
    <aside aria-label="Live transcript" className="o-mtg-drawer o-panel">
      <div className="o-mtg-drawer-head">
        <h2 className="o-panel-title">Live transcript</h2>
        <span className="o-grow" />
        <span
          className="o-mtg-drawer-mode"
          title="A model on this Mac is transcribing this meeting, 20 to 30 seconds at a time. The audio never leaves your Mac."
        >
          On this Mac
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Close transcript"
          onClick={onClose}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      <div className="o-mtg-drawer-body">
        <Transcript
          segments={meeting.segments}
          speakers={meeting.speakers}
          partial={live.partial}
          follow
          emptyText="Listening… what's said shows up here."
        />
        {note && (
          <p role="status" className="o-mtg-drawer-note">
            <span className="record-pulse o-mac-wait-dot" />
            {transcriptionText[note]}
          </p>
        )}
      </div>
    </aside>
  );
}

/** A meeting marked "recording" that this window isn't recording. */
function StillRecording({
  meeting,
  onFinish,
  finishing,
  written = true,
}: {
  meeting: MeetingDetail;
  onFinish?: () => void;
  finishing?: boolean;
  /** Notes are written from the transcript when it ends (false: they are the person's own). */
  written?: boolean;
}) {
  const whenItEnds = written ? "The notes are written when it ends." : "Your notes and the transcript are kept as you go.";
  if (!meeting.mine || !onFinish) {
    return (
      <div role="status">
        <SectionMessage
          compact
          icon={RecordingIcon}
          title="Recording in progress"
        >
          {meeting.mine
            ? `Scribe is recording this meeting. ${whenItEnds}`
            : `${ownerLabel(meeting)} is recording this meeting. ${whenItEnds}`}
        </SectionMessage>
      </div>
    );
  }
  return (
    <div role="status">
      <SectionMessage
        compact
        icon={WaveformIcon}
        title="This meeting was still recording when it stopped"
        actions={
          <Button size="sm" onClick={onFinish} pending={finishing}>
            {written ? "Finish and write notes" : "Finish"}
          </Button>
        }
      >
        {written ? (
          <>
            Finish it to write notes from{" "}
            {meeting.segments.length > 0 ? "what was transcribed" : "your jottings"}
            . If it's still recording on another Mac, stop it there instead.
          </>
        ) : (
          "Finish it to keep what was transcribed and your notes."
        )}
      </SectionMessage>
    </div>
  );
}

/** The record dot, in a message's icon box. */
function RecordingIcon() {
  return <RecordDot />;
}
