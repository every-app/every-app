// The window's local copy (src/renderer/src/store): the sync, the pages kept ready, and the edits
// that show before the server answers. In memory here; local-store.test.ts covers the disk.

import { describe, expect, it } from "vitest";
import type { FolderWithCount, Jottings, MeetingDetail, SyncMeetingRow, SyncResponse, Template } from "@shared/contract";
import { edits, type RemoteEdits } from "../src/renderer/src/store/edits";
import { memoryTables } from "../src/renderer/src/store/persisted";
import { DETAILS_KEPT, fetchDetail, KEPT_READY, refreshDetails, staleDetails, syncEvery, syncOnce, withNotepad, type Remote } from "../src/renderer/src/store/sync";
import { plain, Store, type MakeTable } from "../src/renderer/src/store/tables";

let stores = 0;
/** Each store its own tables: TanStack DB keeps collections apart by id. */
function newStore(): Store {
  const n = stores++;
  const make: MakeTable = (id, getKey) => memoryTables(`${id}-${n}`, getKey);
  return new Store(make);
}

const row = (id: string, over: Partial<SyncMeetingRow> = {}): SyncMeetingRow => ({
  id,
  title: `Meeting ${id}`,
  startsAt: `2026-12-${id.padStart(2, "0")}T10:00:00.000Z`,
  endsAt: null,
  status: "done",
  visibility: "private",
  ownerUserId: "u1",
  ownerEmail: "me@example.com",
  attendeeCount: 0,
  mine: true,
  folderIds: [],
  version: "v1",
  ...over,
});

const folder = (id: string, space: "private" | "team" = "private"): FolderWithCount => ({
  id,
  name: `Folder ${id}`,
  space,
  defaultTemplateId: null,
  meetingCount: 0,
});

const general: Template = { id: "general", name: "General", instructions: "", builtIn: true, visibility: "team", mine: false };

/** A Scribe in memory: what the sync and the edits talk to. */
class FakeScribe implements Remote, RemoteEdits {
  viewerId = "u1";
  rows: SyncMeetingRow[] = [];
  folderList: FolderWithCount[] = [];
  templateList: Template[] = [general];
  defaultTemplateId = "general";
  /** No /sync route, as a Scribe from before it. */
  old = false;
  calls: string[] = [];
  /** Set to refuse the next write. */
  refuse: string | undefined;
  /** Called while a request is on its way (to make an edit land in the middle). */
  during: (() => void | Promise<void>) | undefined;
  offline = false;
  /** The notepads the server holds, by meeting. */
  notepads: Record<string, Jottings> = {};

  private version(): string {
    return JSON.stringify([this.viewerId, this.rows, this.folderList, this.templateList, this.defaultTemplateId]);
  }
  private async gate(call: string): Promise<void> {
    this.calls.push(call);
    if (this.offline) throw new Error("offline");
    const during = this.during;
    this.during = undefined;
    await during?.();
  }
  private async write(call: string): Promise<void> {
    // The answer is never there in the same tick as the click.
    await new Promise((resolve) => setTimeout(resolve, 0));
    this.calls.push(call);
    const refuse = this.refuse;
    this.refuse = undefined;
    if (refuse) throw new Error(refuse);
  }
  detail(id: string): MeetingDetail {
    const found = this.rows.find((r) => r.id === id);
    if (!found) throw new Error("not_found");
    const { folderIds, version: _version, ...meeting } = found;
    return {
      ...meeting,
      attendees: [],
      folders: folderIds.map((f) => ({ id: f, name: `Folder ${f}`, space: this.folderList.find((x) => x.id === f)?.space ?? "private" })),
      template: { id: "general", name: "General", chosen: false },
      segments: [{ seq: 0, startedMs: 0, endedMs: 1000, speaker: "me", text: `said in ${id}` }],
      notes: { markdown: `notes of ${id}`, model: "m", generatedAt: "2026-12-01T00:00:00.000Z", editedAt: null },
      jottings: this.notepads[id] ?? null,
      shareLinks: [],
    };
  }

