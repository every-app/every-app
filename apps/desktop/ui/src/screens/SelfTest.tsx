import { cn } from "cn";
import { CheckCircleIcon, MicrophoneIcon, SpeakerHighIcon, WarningIcon, WaveformIcon, XCircleIcon } from "@phosphor-icons/react";
import { Button } from "../components/ui/button";
import { useLive, type Live } from "../lib/live";
import { selfTestRows, type SelfTestRow } from "../lib/selftest";
import type { Levels, SelfTestReport } from "../types";
import { ROW_LEAD } from "./parts";

export type SelfTestState =
  | { kind: "idle" }
  /** Live: `progress` is the helper's report so far (undefined until the first one). */
  | {
      kind: "checking";
      progress?: SelfTestReport;
      levels: Live<Levels>;
    }
  /** Stopped (or reached its limit): the last report, without meters. */
  | { kind: "done"; report: SelfTestReport }
  | { kind: "error"; message: string };

export interface SelfTestProps {
  state: SelfTestState;
  onStart: () => void;
  onStop: () => void;
  onOpenSettings: (pane: "mic" | "systemAudio") => void;
  /** Why it can't start right now (a recording). */
  disabledReason?: string;
}

const PRIVACY = "Nothing is recorded or sent anywhere.";

/** "Check microphone & Mac audio": live meters for both sides until Stop. */
export function SelfTest({
  state,
  onStart,
  onStop,
  onOpenSettings,
  disabledReason,
}: SelfTestProps) {
  const checking = state.kind === "checking";
  const rows =
    state.kind === "checking"
      ? selfTestRows(state.progress)
      : state.kind === "done"
        ? selfTestRows(state.report, true)
        : undefined;
  return (
    <div data-slot="selftest" className="o-mac-selftest">
      <div className="o-mac-selftest-head">
        <span className={ROW_LEAD}>
          <WaveformIcon className="o-mac-row-ic" />
        </span>
        <div className="o-ws-row-text">
          <div className="o-ws-row-label">Check microphone &amp; Mac audio</div>
          <div className="o-ws-row-desc">
            {checking
              ? `Speak, and play something on your Mac. ${PRIVACY}`
              : (disabledReason ??
                `See that Every App hears you and your Mac. ${PRIVACY}`)}
          </div>
        </div>
        {checking ? (
          <Button size="sm" variant="outline" onClick={onStop}>
            Stop
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={onStart}
            disabled={!!disabledReason}
          >
            {state.kind === "idle" ? "Start check" : "Check again"}
          </Button>
        )}
      </div>
      {state.kind === "error" && (
        <p role="alert" className="o-mac-selftest-error">
          <XCircleIcon aria-hidden />
          {state.message}
        </p>
      )}
      {rows && (
        <ul
          aria-label="Microphone and Mac audio"
          // One grid for both rows, so the names, meters and results line up whatever each says.
          className="o-mac-selftest-rows"
        >
          {rows.map((row) => (
            <Row
              key={row.side}
              row={row}
              levels={state.kind === "checking" ? state.levels : undefined}
              onOpenSettings={onOpenSettings}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({
  row,
  levels,
  onOpenSettings,
}: {
  row: SelfTestRow;
  /** Live levels 0–1; undefined once the check has ended. */
  levels?: Live<Levels>;
  onOpenSettings: (pane: "mic" | "systemAudio") => void;
}) {
  const Icon = row.side === "mic" ? MicrophoneIcon : SpeakerHighIcon;
  return (
    <li
      data-side={row.side}
      data-tone={row.tone}
      className="o-mac-selftest-row"
    >
      <span className="o-mac-selftest-name">
        <Icon aria-hidden />
        <b>{row.label}</b>
        {row.device && (
          <span className="o-mac-selftest-device" title={row.device}>
            {row.device}
          </span>
        )}
      </span>
      {levels !== undefined ? (
        <Meter label={row.label} side={row.side} levels={levels} />
      ) : (
        <span aria-hidden />
      )}
      <span
        className={cn(
          "o-mac-selftest-result",
          row.tone === "waiting" && "o-mac-waiting",
        )}
      >
        <ToneIcon tone={row.tone} />
        <span className="o-mac-truncate">{row.text}</span>
        {row.openSettings && (
          <button
            type="button"
            className="o-mac-link"
            onClick={() => onOpenSettings(row.openSettings!)}
          >
            Open Settings
          </button>
        )}
      </span>
    </li>
  );
}

function ToneIcon({ tone }: { tone: SelfTestRow["tone"] }) {
  switch (tone) {
    case "ok":
      return <CheckCircleIcon aria-hidden className="o-mac-tone o-ok" />;
    case "warn":
      return <WarningIcon aria-hidden className="o-mac-tone o-warn" />;
    case "bad":
      return <XCircleIcon aria-hidden className="o-mac-tone o-bad" />;
    case "waiting":
      return <span className="o-spin o-xs" aria-hidden />;
  }
}

/** A horizontal level bar, 0–1 (the helper's −60…0 dBFS scale), drawn again at every level. */
function Meter({ label, side, levels }: { label: string; side: keyof Levels; levels: Live<Levels> }) {
  const level = useLive(levels)[side];
  const l = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0));
  return (
    <span
      role="meter"
      aria-label={`${label} level`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(l * 100)}
      className="o-mac-meter"
    >
      <span
        style={{ width: `${l * 100}%` }}
      />
    </span>
  );
}
