import { cn } from "cn";
import { CheckIcon, MicrophoneIcon, PersonArmsSpreadIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group";
import { Textarea } from "../components/ui/textarea";
import { Segmented, type DictationKeyChoice } from "./DictationSettings";
import { formatBytes, type LocalModelView } from "./LocalModels";
import { ROW_LEAD, ScreenBody, SETUP_H2, SETUP_LEAD, SETUP_LINK, SETUP_LIST, SETUP_ROW } from "./parts";
import type { Transcriber } from "./SettingsScreen";

/*
 * Setting speech up, one job per screen:
 * - SpeechSetup: how speech becomes text, for meetings and dictation alike (first run's step 3).
 * - DictationSetup: dictation, step by step: allow Accessibility (and the mic if it isn't yet),
 *   how speech becomes text (when it isn't settled yet), then try it. First run's step 4 and
 *   "Set up dictation" from Settings, Home and the Dictation page are this one component.
 * An update never asks for Accessibility by itself: only these do, when the person clicks.
 */

/* How speech becomes text ----------------------------------------------------------- */

export interface SpeechChoiceProps {
  value: Transcriber;
  onChange?: (value: Transcriber) => void;
  /** On this Mac's model (the chosen one, else the suggested one); absent: none on offer here. */
  model?: LocalModelView;
  onCancelDownload?: (id: string) => void;
  /** OpenAI through your Gateway can be used (signed in). */
  openai: boolean;
  /** My own server has an address and a model (Settings → Speech to text). */
  server: boolean;
}

/** The model's download, in a few words, and how far along it is (0–100), if it's under way. */
export function modelProgress(model: LocalModelView): { label: string; percent?: number; ready: boolean; failed?: string } {
  const s = model.status;
  if (s.state === "ready") return { label: "Downloaded", ready: true };
  if (s.state === "downloading" || s.state === "partial") {
    const percent = s.totalBytes > 0 ? Math.round((s.receivedBytes / s.totalBytes) * 100) : 0;
    return { label: s.state === "downloading" ? `Downloading… ${percent}%` : `Paused at ${percent}%`, percent, ready: false };
  }
  if (s.state === "verifying") return { label: "Checking the download…", percent: 100, ready: false };
  if (s.state === "failed") return { label: formatBytes(model.sizeBytes), ready: false, failed: s.error };
  return { label: formatBytes(model.sizeBytes), ready: false };
}

/** The ways that apply here, one line each; the ones that can't be used aren't listed. */
export function SpeechChoice(props: SpeechChoiceProps) {
  const options: { value: Transcriber; title: string; detail: string }[] = [];
  if (props.model) options.push({ value: "local", title: "On this Mac", detail: `Private: audio never leaves this Mac. ${props.model.name}.` });
  if (props.openai || props.value === "openai") options.push({ value: "openai", title: "OpenAI through your Gateway", detail: "Live, word by word. Audio isn't kept." });
  if (props.server || props.value === "server") options.push({ value: "server", title: "My own server", detail: "The server set up in Settings." });
  const progress = props.model ? modelProgress(props.model) : undefined;
  return (
    <RadioGroup aria-label="How speech becomes text" value={props.value} onValueChange={(v) => props.onChange?.(v as Transcriber)} className={SETUP_LIST}>
      {options.map((o) => (
        <div key={o.value}>
          <label className={SETUP_ROW}>
            <RadioGroupItem value={o.value} aria-label={o.title} />
            <span className="o-mac-ob-perm-text">
              <span className="o-mac-ob-perm-title">
                {o.title}
                {o.value === "local" && <span className="o-badge o-mac-badge">Recommended</span>}
              </span>
              <span className="o-mac-ob-perm-desc">{o.detail}</span>
            </span>
            {o.value === "local" &&
              progress &&
              (progress.ready ? (
                <span className="o-mac-ob-allowed">
                  <CheckIcon aria-hidden /> Downloaded
                </span>
              ) : (
                <span className="o-mac-ob-quiet o-mac-ob-state">{progress.label}</span>
              ))}
          </label>
          {o.value === "local" && props.model && progress?.percent !== undefined && !progress.ready && (
            <div className="o-mac-ob-row">
              <Progress value={progress.percent} aria-label={`Downloading ${props.model.name}`} className="o-mac-ob-grow" />
              {props.model.status.state === "downloading" && (
                <Button size="sm" variant="ghost" onClick={() => props.onCancelDownload?.(props.model!.id)}>
                  Pause
                </Button>
              )}
            </div>
          )}
          {o.value === "local" && progress?.failed && <p className="o-mac-ob-row o-mac-warn-text">{progress.failed}</p>}
        </div>
      ))}
    </RadioGroup>
  );
}

export interface SpeechSetupProps extends SpeechChoiceProps {
  /** Saves the choice (and starts On this Mac's download if it's needed). */
  onContinue?: () => void;
}

/** First run's step 3: how speech becomes text. */
export function SpeechSetup(props: SpeechSetupProps) {
  const local = props.value === "local" && props.model;
  const downloading = local && !modelProgress(props.model!).ready;
  return (
    <>
      <h1 className={SETUP_H2}>How should speech become text?</h1>
      <p className={SETUP_LEAD}>For meeting notes and dictation. You can change it in Settings.</p>
      <SpeechChoice {...props} />
      <div className="o-mac-ob-foot">
        <Button onClick={props.onContinue}>
          {downloading && props.model!.status.state !== "downloading" ? `Download and continue` : "Continue"}
        </Button>
        {downloading && <span className="o-mac-ob-quiet">The download carries on while you continue.</span>}
      </div>
    </>
  );
}

/* Dictation ------------------------------------------------------------------------- */

/** The dictation in progress, for the try-it box. */
export type TrySessionView =
  | { phase: "idle" }
  | { phase: "recording" }
  | { phase: "processing" }
  | { phase: "note"; message: string }
  | { phase: "error"; message: string };

export interface DictationSetupProps {
  accessibility: "granted" | "denied" | "unknown";
  mic: "granted" | "needed";
  keyChoice: DictationKeyChoice;
  /** "Right ⌘", or the recorded chord. */
  keyLabel: string;
  /** Ask how speech becomes text (setting up from Settings). First run asked a step earlier. */
  speech?: SpeechChoiceProps;
  /** Something can write it down now. */
  speechReady: boolean;
  /** While it can't yet: why, e.g. "Downloading Cohere Transcribe 2 Nano… 45%". */
  speechWaiting?: string;
  /** Dictation is on and macOS lets Every App hear the key. */
  listening: boolean;
  session?: TrySessionView;
  /** "Step 1 of 3" above each heading (not inside first run, which numbers its own steps). */
  numbered?: boolean;
  onOpenAccessibility?: () => void;
  onAllowMic?: () => void;
  /** Leaving the speech step: save the choice (and start a download if it's needed). */
  onSpeechContinue?: () => void;
  onKeyChange?: (choice: Exclude<DictationKeyChoice, "custom">) => void;
  /** Reaching "Try it": dictation turns on and counts as set up. */
  onStart?: () => void;
  onDone?: () => void;
  onSkip?: () => void;
}

const KEYS: { value: Exclude<DictationKeyChoice, "custom">; label: string }[] = [
  { value: "rightCommand", label: "Right ⌘" },
  { value: "rightOption", label: "Right ⌥" },
  { value: "fn", label: "Fn" },
];

type Step = "allow" | "speech" | "try";

export function DictationSetup(props: DictationSetupProps) {
  const steps: Step[] = props.speech ? ["allow", "speech", "try"] : ["allow", "try"];
  const allowed = props.accessibility === "granted" && props.mic === "granted";
  const [step, setStep] = useState<Step>(() => (allowed ? steps[1]! : "allow"));
  const index = steps.indexOf(step);
  const next = () => setStep(steps[index + 1] ?? step);
  return (
    <>
      {props.numbered && <p className="o-mac-ob-eyebrow">{`Step ${index + 1} of ${steps.length}`}</p>}
      {step === "allow" && <Allow {...props} onContinue={next} />}
      {step === "speech" && props.speech && (
        <>
          <h1 className={SETUP_H2}>How should speech become text?</h1>
          <p className={SETUP_LEAD}>Used for dictation and meeting notes.</p>
          <SpeechChoice {...props.speech} />
          <Footer
            primary="Continue"
            onPrimary={() => {
              props.onSpeechContinue?.();
              next();
            }}
            onBack={() => setStep("allow")}
            onSkip={props.onSkip}
          />
        </>
      )}
      {step === "try" && <Try {...props} onBack={() => setStep(steps[index - 1]!)} />}
    </>
  );
}

function Footer({ primary, primaryDisabled, onPrimary, onBack, onSkip }: { primary: string; primaryDisabled?: boolean; onPrimary?: () => void; onBack?: () => void; onSkip?: () => void }) {
  return (
    <div className="o-mac-ob-foot">
      <Button variant={primaryDisabled ? "outline" : "default"} disabled={primaryDisabled} onClick={onPrimary}>
        {primary}
      </Button>
      {onBack && (
        <button type="button" onClick={onBack} className={SETUP_LINK}>
          Back
        </button>
      )}
      {onSkip && (
        <button type="button" onClick={onSkip} className={SETUP_LINK}>
          Not now
        </button>
      )}
    </div>
  );
}

function Allow(props: DictationSetupProps & { onContinue: () => void }) {
  const granted = props.accessibility === "granted";
  const [asked, setAsked] = useState(false);
  const allowed = granted && props.mic === "granted";
  // Turned on in System Settings and back here: on to the next step by itself.
  const advanced = useRef(false);
  useEffect(() => {
    if (asked && allowed && !advanced.current) {
      advanced.current = true;
      props.onContinue();
    }
  }, [asked, allowed, props]);
  return (
    <>
      <h1 className={SETUP_H2}>Type with your voice</h1>
      <p className={SETUP_LEAD}>
        Hold {props.keyLabel} in any app and talk. Let go, and the words are pasted where you're typing. Audio is never saved.
      </p>
      <ul className={SETUP_LIST}>
        <li className={SETUP_ROW} data-granted={granted || undefined}>
          <PersonArmsSpreadIcon aria-hidden className="o-mac-ob-perm-ic" />
          <span className="o-mac-ob-perm-text">
            <span className="o-mac-ob-perm-title">Accessibility</span>
            <span className="o-mac-ob-perm-desc">So Every App can hear {props.keyLabel} and paste.</span>
          </span>
          {granted ? (
            <Allowed />
          ) : (
            <Button
              size="sm"
              onClick={() => {
                setAsked(true);
                props.onOpenAccessibility?.();
              }}
            >
              Open Accessibility Settings
            </Button>
          )}
        </li>
        {props.mic !== "granted" && (
          <li className={SETUP_ROW}>
            <MicrophoneIcon aria-hidden className="o-mac-ob-perm-ic" />
            <span className="o-mac-ob-perm-text">
              <span className="o-mac-ob-perm-title">Microphone</span>
              <span className="o-mac-ob-perm-desc">To hear what you say.</span>
            </span>
            <Button
              size="sm"
              variant={granted ? "default" : "outline"}
              onClick={() => {
                setAsked(true);
                props.onAllowMic?.();
              }}
            >
              Allow
            </Button>
          </li>
        )}
      </ul>
      {asked && !granted && (
        <p role="status" className="o-mac-ob-quiet o-mac-ob-gap">
          Turn on Every App in the list that opened, then come back here.
        </p>
      )}
      <Footer primary="Continue" primaryDisabled={!allowed} onPrimary={props.onContinue} onSkip={props.onSkip} />
    </>
  );
}

function Allowed() {
  return (
    <span className="o-mac-ob-allowed">
      <CheckIcon aria-hidden /> Allowed
    </span>
  );
}

function Try(props: DictationSetupProps & { onBack: () => void }) {
  // Reaching this step turns dictation on (and marks it set up), so the key works in the box.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    props.onStart?.();
  }, [props]);
  const [text, setText] = useState("");
  const phase = props.session?.phase ?? "idle";
  const said = props.session && (props.session.phase === "error" || props.session.phase === "note") ? props.session.message : undefined;
  return (
    <>
      <h1 className={SETUP_H2}>Try it</h1>
      <p className={SETUP_LEAD}>Click in the box, hold {props.keyLabel}, say something, then let go.</p>
      <div className="o-mac-ob-row o-mac-ob-gap">
        <span className="o-mac-ob-quiet">Key</span>
        <Segmented label="Dictation key" value={props.keyChoice === "custom" ? "rightCommand" : props.keyChoice} options={KEYS} onChange={(v) => props.onKeyChange?.(v)} />
      </div>
      {props.keyChoice === "fn" && <p className="o-mac-ob-quiet o-mac-ob-gap">In System Settings → Keyboard, set “Press 🌐 key to” to “Do Nothing”.</p>}
      <Textarea
        aria-label="Try it here"
        placeholder={`Hold ${props.keyLabel} and talk…`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        className="o-mac-ob-gap"
      />
      <p role="status" className={cn("o-mac-ob-gap", said ? "o-mac-warn-text" : "o-mac-ob-quiet")}>
        {!props.speechReady
          ? (props.speechWaiting ?? "Waiting for speech to text…")
          : !props.listening
            ? `Waiting for macOS to let Every App hear ${props.keyLabel}… If this lasts, quit and reopen Every App.`
            : phase === "recording"
              ? "Listening… let go to paste."
              : phase === "processing"
                ? "Writing it down…"
                : said
                  ? said
                  : text
                    ? "It works. Use it in any app."
                    : ""}
      </p>
      <Footer primary="Done" onPrimary={props.onDone} onBack={props.onBack} />
    </>
  );
}