  async sync(have?: string): Promise<SyncResponse | null> {
    const version = this.version();
    const snapshot = structuredClone({
      version,
      viewer: { id: this.viewerId },
      meetings: this.rows,
      folders: this.folderList,
      templates: this.templateList,
      settings: { defaultTemplateId: this.defaultTemplateId },
    });
    await this.gate(`sync ${have === undefined ? "all" : "have"}`);
    if (this.old) return null;
    return have === version ? { version, unchanged: true } : snapshot;
  }
  async me() {
    await this.gate("me");
    return {
      user: { id: this.viewerId, email: "me@example.com", orgName: null },
      calendar: { available: false as const },
      google: { connected: false, connectUrl: null },
    };
  }
  async meetings(query: { folderId?: string; limit?: number; cursor?: string } = {}) {
    await this.gate(`meetings ${query.folderId ?? "all"} ${query.cursor ?? "first"}`);
    const all = this.rows.filter((r) => !query.folderId || r.folderIds.includes(query.folderId)).map(({ folderIds: _f, version: _v, ...m }) => m);
    const from = query.cursor ? Number(query.cursor) : 0;
    const limit = query.limit ?? 50;
    return { meetings: all.slice(from, from + limit), nextCursor: from + limit < all.length ? String(from + limit) : null };
  }
  async folders() {
    await this.gate("folders");
    return { folders: this.folderList.map((f) => ({ ...f, meetingCount: this.rows.filter((r) => r.folderIds.includes(f.id)).length })) };
  }
  async templates() {
    await this.gate("templates");
    return { templates: this.templateList, defaultTemplateId: this.defaultTemplateId };
  }
  async meeting(id: string) {
    await this.gate(`meeting ${id}`);
    return { meeting: this.detail(id) };
  }

  private change(id: string, edit: (r: SyncMeetingRow) => void): void {
    const found = this.rows.find((r) => r.id === id);
    if (!found) throw new Error("not_found");
    edit(found);
    found.version = `${found.version}+`;
  }
  async patchMeeting(id: string, body: { title?: string; visibility?: "private" | "team" }) {
    await this.write(`patch ${id}`);
    this.change(id, (r) => Object.assign(r, body));
    return { meeting: this.detail(id), rewriting: false };
  }
  async deleteMeeting(id: string) {
    await this.write(`delete ${id}`);
    this.rows = this.rows.filter((r) => r.id !== id);
    return { ok: true as const };
  }
  async finishMeeting(id: string) {
    await this.write(`finish ${id}`);
    this.change(id, (r) => void (r.status = "processing"));
    const { folderIds: _f, version: _v, ...meeting } = this.rows.find((r) => r.id === id)!;
    return { meeting };
  }
  async editNotes(id: string, markdown: string) {
    await this.write(`notes ${id}`);
    return { notes: { markdown, model: "m", generatedAt: "2026-12-01T00:00:00.000Z", editedAt: "2026-12-02T00:00:00.000Z" } };
  }
  async createShareLink(id: string) {
    await this.write(`share ${id}`);
    return { link: { id: "link1", url: "https://scribe.example/s/link1" } };
  }
  async revokeShareLink(id: string, linkId: string) {
    await this.write(`revoke ${id} ${linkId}`);
    return { ok: true as const };
  }
  async createFolder(body: { name: string; space: "private" | "team" }) {
    await this.write("folder create");
    const made = { ...folder(`f${this.folderList.length + 1}`, body.space), name: body.name };
    this.folderList.push(made);
    return { folder: made };
  }
  async updateFolder(id: string, body: { name?: string; defaultTemplateId?: string | null }) {
    await this.write(`folder update ${id}`);
    const found = this.folderList.find((f) => f.id === id)!;
    Object.assign(found, body);
    return { folder: found };
  }
  async deleteFolder(id: string) {
    await this.write(`folder delete ${id}`);
    this.folderList = this.folderList.filter((f) => f.id !== id);
    for (const r of this.rows) r.folderIds = r.folderIds.filter((f) => f !== id);
    return { ok: true as const };
  }
  async fileMeeting(folderId: string, meetingId: string) {
    await this.write(`file ${meetingId} ${folderId}`);
    const team = this.folderList.find((f) => f.id === folderId)?.space === "team";
    let shared = false;
    this.change(meetingId, (r) => {
      r.folderIds.push(folderId);
      shared = team && r.visibility === "private";
      if (team) r.visibility = "team";
    });
    return { shared };
  }
  async unfileMeeting(folderId: string, meetingId: string) {
    await this.write(`unfile ${meetingId} ${folderId}`);
    this.change(meetingId, (r) => void (r.folderIds = r.folderIds.filter((f) => f !== folderId)));
    return { ok: true as const };
  }
  async createTemplate(body: { name: string; instructions: string; visibility: "private" | "team" }) {
    await this.write("template create");
    const made: Template = { id: `t${this.templateList.length}`, builtIn: false, mine: true, ...body };
    this.templateList.push(made);
    return { template: made };
  }
  async updateTemplate(id: string, body: Partial<Template>) {
    await this.write(`template update ${id}`);
    const found = this.templateList.find((t) => t.id === id)!;
    Object.assign(found, body);
    return { template: found };
  }
  async deleteTemplate(id: string) {
    await this.write(`template delete ${id}`);
    this.templateList = this.templateList.filter((t) => t.id !== id);
    return { ok: true as const };
  }
  async duplicateTemplate(id: string) {
    await this.write(`template duplicate ${id}`);
    const made: Template = { ...this.templateList.find((t) => t.id === id)!, id: `${id}-copy`, builtIn: false, mine: true };
    this.templateList.push(made);
    return { template: made };
  }
  async updateSettings(body: { defaultTemplateId?: string }) {
    await this.write("settings");
    if (body.defaultTemplateId) this.defaultTemplateId = body.defaultTemplateId;
    return { settings: { defaultTemplateId: this.defaultTemplateId } };
  }
}

