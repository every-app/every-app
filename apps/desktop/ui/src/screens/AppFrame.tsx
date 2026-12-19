import { cn } from "cn";
import { ArrowCircleUpIcon, FolderIcon, GearSixIcon, HouseIcon, LayoutIcon, MagnifyingGlassIcon, MicrophoneIcon, NotePencilIcon, PlusIcon, UsersIcon, WarningIcon } from "@phosphor-icons/react";
import type { ComponentType, ReactNode } from "react";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Skeleton } from "../components/ui/skeleton";
import type { Account, Folder, Loadable, NavTarget, Space } from "../types";
import { RecorderBar, type RecorderBarProps } from "./recording";

/** Width the macOS traffic lights take in a hiddenInset title bar. */
const TRAFFIC_LIGHTS = 78;
/**
 * The title bar strip on top of the canvas. The canvas starts 8px below the window's top, so the
 * strip's buttons share the traffic lights' centre line.
 */
export const TITLE_BAR_HEIGHT = 36;

/** The recording this Mac is making, for the bar at the bottom of the window. */
export interface FrameRecorder
  extends Pick<
    RecorderBarProps,
    "recording" | "levels" | "elapsedMs" | "stopping" | "onStop"
  > {
  /** The page on screen is the recording meeting's own: it draws the bar (and the transcript). */
  here: boolean;
  /** Go to the recording meeting. */
  onOpen: () => void;
  /** Go to the recording meeting with its live transcript open. */
  onTranscript: () => void;
  /**
   * A quiet line above the bar, as the meeting's own page shows it: the person's own
   * transcription server isn't answering (their audio is kept meanwhile).
   */
  status?: string | null;
  /** Something that went wrong and stays said: audio their server never transcribed. */
  warning?: string | null;
}

export interface SidebarProps {
  current: NavTarget | null;
  onNavigate: (target: NavTarget) => void;
  folders: Loadable<Folder[]>;
  orgName: string;
  account?: Account | null;
  onNewFolder?: (space: Space) => void;
  /** Start a note now, not tied to a calendar event. */
  onNewNote: () => void;
  /** A downloaded update, as a quiet pill in the footer (hidden while recording: pass null). */
  update?: UpdatePillProps | null;
  /** Why New note can't start right now (a microphone and system audio test is running). */
  newNoteDisabledReason?: string;
  /** The search field at the top: opens search (⌘K). */
  onSearch?: () => void;
  /** The name of the meeting-notes section (the feature's name; default "Scribe"). */
  featureLabel?: string;
  /**
   * The other features' sections (a `SidebarSection` each), after Scribe's. With any here, every
   * section shows its name as a heading; with Scribe alone, none does.
   */
  moreSections?: ReactNode;
  /** Show the Dictation row (its page: history and setup). */
  dictation?: boolean;
  /**
   * False when no Gateway is connected and everything is on this Mac: there is no team, so
   * "Shared with me" and team folders aren't offered, nor "Templates" (nothing writes notes from
   * one). Default true.
   */
  team?: boolean;
}

function same(a: NavTarget | null, b: NavTarget): boolean {
  if (!a || a.to !== b.to) return false;
  return a.to !== "folder" || (b.to === "folder" && a.id === b.id);
}

/**
 * One row of the sidebar: Optic's sidebar row (the shared sidebar's `sidebar-menu-button`, which
 * optic.css refinishes), so the current page is a flat fill with its icon in the accent.
 */
const ROW =
  "no-drag flex h-8 w-full min-w-0 items-center gap-2 px-2 text-left outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--o-focus)";
/** A row's leading icon: 16px wide, so every label starts at the same place. */
const ROW_ICON = "size-4 shrink-0";

