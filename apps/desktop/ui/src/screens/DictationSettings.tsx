import { cn } from "cn";
import { KeyboardIcon, MicrophoneIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { useLozenge } from "../components/optic/controls";
import type { ReactNode } from "react";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { recordKey, type RecordedKey } from "../lib/keys";
import { ROW_LEAD } from "./parts";

/*
 * Settings → Dictation. Before it's set up: one row and "Set up dictation" (the setup flow does
 * the rest). After: the switch and the key, each on one line. How speech becomes text is
 * Settings → Speech to text, shared with meetings. When something breaks later (Accessibility
 * turned off, the model deleted), the switch's line says what, with the one fix.
 */

export type DictationKeyChoice = "rightCommand" | "rightOption" | "fn" | "custom";
export type DictationFix = "accessibility" | "mic" | "speech";

export interface DictationSettingsProps {
  /** The setup was done (or dictation was on before the setup existed). */
  setUp: boolean;
  enabled: boolean;
  keyChoice: DictationKeyChoice;
  customKey: RecordedKey | null;
  /** "Right ⌘", or the recorded chord. */
  keyLabel: string;
  /** While it's on and doesn't work: what's wrong, and the one fix. */
  problem?: { message: string; fix?: DictationFix };
  onSetUp?: () => void;
  onEnabledChange?: (on: boolean) => void;
  onKeyChange?: (choice: DictationKeyChoice, custom?: RecordedKey) => void;
  onFix?: (fix: DictationFix) => void;
}

const KEYS: { value: Exclude<DictationKeyChoice, "custom">; label: string }[] = [
  { value: "rightCommand", label: "Right ⌘" },
  { value: "rightOption", label: "Right ⌥" },
  { value: "fn", label: "Fn" },
];

export const FIX_LABELS: Record<DictationFix, string> = {
  accessibility: "Open Accessibility Settings",
  mic: "Allow microphone",
  speech: "Open Speech to text",
};

function Line({ icon: Icon, title, detail, control }: { icon: typeof MicrophoneIcon; title: ReactNode; detail?: ReactNode; control?: ReactNode }) {
  return (
    <div className="o-ws-row o-mac-row">
      <span className={ROW_LEAD}>
        <Icon className="o-mac-row-ic" />
      </span>
      <div className="o-ws-row-text">
        <div className="o-ws-row-label">{title}</div>
        {detail && <div className="o-ws-row-desc">{detail}</div>}
      </div>
      {control && <div className="o-ws-row-ctl">{control}</div>}
    </div>
  );
}

/** Optic's segmented control (a well with a glass lozenge under the choice), as Appearance uses. */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string; disabled?: boolean }[]; onChange?: (v: T) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const lz = useRef<HTMLSpanElement>(null);
  useLozenge(box, lz, value);
  return (
    <div ref={box} role="radiogroup" aria-label={label} className="o-seg o-sm">
      <span ref={lz} className="o-lz o-thick o-cast" aria-hidden />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          data-lz-on={value === o.value ? "" : undefined}
          disabled={o.disabled}
          onClick={() => onChange?.(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
function KeyRecorder({ onRecorded, onCancel }: { onRecorded: (key: RecordedKey) => void; onCancel: () => void }) {
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) return onCancel();
      const result = recordKey(e);
      if (!result) return;
      if ("problem" in result) setProblem(result.problem);
      else onRecorded(result);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onRecorded, onCancel]);
  return (
    <span role="status" className={cn("o-ws-row-desc", problem && "o-mac-warn-text")}>
      {problem ?? "Press the keys now (Esc to stop)"}
    </span>
  );
}

export function DictationSettings(props: DictationSettingsProps) {
  const [recording, setRecording] = useState(false);
  if (!props.setUp) {
    return (
      <Line
        icon={MicrophoneIcon}
        title="Type with your voice"
        detail="Hold a key in any app, talk, and let go to paste."
        control={
          <Button size="sm" variant="outline" onClick={props.onSetUp}>
            Set up dictation
          </Button>
        }
      />
    );
  }
  return (
    <>
      <Line
        icon={MicrophoneIcon}
        title="Dictate into any app"
        detail={
          props.problem ? (
            <span className="o-mac-warn-text">{props.problem.message}</span>
          ) : (
            `Hold ${props.keyLabel}, talk, let go to paste.`
          )
        }
        control={
          <span className="o-mac-ob-act">
            {props.problem?.fix && (
              <Button size="sm" variant="outline" onClick={() => props.onFix?.(props.problem!.fix!)}>
                {FIX_LABELS[props.problem.fix]}
              </Button>
            )}
            <Switch aria-label="Dictate into any app" checked={props.enabled} onCheckedChange={(on) => props.onEnabledChange?.(on)} />
          </span>
        }
      />
      <Line
        icon={KeyboardIcon}
        title="Key"
        detail={props.keyChoice === "fn" ? "Set “Press 🌐 key to” to “Do Nothing” in System Settings → Keyboard." : undefined}
        control={
          recording ? (
            <KeyRecorder
              onRecorded={(key) => {
                setRecording(false);
                props.onKeyChange?.("custom", key);
              }}
              onCancel={() => setRecording(false)}
            />
          ) : (
            <Segmented
              label="Dictation key"
              value={props.keyChoice}
              options={[...KEYS, { value: "custom" as const, label: props.keyChoice === "custom" && props.customKey ? props.customKey.label : "Other…" }]}
              onChange={(v) => (v === "custom" ? setRecording(true) : props.onKeyChange?.(v))}
            />
          )
        }
      />
    </>
  );
}
