// The local copy for the pages: one store while signed in, a sync that runs in the background, and
// hooks that read the tables. A page draws from here at once; the network only brings it up to date.

import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { eq, useLiveQuery } from "@tanstack/react-db";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { FolderWithCount, MeetingDetail, Template } from "@shared/contract";
import type { Loadable } from "@every-app/desktop-ui";
import { apiFor, cleanError, keys, type Api } from "../api";
import { edits, type Edits } from "./edits";
import { openStore } from "./open";
import { fetchDetail, refreshDetails, syncEvery, syncOnce, withNotepad } from "./sync";
import type { Store, StoredMeeting } from "./tables";

/** After an edit or a recording: sync soon, once for a burst of them. */
const KICK_DELAY_MS = 500;
/** While a meeting records or its notes are written, look at its page again this often. */
const BUSY_EVERY_MS = 4000;

interface Opened {
  store: Store;
  /** Scribe, asked in this store's name: main refuses the calls once its sign-in is over. */
  remote: Api;
  edit: Edits;
}

interface Local extends Opened {
  /** Why the last sync failed, while it has. */
  syncError: string | null;
}

const LocalContext = createContext<Local | null>(null);

/**
 * Mounted for one sign-in (Root keys it by the Scribe and the sign-in): a new sign-in gets a new,
 * empty store, and leaving drops everything held in memory for the last one. Main deletes the file
 * at the same moments and refuses a closed store's late writes (src/main/localStore).
 */
export function LocalCopy({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  const client = useQueryClient();
  const [local, setLocal] = useState<Opened | null>(null);
  // Set when the file's pages couldn't be read: the run goes on in memory, as the same sign-in.
  const [inMemory, setInMemory] = useState<{ session: Promise<number>; remote: Api } | null>(null);
  useEffect(() => {
    let left = false;
    let opened: Store | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void openStore(inMemory?.session).then(({ store, session }) => {
      if (left) return void store.dispose();
      opened = store;
      // One `remote` for both stores: a notepad's unsaved text is kept for the sign-in whose
      // `saveJottings` this is (unsavedJottings.ts), and it is the same sign-in.
      const remote = inMemory?.remote ?? apiFor(session);
      // The file's pages can't be read: the run goes on in memory. Nothing shows this store from
      // that render on (also when it failed before it was ever shown), and the cleanup closes it.
      if (!inMemory) {
        void store.pagesUnreadable().then((unreadable) => {
          if (!unreadable || left) return;
          setLocal(null);
          setInMemory({ session, remote });
        });
      }
      store.kick = () => {
        if (left) return;
        clearTimeout(timer);
        timer = setTimeout(() => void client.invalidateQueries({ queryKey: keys.sync }), KICK_DELAY_MS);
      };
      setLocal({ store, remote, edit: edits(store, remote) });
    });
    return () => {
      left = true;
      clearTimeout(timer);
      setLocal(null);
      void opened?.dispose();
      client.clear();
    };
  }, [client, inMemory]);
  if (!local) return fallback;
  return <Synced local={local}>{children}</Synced>;
}

const away = () => document.visibilityState !== "visible" || !document.hasFocus();

function syncOptions({ store, remote }: Opened) {
  return queryOptions({
    queryKey: keys.sync,
    queryFn: async () => {
      const outcome = await syncOnce(store, remote);
      // Not waited for: the lists are right already, the pages follow.
      void refreshDetails(store, remote).catch(() => {});
      return outcome;
    },
    // Never fresh: a window brought back to the front syncs at once (main.tsx tells TanStack Query
    // about focus), and that answer is also what moves the timer from the slow one to the fast one.
    // A Scribe without GET /sync is asked list by list: less often.
    refetchInterval: (query) => syncEvery(away() || store.legacy, query.state.status === "error"),
    // Closed to the menu bar, the copy still follows, so the window opens up to date.
    refetchIntervalInBackground: true,
  });
}

/** The one place the sync runs from. Pages read its state; opening one never starts a sync. */
function Synced({ local, children }: { local: Opened; children: ReactNode }) {
  const sync = useQuery(syncOptions(local));
  const syncError = sync.isError ? cleanError(sync.error) : null;
  const value = useMemo(() => ({ ...local, syncError }), [local, syncError]);
  return <LocalContext.Provider value={value}>{children}</LocalContext.Provider>;
}

function useLocal(): Local {
  const local = useContext(LocalContext);
  if (!local) throw new Error("The local copy is read inside <LocalCopy> only.");
  return local;
}

export const useStore = (): Store => useLocal().store;
/** Scribe, for this sign-in: what a page asks the backend directly (search, a notepad save). */
export const useRemote = (): Api => useLocal().remote;
/** The changes a page can make (store/edits.ts): shown at once, put back if Scribe refuses. */
export const useEdits = (): Edits => useLocal().edit;

/** Scribe's id for the person signed in, once a sync has said. */
export function useViewerId(): string | undefined {
  const store = useStore();
  const { data } = useLiveQuery((q) => q.from({ m: store.meta }).where(({ m }) => eq(m.key, "viewerId")));
  return data[0]?.value;
}

/** Sync now (a Retry button, coming back online). */
export function useSyncNow(): () => void {
  const client = useQueryClient();
  return () => void client.invalidateQueries({ queryKey: keys.sync });
}

type Status = { status: "loading" } | { status: "error"; message: string } | { status: "ready" };

/** Whether the lists can be drawn: yes once a whole copy has landed, on this run or an earlier one. */
function useStatus(): Status {
  const { store, syncError } = useLocal();
  const { data: synced } = useLiveQuery((q) => q.from({ m: store.meta }).where(({ m }) => eq(m.key, "syncedAt")));
  if (synced.length > 0) return { status: "ready" };
  if (syncError !== null) return { status: "error", message: syncError };
  return { status: "loading" };
}

function loaded<T>(status: Status, data: T): Loadable<T> {
  return status.status === "ready" ? { status: "ready", data } : status;
}

/** Every meeting you can read, newest first. */
export function useMeetings(): Loadable<StoredMeeting[]> {
  const store = useStore();
  const { data } = useLiveQuery(store.newestFirst);
  return loaded(useStatus(), data);
}

/** Some of them: the same list, filtered here instead of asked for again. */
export function useMeetingsWhere(keep: (meeting: StoredMeeting) => boolean, limit?: number): Loadable<StoredMeeting[]> {
  const all = useMeetings();
  return useMemo(
    () => (all.status === "ready" ? { status: "ready", data: all.data.filter(keep).slice(0, limit) } : all),
    // `keep` is written inline by the pages: its inputs are in `deps`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [all, limit, keep],
  );
}

/** The folders in the server's order, each with how many of your meetings are in it now. */
export function useFolders(): Loadable<FolderWithCount[]> {
  const store = useStore();
  const { data: folders } = useLiveQuery((q) => q.from({ f: store.folders }).orderBy(({ f }) => f.position, "asc"));
  const { data: meetings } = useLiveQuery(store.newestFirst);
  const status = useStatus();
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const meeting of meetings) for (const id of meeting.folderIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    return loaded(
      status,
      folders.map(({ id, name, space, defaultTemplateId }) => ({ id, name, space, defaultTemplateId, meetingCount: counts.get(id) ?? 0 })),
    );
  }, [folders, meetings, status]);
}

