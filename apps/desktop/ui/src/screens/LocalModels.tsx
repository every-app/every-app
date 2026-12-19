import { cn } from "cn";
import { ArrowUpRightIcon, CaretDownIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { Button } from "../components/ui/button";
import { Progress } from "../components/ui/progress";

/** Where a model's file is (the app's src/shared/localModels.ts `LocalModelStatus`). */
export type LocalModelState =
  | { state: "absent" }
  | { state: "partial"; receivedBytes: number; totalBytes: number }
  | {
      state: "downloading";
      receivedBytes: number;
      totalBytes: number;
      bytesPerSecond?: number;
    }
  | { state: "verifying"; totalBytes: number }
  | { state: "ready"; outdated?: boolean }
  | {
      state: "failed";
      error: string;
      receivedBytes: number;
      totalBytes: number;
    };

/** One model on offer, from the catalog, as Settings shows it. */
export interface LocalModelView {
  id: string;
  name: string;
  description: string;
  /** The catalog's licence id, e.g. "apache-2.0" or "other". */
  license: string;
  /** Its page on Hugging Face, where the licence is. */
  pageUrl: string;
  sizeBytes: number;
  /** Base language codes. */
  languages: string[];
  recommended: boolean;
  picks: ("best" | "fast" | "accurate")[];
  /** The catalog's accuracy grade for the Mac's first language, e.g. "A-". */
  grade?: string;
  /** Short facts, e.g. "English only", "Slow on this Mac". */
  hints: string[];
  status: LocalModelState;
}

export interface LocalEngineView {
  state: "off" | "loading" | "ready" | "error";
  modelId?: string;
  /** transcribe.cpp's name for where it runs, e.g. "Metal" or "CPU". */
  backend?: string;
  error?: string;
}

/** Settings → Speech to text → On this Mac. */
export interface LocalModelsProps {
  /** Undefined while loading. */
  models?: LocalModelView[];
  /** The model meetings use: the chosen one, else the suggested one. */
  chosenId?: string;
  engine?: LocalEngineView;
  onChoose?: (id: string) => void;
  onDownload?: (id: string) => void;
  /** Stops a download (keeping what it fetched), or clears a failed one. */
  onCancel?: (id: string) => void;
  onDelete?: (id: string) => void;
}

/** Decimal, as Finder counts. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

const LICENSES: Record<string, string> = {
  "apache-2.0": "Apache 2.0",
  mit: "MIT",
  "cc-by-4.0": "CC BY 4.0",
  "cc-by-sa-4.0": "CC BY-SA 4.0",
  other: "Own licence",
};

export function licenseLabel(license: string): string {
  return LICENSES[license.toLowerCase()] ?? license.toUpperCase();
}

const percent = (received: number, total: number) =>
  total > 0 ? Math.min(100, Math.floor((received / total) * 100)) : 0;

/** What the person must do before a recording can use the chosen model, or undefined. */
export function localModelNote(
  props: LocalModelsProps,
): { text: string; warn: boolean } | undefined {
  const chosen = props.models?.find((m) => m.id === props.chosenId);
  if (!props.models) return undefined;
  if (!chosen)
    return {
      text: "No speech model can run on this Mac, so Every App can't write down what is said.",
      warn: true,
    };
  const s = chosen.status;
  if (s.state === "downloading" || s.state === "verifying") {
    return {
      text: `${chosen.name} is downloading. A recording can start once it's done.`,
      warn: false,
    };
  }
  if (s.state !== "ready") {
    return {
      text: `Download ${chosen.name} to transcribe on this Mac. Until then a recording won't start.`,
      warn: true,
    };
  }
  const e = props.engine;
  if (e?.state === "error")
    return {
      text: `The speech engine stopped: ${e.error ?? "unknown error"}`,
      warn: true,
    };
  if (e?.modelId === chosen.id && e.state === "loading")
    return { text: `Loading ${chosen.name}…`, warn: false };
  return undefined;
}

/** The model list under "On this Mac": the recommended one, what's chosen or downloaded, and the
 * rest folded away under "Other models". */
export function LocalModels(props: LocalModelsProps) {
  const [more, setMore] = useState(false);
  if (!props.models) {
    return (
      <div className="o-mac-models">
        <div className="o-mac-model o-mac-model-wait">Loading the models…</div>
      </div>
    );
  }
  const shown = (m: LocalModelView) =>
    m.recommended || m.status.state !== "absent" || m.id === props.chosenId;
  const first = props.models.filter(shown);
  const rest = props.models.filter((m) => !shown(m));
  const note = localModelNote(props);
  return (
    <div className="o-mac-models-wrap">
      <div role="radiogroup" aria-label="Speech model" className="o-mac-models">
        {first.map((m) => (
          <ModelRow key={m.id} model={m} {...props} />
        ))}
        {more && rest.map((m) => <ModelRow key={m.id} model={m} {...props} />)}
        {rest.length > 0 && (
          <button
            type="button"
            aria-expanded={more}
            onClick={() => setMore((v) => !v)}
            className="o-mac-model-more"
          >
            {more ? "Fewer models" : `Other models (${rest.length})`}
            <CaretDownIcon
              weight="bold"
              className={cn("size-3", more && "rotate-180")}
            />
          </button>
        )}
      </div>
      {note && (
        <p
          role="status"
          className={cn("o-mac-models-note", note.warn && "o-mac-warn-text")}
        >
          {note.text}
        </p>
      )}
    </div>
  );
}

function ModelRow({
  model: m,
  chosenId,
  onChoose,
  ...actions
}: LocalModelsProps & { model: LocalModelView }) {
  const chosen = m.id === chosenId;
  const choose = () => !chosen && onChoose?.(m.id);
  const facts = [
    formatBytes(m.sizeBytes),
    m.languages.length > 1 ? `${m.languages.length} languages` : undefined,
    ...m.hints.filter((h) => !h.startsWith("Too slow")),
  ].filter(Boolean);
  const tooSlow = m.hints.find((h) => h.startsWith("Too slow"));
  return (
    <div
      role="radio"
      aria-checked={chosen}
      aria-label={m.name}
      tabIndex={chosen ? 0 : -1}
      onClick={choose}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          choose();
        }
      }}
      className="o-mac-model"
    >
      <div className="min-w-0">
        <div className="o-mac-model-name">
          {m.name}
          {m.recommended && <span className="o-badge">Recommended</span>}
        </div>
        <div className="o-mac-model-facts">
          {facts.join(" · ")}
          {" · "}
          <a
            href={m.pageUrl}
            target="_blank"
            rel="noreferrer"
            title="The model's page on Hugging Face, with its licence"
            onClick={(e) => e.stopPropagation()}
          >
            {licenseLabel(m.license)}
            <ArrowUpRightIcon weight="bold" className="size-2.5" />
          </a>
          {tooSlow && <span className="o-mac-warn-text"> · {tooSlow}</span>}
        </div>
        {m.status.state === "failed" && (
          <p role="alert" className="o-mac-model-error">
            {m.status.error}
          </p>
        )}
      </div>
      <div className="o-mac-model-ctl" onClick={(e) => e.stopPropagation()}>
        <ModelControl model={m} chosen={chosen} {...actions} />
      </div>
    </div>
  );
}

