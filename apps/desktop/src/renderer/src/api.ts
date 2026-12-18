// /api/v1, typed with the contract, over the one allowlisted bridge call ("api:call"). Main adds
// the bearer and refreshes it; this file only shapes requests and names the query keys. The pages
// read meetings, folders and templates from the local copy (store/), which calls these in the background.

import { queryOptions } from "@tanstack/react-query";
import type { ApiCallOptions, ApiMethod } from "@shared/ipc";
import type {
  CreateFolderInput,
  EditNotesResponse,
  FileMeetingResponse,
  FinishMeetingResponse,
  FolderResponse,
  GetMeetingResponse,
  ListFoldersResponse,
  ListMeetingsQuery,
  ListMeetingsResponse,
  ListTemplatesResponse,
  MeResponse,
  OkResponse,
  PatchMeetingInput,
  PatchMeetingResponse,
  SaveJottingsResponse,
  SaveTemplateInput,
  SearchResponse,
  SettingsResponse,
  ShareLinkResponse,
  SyncResponse,
  TemplateResponse,
  UpdateFolderInput,
  UpdateSettingsInput,
  UpdateTemplateInput,
} from "@shared/contract";
import { cleanError } from "./errors";
import { bridge } from "./bridge";

const enc = encodeURIComponent;

type Call = <T>(method: ApiMethod, path: string, opts?: ApiCallOptions) => Promise<T>;

export { cleanError } from "./errors";

function listQuery(query: ListMeetingsQuery): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(query)) if (v !== undefined) out[k] = String(v);
  return out;
}

/**
 * The calls, made in the name of one of the window's stores (`session`, main's number for it):
 * main refuses them once that store's sign-in is over, so a request that was waiting when someone
 * else signed in is never sent with the new person's sign-in. Without a number, nothing is checked.
 */
export function apiFor(session?: Promise<number>) {
  const call: Call = async (method, path, opts) => {
    try {
      const number = await session;
      return (await bridge["api:call"](method, `api/v1/${path}`, number === undefined ? opts : { ...opts, session: number })) as never;
    } catch (error) {
      throw new Error(cleanError(error));
    }
  };
  return {
    /** Everything the local copy holds, in one answer; null from a Scribe without the route (store/sync.ts). */
    sync: async (have?: string): Promise<SyncResponse | null> => {
      try {
        return (await bridge["api:sync"](have, await session)) as SyncResponse | null;
      } catch (error) {
        throw new Error(cleanError(error));
      }
    },
    me: () => call<MeResponse>("GET", "me"),
    settings: () => call<SettingsResponse>("GET", "settings"),
    updateSettings: (body: UpdateSettingsInput) => call<SettingsResponse>("PATCH", "settings", { body }),

    search: (q: string, cursor?: string, limit = 20) =>
      call<SearchResponse>("GET", "search", { query: { q, limit: String(limit), ...(cursor ? { cursor } : {}) } }),
    meetings: (query: ListMeetingsQuery = {}) => call<ListMeetingsResponse>("GET", "meetings", { query: listQuery(query) }),
    meeting: (id: string) => call<GetMeetingResponse>("GET", `meetings/${enc(id)}`),
    patchMeeting: (id: string, body: PatchMeetingInput) => call<PatchMeetingResponse>("PATCH", `meetings/${enc(id)}`, { body }),
    deleteMeeting: (id: string) => call<OkResponse>("DELETE", `meetings/${enc(id)}`),
    saveJottings: (id: string, markdown: string, updatedAt: string) =>
      call<SaveJottingsResponse>("PUT", `meetings/${enc(id)}/jottings`, { body: { markdown, updatedAt } }),
    finishMeeting: (id: string) => call<FinishMeetingResponse>("POST", `meetings/${enc(id)}/finish`),
    editNotes: (id: string, markdown: string) => call<EditNotesResponse>("PUT", `meetings/${enc(id)}/notes`, { body: { markdown } }),
    createShareLink: (id: string) => call<ShareLinkResponse>("POST", `meetings/${enc(id)}/share`),
    revokeShareLink: (id: string, linkId: string) => call<OkResponse>("DELETE", `meetings/${enc(id)}/share/${enc(linkId)}`),

    folders: () => call<ListFoldersResponse>("GET", "folders"),
    createFolder: (body: CreateFolderInput) => call<FolderResponse>("POST", "folders", { body }),
    updateFolder: (id: string, body: UpdateFolderInput) => call<FolderResponse>("PATCH", `folders/${enc(id)}`, { body }),
    deleteFolder: (id: string) => call<OkResponse>("DELETE", `folders/${enc(id)}`),
    fileMeeting: (folderId: string, meetingId: string) =>
      call<FileMeetingResponse>("PUT", `folders/${enc(folderId)}/meetings/${enc(meetingId)}`),
    unfileMeeting: (folderId: string, meetingId: string) =>
      call<OkResponse>("DELETE", `folders/${enc(folderId)}/meetings/${enc(meetingId)}`),

    templates: () => call<ListTemplatesResponse>("GET", "templates"),
    createTemplate: (body: SaveTemplateInput) => call<TemplateResponse>("POST", "templates", { body }),
    updateTemplate: (id: string, body: UpdateTemplateInput) => call<TemplateResponse>("PATCH", `templates/${enc(id)}`, { body }),
    deleteTemplate: (id: string) => call<OkResponse>("DELETE", `templates/${enc(id)}`),
    duplicateTemplate: (id: string) => call<TemplateResponse>("POST", `templates/${enc(id)}/duplicate`),
  };
}

export type Api = ReturnType<typeof apiFor>;

/** For what belongs to no store (who is signed in). The pages' own calls go through `useRemote()`. */
export const api = apiFor();

/**
 * Who is signed in (the account menu, the team's name, Settings). Asked once and again when the
 * window comes back to the front (a calendar connected in the browser shows then): never because a
 * page was opened.
 */
export const meOptions = queryOptions({
  queryKey: ["me"],
  queryFn: () => api.me(),
  staleTime: Infinity,
  refetchOnWindowFocus: "always",
});

/** Query keys. Meetings, folders and templates are read from the local copy (store/), not from queries. */
export const keys = {
  /** The background sync of the local copy: invalidate it to sync now. */
  sync: ["sync"] as const,
  /** The fetch that refreshes one meeting's page in the local copy. */
  meeting: (id: string) => ["meeting", id] as const,
  search: (q: string) => ["search", q] as const,
};