/** A page in the sidebar. A feature's section is a list of these. */
export function SidebarItem({
  icon: Icon,
  label,
  target,
  current,
  onNavigate,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  target: NavTarget;
  current: NavTarget | null;
  onNavigate: (target: NavTarget) => void;
}) {
  const active = same(current, target);
  return (
    <li>
      <button
        type="button"
        data-slot="sidebar-menu-button"
        data-active={active ? "" : undefined}
        aria-current={active ? "page" : undefined}
        onClick={() => onNavigate(target)}
        className={ROW}
      >
        <Icon className={ROW_ICON} />
        <span className="truncate">{label}</span>
      </button>
    </li>
  );
}

/** A quiet heading over a group of rows, on the icons' edge (Optic's sidebar group label). */
function GroupHeading({ children }: { children: ReactNode }) {
  return (
    <h3
      data-slot="sidebar-group-label"
      className="flex items-center truncate px-2"
    >
      {children}
    </h3>
  );
}

/** A space's folders under its name. A space with no folders takes no room at all. */
function FolderGroup({
  label,
  folders,
  props,
}: {
  label: string;
  folders: Folder[];
  props: SidebarProps;
}) {
  if (folders.length === 0) return null;
  return (
    <div role="group" aria-label={label}>
      <GroupHeading>{label}</GroupHeading>
      <ul className="flex flex-col">
        {folders.map((folder) => (
          <SidebarItem
            key={folder.id}
            icon={FolderIcon}
            label={folder.name}
            target={{ to: "folder", id: folder.id }}
            current={props.current}
            onNavigate={props.onNavigate}
          />
        ))}
      </ul>
    </div>
  );
}

/**
 * The one way to make a folder: a quiet row under the folders (and, with none yet, where they
 * will be), which asks who the folder is for.
 */
