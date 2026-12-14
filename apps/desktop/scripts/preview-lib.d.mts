// Types for preview-lib.mjs (used by test/preview.test.ts).
export const PREVIEW_CHANNEL: "mac-preview";
export const DEFAULT_PORT: number;
export function feedUrlFor(port?: number): string;
export function parseVersion(version: string | undefined): { core: [number, number, number]; preview: bigint | undefined } | null;
export function compareVersions(a: string, b: string): -1 | 0 | 1;
export function previewVersion(base: string, date?: Date): string;
export function manifestVersion(text: string | undefined): string | undefined;
export function manifestFiles(text: string | undefined): string[];
export function publishToFeed(options: { buildDir: string; feedDir: string; now?: Date }): { version: string; previous: string | undefined; files: string[]; at: string };
export function rollbackFeed(options: { feedDir: string; to: string }): string;
export function recordingActive(log: string, helperStartedAt?: Date): boolean;
export function backupApp(root: string, dir: string, name: string): string;
