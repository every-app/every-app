// Argument checks for every invoke channel (src/shared/ipc.ts). The renderer is untrusted: a call
// whose arguments don't pass is refused before its handler runs. No Electron import (tested).

import type { InvokeChannel, PermissionKind } from "@shared/ipc";
import { isAllowedApiCall, isValidApiCallOptions } from "./api/routes";
import { looksLikeLink } from "./clipboard";
import { looksLikeStoreRequest } from "./localStore/request";
import { parseSettingsPatch } from "./settings";
import { isSetupCommandId } from "@shared/setup";
import { MAX_API_KEY } from "@shared/transcriptionServer";
import { isModelId } from "@shared/localModels";

const isPermissionKind = (v: unknown): v is PermissionKind => v === "mic" || v === "systemAudio" || v === "notifications";

const isString = (v: unknown, max = 4096): v is string => typeof v === "string" && v.length <= max;

/** Argument checks per channel; a bad call is refused before the handler runs. */
export const validators: { [C in InvokeChannel]: (args: unknown[]) => boolean } = {
  "state:get": (a) => a.length === 0,
  "auth:locate": (a) => a.length === 1 && isString(a[0], 2048),
  "auth:signIn": ([u]) => isString(u, 2048),
  "auth:cancelSignIn": () => true,
  "auth:signInWithToken": ([u, t]) => isString(u, 2048) && isString(t, 8192),
  "auth:signOut": () => true,
  "recording:start": ([r]) => {
    if (!r || typeof r !== "object") return false;
    const o = r as Record<string, unknown>;
    return (o.title === undefined || isString(o.title, 500)) && (o.calendarEventId === undefined || isString(o.calendarEventId, 1024)) && (o.join === undefined || typeof o.join === "boolean");
  },
  "recording:stop": () => true,
  "helper:requestPermission": (a) => a.length === 1 && (a[0] === "mic" || a[0] === "systemAudio"),
  "permissions:get": (a) => a.length === 0,
  "permissions:request": (a) => a.length === 1 && isPermissionKind(a[0]),
  "permissions:openSettings": (a) => a.length === 1 && isPermissionKind(a[0]),
  "settings:get": (a) => a.length === 0,
  "settings:set": (a) => a.length === 1 && parseSettingsPatch(a[0]) !== null,
  "calendar:refresh": () => true,
  "calendar:connect": () => true,
  "calendar:openSetup": () => true,
  "api:me": () => true,
  "api:meetings": () => true,
  "api:meeting": ([id]) => isString(id, 256),
  "api:updateMeeting": ([id, p]) => {
    if (!isString(id, 256) || !p || typeof p !== "object") return false;
    const o = p as Record<string, unknown>;
    const keys = Object.keys(o).every((k) => k === "title" || k === "visibility");
    return keys && (o.title === undefined || isString(o.title, 500)) && (o.visibility === undefined || o.visibility === "private" || o.visibility === "team");
  },
  "app:openInBrowser": ([id]) => id === undefined || isString(id, 256),
  "api:call": ([method, path, opts, ...rest]) => rest.length === 0 && isAllowedApiCall(method, path) && isValidApiCallOptions(opts),
  "api:sync": (a) => a.length <= 2 && (a[0] === undefined || isString(a[0], 100)) && (a[1] === undefined || (Number.isSafeInteger(a[1]) && (a[1] as number) > 0)),
  "store:begin": (a) => a.length === 0,
  "store:persist": (a) => a.length === 2 && Number.isSafeInteger(a[0]) && (a[0] as number) > 0 && looksLikeStoreRequest(a[1]),
  "clipboard:writeText": (a) => a.length === 1 && looksLikeLink(a[0]),
  "clipboard:copySetup": (a) => a.length === 1 && isSetupCommandId(a[0]),
  "update:install": (a) => a.length === 0,
  "pill:get": (a) => a.length === 0,
  "pill:openMeeting": (a) => a.length === 0,
  "pill:dragStart": (a) => {
    const at = a[0] as { x?: unknown; y?: unknown } | null;
    return a.length === 1 && !!at && typeof at === "object" && Number.isFinite(at.x) && Number.isFinite(at.y);
  },
  "pill:dragEnd": (a) => a.length === 0,
  "selftest:run": (a) => a.length === 0,
  "selftest:stop": (a) => a.length === 0,
  "transcription:setKey": (a) => a.length === 1 && isString(a[0], MAX_API_KEY),
  "localModels:get": (a) => a.length === 0,
  "localModels:download": (a) => a.length === 1 && isModelId(a[0]),
  "localModels:cancel": (a) => a.length === 1 && isModelId(a[0]),
  "localModels:delete": (a) => a.length === 1 && isModelId(a[0]),
  "transcription:test": (a) => a.length === 0,
  "dictation:get": (a) => a.length === 0,
  "dictation:retry": (a) => a.length === 0,
  "dictation:dismiss": (a) => a.length === 0,
  "dictation:cancel": (a) => a.length === 0,
  "dictation:accessibility": (a) => a.length === 0,
  "dictation:requestAccessibility": (a) => a.length === 0,
  "dictation:copyLast": (a) => a.length === 0,
  "dictation:history": (a) => a.length === 0,
  "dictation:copy": (a) => a.length === 1 && isString(a[0], 64),
  "dictation:delete": (a) => a.length === 1 && isString(a[0], 64),
  "dictation:clearHistory": (a) => a.length === 0,
};

/** True when `args` are acceptable for `channel` (also exported for tests). */
export function validArgs(channel: InvokeChannel, args: unknown[]): boolean {
  if (!Object.hasOwn(validators, channel)) return false;
  return validators[channel](args);
}