const titles = (store: Store) => store.newestFirst.toArray.map((m) => m.title);

describe("the sync", () => {
  it("fills an empty copy, newest first, and then only asks whether anything changed", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("3"), row("1"), row("2", { folderIds: ["f1"] })];
    scribe.folderList = [folder("f1"), folder("f2", "team")];
    const store = newStore();
    await store.ready();
    expect(store.metaOf("syncedAt")).toBeUndefined();

    expect(await syncOnce(store, scribe, () => 1000)).toBe("applied");
    expect(titles(store)).toEqual(["Meeting 3", "Meeting 2", "Meeting 1"]);
    expect(store.folders.toArray.map((f) => [f.id, f.position])).toEqual([
      ["f1", 0],
      ["f2", 1],
    ]);
    expect(plain(store.meetings.get("2")!).folderIds).toEqual(["f1"]);
    expect(store.metaOf("defaultTemplateId")).toBe("general");
    expect(store.metaOf("syncedAt")).toBe("1000");

    expect(await syncOnce(store, scribe)).toBe("unchanged");
    expect(scribe.calls).toEqual(["sync all", "sync have"]);
  });

  it("takes changes and deletions, and drops the page of a meeting that is gone", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1"), row("2")];
    const store = newStore();
    await syncOnce(store, scribe);
    await fetchDetail(store, scribe, "1");
    await fetchDetail(store, scribe, "2");
    expect(store.details.size).toBe(2);

    scribe.rows = [row("2", { title: "Renamed elsewhere", version: "v2" })];
    expect(await syncOnce(store, scribe)).toBe("applied");
    expect(titles(store)).toEqual(["Renamed elsewhere"]);
    expect([...store.details.keys()]).toEqual(["2"]);
  });

  it("throws away a copy that belongs to someone else", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await syncOnce(store, scribe);
    await fetchDetail(store, scribe, "1");

    scribe.viewerId = "u2";
    scribe.rows = [row("9", { ownerUserId: "u2" })];
    await syncOnce(store, scribe);
    expect(titles(store)).toEqual(["Meeting 9"]);
    expect(store.details.size).toBe(0);
    expect(store.metaOf("viewerId")).toBe("u2");
  });

  it("asks an older Scribe for the lists one by one, page after page", async () => {
    const scribe = new FakeScribe();
    scribe.old = true;
    scribe.rows = Array.from({ length: 250 }, (_, i) => row(String(i + 1), { startsAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() }));
    scribe.rows[0]!.folderIds = ["f1"];
    scribe.folderList = [folder("f1"), folder("empty")];
    const store = newStore();

    expect(await syncOnce(store, scribe)).toBe("applied");
    expect(store.meetings.size).toBe(250);
    expect(plain(store.meetings.get("1")!)).toMatchObject({ folderIds: ["f1"] });
    expect(store.meetings.get("1")!.version).toBeUndefined();
    expect(store.legacy).toBe(true);
    expect(scribe.calls).toContain("meetings all 200");
    expect(scribe.calls).toContain("meetings f1 first");
    expect(scribe.calls).not.toContain("meetings empty first");
    expect(store.metaOf("viewerId")).toBe("u1");
  });

  it("drops an answer that an edit made here overtook, and asks again", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await syncOnce(store, scribe);
    const edit = edits(store, scribe);

    // The rename lands while the sync's answer (with the old title) is on its way.
    scribe.rows[0]!.version = "moved";
    scribe.during = () => edit.retitle("1", "Renamed here");
    expect(await syncOnce(store, scribe)).toBe("applied");
    expect(titles(store)).toEqual(["Renamed here"]);
  });

  it("drops an answer that a sync asked for later has overtaken, and asks again", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1"), row("2")];
    const store = newStore();
    await syncOnce(store, scribe);

    // Meeting 2 gets a new title, and the first sync's answer (asked for now) is held back.
    scribe.rows[1] = row("2", { title: "Soon private", version: "moved" });
    let letGo = () => {};
    scribe.during = () => new Promise<void>((resolve) => (letGo = resolve));
    const older = syncOnce(store, scribe);
    await Promise.resolve();
    // Its owner makes it private, and a second sync (the window came back online) is answered first.
    scribe.rows = [row("1")];
    expect(await syncOnce(store, scribe)).toBe("applied");
    expect(titles(store)).toEqual(["Meeting 1"]);
    // The first one's answer still lists the meeting: it must not put it back.
    letGo();
    expect(await older).toBe("unchanged");
    expect(titles(store)).toEqual(["Meeting 1"]);
    expect(scribe.calls.slice(1)).toEqual(["sync have", "sync have", "sync have"]);
  });

  it("asks again when Scribe says unchanged for a version the copy has left meanwhile", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await syncOnce(store, scribe);

    // Two syncs ask with the same version. For the first a meeting has just been shared...
    scribe.rows = [row("1"), row("2", { title: "Shared for a moment" })];
    let letGo = () => {};
    let second: Promise<string> | undefined;
    scribe.during = () => {
      // ...and it is taken back before the second asks: for that one nothing changed. Its answer
      // arrives after the first's has been stored.
      scribe.rows = [row("1")];
      scribe.during = () => new Promise<void>((resolve) => (letGo = resolve));
      second = syncOnce(store, scribe);
    };
    expect(await syncOnce(store, scribe)).toBe("applied");
    expect(titles(store)).toEqual(["Shared for a moment", "Meeting 1"]);
    letGo();
    expect(await second).toBe("applied");
    expect(titles(store)).toEqual(["Meeting 1"]);
  });

  it("stops at once, keeping nothing, when the copy was closed while it asked", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await store.ready();
    // Signed out, or someone else signed in, while the answer was on its way.
    scribe.during = () => store.dispose();
    expect(await syncOnce(store, scribe)).toBe("busy");
    expect(scribe.calls).toEqual(["sync all"]);
  });

  it("fails without touching the copy when Scribe can't be reached", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await syncOnce(store, scribe);
    scribe.offline = true;
    await expect(syncOnce(store, scribe)).rejects.toThrow("offline");
    expect(titles(store)).toEqual(["Meeting 1"]);
  });
});

