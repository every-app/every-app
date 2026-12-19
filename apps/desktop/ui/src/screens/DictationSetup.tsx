import { cn } from "cn";
import { CheckIcon, MicrophoneIcon, PersonArmsSpreadIcon, XIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";
import { Textarea } from "../components/ui/textarea";
import { Segmented, type DictationKeyChoice } from "./DictationSettings";
import { formatBytes, type LocalModelView } from "./LocalModels";
import { ROW_LEAD, ScreenBody, SETUP_H2, SETUP_LEAD, SETUP_LINK, SETUP_LIST, SETUP_ROW } from "./parts";

/*
 * Setting speech up, one job per screen:
 * - SpeechSetup: the speech model, for meetings and dictation alike (a step of first run).
 * - DictationSetup: dictation, step by step: allow Accessibility (and the mic if it isn't yet),
 *   the speech model (when it isn't here yet), then try it. First run's step 4 and
 *   "Set up dictation" from Settings, Home and the Dictation page are this one component.
 * An update never asks for Accessibility by itself: only these do, when the person clicks.
 */

/* The speech model ------------------------------------------------------------------- */

export interface SpeechModelProps {
  /** The model that writes down what is said (the chosen one, else the suggested one); absent:
   * none can run on this Mac. */
  model?: LocalModelView;
  /** The models aren't known yet (the window just opened): say nothing about them. */
  loading?: boolean;
  onCancelDownload?: (id: string) => void;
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

/** The speech model in one row: its name, its size or how far its download is, and Pause. */
export function SpeechModel(props: SpeechModelProps) {
  const model = props.model;
  if (props.loading) {
    return (
      <p role="status" className="o-mac-ob-row o-mac-ob-quiet">
        Looking at the speech models…
      </p>
    );
  }
  if (!model) {
    return (
      <p role="status" className="o-mac-ob-row o-mac-warn-text">
        No speech model can run on this Mac.
      </p>
    );
  }
  const progress = modelProgress(model);
  return (
    <div className={SETUP_LIST}>
      <div className={SETUP_ROW}>
        <span className="o-mac-ob-perm-text">
          <span className="o-mac-ob-perm-title">{model.name}</span>
          <span className="o-mac-ob-perm-desc">Runs on this Mac. Audio never leaves it.</span>
        </span>
        {progress.ready ? (
          <span className="o-mac-ob-allowed">
            <CheckIcon aria-hidden /> Downloaded
          </span>
        ) : (
          <span className="o-mac-ob-quiet o-mac-ob-state">{progress.label}</span>
        )}
      </div>
      {progress.percent !== undefined && !progress.ready && (
        <div className="o-mac-ob-row">
          <Progress value={progress.percent} aria-label={`Downloading ${model.name}`} className="o-mac-ob-grow" />
          {model.status.state === "downloading" && (
            <Button size="sm" variant="ghost" onClick={() => props.onCancelDownload?.(model.id)}>
              Pause
            </Button>
          )}
        </div>
      )}
      {progress.failed && <p className="o-mac-ob-row o-mac-warn-text">{progress.failed}</p>}
    </div>
  );
}

/** "Download and continue" until the model is here or on its way. */
function speechContinueLabel(model: LocalModelView | undefined): string {
  if (!model) return "Continue";
  const state = model.status.state;
  return state === "ready" || state === "downloading" || state === "verifying" ? "Continue" : "Download and continue";
}

export interface SpeechSetupProps extends SpeechModelProps {
  /** Starts the model's download if it's needed, and goes on. */
  onContinue?: () => void;
}

/** First run's speech step: the model that turns speech into text. */
export function SpeechSetup(props: SpeechSetupProps) {
  const waiting = props.model && !modelProgress(props.model).ready;
  return (
    <>
      <h1 className={SETUP_H2}>Get the speech model</h1>
      <p className={SETUP_LEAD}>It turns what is said into text, for meeting notes and dictation. You download it once.</p>
      <SpeechModel {...props} />
      <div className="o-mac-ob-foot">
        <Button disabled={props.loading} onClick={props.onContinue}>
          {speechContinueLabel(props.model)}
        </Button>
        {waiting && <span className="o-mac-ob-quiet">The download carries on while you continue.</span>}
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
  /** Show the speech model's step (setting up from Settings). First run had it a step earlier. */
  speech?: SpeechModelProps;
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
  /** Leaving the speech step: start the model's download if it's needed. */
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
          <h1 className={SETUP_H2}>Get the speech model</h1>
          <p className={SETUP_LEAD}>It turns what you say into text, for dictation and meeting notes. You download it once.</p>
          <SpeechModel {...props.speech} />
          <Footer
            primary={speechContinueLabel(props.speech.model)}
            primaryDisabled={props.speech.loading}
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