function NewFolder({
  orgName,
  onNewFolder,
  team,
}: {
  orgName: string;
  onNewFolder: (space: Space) => void;
  team: boolean;
}) {
  // Nobody to share a folder with: one kind of folder, so nothing to ask.
  if (!team) {
    return (
      <button
        type="button"
        data-slot="sidebar-menu-button"
        className={cn(ROW, "o-mac-row-quiet")}
        onClick={() => onNewFolder("private")}
      >
        <PlusIcon className={ROW_ICON} />
        <span className="truncate">New folder</span>
      </button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-slot="sidebar-menu-button"
        className={cn(ROW, "o-mac-row-quiet")}
      >
        <PlusIcon className={ROW_ICON} />
        <span className="truncate">New folder</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-56">
        <DropdownMenuItem
          className="o-mac-menu-two-line"
          onClick={() => onNewFolder("private")}
        >
          <span>Private folder</span>
          <span className="o-hint">Only you see it</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          className="o-mac-menu-two-line"
          onClick={() => onNewFolder("team")}
        >
          <span>Team folder</span>
          <span className="o-hint">Everyone in {orgName} sees it</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The folders, by space, then New folder. Nothing says "empty": an empty space isn't drawn. */
function Folders(props: SidebarProps) {
  const { folders } = props;
  const all = folders.status === "ready" ? folders.data : [];
  return (
    <div className="flex flex-col gap-2">
      {folders.status === "loading" && (
        // One ghost row matching New folder's height, so an empty folder list never collapses on load.
        <ul aria-busy className="flex flex-col">
          <li className="flex h-8 items-center gap-2 px-2">
            <span className="o-ghost size-4 shrink-0" />
            <span className="o-ghost" style={{ width: "48%" }} />
          </li>
        </ul>
      )}
      <FolderGroup
        label="My notes"
        folders={all.filter((folder) => folder.space === "private")}
        props={props}
      />
      <FolderGroup
        label={props.orgName}
        folders={all.filter((folder) => folder.space === "team")}
        props={props}
      />
      {props.onNewFolder && folders.status !== "loading" && (
        <NewFolder orgName={props.orgName} onNewFolder={props.onNewFolder} team={props.team !== false} />
      )}
    </div>
  );
}

/**
 * A feature's part of the sidebar. Its name is a heading only when `titled`: with one feature in
 * the app a heading would tell nobody anything, so the section is named for screen readers only.
 */
export function SidebarSection({
  label,
  titled = true,
  children,
}: {
  label: string;
  titled?: boolean;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className="flex flex-col gap-2">
      {titled && <h2 className="o-mac-feature">{label}</h2>}
      {children}
    </section>
  );
}

/**
 * The foot of the sidebar: who is signed in, and the way to Settings, as one row. The account
 * lives in Settings (its first section, with Sign out), so the row that names it opens it.
 */
function AccountRow({
  account,
  active,
  onOpen,
}: {
  account?: Account | null;
  active: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      aria-label="Settings"
      aria-current={active ? "page" : undefined}
      title="Settings"
      onClick={onOpen}
      data-slot="sidebar-menu-button"
      data-active={active ? "" : undefined}
      className={cn(ROW, "o-mac-account")}
    >
      {account ? (
        <>
          <Avatar name={account.name} className="o-mac-account-tile" />
          <span className="min-w-0 flex-1">
            <span className="block truncate">{account.name}</span>
            <span className="o-mac-account-org">{account.orgName}</span>
          </span>
          <GearSixIcon className={ROW_ICON} />
        </>
      ) : (
        <>
          <GearSixIcon className={ROW_ICON} />
          <span className="truncate">Settings</span>
        </>
      )}
    </button>
  );
}

export function Sidebar(props: SidebarProps) {
  const { current, onNavigate } = props;
  return (
    <aside aria-label="Sidebar" className="o-mac-sidebar">
      {/* The traffic lights sit here; the strip moves the window. */}
      <div className="drag-region o-mac-lights" />
      {props.onSearch && (
        <div className="o-mac-side-pad">
          <button
            type="button"
            data-slot="sidebar-search"
            onClick={props.onSearch}
            className="o-mac-search no-drag"
          >
            <MagnifyingGlassIcon aria-hidden />
            <span className="flex-1 truncate">Search</span>
            <kbd className="o-kbd">⌘K</kbd>
          </button>
        </div>
      )}
      <nav
        aria-label="Main navigation"
        className="o-mac-side-pad flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-3"
      >
        {/* One section per feature of the app. Scribe (meeting notes) is the first; a new feature
            passes its own SidebarSection as `moreSections`, and then every section is headed. */}
        <SidebarSection
          label={props.featureLabel ?? "Scribe"}
          titled={!!props.moreSections}
        >
          {/* By how often they're opened: the notes you made, the notes others shared, then the
              templates you set up once. */}
          <ul className="flex flex-col">
            <SidebarItem
              icon={HouseIcon}
              label="Home"
              target={{ to: "home" }}
              current={current}
              onNavigate={onNavigate}
            />
            {props.team !== false && (
              <>
                <SidebarItem
                  icon={UsersIcon}
                  label="Shared with me"
                  target={{ to: "shared" }}
                  current={current}
                  onNavigate={onNavigate}
                />
                <SidebarItem
                  icon={LayoutIcon}
                  label="Templates"
                  target={{ to: "templates" }}
                  current={current}
                  onNavigate={onNavigate}
                />
              </>
            )}
            {/* Dictation's history and setup: voice typing into any app (DictationScreen). */}
            {props.dictation && (
              <SidebarItem
                icon={MicrophoneIcon}
                label="Dictation"
                target={{ to: "dictation" }}
                current={current}
                onNavigate={onNavigate}
              />
            )}
          </ul>
          <Folders {...props} />
        </SidebarSection>
        {props.moreSections}
      </nav>
      <div data-slot="sidebar-footer" className="o-mac-side-foot">
        {props.update && <UpdatePill {...props.update} />}
        <AccountRow
          account={props.account}
          active={same(current, { to: "settings" })}
          onOpen={() => onNavigate({ to: "settings" })}
        />
      </div>
    </aside>
  );
}

export function Avatar({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span aria-hidden className={cn("o-mac-avatar", className)}>
      {initials}
    </span>
  );
}

/**
 * The window: the sidebar on Optic's ground, and the page on a canvas inset from it (as in
 * OpenSEO), with a draggable title bar strip on top. `titleBar` renders inside that strip. While
 * this Mac records, the recorder bar floats at the bottom of the canvas on every page; the
 * recording meeting's own page draws it itself (`recorder.here`).
 */
export function AppFrame({
  sidebar,
  titleBar,
  banner,
  recorder,
  bottomBar,
  children,
  className,
}: {
  sidebar: SidebarProps;
  recorder?: FrameRecorder | null;
  /** An overlay bar anchored to the bottom of the canvas (active dictation). */
  bottomBar?: ReactNode;
  titleBar?: ReactNode;
  /** A strip under the title bar (offline, sign in again); the page stays below it. */
  banner?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("o-mac-window", className)}>
      <Sidebar {...sidebar} />
      <main className="o-mac-canvas">
        <TitleBar>
          {titleBar}
          {/* Top right of every page, except while recording (one recording at a time). */}
          {!recorder && (
            <NewNoteButton
              onClick={sidebar.onNewNote}
              disabledReason={sidebar.newNoteDisabledReason}
            />
          )}
        </TitleBar>
        {banner}
        {children}
        {recorder && !recorder.here && (
          <div className="o-mac-float">
            {recorder.status && (
              <p role="status" className="o-mac-float-note">
                <span className="record-pulse o-mac-wait-dot" />
                {recorder.status}
              </p>
            )}
            {recorder.warning && (
              <p role="status" className="o-mac-float-note">
                <WarningIcon className="o-mac-warn-ic" />
                {recorder.warning}
              </p>
            )}
            <RecorderBar
              recording={recorder.recording}
              levels={recorder.levels}
              elapsedMs={recorder.elapsedMs}
              stopping={recorder.stopping}
              onStop={recorder.onStop}
              onTranscript={recorder.onTranscript}
              onOpen={recorder.onOpen}
            />
          </div>
        )}
        {bottomBar}
      </main>
    </div>
  );
}

function NewNoteButton({
  onClick,
  disabledReason,
}: {
  onClick: () => void;
  disabledReason?: string;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={onClick}
      disabled={!!disabledReason}
      title={disabledReason ?? "New note (⌘N)"}
      className="ml-auto"
    >
      <NotePencilIcon />
      New note
    </Button>
  );
}

/** The draggable strip on top of a pane. Buttons inside stay clickable. */
export function TitleBar({
  children,
  className,
  insetForTrafficLights = false,
}: {
  children?: ReactNode;
  className?: string;
  insetForTrafficLights?: boolean;
}) {
  return (
    <div
      className={cn(
        "drag-region o-mac-titlebar [&_a]:no-drag [&_button]:no-drag [&_input]:no-drag",
        className,
      )}
      style={{
        height: TITLE_BAR_HEIGHT,
        paddingLeft: insetForTrafficLights ? TRAFFIC_LIGHTS + 8 : undefined,
      }}
    >
      {children}
    </div>
  );
}

export interface UpdatePillProps {
  version: string;
  /** "ready": just downloaded. "afterStop": a restart was put off by a recording, now over. */
  kind: "ready" | "afterStop";
  onRestart: () => void;
  restarting?: boolean;
}

/** "Update ready · Restart", or after a recording, "Restart to update". Quiet; the menus have it too. */
export function UpdatePill({
  version,
  kind,
  onRestart,
  restarting,
}: UpdatePillProps) {
  return (
    <div role="status" aria-label="Update" className="no-drag o-mac-update">
      <ArrowCircleUpIcon aria-hidden className="o-mac-update-ic" />
      {/* The version on a line of its own, so the sidebar never cuts it. */}
      <span className="o-mac-update-text">
        <span className="truncate">
          {kind === "afterStop" ? "Restart to update" : "Update ready"}
        </span>
        <span className="o-mac-update-version">Version {version}</span>
      </span>
      <Button
        size="xs"
        variant="ghost"
        onClick={onRestart}
        pending={restarting}
      >
        Restart
      </Button>
    </div>
  );
}