describe("how often the sync runs", () => {
  it("every 5 s with the window in front, every minute while the last one failed, every 5 min behind or without GET /sync", () => {
    expect(syncEvery(false, false)).toBe(5_000);
    expect(syncEvery(false, true)).toBe(60_000);
    expect(syncEvery(true, false)).toBe(5 * 60_000);
    expect(syncEvery(true, true)).toBe(5 * 60_000);
  });
});

describe("the meeting pages kept ready", () => {
  it("fetches the pages that are missing or whose version moved, and no others", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1"), row("2"), row("3")];
    const store = newStore();
    await syncOnce(store, scribe);
    expect(staleDetails(store)).toEqual(["3", "2", "1"]);

    expect(await refreshDetails(store, scribe, () => 5)).toBe(3);
    expect(store.details.get("2")!.meeting.notes?.markdown).toBe("notes of 2");
    expect(store.details.get("2")!.version).toBe("v1");
    expect(staleDetails(store)).toEqual([]);

    scribe.rows[1]!.version = "v2";
    await syncOnce(store, scribe);
    expect(staleDetails(store)).toEqual(["2"]);
    scribe.calls = [];
    await refreshDetails(store, scribe);
    expect(scribe.calls).toEqual(["meeting 2"]);
  });

  it("stops at the first failure instead of trying every meeting", async () => {
    const scribe = new FakeScribe();
    scribe.rows = Array.from({ length: 20 }, (_, i) => row(String(i + 1)));
    const store = newStore();
    await syncOnce(store, scribe);
    scribe.offline = true;
    scribe.calls = [];
    expect(await refreshDetails(store, scribe)).toBe(0);
    expect(scribe.calls.length).toBeLessThanOrEqual(2);
  });

  it("a meeting that is gone leaves the copy when its page is asked for", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1"), row("2")];
    const store = newStore();
    await syncOnce(store, scribe);
    await fetchDetail(store, scribe, "1");
    scribe.rows = [row("2")];
    await expect(fetchDetail(store, scribe, "1")).rejects.toThrow("not_found");
    expect(store.meetings.has("1")).toBe(false);
    expect(store.details.has("1")).toBe(false);
  });

  it("a page opened for a meeting the lists don't have yet adds its row, and the next sync is a whole one", async () => {
    const scribe = new FakeScribe();
    const store = newStore();
    await syncOnce(store, scribe);
    expect(store.have).toBeDefined();
    scribe.rows = [row("7", { folderIds: ["f1"] })];
    await fetchDetail(store, scribe, "7");
    expect(plain(store.meetings.get("7")!)).toMatchObject({ title: "Meeting 7", folderIds: ["f1"] });
    // Deleted before any sync saw it: only a whole answer takes the row away again.
    scribe.rows = [];
    scribe.calls = [];
    expect(await syncOnce(store, scribe)).toBe("applied");
    expect(scribe.calls).toEqual(["sync all"]);
    expect(store.meetings.has("7")).toBe(false);
    expect(store.details.has("7")).toBe(false);
  });

  /** The page's answer is ready, and `then` happens before it arrives. */
  function whileAnswering(scribe: FakeScribe, then: () => Promise<unknown>): void {
    const meeting = scribe.meeting.bind(scribe);
    scribe.meeting = async (id) => {
      const answer = await meeting(id);
      scribe.meeting = meeting;
      await then();
      return answer;
    };
  }

  it("an answer that arrives after its meeting left the lists is not put back", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1"), row("2")];
    const store = newStore();
    await syncOnce(store, scribe);
    await fetchDetail(store, scribe, "1");

    // Unshared (or deleted) while its page was being fetched: a sync takes it out first.
    whileAnswering(scribe, async () => {
      scribe.rows = [row("2")];
      await syncOnce(store, scribe);
      expect(store.meetings.has("1")).toBe(false);
    });
    await expect(fetchDetail(store, scribe, "1")).rejects.toThrow("not_found");
    expect(store.meetings.has("1")).toBe(false);
    expect(store.details.has("1")).toBe(false);
    expect(store.have).toBeUndefined();
  });

  it("a late \"gone\" for a meeting that a sync has listed again doesn't take it away", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await syncOnce(store, scribe);
    await fetchDetail(store, scribe, "1");

    // Unshared when its page was asked for, shared again (and synced) before that answer arrives.
    const meeting = scribe.meeting.bind(scribe);
    scribe.meeting = async () => {
      scribe.meeting = meeting;
      scribe.calls.push("meeting 1 (gone)");
      scribe.rows = [row("1", { version: "v2" })];
      await syncOnce(store, scribe);
      throw new Error("not_found");
    };
    await fetchDetail(store, scribe, "1");
    expect(store.meetings.get("1")!.version).toBe("v2");
    expect(store.details.get("1")!.version).toBe("v2");
    // Whatever that answer meant, the next sync is a whole one.
    scribe.calls = [];
    await syncOnce(store, scribe);
    expect(scribe.calls).toEqual(["sync all"]);
  });

  it("an answer overtaken three times in a row never replaces a stored page, and fills a missing one for now", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1"), row("2")];
    const store = newStore();
    await syncOnce(store, scribe);
    await fetchDetail(store, scribe, "1");
    // Something is changed here every time a page's answer is on its way.
    const meeting = scribe.meeting.bind(scribe);
    scribe.meeting = async (id) => {
      const answer = await meeting(id);
      store.touch();
      return answer;
    };
    scribe.rows[0]!.title = "Older than what is on screen";
    await fetchDetail(store, scribe, "1");
    expect(store.details.get("1")!.meeting.title).toBe("Meeting 1");
    await fetchDetail(store, scribe, "2");
    expect(store.details.get("2")!.meeting.title).toBe("Meeting 2");
    // Kept without a version: the pass after the next sync fetches it again.
    expect(store.details.get("2")!.version).toBeUndefined();
    expect(staleDetails(store)).toContain("2");
  });

  it("an answer that arrives after the copy was closed is kept nowhere", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await syncOnce(store, scribe);
    whileAnswering(scribe, () => store.dispose());
    await expect(fetchDetail(store, scribe, "1")).rejects.toThrow("The local copy was closed.");
  });

  it("asks again when the meeting got a new version while its page was fetched", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await syncOnce(store, scribe);
    whileAnswering(scribe, async () => {
      scribe.rows[0]!.title = "Renamed elsewhere";
      scribe.rows[0]!.version = "v2";
      await syncOnce(store, scribe);
    });
    await fetchDetail(store, scribe, "1");
    expect(scribe.calls.filter((call) => call === "meeting 1")).toHaveLength(2);
    expect(store.details.get("1")).toMatchObject({ version: "v2", meeting: { title: "Renamed elsewhere" } });
    expect(staleDetails(store)).toEqual([]);
  });

  it("keeps the notepad typed last when an older page arrives after a save", async () => {
    const scribe = new FakeScribe();
    scribe.rows = [row("1")];
    const store = newStore();
    await syncOnce(store, scribe);
    scribe.notepads["1"] = { markdown: "agenda", updatedAt: "2026-12-16T10:00:00.000Z" };
    await fetchDetail(store, scribe, "1");
    const edit = edits(store, scribe);

    // A page fetched before the save answers after it.
    whileAnswering(scribe, () => edit.rememberJottings("1", { markdown: "agenda, budget", updatedAt: "2026-12-16T10:05:00.000Z" }));
    await fetchDetail(store, scribe, "1");
    expect(store.details.get("1")!.meeting.jottings?.markdown).toBe("agenda, budget");
    // Two saves answered out of order: the later text stays.
    await edit.rememberJottings("1", { markdown: "agenda, bud", updatedAt: "2026-12-16T10:04:00.000Z" });
    expect(store.details.get("1")!.meeting.jottings?.markdown).toBe("agenda, budget");
    // Typed later on another Mac: that one is newer.
    scribe.notepads["1"] = { markdown: "from the other Mac", updatedAt: "2026-12-16T11:00:00.000Z" };
    await fetchDetail(store, scribe, "1");
    expect(store.details.get("1")!.meeting.jottings?.markdown).toBe("from the other Mac");
  });

  describe("the notes written before a call, saved as its recording starts", () => {
    const agenda = { markdown: "- agenda", updatedAt: "2026-12-16T10:00:00.000Z" };

    it("a page read before the save landed, and stored after it, has them", async () => {
      const scribe = new FakeScribe();
      scribe.rows = [row("1")];
      const store = newStore();
      await syncOnce(store, scribe);
      const edit = edits(store, scribe);
      // The page kept ready for the new meeting was read before the save landed, and answers after
      // it. There is no page yet for the save's answer to be written to.
      whileAnswering(scribe, async () => {
        scribe.notepads["1"] = agenda;
        await edit.rememberJottings("1", agenda);
        expect(store.details.has("1")).toBe(false);
      });
      await fetchDetail(store, scribe, "1");
      expect(scribe.calls.filter((call) => call === "meeting 1")).toHaveLength(1);
      expect(store.details.get("1")!.meeting.jottings).toEqual(agenda);
    });

    it("a page stored before the save landed shows them at once, while their write still waits its turn", async () => {
      const scribe = new FakeScribe();
      scribe.rows = [row("1")];
      const store = newStore();
      await syncOnce(store, scribe);
      await fetchDetail(store, scribe, "1");
      expect(store.details.get("1")!.meeting.jottings).toBeNull();
      // An edit the backend is slow to answer has the turn.
      let answer!: () => void;
      const slow = store.turn(() => new Promise<void>((done) => (answer = done)));
      const remembered = edits(store, scribe).rememberJottings("1", agenda);
      const stored = store.details.get("1")!.meeting;
      expect(stored.jottings).toBeNull();
      // The page opens now (store/react.tsx `useMeeting`).
      expect(withNotepad(store, stored).jottings).toEqual(agenda);
      answer();
      await slow;
      await remembered;
      const written = store.details.get("1")!.meeting;
      expect(written.jottings).toEqual(agenda);
      expect(withNotepad(store, written)).toBe(written);
    });

    it("an older text Scribe took never replaces a newer one, in the page or over it", async () => {
      const scribe = new FakeScribe();
      scribe.rows = [row("1")];
      const store = newStore();
      await syncOnce(store, scribe);
      await fetchDetail(store, scribe, "1");
      const edit = edits(store, scribe);
      const later = { markdown: "- agenda, and more", updatedAt: "2026-12-16T10:05:00.000Z" };
      await edit.rememberJottings("1", later);
      await edit.rememberJottings("1", agenda);
      expect(store.details.get("1")!.meeting.jottings).toEqual(later);
      // Typed later on another Mac: the page has the newer one, and nothing remembered here hides it.
      scribe.notepads["1"] = { markdown: "from the other Mac", updatedAt: "2026-12-16T11:00:00.000Z" };
      await fetchDetail(store, scribe, "1");
      const page = store.details.get("1")!.meeting;
      expect(page.jottings?.markdown).toBe("from the other Mac");
      expect(withNotepad(store, page)).toBe(page);
    });
  });

  it("keeps the stored pages bounded, the newest meetings' first", async () => {
    const scribe = new FakeScribe();
    const count = DETAILS_KEPT + 20;
    scribe.rows = Array.from({ length: count }, (_, i) => row(String(i), { startsAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString() }));
    const store = newStore();
    await syncOnce(store, scribe);
    // Every page was opened once, oldest meetings first.
    let at = 0;
    for (const meeting of [...scribe.rows]) await fetchDetail(store, scribe, meeting.id, () => at++);
    expect(store.details.size).toBe(count);

    await refreshDetails(store, scribe);
    expect(store.details.size).toBe(DETAILS_KEPT);
    const newest = store.newestFirst.toArray.slice(0, KEPT_READY).map((m) => m.id);
    expect(newest.every((id) => store.details.has(id))).toBe(true);
    // The one fetched longest ago went.
    expect(store.details.has("0")).toBe(false);
  });
});

