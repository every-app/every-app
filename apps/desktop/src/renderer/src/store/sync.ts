// Keeping the local copy equal to Scribe's, in the background: one GET /api/v1/sync per pass (the
// lists one by one for a Scribe from before that route), then each meeting's page where its
// version moved. Bridge-free and React-free, for the tests.

import type {
  ListFoldersResponse,
  ListMeetingsQuery,
  ListMeetingsResponse,
  ListTemplatesResponse,
  MeetingDetail,
  MeResponse,
  SyncResponse,
} from "@shared/contract";
import { cleanError } from "../errors";
import { put, reconcile, write, writeNow, type Store, type StoredMeeting } from "./tables";

/** What the sync asks of Scribe: the app's `api` (api.ts), or a fake in the tests. */
export interface Remote {
  /** Null from a Scribe without the route. */
  sync(have?: string): Promise<SyncResponse | null>;
  me(): Promise<MeResponse>;
  meetings(query?: ListMeetingsQuery): Promise<ListMeetingsResponse>;
  folders(): Promise<ListFoldersResponse>;
  templates(): Promise<ListTemplatesResponse>;
  meeting(id: string): Promise<{ meeting: MeetingDetail }>;
}

/** The newest meetings' pages are kept ready; an older one is fetched when it is opened. */
export const KEPT_READY = 100;
/** Past this many stored pages, the ones outside the newest that were fetched longest ago go. */
export const DETAILS_KEPT = 300;
const PAGE = 200;

interface Snapshot {
  version?: string;
  viewerId: string;
  meetings: StoredMeeting[];
  folders: ListFoldersResponse["folders"];
  templates: ListTemplatesResponse["templates"];
  defaultTemplateId: string;
}

export type SyncOutcome = "applied" | "unchanged" | "busy";

/** With the window in front, how often to ask Scribe what changed; behind or hidden, less often. */
const SYNC_EVERY_MS = 5_000;
const SYNC_EVERY_AWAY_MS = 5 * 60_000;
/** In front while the last sync failed: a Scribe that is down isn't asked every few seconds by every Mac. */
const SYNC_EVERY_FAILING_MS = 60_000;

/** How long until the next sync. `seldom`: the window is behind or hidden, or Scribe has no GET /sync. */
export function syncEvery(seldom: boolean, failing: boolean): number {
  if (seldom) return SYNC_EVERY_AWAY_MS;
  return failing ? SYNC_EVERY_FAILING_MS : SYNC_EVERY_MS;
}

/** One pass. "busy": edits kept landing while it asked, so nothing was applied this time. */
export async function syncOnce(store: Store, remote: Remote, now: () => number = Date.now): Promise<SyncOutcome> {
  for (let attempt = 0; attempt < 3 && !store.disposed; attempt++) {
    await store.settled();
    const epoch = store.epoch;
    const have = store.have?.epoch === epoch ? store.have.version : undefined;
    const asked = ++store.asked;
    const answer = await remote.sync(have);
    const snapshot = answer === null ? await legacySnapshot(remote) : "unchanged" in answer ? null : fromSync(answer);
    // The copy was closed (signed out, or someone else signed in): the answer is nobody's here.
    if (store.disposed) break;
    store.legacy = answer === null;
    // An edit was made here while this was on its way: it may not be in the answer. Or a sync that
    // asked after this one was answered first: this answer is the older of the two, and would put
    // back what that one took away. Either way it is dropped and asked for again.
    const fresh = () => !store.disposed && store.epoch === epoch && store.pending === 0 && store.answered < asked;
    if (!fresh()) continue;
    if (!snapshot) {
      // "Unchanged" from the version this asked with. Another sync has given the copy a different
      // one since (and Scribe is back at the old one): the copy isn't what Scribe has, so ask again.
      // Looked at in turn, behind an answer that is still being stored.
      const still = await store.turn(async () => {
        if (!fresh() || (store.have?.epoch === store.epoch ? store.have.version : undefined) !== have) return false;
        store.answered = asked;
        return true;
      });
      if (!still) continue;
      return "unchanged";
    }
    if (await applySnapshot(store, snapshot, now(), fresh, asked)) return "applied";
  }
  return "busy";
}

function fromSync(answer: Exclude<SyncResponse, { unchanged: true }>): Snapshot {
  return {
    version: answer.version,
    viewerId: answer.viewer.id,
    meetings: answer.meetings,
    folders: answer.folders,
    templates: answer.templates,
    defaultTemplateId: answer.settings.defaultTemplateId,
  };
}

