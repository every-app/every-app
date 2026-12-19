import { CopyIcon, MicrophoneIcon, TrashIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { groupByDay, timeOfDay } from "../lib/dates";
import { FIX_LABELS, type DictationFix } from "./DictationSettings";
import { clock, EmptyState, ScreenBody, ScreenTitle, SectionLabel } from "./parts";

/*
 * The Dictation page: what you dictated, newest first, text only and on this Mac only. Copy a
 * row, delete it, clear them all, or stop keeping them.
 */

export interface DictationEntry {
  id: string;
  createdAt: string;
  durationMs: number;
  text: string;
  /** The app it went to ("" when unknown). */
  app: string;
  delivered: "pasted" | "clipboard" | "failed";
  /** "On this Mac". Empty for an entry made by a way of transcribing that is gone. */
  engine: string;
}

export interface DictationScreenProps {
  entries: DictationEntry[];
  /** "Keep a history" (on by default). */
  keep: boolean;
  /** Dictation is set up and on: the empty page says how to use it, else how to set it up. */
  enabled: boolean;
  keyLabel: string;
  /** Set up, but it doesn't work now (Accessibility off, the model gone, the last one failed):
   * what's wrong and the one fix, above everything else. */
  problem?: { message: string; fix?: DictationFix };
  onFix?: (fix: DictationFix) => void;
  onCopy?: (id: string) => void;
  onDelete?: (id: string) => void;
  onClear?: () => void;
  onKeepChange?: (keep: boolean) => void;
  onSetUp?: () => void;
}

const delivered: Record<DictationEntry["delivered"], string> = {
  pasted: "",
  clipboard: "left on the clipboard",
  failed: "didn't transcribe",
};

export function DictationScreen(props: DictationScreenProps) {
  const days = groupByDay(props.entries, (e) => e.createdAt);
  return (
    <ScreenBody>
      <ScreenTitle
        subtitle="Text only, on this Mac. Audio is never kept."
        actions={
          <span className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
              Keep a history
              <Switch aria-label="Keep a history" checked={props.keep} onCheckedChange={(on) => props.onKeepChange?.(on)} />
            </label>
            {props.entries.length > 0 && (
              <Button size="sm" variant="outline" onClick={props.onClear}>
                Clear
              </Button>
            )}
          </span>
        }
      >
        Dictation
      </ScreenTitle>
      {props.enabled && props.problem && (
        <section className="o-panel o-thick o-cast" aria-label="Dictation isn't working">
          <div className="o-msg" role="alert">
            <span className="o-ic o-warn">
              <WarningCircleIcon weight="bold" />
            </span>
            <h3>Dictation isn't working</h3>
            <p>{props.problem.message}</p>
            {props.problem.fix && (
              <div className="o-actions">
                <Button size="sm" onClick={() => props.onFix?.(props.problem!.fix!)}>
                  {FIX_LABELS[props.problem.fix]}
                </Button>
              </div>
            )}
          </div>
        </section>
      )}
      {props.entries.length === 0 ? (
        <EmptyState
          icon={MicrophoneIcon}
          title={props.enabled ? (props.problem ? "Nothing dictated yet" : `Hold ${props.keyLabel} and talk`) : "Dictate into any app"}
          action={
            !props.enabled && props.onSetUp ? (
              <Button size="sm" onClick={props.onSetUp}>
                Set up dictation
              </Button>
            ) : undefined
          }
        >
          {props.enabled && props.problem
            ? "What you dictate shows up here once it works."
            : props.enabled
            ? "Let go and the words are pasted where you're typing. They show up here too."
            : "Press a key, talk, and the words are pasted where you're typing, in any app."}
        </EmptyState>
      ) : (
        days.map((day) => (
          <section key={day.day}>
            <SectionLabel>{day.day}</SectionLabel>
            <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
              {day.items.map((e) => (
                <li key={e.id} className="group flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] whitespace-pre-wrap select-text">{e.text || <span className="text-muted-foreground">Nothing was transcribed.</span>}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {[timeOfDay(e.createdAt), e.app, clock(e.durationMs), e.engine, delivered[e.delivered]].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <span className="flex shrink-0 gap-1 opacity-60 group-hover:opacity-100">
                    {e.text && (
                      <Button size="icon-sm" variant="ghost" aria-label="Copy" onClick={() => props.onCopy?.(e.id)}>
                        <CopyIcon />
                      </Button>
                    )}
                    <Button size="icon-sm" variant="ghost" aria-label="Delete" onClick={() => props.onDelete?.(e.id)}>
                      <TrashIcon />
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </ScreenBody>
  );
}