describe("edits", () => {
  async function ready() {
    const scribe = new FakeScribe();
    scribe.rows = [row("1"), row("2")];
    scribe.folderList = [folder("f1"), folder("team", "team")];
    const store = newStore();
    await syncOnce(store, scribe);
    await fetchDetail(store, scribe, "1");
    let kicks = 0;
    store.kick = () => kicks++;
    return { scribe, store, edit: edits(store, scribe, () => Date.UTC(2026, 11, 16)), kicks: () => kicks };
  }

  it("a rename shows in the list and on the page before the server answers", async () => {
    const { scribe, store, edit, kicks } = await ready();
    const done = edit.retitle("1", "Roadmap");
    expect(store.meetings.get("1")!.title).toBe("Roadmap");
    expect(store.details.get("1")!.meeting.title).toBe("Roadmap");
    expect(scribe.calls).not.toContain("patch 1");
    await done;
    expect(scribe.rows.find((r) => r.id === "1")!.title).toBe("Roadmap");
    expect(store.meetings.get("1")!.title).toBe("Roadmap");
    expect(store.meetings.get("1")!.$hasPendingWrites ?? false).toBe(false);
    expect(kicks()).toBe(1);
  });

  it("a refused rename is put back, and says why", async () => {
    const { scribe, store, edit } = await ready();
    scribe.refuse = "forbidden";
    const done = edit.retitle("1", "Nope");
    expect(store.meetings.get("1")!.title).toBe("Nope");
    await expect(done).rejects.toThrow("forbidden");
    expect(store.meetings.get("1")!.title).toBe("Meeting 1");
    expect(store.details.get("1")!.meeting.title).toBe("Meeting 1");
  });

  it("a refused edit and an accepted one made right after it are each stored as the server has them, with nothing asked again", async () => {
    const { scribe, store, edit } = await ready();
    // "Share with the team" is refused. The notes edit made right after it waits its turn, so it
    // is never stored with the page as it looked while shared.
    scribe.refuse = "forbidden";
    const share = edit.setVisibility("1", "team");
    expect(store.details.get("1")!.meeting.visibility).toBe("team");
    const notes = edit.editNotes("1", "## Mine");
    expect(store.details.get("1")!.meeting.notes?.markdown).toBe("notes of 1");
    await expect(share).rejects.toThrow("forbidden");
    await notes;
    expect(store.details.get("1")!.meeting).toMatchObject({ visibility: "private", notes: { markdown: "## Mine" } });
    expect(store.meetings.get("1")!.visibility).toBe("private");

    // A refused rename, then an accepted filing.
    scribe.refuse = "forbidden";
    const rename = edit.retitle("2", "Nope");
    const filed = edit.setFiled("2", "f1", true);
    await expect(rename).rejects.toThrow("forbidden");
    await filed;
    expect(plain(store.meetings.get("2")!)).toMatchObject({ title: "Meeting 2", folderIds: ["f1"] });
    // The page fetched in `ready`, and no other: nothing had to be checked with the server.
    expect(scribe.calls.filter((call) => call.startsWith("meeting ") || call.startsWith("sync "))).toEqual(["sync all", "meeting 1"]);
  });

  it("a rename that is answered doesn't undo a filing made while it was on its way", async () => {
    const { store, edit } = await ready();
    const rename = edit.retitle("1", "Roadmap");
    // The server's answer to the rename is from before this filing.
    const filed = edit.setFiled("1", "team", true);
    await Promise.all([rename, filed]);
    expect(plain(store.meetings.get("1")!)).toMatchObject({ title: "Roadmap", visibility: "team", folderIds: ["team"] });
    expect(store.details.get("1")!.meeting).toMatchObject({ title: "Roadmap", visibility: "team" });
  });

  it("an edit still waiting its turn when the copy is closed is never sent", async () => {
    const { scribe, store, edit } = await ready();
    const first = edit.retitle("1", "One");
    const second = edit.retitle("2", "Two");
    const made = edit.createFolder({ name: "Later", space: "private" });
    // Signed out (or someone else signed in) while the first is on its way.
    await store.dispose();
    await first.catch(() => {});
    await expect(second).rejects.toThrow("The local copy was closed.");
    await expect(made).rejects.toThrow("The local copy was closed.");
    expect(scribe.calls.filter((call) => call.startsWith("patch ") || call.startsWith("folder "))).toEqual(["patch 1"]);
  });

  it("a notepad save that lands while a rename is on its way is kept", async () => {
    const { store, edit } = await ready();
    const rename = edit.retitle("1", "Roadmap");
    const typed = { markdown: "- budget", updatedAt: "2026-12-16T10:00:05.000Z" };
    const remembered = edit.rememberJottings("1", typed);
    await Promise.all([rename, remembered]);
    expect(store.details.get("1")!.meeting).toMatchObject({ title: "Roadmap", jottings: typed });
  });

  it("an edit to something the copy doesn't hold still reaches the server", async () => {
    const { scribe, edit } = await ready();
    await edit.revokeShareLink("2", "link9");
    expect(scribe.calls).toContain("revoke 2 link9");
  });

  it("filing into a team folder shares the meeting at once", async () => {
    const { store, edit } = await ready();
    const done = edit.setFiled("1", "team", true);
    expect(plain(store.meetings.get("1")!)).toMatchObject({ folderIds: ["team"], visibility: "team" });
    expect(store.details.get("1")!.meeting.visibility).toBe("team");
    expect(await done).toBe(true);
    expect(await edit.setFiled("1", "team", false)).toBe(false);
    expect(plain(store.meetings.get("1")!).folderIds).toEqual([]);
  });

  it("deleting a folder takes its meetings out of it, and a refusal puts them back", async () => {
    const { scribe, store, edit } = await ready();
    await edit.setFiled("1", "f1", true);
    scribe.refuse = "busy";
    await expect(edit.deleteFolder("f1")).rejects.toThrow("busy");
    expect(store.folders.has("f1")).toBe(true);
    expect(plain(store.meetings.get("1")!).folderIds).toEqual(["f1"]);
    await edit.deleteFolder("f1");
    expect(store.folders.has("f1")).toBe(false);
    expect(plain(store.meetings.get("1")!).folderIds).toEqual([]);
  });

  it("edited notes, share links and the notepad land on the stored page", async () => {
    const { store, edit } = await ready();
    const saving = edit.editNotes("1", "## Mine");
    expect(store.details.get("1")!.meeting.notes?.markdown).toBe("## Mine");
    await saving;
    expect(store.details.get("1")!.meeting.notes?.editedAt).toBe("2026-12-02T00:00:00.000Z");

    expect((await edit.createShareLink("1")).id).toBe("link1");
    expect(store.details.get("1")!.meeting.shareLinks.map((l) => l.id)).toEqual(["link1"]);
    await edit.revokeShareLink("1", "link1");
    expect(store.details.get("1")!.meeting.shareLinks).toEqual([]);

    await edit.rememberJottings("1", { markdown: "agenda", updatedAt: "2026-12-16T00:00:00.000Z" });
    expect(store.details.get("1")!.meeting.jottings?.markdown).toBe("agenda");
  });

  it("a deleted meeting leaves the lists and takes its page", async () => {
    const { scribe, store, edit } = await ready();
    await edit.remove("1");
    expect(store.meetings.has("1")).toBe(false);
    expect(store.details.has("1")).toBe(false);
    scribe.refuse = "forbidden";
    await expect(edit.remove("2")).rejects.toThrow("forbidden");
    expect(store.meetings.has("2")).toBe(true);
  });

  it("folders, templates and the default template", async () => {
    const { store, edit } = await ready();
    const made = await edit.createFolder({ name: "Customers", space: "team" });
    expect(store.folders.get(made.id)).toMatchObject({ name: "Customers", position: 2 });
    await edit.updateFolder(made.id, { name: "Customer calls" });
    expect(store.folders.get(made.id)!.name).toBe("Customer calls");

    const template = await edit.saveTemplate(null, { name: "1:1", instructions: "short", visibility: "private" });
    expect(store.templates.get(template.id)).toMatchObject({ name: "1:1", position: 1 });
    await edit.saveTemplate(template.id, { name: "One on one", instructions: "short", visibility: "private" });
    expect(store.templates.get(template.id)).toMatchObject({ name: "One on one", position: 1 });
    const copy = await edit.duplicateTemplate(template.id);
    expect(store.templates.has(copy.id)).toBe(true);

    const set = edit.setDefaultTemplate(template.id);
    expect(store.metaOf("defaultTemplateId")).toBe(template.id);
    await set;
    await edit.deleteTemplate(copy.id);
    expect(store.templates.has(copy.id)).toBe(false);
  });

  it("a sync right after an edit keeps it", async () => {
    const { scribe, store, edit } = await ready();
    await edit.retitle("1", "Roadmap");
    expect(await syncOnce(store, scribe)).toBe("applied");
    expect(store.meetings.get("1")!.title).toBe("Roadmap");
    expect(await syncOnce(store, scribe)).toBe("unchanged");
  });
});