/** The same answer from the routes every Scribe has. No versions: pages are refreshed when opened. */
async function legacySnapshot(remote: Remote): Promise<Snapshot> {
  const [me, rows, { folders }, templates] = await Promise.all([remote.me(), everyMeeting(remote), remote.folders(), remote.templates()]);
  const folderIds = new Map<string, string[]>();
  for (const folder of folders) {
    if (folder.meetingCount === 0) continue;
    for (const meeting of await everyMeeting(remote, { folderId: folder.id })) {
      const list = folderIds.get(meeting.id);
      if (list) list.push(folder.id);
      else folderIds.set(meeting.id, [folder.id]);
    }
  }
  return {
    viewerId: me.user.id,
    meetings: rows.map((row) => ({ ...row, folderIds: folderIds.get(row.id) ?? [] })),
    folders,
    templates: templates.templates,
    defaultTemplateId: templates.defaultTemplateId,
  };
}

async function everyMeeting(remote: Remote, query: ListMeetingsQuery = {}) {
  const out: ListMeetingsResponse["meetings"] = [];
  let cursor: string | undefined;
  do {
    const page = await remote.meetings({ ...query, limit: PAGE, ...(cursor ? { cursor } : {}) });
    out.push(...page.meetings);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return out;
}

/** False when an edit was made here before its turn came (`fresh`): nothing was applied. */
async function applySnapshot(store: Store, snapshot: Snapshot, at: number, fresh: () => boolean, asked: number): Promise<boolean> {
  const { meetings, folders, templates, details, meta } = store;
  const all = [meetings, folders, templates, details, meta];
  // The pages load after the lists (tables.ts). Wait for them: a page that isn't in memory yet
  // can't be seen below, and would stay after its meeting is gone.
  await details.preload().catch(() => {});
  return store.turn(async () => {
    if (!fresh()) return false;
    // Someone else's copy (another account on the same Scribe): none of it is shown or kept.
    const owner = store.metaOf("viewerId");
    if (owner !== undefined && owner !== snapshot.viewerId) {
      await writeNow(all, () => {
        for (const table of all) for (const key of [...table.keys()]) table.delete(key);
      });
    }
    await writeNow(all, () => applyRows(store, snapshot, at));
    store.have = snapshot.version ? { version: snapshot.version, epoch: store.epoch } : undefined;
    store.answered = Math.max(store.answered, asked);
    return true;
  });
}

function applyRows(store: Store, snapshot: Snapshot, at: number): void {
  const { meetings, folders, templates, details, meta } = store;
  const ids = new Set(snapshot.meetings.map((meeting) => meeting.id));
    reconcile(meetings, snapshot.meetings);
    reconcile(
      folders,
      snapshot.folders.map(({ id, name, space, defaultTemplateId }, position) => ({ id, name, space, defaultTemplateId, position })),
    );
    reconcile(
      templates,
      snapshot.templates.map((template, position) => ({ ...template, position })),
    );
    // A meeting that is gone (deleted, or no longer shared with you) takes its page with it.
    for (const key of [...details.keys()]) if (!ids.has(key)) details.delete(key);
    put(meta, { key: "viewerId", value: snapshot.viewerId });
    put(meta, { key: "defaultTemplateId", value: snapshot.defaultTemplateId });
    if (store.metaOf("syncedAt") === undefined) put(meta, { key: "syncedAt", value: String(at) });
}

/** Scribe's answer for a meeting that was deleted or isn't yours to read (a 404's `error`). */
export const isGone = (error: unknown): boolean => cleanError(error) === "not_found";
const gone = () => new Error("not_found");

/** Of two saved notepads, the one typed last (Scribe keeps the newest too). */
export function newest<T extends { updatedAt: string }>(a: T | null | undefined, b: T | null): T | null {
  return a && (!b || a.updatedAt > b.updatedAt) ? a : b;
}

/**
 * A stored page with the notepad text Scribe last took, when the page doesn't have it yet (its
 * write is still waiting its turn). The same object when it does.
 */
export function withNotepad(store: Store, meeting: MeetingDetail): MeetingDetail {
  const jottings = newest(store.notepads.get(meeting.id), meeting.jottings);
  return jottings === meeting.jottings ? meeting : { ...meeting, jottings };
}

function rowOf(meeting: MeetingDetail, have: StoredMeeting | undefined): StoredMeeting {
  const { id, title, startsAt, endsAt, status, visibility, ownerUserId, ownerEmail, attendeeCount, mine } = meeting;
  return {
    id,
    title,
    startsAt,
    endsAt,
    status,
    visibility,
    ownerUserId,
    ownerEmail,
    attendeeCount,
    mine,
    folderIds: meeting.folders.map((folder) => folder.id),
    ...(have?.version === undefined ? {} : { version: have.version }),
  };
}

/**
 * Store a meeting's page as the server just answered it, and its row in the lists with it. Inside a
 * `write` or a turn only. The notepad is the exception: an answer that was on its way while a save
 * landed carries the older text, so the one typed last stays, also when the page wasn't stored yet.
 */
export function setDetail(store: Store, meeting: MeetingDetail, version: string | undefined, at: number): void {
  const jottings = newest(store.notepads.get(meeting.id), newest(store.details.get(meeting.id)?.meeting.jottings, meeting.jottings));
  put(store.details, { id: meeting.id, meeting: { ...meeting, jottings }, fetchedAt: at, ...(version === undefined ? {} : { version }) });
  put(store.meetings, rowOf(meeting, store.meetings.get(meeting.id)));
}

/**
 * Fetch one meeting's page into the copy. This throws when the meeting is gone (it leaves the
 * copy), and when the copy was closed while the answer was on its way (it is kept nowhere).
 */
export async function fetchDetail(store: Store, remote: Pick<Remote, "meeting">, id: string, now: () => number = Date.now): Promise<void> {
  const closed = () => new Error("The local copy was closed.");
  for (let attempt = 0; attempt < 3; attempt++) {
    const last = attempt === 2;
    const epoch = store.epoch;
    const listed = store.meetings.get(id);
    const version = listed?.version;
    // What happened here since the question was asked, read when the answer has its turn: an edit
    // (the answer may predate it), or a sync that gave the meeting another version.
    const overtaken = () => store.epoch !== epoch || store.pending > 0 || store.meetings.get(id)?.version !== version;
    let answer: { meeting: MeetingDetail } | undefined;
    let failure: unknown;
    try {
      answer = await remote.meeting(id);
    } catch (error) {
      if (!isGone(error) || store.disposed) throw error;
      failure = error;
    }
    const meeting = answer?.meeting;
    const outcome = await store.turn(async (): Promise<"stored" | "again" | "gone" | "closed"> => {
      if (store.disposed) return "closed";
      const current = store.meetings.get(id);
      if (!meeting) {
        // The next sync is a whole one: it says whether the meeting is there, whatever this said.
        store.have = undefined;
        store.kick();
        // "Gone" from before a sync that listed it again (shared with you again): ask once more
        // rather than take away a row that the sync would then never put back.
        if (!last && current && current.version !== version) return "again";
        await writeNow([store.details, store.meetings], () => {
          if (store.details.has(id)) store.details.delete(id);
          if (store.meetings.has(id)) store.meetings.delete(id);
        });
        return "gone";
      }
      if (!current) {
        store.have = undefined;
        store.kick();
        // It left the lists while this was on its way (deleted, or no longer shared): the answer
        // is older than that, and putting it back would leave a meeting nothing takes away again.
        if (listed) return "gone";
      }
      const stale = overtaken();
      // Ask again rather than undo an edit on screen or keep an old page under a new version.
      if (stale && !last) return "again";
      // The third answer in a row that was overtaken: a meeting with no page yet gets this one,
      // without a version, so the pass after the next sync fetches it once more. A stored page
      // stays as it is.
      if (stale && store.details.has(id)) return "stored";
      await writeNow([store.details, store.meetings], () => setDetail(store, meeting, stale ? undefined : version, now()));
      return "stored";
    });
    if (outcome === "stored") return;
    if (outcome === "closed") throw closed();
    if (outcome === "gone") throw failure ?? gone();
    await store.settled();
  }
}

/** Which pages to fetch now: the newest meetings' that are missing or whose version moved. */
export function staleDetails(store: Store, limit = KEPT_READY): string[] {
  const out: string[] = [];
  for (const row of store.newestFirst.toArray.slice(0, limit)) {
    const have = store.details.get(row.id);
    if (!have || (row.version !== undefined && have.version !== row.version)) out.push(row.id);
  }
  return out;
}

const fetching = new WeakSet<Store>();

/**
 * After a sync: bring the newest meetings' pages up to date, two at a time, so opening one never
 * waits. Stops at the first failure (offline: the next pass tries again).
 */
export async function refreshDetails(store: Store, remote: Remote, now: () => number = Date.now): Promise<number> {
  if (fetching.has(store)) return 0;
  fetching.add(store);
  let done = 0;
  try {
    await store.details.preload();
    const queue = staleDetails(store);
    let failed = false;
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined && !failed && !store.disposed; id = queue.shift()) {
        try {
          await fetchDetail(store, remote, id, now);
          done++;
        } catch (error) {
          if (!isGone(error)) failed = true;
        }
      }
    };
    await Promise.all([worker(), worker()]);
    if (!store.disposed) await trimDetails(store);
  } finally {
    fetching.delete(store);
  }
  return done;
}

/** Keep the stored pages bounded: beyond DETAILS_KEPT, drop those fetched longest ago outside the newest. */
async function trimDetails(store: Store): Promise<void> {
  const extra = store.details.size - DETAILS_KEPT;
  if (extra <= 0) return;
  const newest = new Set(store.newestFirst.toArray.slice(0, KEPT_READY).map((row) => row.id));
  const old = store.details.toArray.filter((detail) => !newest.has(detail.id)).sort((a, b) => a.fetchedAt - b.fetchedAt);
  await write(store, [store.details], () => {
    for (const detail of old.slice(0, extra)) if (store.details.has(detail.id)) store.details.delete(detail.id);
  });
}