export function useTemplates(): Loadable<{ templates: Template[]; defaultTemplateId: string }> {
  const store = useStore();
  const { data: templates } = useLiveQuery((q) => q.from({ t: store.templates }).orderBy(({ t }) => t.position, "asc"));
  const { data: chosen } = useLiveQuery((q) => q.from({ m: store.meta }).where(({ m }) => eq(m.key, "defaultTemplateId")));
  const status = useStatus();
  const defaultTemplateId = chosen[0]?.value ?? "general";
  return useMemo(() => loaded(status, { templates, defaultTemplateId }), [status, templates, defaultTemplateId]);
}

const busy = (meeting: MeetingDetail | undefined) => meeting?.status === "recording" || meeting?.status === "processing";

/**
 * One meeting's page: what the copy holds, at once. A stored page whose version is the one the last
 * sync gave its row is the server's page, so nothing is fetched to show it; otherwise (never
 * stored, changed since, or a Scribe that gives no versions) a fetch brings it up to date, every
 * few seconds while it records or its notes are written. `meeting` is undefined until the copy has it.
 */
export function useMeeting(id: string) {
  const { store, remote } = useLocal();
  const { data: stored, isLoading } = useLiveQuery((q) => q.from({ d: store.details }).where(({ d }) => eq(d.id, id)));
  const { data: rows, isLoading: rowLoading } = useLiveQuery((q) => q.from({ m: store.meetings }).where(({ m }) => eq(m.id, id)));
  const { data: folders } = useLiveQuery((q) => q.from({ f: store.folders }));
  // With the notepad text Scribe last took, should its write to the page still wait its turn.
  const detail = useMemo(() => stored[0] && withNotepad(store, stored[0].meeting), [store, stored]);
  const row = rows[0];
  const current = stored[0]?.version !== undefined && stored[0].version === row?.version;
  const fetch = useQuery({
    queryKey: keys.meeting(id),
    queryFn: async () => {
      await fetchDetail(store, remote, id);
      return true;
    },
    // Not before the copy has answered: a first render without it would always fetch.
    enabled: !isLoading && !rowLoading && (!current || busy(detail)),
    refetchInterval: busy(detail) ? BUSY_EVERY_MS : false,
  });
  // The page was fetched and has left the copy since (a sync found the meeting deleted, or no
  // longer shared): ask once more, so the page says so instead of waiting for nothing.
  const lost = !detail && !isLoading && fetch.isSuccess && !fetch.isFetching;
  const { refetch } = fetch;
  useEffect(() => {
    if (lost) void refetch();
  }, [lost, refetch]);
  // The folders are read off the lists, so filing and renaming show here at once.
  const meeting = useMemo<MeetingDetail | undefined>(() => {
    if (!detail) return undefined;
    if (!row) return detail;
    const named = new Map(folders.map((folder) => [folder.id, folder]));
    return {
      ...detail,
      folders: row.folderIds.flatMap((folderId) => {
        const folder = named.get(folderId);
        return folder ? [{ id: folder.id, name: folder.name, space: folder.space }] : [];
      }),
    };
  }, [detail, row, folders]);
  return {
    meeting,
    /** Nothing to show yet: the copy is still loading, or a fetch is on its way. */
    pending: !meeting && (isLoading || fetch.isPending || fetch.isFetching || lost),
    error: fetch.isError ? fetch.error : null,
    refetch: () => void refetch(),
  };
}
