// Types for local-server.mjs (used by test/preview.test.ts).
import type { Server } from "node:http";
import type { R2Bucket } from "./index";
export const PREVIEW_CHANNEL: "mac-preview";
export const DEFAULT_PORT: number;
export function folderBucket(root: string): R2Bucket;
export function startServer(root: string, port?: number, host?: string): Promise<Server>;
