// The app's settings (src/shared/ipc.ts `Settings`) as JSON in userData/settings.json. Main owns
// the file; the renderer reads and patches it over IPC, and every patch is checked here first
// because the renderer is untrusted. No Electron import, so it's testable under plain Node.

import { EventEmitter } from "node:events";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_SETTINGS, MAX_REMINDER_LEAD_MINUTES, type Settings, type SettingsPatch, type ThemePreference } from "@shared/ipc";
import { isModelId } from "@shared/localModels";
import { parseCustomKey, type CustomDictationKey, type DictationKeyChoice } from "@shared/dictation";

const THEMES: readonly ThemePreference[] = ["system", "light", "dark"];

const checks: { [K in keyof Settings]: (v: unknown) => v is Settings[K] } = {
  launchAtLogin: (v): v is boolean => typeof v === "boolean",
  callDetection: (v): v is boolean => typeof v === "boolean",
  reminderLeadMinutes: (v): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_REMINDER_LEAD_MINUTES,
  theme: (v): v is ThemePreference => THEMES.includes(v as ThemePreference),
  recordShortcut: (v): v is boolean => typeof v === "boolean",
  floatingRecorder: (v): v is boolean => typeof v === "boolean",
  localModel: (v): v is string => v === "" || isModelId(v),
  autoStop: (v): v is boolean => typeof v === "boolean",
  dictation: (v): v is boolean => typeof v === "boolean",
  dictationKey: (v): v is DictationKeyChoice => v === "rightCommand" || v === "rightOption" || v === "fn" || v === "custom",
  dictationCustomKey: (v): v is CustomDictationKey | null => v === null || parseCustomKey(v) !== null,
  dictationSetUp: (v): v is boolean => typeof v === "boolean",
  dictationHistory: (v): v is boolean => typeof v === "boolean",
};

/** A valid patch, or null: a plain object with only known keys, each with a valid value. */
export function parseSettingsPatch(value: unknown): SettingsPatch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return null;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (!Object.hasOwn(checks, key)) return null;
    const check = (checks as Record<string, (v: unknown) => boolean>)[key]!;
    if (!check(v)) return null;
    out[key] = v;
  }
  return out as SettingsPatch;
}

/** Reads a stored file leniently: keeps each valid field, defaults the rest. A file from 0.2.2
 * or earlier may name another way to transcribe (OpenAI through the Gateway, or the person's own
 * server): those are gone, and such a file now uses the speech model on this Mac. */
export function readSettings(value: unknown): Settings {
  const settings: Settings = { ...DEFAULT_SETTINGS };
  if (!value || typeof value !== "object" || Array.isArray(value)) return settings;
  const o = value as Record<string, unknown>;
  for (const key of Object.keys(checks) as (keyof Settings)[]) {
    if (checks[key](o[key])) (settings as unknown as Record<string, unknown>)[key] = o[key];
  }
  // Dictation turned on before its setup existed counts as set up.
  if (!checks.dictationSetUp(o.dictationSetUp) && o.dictation === true) settings.dictationSetUp = true;
  return settings;
}

/**
 * A stored file from 0.2.2 or earlier that didn't transcribe on this Mac: it chose OpenAI or the
 * person's own server, or is from before there was a choice (OpenAI). Such an install may have no
 * speech model yet. A file this version saved says `transcriber: "local"`, and
 * `speechModelPending: true` until that install has its model (see `save`).
 */
export function choseAnotherWay(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return (value as Record<string, unknown>).transcriber !== "local";
}

export class SettingsStore extends EventEmitter<{ change: [Settings, SettingsPatch] }> {
  private current: Settings = { ...DEFAULT_SETTINGS };
  private moved = false;

  constructor(
    private readonly path: string,
    private readonly log: (line: string) => void = () => {},
  ) {
    super();
  }

  get value(): Settings {
    return { ...this.current };
  }

  /** This install transcribed another way until this version (`choseAnotherWay`), and
   * neither `settleSpeech` was called nor a model chosen since: it may still need its speech
   * model. Kept in the file, so it holds across launches and whatever else is saved meanwhile. */
  get movedToThisMac(): boolean {
    return this.moved;
  }

  /** The move to the speech model on this Mac is done with (downloaded, or the person stopped
   * the download): the file is saved as this version's, so no later launch starts it again. */
  settleSpeech(): void {
    if (!this.moved) return;
    this.moved = false;
    this.save();
  }

  /** After an update, for an install whose chosen model isn't on this Mac: back to "not chosen",
   * so the suggested model (the one fetched for it) is used. Unlike `set`, this isn't the person
   * choosing, so the move goes on. */
  useSuggestedModel(): void {
    if (this.current.localModel === "") return;
    this.current = { ...this.current, localModel: "" };
    this.save();
    this.emit("change", this.value, { localModel: "" });
  }

  load(): Settings {
    this.moved = false;
    try {
      const stored: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      this.current = readSettings(stored);
      const another = choseAnotherWay(stored);
      this.moved = another || (stored as Record<string, unknown> | null)?.speechModelPending === true;
      // Saved at once as this version's file: from here on a step back to 0.2.2 transcribes on
      // this Mac too, instead of sending audio where the file used to say.
      if (another) this.save();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.log(`settings: unreadable, using defaults (${String(error)})`);
      this.current = { ...DEFAULT_SETTINGS };
    }
    return this.value;
  }

  /** Applies a patch (validate it with parseSettingsPatch first) and saves; emits the changed keys. */
  set(patch: SettingsPatch): Settings {
    const valid = parseSettingsPatch(patch);
    if (!valid) throw new Error("Invalid settings.");
    const changed: SettingsPatch = {};
    for (const [key, v] of Object.entries(valid) as [keyof Settings, never][]) {
      if (JSON.stringify(this.current[key]) !== JSON.stringify(v)) (changed as Record<string, unknown>)[key] = v;
    }
    if (Object.keys(changed).length === 0) return this.value;
    this.current = { ...this.current, ...changed };
    // Choosing a model is the person taking over from the download that followed the update:
    // later launches fetch nothing by themselves (not the one they chose, and maybe stopped, either).
    if ("localModel" in changed) this.moved = false;
    this.save();
    this.emit("change", this.value, changed);
    return this.value;
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const tmp = `${this.path}.tmp`;
      // Two things in the file aren't settings. `transcriber: "local"` stays so that 0.2.2 or
      // earlier, opened on it after a step back, keeps transcribing on this Mac (it would read a
      // file without it as OpenAI), and so that this version knows the file as its own.
      // `speechModelPending` is `movedToThisMac`.
      const file = { ...this.current, transcriber: "local", ...(this.moved ? { speechModelPending: true } : {}) };
      writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, this.path);
    } catch (error) {
      this.log(`settings: couldn't save (${String(error)})`);
    }
  }
}
