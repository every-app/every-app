// Which speech models Every App offers, from the @handy-computer/models catalog (the one Handy,
// Pi Voice and models.handy.computer use). Nothing here names a model except the suggested
// default, and that falls back to the catalog's own pick: a new model arrives by bumping the
// catalog package (and transcribe-cpp, when the model needs a newer engine). No Electron import.

import {
  catalog as bundledCatalog,
  compareEngineVersions,
  modelFile,
  type Catalog,
  type CatalogModel,
  type ModelFile,
} from "@handy-computer/models";
import type { LocalModelInfo, LocalModelPick } from "@shared/localModels";
import { isModelId } from "@shared/localModels";

export type { Catalog, CatalogModel, ModelFile };
export { bundledCatalog };

/** Suggested first, when this engine can run it: fast and accurate in 14 languages on any Mac
 * (Cohere Transcribe 2 Nano, Apache-2.0). If a catalog drops it, the catalog's own best pick for
 * the Mac's languages takes its place. */
export const PREFERRED_MODEL_ID = "cohere-transcribe-2.0-nano";

/** A model on offer: the catalog's record, the file Every App downloads (the catalog's default
 * quantization, the one it benchmarks), and what the picker shows. */
export interface OfferedModel {
  model: CatalogModel;
  file: ModelFile;
  info: Omit<LocalModelInfo, "status" | "recommended" | "picks">;
}

/** Creative Commons non-commercial licences (cc-by-nc-4.0, cc-by-nc-sa-4.0, …): not offered. */
export function isNonCommercial(license: string): boolean {
  return /(^|-)nc(-|$)/i.test(license);
}

/** A Hugging Face commit, or at least a plain path segment. */
const isRevision = (value: string) => /^[A-Za-z0-9._-]{1,100}$/.test(value) && value !== "." && value !== "..";

/** Whether Every App can offer `model` with this engine: a speech-to-text model, curated (or
 * already downloaded), loadable by `engineVersion`, not non-commercial, with a file to download
 * and names that are safe as folder names. */
export function isOfferable(model: CatalogModel, engineVersion: string, downloaded = false): boolean {
  if (model.role !== "asr") return false;
  if (!model.curated && !downloaded) return false;
  if (model.minEngine && compareEngineVersions(model.minEngine, engineVersion) > 0) return false;
  if (isNonCommercial(model.license)) return false;
  if (!isModelId(model.id) || !isRevision(model.revision)) return false;
  const file = model.files[model.quant];
  return !!file && file.size > 0 && /^[0-9a-f]{64}$/.test(file.sha256) && !!file.filename && !file.filename.includes("..");
}

/** `https://huggingface.co/<repo>/resolve/<revision>/<file>`: the pinned revision, never `main`. */
export function downloadUrl(model: CatalogModel, file: ModelFile): string {
  const path = file.filename.split("/").map(encodeURIComponent).join("/");
  return `https://huggingface.co/${model.repository.split("/").map(encodeURIComponent).join("/")}/resolve/${encodeURIComponent(model.revision)}/${path}`;
}

/** "en-GB" → "en". */
export function baseLanguage(tag: string): string {
  return tag.toLowerCase().split(/[-_]/)[0] ?? "";
}

const languageNames = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" });
  } catch {
    return undefined;
  }
})();

function languageName(code: string): string {
  try {
    return languageNames?.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The benchmark machine the catalog measured that's closest to this Mac: Apple silicon runs on
 * the GPU (Metal); Intel Macs run on the CPU (transcribe.cpp's Intel build has no GPU backend). */
export function machineTier(arch: string): "accelerated" | "cpu" {
  return arch === "arm64" ? "accelerated" : "cpu";
}

export interface OfferOptions {
  engineVersion: string;
  /** `process.arch`. */
  arch: string;
  /** The Mac's preferred languages, first first (base codes or full tags). */
  languages: readonly string[];
  /** Models with a file on this Mac: offered even if the catalog no longer curates them, so they
   * can still be used or deleted. */
  downloaded?: ReadonlySet<string>;
}

/** The models on offer, in the catalog's order, with what the picker shows. */
export function offeredModels(catalog: Catalog, options: OfferOptions): OfferedModel[] {
  const tier = machineTier(options.arch);
  const first = options.languages.map(baseLanguage).find(Boolean) ?? "en";
  const fastCpu = catalog.methodology.fastCpuMaxWaitSeconds;
  const out: OfferedModel[] = [];
  for (const model of catalog.models) {
    if (!isOfferable(model, options.engineVersion, options.downloaded?.has(model.id))) continue;
    const file = modelFile(model);
    const languages = [...new Set(model.languages.map(baseLanguage))];
    const hints: string[] = [];
    if (languages.length === 1) hints.push(`${languageName(languages[0]!)} only`);
    else if (!model.capabilities.languageDetection) hints.push("Told your Mac's language");
    // The catalog's wait is for 30 s of speech on this kind of Mac. A meeting sends both sides'
    // 20 to 30 s turns to one model, one at a time: past half real time it falls behind.
    const wait = catalog.modelWaitSeconds(model, tier);
    if (wait !== undefined && wait > catalog.methodology.dictationSeconds / 2) hints.push("Too slow for meetings on this Mac");
    else if (wait !== undefined && wait > fastCpu) hints.push("Slow on this Mac");
    const grade = catalog.languageAccuracyGrade(model, first);
    out.push({
      model,
      file,
      info: {
        id: model.id,
        name: model.name,
        description: model.description,
        license: model.license,
        pageUrl: `https://huggingface.co/${model.repository}`,
        ...(model.parameters ? { parameters: model.parameters } : {}),
        sizeBytes: file.size,
        quant: model.quant,
        languages,
        languageDetection: model.capabilities.languageDetection,
        ...(catalog.modelWaitSeconds(model, tier) !== undefined ? { waitSeconds: catalog.modelWaitSeconds(model, tier) } : {}),
        ...(grade ? { grade: grade.label } : {}),
        hints,
      },
    });
  }
  return out;
}

/** The catalog's picks (best, fast, accurate) for the Mac's languages, among `offered`. */
export function catalogPicks(catalog: Catalog, offered: readonly OfferedModel[], options: Pick<OfferOptions, "engineVersion" | "languages">): Map<string, LocalModelPick[]> {
  const ids = new Set(offered.map((o) => o.model.id));
  const languages = [...new Set(options.languages.map(baseLanguage).filter(Boolean))].slice(0, 3);
  const picks = new Map<string, LocalModelPick[]>();
  try {
    for (const pick of catalog.recommend(languages.length ? languages : ["en"], { engineVersion: options.engineVersion })) {
      if (!ids.has(pick.model.id) || pick.status === "unsupported") continue;
      picks.set(pick.model.id, pick.roles.filter((r): r is LocalModelPick => r === "best" || r === "fast" || r === "accurate"));
    }
  } catch {
    // A catalog whose method can't run on these languages: no badges.
  }
  return picks;
}

/** The suggested model: PREFERRED_MODEL_ID when offered, else the catalog's best pick, else the
 * first model on offer. */
export function recommendedModelId(offered: readonly OfferedModel[], picks: ReadonlyMap<string, LocalModelPick[]>): string | undefined {
  if (offered.some((o) => o.model.id === PREFERRED_MODEL_ID)) return PREFERRED_MODEL_ID;
  for (const [id, roles] of picks) if (roles.includes("best")) return id;
  return offered[0]?.model.id;
}