function ModelControl({
  model: m,
  chosen,
  onDownload,
  onCancel,
  onDelete,
}: Pick<LocalModelsProps, "onDownload" | "onCancel" | "onDelete"> & {
  model: LocalModelView;
  chosen: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const s = m.status;
  switch (s.state) {
    case "absent":
      return (
        <Button size="sm" variant="outline" onClick={() => onDownload?.(m.id)}>
          Download
        </Button>
      );
    case "partial":
      return (
        <>
          <span className="o-mac-state tabular-nums">
            {percent(s.receivedBytes, s.totalBytes)}%
          </span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onDownload?.(m.id)}
          >
            Resume
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onDelete?.(m.id)}>
            Discard
          </Button>
        </>
      );
    case "downloading": {
      const pct = percent(s.receivedBytes, s.totalBytes);
      return (
        <>
          <Progress
            value={pct}
            aria-label={`Downloading ${m.name}`}
            className="w-24"
          />
          <span className="o-mac-state w-9 text-right tabular-nums">
            {pct}%
          </span>
          <Button size="sm" variant="ghost" onClick={() => onCancel?.(m.id)}>
            Cancel
          </Button>
        </>
      );
    }
    case "verifying":
      return (
        <span className="o-mac-state">Checking…</span>
      );
    case "failed":
      return (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onDownload?.(m.id)}
          >
            Try again
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onCancel?.(m.id)}>
            Dismiss
          </Button>
        </>
      );
    case "ready":
      if (confirming) {
        return (
          <>
            <Button
              size="sm"
              variant="destructive"
              onClick={() => {
                setConfirming(false);
                onDelete?.(m.id);
              }}
            >
              Delete {formatBytes(m.sizeBytes)}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirming(false)}
            >
              Keep
            </Button>
          </>
        );
      }
      return (
        <>
          {chosen ? (
            <span className="o-mac-ok">
              {s.outdated ? "In use (older version)" : "In use"}
            </span>
          ) : (
            <span className="o-mac-state">Downloaded</span>
          )}
          <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
            Delete
          </Button>
        </>
      );
  }
}
