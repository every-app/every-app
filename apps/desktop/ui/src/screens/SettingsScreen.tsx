import { cn } from "cn";
import { BellIcon, CalendarBlankIcon, KeyboardIcon, MicrophoneIcon, MonitorIcon, MoonIcon, PaletteIcon, PersonArmsSpreadIcon, PhoneIncomingIcon, PictureInPictureIcon, PowerIcon, SpeakerHighIcon, SunIcon, TimerIcon } from "@phosphor-icons/react";
import { useEffect, useId, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import { Switch } from "../components/ui/switch";
import {
  actionLabel,
  disconnectedCopy,
  unavailableCopy,
} from "../lib/calendar-copy";
import type { ThemePreference } from "../lib/theme";
import type {
  Account,
  CalendarDisconnected,
  CalendarUnavailable,
  Loadable,
  PermissionKind,
  Permissions,
  PermissionStatus,
} from "../types";
import { Avatar } from "./AppFrame";
import { DictationSettings, type DictationSettingsProps } from "./DictationSettings";
import { LocalModels, type LocalModelsProps } from "./LocalModels";
import { SelfTest, type SelfTestProps } from "./SelfTest";
import { useLozenge } from "../components/optic/controls";
import { ROW_LEAD, ScreenBody, ScreenTitle } from "./parts";

export type CalendarConnection =
  | { state: "connected"; email: string | null }
  | CalendarDisconnected
  | CalendarUnavailable;

/** Settings → Transcription → Test: the last answer from the person's own server. */
export type TranscriptionTest =
  | { kind: "idle" }
  | { kind: "testing" }
  | { kind: "ok"; ms: number }
  | { kind: "error"; message: string };

/** Settings → Speech to text's three ways: OpenAI through the Gateway, a model on this Mac, or
 * the person's own OpenAI-compatible server. Meetings and dictation share it. */
export type Transcriber = "openai" | "local" | "server";

/** Settings → Speech to text. */
export interface TranscriptionSettingsProps {
  transcriber: Transcriber;
  onTranscriberChange?: (transcriber: Transcriber) => void;
  /** "On this Mac": the models and their downloads. */
  local?: LocalModelsProps;
  /** The saved address and model ("" when not set). */
  baseUrl: string;
  model: string;
  /** An API key is saved (it is never shown). */
  keySaved: boolean;
  /** Why the address just typed wasn't saved. */
  baseUrlError?: string;
  test: TranscriptionTest;
  /** Called when a field is left or Enter is pressed, with the trimmed text. */
  onBaseUrlChange?: (text: string) => void;
  onModelChange?: (text: string) => void;
  /** "" removes the saved key. */
  onKeyChange?: (key: string) => void;
  onTest?: () => void;
}

/** One line under Speech to text, for each way. */
export const TRANSCRIPTION_HINTS: Record<Transcriber, string> = {
  local: "Audio never leaves this Mac.",
  openai: "Audio goes to OpenAI through your Gateway and isn't kept.",
  server: "Audio goes only to your server. Scribe receives meeting transcripts and uses AI to write notes.",
};

const TRANSCRIBERS: { value: Transcriber; title: string; detail: string }[] = [
  { value: "local", title: "On this Mac", detail: "Private. Uses a speech model you download." },
  { value: "openai", title: "OpenAI through your Gateway", detail: "Live, word by word." },
  { value: "server", title: "My own server", detail: "An OpenAI-compatible server you run." },
];

export interface SettingsScreenProps {
  account: Loadable<Account>;
  permissions: Loadable<Permissions>;
  calendar: Loadable<CalendarConnection>;
  launchAtLogin: boolean;
  detectCalls: boolean;
  theme: ThemePreference;
  version?: string;
  /** Under "Open at login", e.g. when macOS wants it approved. */
  launchAtLoginHint?: string;
  onSignOut?: () => void;
  onGrant?: (kind: PermissionKind) => void;
  /** Open that permission's pane in System Settings. */
  onOpenSystemSettings?: (kind: PermissionKind) => void;
  /** Shown under a permission when asking didn't turn it on (it then offers System Settings). */
  permissionHints?: Partial<Record<PermissionKind, string>>;
  /** The global ⌃⌥⌘R record shortcut (off by default); the switch shows when given. */
  recordShortcut?: boolean;
  /** "conflict": another app holds ⌃⌥⌘R, so Every App couldn't take it. */
  recordShortcutStatus?: "off" | "on" | "conflict";
  onRecordShortcutChange?: (on: boolean) => void;
  /** The floating recorder in the screen's corner while recording and the window isn't in front
   * (on by default); the switch shows when given. */
  floatingRecorder?: boolean;
  onFloatingRecorderChange?: (on: boolean) => void;
  /** "Still recording?" for a recording that looks forgotten (on by default); the switch shows
   * when given. */
  autoStop?: boolean;
  onAutoStopChange?: (on: boolean) => void;
  /** "Check microphone & Mac audio", under the permissions. */
  selfTest?: SelfTestProps;
  /** Dictation (voice typing); the section shows when given. */
  dictation?: DictationSettingsProps;
  /** Accessibility for Every App (dictation's key and paste); the row shows when given. */
  accessibility?: "granted" | "denied" | "unknown";
  onOpenAccessibility?: () => void;
  /** How meetings and dictation become text; the section shows when given. */
  transcription?: TranscriptionSettingsProps;
  onConnectCalendar?: () => void;
  /** For an admin: open the Gateway page where Google is added. */
  onOpenCalendarSetup?: () => void;
  onLaunchAtLoginChange?: (on: boolean) => void;
  onDetectCallsChange?: (on: boolean) => void;
  onThemeChange?: (theme: ThemePreference) => void;
}

export function SettingsScreen(props: SettingsScreenProps) {
  return (
    <ScreenBody width="centered" head={<ScreenTitle>Settings</ScreenTitle>}>
      <div className="o-area-workspace o-mac-settings">
        <Section title="Meetings">
          <CalendarRow {...props} />
          <Row
            icon={PhoneIncomingIcon}
            title="Ask to record calls"
            detail="Scribe asks when Zoom, Meet, Teams or Slack starts a call."
            control={<Switch aria-label="Ask to record calls" checked={props.detectCalls} onCheckedChange={(on) => props.onDetectCallsChange?.(on)} />}
          />
          {props.floatingRecorder !== undefined && (
            <Row
              icon={PictureInPictureIcon}
              title="Floating recorder"
              detail="A small recorder over your meeting while you record."
              control={<Switch aria-label="Floating recorder" checked={props.floatingRecorder} onCheckedChange={(on) => props.onFloatingRecorderChange?.(on)} />}
            />
          )}
          {props.autoStop !== undefined && (
            <Row
              icon={TimerIcon}
              title="Stop a forgotten recording"
              detail="Scribe asks “Still recording?” when the meeting seems over."
              control={<Switch aria-label="Stop a forgotten recording" checked={props.autoStop} onCheckedChange={(on) => props.onAutoStopChange?.(on)} />}
            />
          )}
          {props.recordShortcut !== undefined && (
            <Row
              icon={KeyboardIcon}
              title={
                <>
                  Record shortcut <kbd className="o-kbd o-mac-kbd">⌃⌥⌘R</kbd>
                </>
              }
              detail={
                props.recordShortcut && props.recordShortcutStatus === "conflict" ? (
                  <span className="o-mac-warn-text">Another app is using ⌃⌥⌘R. Change it there, then turn this off and on.</span>
                ) : (
                  "Start or stop recording from any app."
                )
              }
              control={<Switch aria-label="Record shortcut" checked={props.recordShortcut} onCheckedChange={(on) => props.onRecordShortcutChange?.(on)} />}
            />
          )}
        </Section>
        {props.dictation && (
          <Section id="settings-dictation" title="Dictation">
            <DictationSettings {...props.dictation} />
          </Section>
        )}
        {props.transcription && (
          <Section id="settings-speech" title="Speech to text" hint={`For meetings and dictation. ${TRANSCRIPTION_HINTS[props.transcription.transcriber]}`}>
            <Transcription {...props.transcription} />
          </Section>
        )}
        <Section id="settings-permissions" title="Permissions" hint="Scribe records only after you click record. Audio is never stored.">
          <Permissions {...props} />
          {props.accessibility && (
            <Row
              icon={PersonArmsSpreadIcon}
              title="Accessibility"
              detail="For dictation: to hear its key and paste."
              control={
                <PermissionControl
                  status={props.accessibility === "granted" ? "granted" : "undetermined"}
                  onGrant={props.onOpenAccessibility}
                  primary={firstGrant(props) === undefined}
                />
              }
            />
          )}
          {props.selfTest && <SelfTest {...props.selfTest} />}
        </Section>
        <Section title="General">
          <Row
            icon={PowerIcon}
            title="Open at login"
            detail={props.launchAtLoginHint ? <span className="o-mac-warn-text">{props.launchAtLoginHint}</span> : "Keeps calendar reminders coming."}
            control={<Switch aria-label="Open at login" checked={props.launchAtLogin} onCheckedChange={(on) => props.onLaunchAtLoginChange?.(on)} />}
          />
          <Row icon={PaletteIcon} title="Appearance" control={<ThemePicker value={props.theme} onChange={props.onThemeChange} />} />
        </Section>
        <Section title="Account">
          <AccountRow {...props} />
        </Section>
        {props.version && <p className="o-mac-version">Every App {props.version}</p>}
      </div>
    </ScreenBody>
  );
}

function Section({
  id,
  title,
  hint,
  children,
}: {
  id?: string;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="o-panel o-thick o-cast o-ws-sec">
      <header className="o-ws-sec-head">
        <div className="o-ws-sec-title">
          <h2 className="o-panel-title">{title}</h2>
          {hint && <p>{hint}</p>}
        </div>
      </header>
      <div className="o-ws-sec-body">{children}</div>
    </section>
  );
}

function Row({
  icon: Icon,
  title,
  detail,
  control,
}: {
  icon?: ComponentType<{ className?: string }>;
  title: ReactNode;
  detail?: ReactNode;
  control?: ReactNode;
}) {
  return (
    <div className="o-ws-row o-mac-row">
      <span className={ROW_LEAD}>{Icon && <Icon className="o-mac-row-ic" />}</span>
      <div className="o-ws-row-text">
        <div className="o-ws-row-label">{title}</div>
        {detail && <div className="o-ws-row-desc">{detail}</div>}
      </div>
      {control && <div className="o-ws-row-ctl">{control}</div>}
    </div>
  );
}

/** A text field that saves when it's left or Enter is pressed, and follows the saved value. */
function SavedField({
  label,
  value,
  placeholder,
  type = "text",
  error,
  clearOnSave = false,
  onSave,
}: {
  label: string;
  value: string;
  placeholder?: string;
  type?: "text" | "password";
  error?: string;
  /** For a secret: once saved, the field empties instead of showing it. */
  clearOnSave?: boolean;
  onSave?: (text: string) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = () => {
    const text = draft.trim();
    if (text !== value) onSave?.(text);
    if (clearOnSave) setDraft("");
  };
  return (
    <div className="o-mac-field">
      <span className={ROW_LEAD} />
      <label htmlFor={id} className="o-mac-field-label">
        {label}
      </label>
      <div className="o-mac-field-ctl">
        <Input
          id={id}
          type={type}
          value={draft}
          placeholder={placeholder}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
        {error && (
          <p role="alert" className="o-ws-hint o-ws-error">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function Transcription(props: TranscriptionSettingsProps) {
  return (
    <RadioGroup aria-label="How speech becomes text" value={props.transcriber} onValueChange={(value) => props.onTranscriberChange?.(value as Transcriber)} className="gap-0">
      {TRANSCRIBERS.map((t) => (
        <div key={t.value}>
          <label className="o-ws-row o-mac-row">
            <span className={ROW_LEAD}>
              <RadioGroupItem value={t.value} aria-label={t.title} />
            </span>
            <div className="o-ws-row-text">
              <div className="o-ws-row-label">{t.title}</div>
              <div className="o-ws-row-desc">{t.detail}</div>
            </div>
          </label>
          {t.value === "local" && props.transcriber === "local" && <LocalModels {...props.local} />}
          {t.value === "server" && props.transcriber === "server" && <TranscriptionServer {...props} />}
        </div>
      ))}
    </RadioGroup>
  );
}

function TranscriptionServer(props: TranscriptionSettingsProps) {
  const { test } = props;
  const incomplete = !props.baseUrl || !props.model;
  return (
    <>
        <div className="o-mac-fields">
          <SavedField
            label="Server address"
            value={props.baseUrl}
            placeholder="http://localhost:50060/v1"
            error={props.baseUrlError}
            onSave={props.onBaseUrlChange}
          />
          <SavedField
            label="Model"
            value={props.model}
            placeholder="The model name your server expects"
            onSave={props.onModelChange}
          />
          <SavedField
            label="API key"
            type="password"
            value=""
            clearOnSave
            placeholder={
              props.keySaved
                ? "Saved. Type a new key to replace it"
                : "Optional. Most local servers need none"
            }
            onSave={(key) => key && props.onKeyChange?.(key)}
          />
          <div className="o-mac-test">
            <span className={ROW_LEAD} />
            <Button
              size="sm"
              variant="outline"
              disabled={incomplete || test.kind === "testing"}
              onClick={props.onTest}
            >
              {test.kind === "testing" ? "Testing…" : "Test"}
            </Button>
            {props.keySaved && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => props.onKeyChange?.("")}
              >
                Remove API key
              </Button>
            )}
            <p
              role="status"
              className={cn(
                "o-mac-test-status",
                test.kind === "error" && "o-bad",
              )}
            >
              {test.kind === "ok" && (
                <span className="o-mac-ok">
                  Your server answered in {(test.ms / 1000).toFixed(1)} s.
                </span>
              )}
              {test.kind === "error" && test.message}
              {test.kind === "idle" && incomplete && (
                <span className="o-mac-warn-text">
                  Add the server address and model. Until then a recording won't
                  start.
                </span>
              )}
            </p>
          </div>
        </div>
    </>
  );
}

function SkeletonRow() {
  return (
    <div aria-busy className="o-ws-row o-mac-row">
      <span className={ROW_LEAD}>
        <span className="o-ghost" style={{ width: 16, height: 16 }} />
      </span>
      <span className="o-ghost" style={{ width: 160 }} />
      <span className="o-ghost" style={{ width: 64, height: 24 }} />
    </div>
  );
}

function AccountRow({ account, onSignOut }: SettingsScreenProps) {
  if (account.status === "loading") return <SkeletonRow />;
  if (account.status === "error") {
    return <Row title="Couldn't load your account" detail={account.message} />;
  }
  const { name, email, orgName } = account.data;
  return (
    <div className="o-ws-row o-mac-row o-mac-account-row">
      <span className={ROW_LEAD}>
        <Avatar name={name} className="o-mac-avatar-lead" />
      </span>
      <div className="o-ws-row-text">
        <div className="o-ws-row-label o-mac-truncate">{name}</div>
        <div className="o-ws-row-desc o-mac-truncate">
          {email} · {orgName}
        </div>
      </div>
      {onSignOut && (
        <Button variant="outline" size="sm" onClick={onSignOut}>
          Sign out
        </Button>
      )}
    </div>
  );
}

/** Each permission's name and one line about it, in Settings and in onboarding alike. */
export const permissionInfo: Record<
  PermissionKind,
  {
    icon: ComponentType<{ className?: string }>;
    title: string;
    detail?: string;
    /** macOS can't report it: until a recording proves it, Settings only opens its pane. */
    unreadable?: boolean;
  }
> = {
  mic: {
    icon: MicrophoneIcon,
    title: "Microphone",
    detail: "Record your side of the conversation.",
  },
  systemAudio: {
    icon: SpeakerHighIcon,
    title: "System audio",
    detail: "Record meeting participants' audio.",
    unreadable: true,
  },
  notifications: {
    icon: BellIcon,
    title: "Notifications",
    detail: "Get notified before meetings.",
  },
};

export function PermissionControl({
  status,
  onGrant,
  onOpenSystemSettings,
  stuck = false,
  unreadable = false,
  primary = true,
}: {
  status: PermissionStatus;
  onGrant?: () => void;
  onOpenSystemSettings?: () => void;
  /** Asking didn't turn it on: offer System Settings instead of asking again. */
  stuck?: boolean;
  /** macOS can't report it, so don't claim it's off: just open its pane. */
  unreadable?: boolean;
  /** Grant is the view's one primary: false for every missing permission after the first. */
  primary?: boolean;
}) {
  if (status === "granted") {
    return (
      <span className="o-mac-state">Allowed</span>
    );
  }
  if (unreadable && status !== "denied" && onOpenSystemSettings) {
    return (
      <Button size="sm" variant="outline" onClick={onOpenSystemSettings}>
        View in Settings
      </Button>
    );
  }
  if (stuck && onOpenSystemSettings) {
    return (
      <Button size="sm" variant="outline" onClick={onOpenSystemSettings}>
        Open System Settings
      </Button>
    );
  }
  return (
    <span className="inline-flex items-center gap-3">
      {status === "denied" && (
        <span className="o-mac-blocked">Blocked</span>
      )}
      <Button
        size="sm"
        variant={status === "denied" || !primary ? "outline" : "default"}
        onClick={onGrant}
      >
        {status === "denied" ? "Open Settings" : "Grant"}
      </Button>
    </span>
  );
}

/** The first permission row whose control is Grant (the one primary), if any. */
function firstGrant({ permissions, permissionHints }: SettingsScreenProps): PermissionKind | undefined {
  if (permissions.status !== "ready") return undefined;
  return (Object.keys(permissionInfo) as PermissionKind[]).find((kind) => {
    const status = permissions.data[kind];
    return status !== "granted" && status !== "denied" && !permissionHints?.[kind] && !permissionInfo[kind].unreadable;
  });
}

function Permissions(props: SettingsScreenProps) {
  const { permissions, onGrant, onOpenSystemSettings, permissionHints } = props;
  const primaryKind = firstGrant(props);
  if (permissions.status === "loading") {
    return (
      <>
        <SkeletonRow />
        <SkeletonRow />
        <SkeletonRow />
      </>
    );
  }
  if (permissions.status === "error") {
    return (
      <Row title="Couldn't check permissions" detail={permissions.message} />
    );
  }
  return (
    <>
      {(Object.keys(permissionInfo) as PermissionKind[]).map((kind) => {
        const info = permissionInfo[kind];
        return (
          <Row
            key={kind}
            icon={info.icon}
            title={info.title}
            detail={
              permissionHints?.[kind] &&
              permissions.data[kind] !== "granted" ? (
                <>
                  {info.detail}
                  <span role="status" className="o-mac-warn-text o-mac-block">
                    {permissionHints[kind]}
                  </span>
                </>
              ) : (
                info.detail
              )
            }
            control={
              <PermissionControl
                status={permissions.data[kind]}
                onGrant={() => onGrant?.(kind)}
                onOpenSystemSettings={() => onOpenSystemSettings?.(kind)}
                stuck={!!permissionHints?.[kind]}
                unreadable={info.unreadable}
                primary={kind === primaryKind}
              />
            }
          />
        );
      })}
    </>
  );
}

function CalendarRow({
  calendar,
  onConnectCalendar,
  onOpenCalendarSetup,
}: SettingsScreenProps) {
  if (calendar.status === "loading") return <SkeletonRow />;
  if (calendar.status === "error") {
    return (
      <Row
        icon={CalendarBlankIcon}
        title="Google Calendar"
        detail={calendar.message}
      />
    );
  }
  const data = calendar.data;
  if (data.state === "connected") {
    return (
      <Row
        icon={CalendarBlankIcon}
        title="Google Calendar"
        detail={data.email ? `Connected as ${data.email}` : "Connected"}
        control={
          <span className="o-mac-state">Connected</span>
        }
      />
    );
  }
  const copy =
    data.state === "unavailable"
      ? unavailableCopy(data.reason, data.help)
      : disconnectedCopy(
          data,
          "See upcoming meetings and get a reminder before each one.",
        );
  const run = copy.action === "setup" ? onOpenCalendarSetup : onConnectCalendar;
  return (
    <Row
      icon={CalendarBlankIcon}
      title="Google Calendar"
      detail={
        <span role="status">
          {copy.text}
          {copy.detail && (
            <span className="o-mac-block o-mac-detail">{copy.detail}</span>
          )}
        </span>
      }
      control={
        copy.action &&
        run && (
          // Outline: on Settings, Grant (a missing permission) is the one
          // primary, so the calendar's action stays secondary beside it.
          <Button size="sm" variant="outline" onClick={run}>
            {copy.waiting && <span className="o-spin o-xs" aria-hidden />}
            {actionLabel(copy.action, true)}
          </Button>
        )
      }
    />
  );
}

const themes: {
  value: ThemePreference;
  label: string;
  icon: ComponentType<{ className?: string }>;
}[] = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
];

function ThemePicker({
  value,
  onChange,
}: {
  value: ThemePreference;
  onChange?: (theme: ThemePreference) => void;
}) {
  // Optic's segmented control: a well with a glass lozenge under the choice.
  const box = useRef<HTMLDivElement>(null);
  const lz = useRef<HTMLSpanElement>(null);
  useLozenge(box, lz, value);
  return (
    <div
      ref={box}
      role="radiogroup"
      aria-label="Appearance"
      className="o-seg o-sm o-mac-theme"
    >
      <span ref={lz} className="o-lz o-thick o-cast" aria-hidden />
      {themes.map((theme) => (
        <button
          key={theme.value}
          type="button"
          role="radio"
          aria-checked={value === theme.value}
          data-lz-on={value === theme.value ? "" : undefined}
          onClick={() => onChange?.(theme.value)}
        >
          <theme.icon aria-hidden />
          {theme.label}
        </button>
      ))}
    </div>
  );
}