/** "Set up dictation" from Settings, Home or the Dictation page: the same steps as first run's, as
 * a page of the app. */
export function DictationSetupScreen(props: DictationSetupProps) {
  return (
    <ScreenBody>
      <div className="flex justify-center">
        <div className="o-panel o-thick o-cast o-mac-ob-card">
          <DictationSetup numbered {...props} />
        </div>
      </div>
    </ScreenBody>
  );
}

/** Home's one-time card for people already past onboarding. */
export function DictationCard({ keyLabel = "Right ⌘", onSetUp, onDismiss }: { keyLabel?: string; onSetUp?: () => void; onDismiss?: () => void }) {
  return (
    <section aria-label="Dictation" className="o-panel o-thick o-cast o-mac-dictation-card">
      <span className={ROW_LEAD}>
        <MicrophoneIcon className="o-mac-row-ic" />
      </span>
      <div className="o-mac-dictation-card-text">
        <div className="o-mac-dictation-card-title">New: type with your voice</div>
        <div className="o-mac-dictation-card-desc">Hold {keyLabel} in any app, talk, let go: the words are pasted where you're typing.</div>
      </div>
      <div className="o-mac-dictation-card-actions">
        <Button size="sm" onClick={onSetUp}>
          Set up dictation
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={onDismiss}>
          <XIcon />
        </Button>
      </div>
    </section>
  );
}
