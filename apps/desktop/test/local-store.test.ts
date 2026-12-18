// The local copy on disk (src/main/localStore): the window's tables through the same request path
// as in the app (the package's renderer half → one call → main's SQLite file), on node:sqlite.

import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LocalStore } from "../src/main/localStore";
import { validArgs } from "../src/main/ipcValidation";
import { persistedTables } from "../src/renderer/src/store/persisted";
import { syncOnce, type Remote } from "../src/renderer/src/store/sync";
import { plain, put, Store, write, type StoredDetail, type StoredMeeting } from "../src/renderer/src/store/tables";

const SCRIBE = "https://scribe.example";
const dirs: string[] = [];
const opened: { store: Store; disk: LocalStore }[] = [];

function disk(dir = mkdtempSync(join(tmpdir(), "everyapp-store-"))): { dir: string; disk: LocalStore; log: string[] } {
  dirs.push(dir);
  const log: string[] = [];
  return { dir: join(dir, "store"), disk: new LocalStore(join(dir, "store"), (...parts) => log.push(parts.join(" "))), log };
}

/** A window's tables on that disk. What crosses to main is a structured clone, as over IPC. */
function windowOn(local: LocalStore, appUrl: string | undefined = SCRIBE, before?: (request: { method?: string }) => Promise<void>): Store {
  const session = local.begin();
  const store = new Store(
    persistedTables(async (request) => {
      await before?.(request as { method?: string });
      return structuredClone(await local.persist(appUrl, session, structuredClone(request) as never));
    }),
  );
  opened.push({ store, disk: local });
  return store;
}

const meeting = (id: string, title = `Meeting ${id}`): StoredMeeting => ({
  id,
  title,
  startsAt: `2026-12-0${id}T10:00:00.000Z`,
  endsAt: null,
  status: "done",
  visibility: "private",
  ownerUserId: "u1",
  ownerEmail: null,
  attendeeCount: 0,
  mine: true,
  folderIds: ["f1"],
  version: "v1",
});

afterEach(async () => {
  for (const { store, disk: local } of opened.splice(0)) {
    await store.dispose();
    await local.close();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the local copy on disk", () => {
  it("is there again after the app is quit and opened", async () => {
    const { dir, disk: local } = disk();
    const first = windowOn(local);
    await first.ready();
    expect(first.meetings.size).toBe(0);
    await write(first, [first.meetings, first.details, first.meta], () => {
      put(first.meetings, meeting("1"));
      put(first.meetings, meeting("2"));
      put(first.details, {
        id: "1",
        fetchedAt: 5,
        version: "v1",
        meeting: { ...meeting("1"), segments: [{ seq: 0, startedMs: 0, endedMs: 9, speaker: "me", text: "x".repeat(50_000) }] } as never,
      });
      put(first.meta, { key: "syncedAt", value: "5" });
    });
    await write(first, [first.meetings], () => put(first.meetings, meeting("2", "Renamed")));
    await first.dispose();
    await local.close();

    const again = windowOn(new LocalStore(dir));
    await again.ready();
    await again.details.preload();
    expect(again.newestFirst.toArray.map((m) => m.title)).toEqual(["Renamed", "Meeting 1"]);
    expect(plain(again.meetings.get("1")!)).toEqual(meeting("1"));
    expect(again.details.get("1")!.meeting.segments[0]!.text.length).toBe(50_000);
    expect(again.metaOf("syncedAt")).toBe("5");
  });

  it("keeps each Scribe's copy in its own file", async () => {
    const { dir, disk: local } = disk();
    const one = windowOn(local);
    await one.ready();
    await write(one, [one.meetings], () => put(one.meetings, meeting("1")));
    await one.dispose();

    const other = windowOn(local, "https://other.example");
    await other.ready();
    expect(other.meetings.size).toBe(0);
    await other.dispose();
    expect(readdirSync(dir).filter((name) => name.endsWith(".sqlite")).length).toBe(2);

    const back = windowOn(local);
    await back.ready();
    expect(back.meetings.size).toBe(1);
  });

  it("is deleted on sign-out", async () => {
    const { dir, disk: local, log } = disk();
    const first = windowOn(local);
    await first.ready();
    await write(first, [first.meetings], () => put(first.meetings, meeting("1")));
    await first.dispose();

    expect(await local.wipe()).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(log).toContain("local store: deleted");

    // Someone signs in.
    local.admit();
    const next = windowOn(local);
    await next.ready();
    expect(next.meetings.size).toBe(0);
  });

  it("refuses when nobody is signed in", async () => {
    const { disk: local } = disk();
    const request = { v: 1, requestId: "r", method: "loadSubset", collectionId: "meetings" } as const;
    await expect(local.persist(undefined, local.begin(), request)).rejects.toThrow(/nobody is signed in/);
  });

  it("refuses a store number it never gave, and everything once the app is quitting", async () => {
    const { dir, disk: local } = disk();
    const request = { v: 1, requestId: "r", method: "loadSubset", collectionId: "meetings" } as const;
    await expect(local.persist(SCRIBE, 7, request)).rejects.toThrow(/this copy was closed/);
    expect(local.serves(7)).toBe(false);
    const store = windowOn(local);
    await store.ready();
    await local.close();
    // A request that was on its way when the app quit: the file is not opened again.
    await expect(local.persist(SCRIBE, local.begin(), request)).rejects.toThrow(/quitting/);
    expect(readdirSync(dir).filter((name) => name.endsWith("-wal"))).toEqual([]);
  });

  it("refuses a store from before the copy was deleted, so a late answer never reaches the next person's copy", async () => {
    const { disk: local } = disk();
    const hers = windowOn(local);
    await hers.ready();
    await write(hers, [hers.meetings], () => put(hers.meetings, meeting("1", "Her 1:1")));

    // She is signed out (or her sign-in expired and someone else signed in): the copy goes. From
    // the moment that is asked, main sends nothing more to Scribe in her store's name either.
    const hersNumber = local.begin() - 1;
    expect(local.serves(hersNumber)).toBe(true);
    const wiped = local.wipe();
    expect(local.serves(hersNumber)).toBe(false);
    // Her window is still on screen while the copy goes, and opens a store (a page remounted):
    // it is nobody's, before and after he is signed in.
    const late = windowOn(local);
    const lateNumber = local.begin() - 1;
    expect(local.serves(lateNumber)).toBe(false);
    await expect(late.ready()).rejects.toThrow(/this copy was closed/);
    await wiped;
    local.admit();
    expect(local.serves(lateNumber)).toBe(false);
    const his = windowOn(local);
    await his.ready();
    expect(his.meetings.size).toBe(0);

    // An answer that was on its way for her arrives now, in the window's old store.
    await expect(write(hers, [hers.meetings], () => put(hers.meetings, meeting("2", "Her late answer")))).rejects.toThrow(/this copy was closed/);
    await his.dispose();
    const again = windowOn(local);
    await again.ready();
    expect(again.meetings.size).toBe(0);
  });

  it("serves the newest store only", async () => {
    const { disk: local } = disk();
    const older = windowOn(local);
    await older.ready();
    const newer = windowOn(local);
    await newer.ready();
    await expect(write(older, [older.meetings], () => put(older.meetings, meeting("1")))).rejects.toThrow(/this copy was closed/);
    await write(newer, [newer.meetings], () => put(newer.meetings, meeting("2")));
    expect(newer.meetings.size).toBe(1);
  });

  it.skipIf(process.getuid?.() === 0)("opens nothing while a copy that should be gone can't be deleted", async () => {
    const { dir, disk: local, log } = disk();
    const first = windowOn(local);
    await first.ready();
    await write(first, [first.meetings], () => put(first.meetings, meeting("1")));
    await first.dispose();

    // The folder above can't be written to: the delete fails.
    chmodSync(dirname(dir), 0o555);
    try {
      // False: main then refuses the new sign-in (src/main/index.ts, `beforeNewSignIn`).
      expect(await local.wipe()).toBe(false);
      expect(log.some((line) => line.includes("couldn't delete it"))).toBe(true);
      // The sign-in that was in place stays (the new one was refused), with a store of its own.
      local.admit();
      const stuck = windowOn(local);
      await expect(stuck.ready()).rejects.toThrow(/couldn't be deleted/);
      await stuck.dispose();
    } finally {
      chmodSync(dirname(dir), 0o755);
    }
    // Deletable again: the next open deletes it first, and starts empty.
    const next = windowOn(local);
    await next.ready();
    expect(next.meetings.size).toBe(0);
  });

  it("keeps a deleted meeting's text nowhere in the file", async () => {
    const { dir, disk: local } = disk();
    const store = windowOn(local);
    await store.ready();
    const page = (id: string, words: string) =>
      ({ id, fetchedAt: 1, meeting: { id, title: id, notes: { markdown: words }, segments: [{ seq: 0, text: words }] } }) as unknown as StoredDetail;
    await write(store, [store.details], () => put(store.details, page("1", "zebra quartz umbrella ".repeat(400))));
    await write(store, [store.details], () => put(store.details, page("2", "an ordinary standup ".repeat(400))));
    const bytes = () =>
      readdirSync(dir)
        .map((name) => readFileSync(join(dir, name)).toString("latin1"))
        .join("");
    expect(bytes().includes("zebra quartz umbrella")).toBe(true);
    // Unshared or deleted: the sync takes its page out of the copy.
    await write(store, [store.details], () => store.details.delete("1"));
    // While the app runs, in the file and in the log SQLite keeps beside it (`-wal`).
    expect(readdirSync(dir).some((name) => name.endsWith("-wal"))).toBe(true);
    expect(bytes().includes("an ordinary standup")).toBe(true);
    expect(bytes().includes("zebra quartz umbrella")).toBe(false);
    // And after it quits.
    await store.dispose();
    await local.close();
    expect(bytes().includes("an ordinary standup")).toBe(true);
    expect(bytes().includes("zebra quartz umbrella")).toBe(false);
  });

  it("clears what a run that ended badly left behind, when the file is next opened", async () => {
    const { dir, disk: local } = disk();
    const store = windowOn(local);
    await store.ready();
    await write(store, [store.details], () => put(store.details, { id: "1", fetchedAt: 1, meeting: { id: "1", title: "kept" } } as unknown as StoredDetail));
    await store.dispose();
    await local.close();
    // The app died after the package noted a deleted row and before main emptied that table.
    const [file] = readdirSync(dir).filter((name) => name.endsWith(".sqlite"));
    const db = new DatabaseSync(join(dir, file!));
    const { name } = db.prepare("SELECT tombstone_table_name AS name FROM collection_registry WHERE collection_id = 'details'").get() as { name: string };
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[];
    db.prepare(`INSERT INTO "${name}" (${columns.map((c) => `"${c.name}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(
      ...columns.map((_, i) => `violet anchor meridian ${i}`),
    );
    db.close();
    const left = () => readdirSync(dir).some((entry) => readFileSync(join(dir, entry)).toString("latin1").includes("violet anchor meridian"));
    expect(left()).toBe(true);

    const next = windowOn(new LocalStore(dir));
    await next.ready();
    expect(left()).toBe(false);
    await next.details.preload();
    expect(next.details.size).toBe(1);
  });

  it("starts the copy again when what a run that ended badly left behind can't be cleared", async () => {
    const { dir, disk: local, log } = disk();
    const store = windowOn(local);
    await store.ready();
    await write(store, [store.details], () => put(store.details, { id: "1", fetchedAt: 1, meeting: { id: "1", title: "violet anchor meridian" } } as unknown as StoredDetail));
    await store.dispose();
    await local.close();
    // The list of the package's tables can't be read as expected, so the deleted rows can't be found.
    const [file] = readdirSync(dir).filter((name) => name.endsWith(".sqlite"));
    const db = new DatabaseSync(join(dir, file!));
    db.exec("ALTER TABLE collection_registry RENAME COLUMN tombstone_table_name TO elsewhere");
    db.close();
    const left = () => readdirSync(dir).some((entry) => readFileSync(join(dir, entry)).toString("latin1").includes("violet anchor meridian"));
    expect(left()).toBe(true);

    const next = windowOn(new LocalStore(dir, (...parts) => log.push(parts.join(" "))));
    await next.ready();
    expect(left()).toBe(false);
    expect(log.some((line) => line.includes("couldn't clear deleted rows") && line.includes("starting a new one"))).toBe(true);
    await next.details.preload();
    expect(next.details.size).toBe(0);
    await write(next, [next.meetings], () => put(next.meetings, meeting("1")));
    expect(next.meetings.size).toBe(1);
  });

  it("a store whose pages can't be read says so, and stores no sync; the next run's first sync removes a page whose meeting is gone", async () => {
    const { dir, disk: local } = disk();
    const first = windowOn(local);
    await first.ready();
    const page = (id: string) => ({ id, fetchedAt: 1, meeting: { id, title: `page of ${id}` } }) as unknown as StoredDetail;
    await write(first, [first.meetings, first.details], () => {
      put(first.meetings, meeting("1"));
      put(first.meetings, meeting("2"));
      put(first.details, page("1"));
      put(first.details, page("2"));
    });
    expect(await first.pagesUnreadable()).toBe(false);
    await first.dispose();
    await local.close();
    // Meeting 2 was deleted, or is no longer shared.
    const answer = { version: "s1", viewer: { id: "u1" }, meetings: [meeting("1")], folders: [], templates: [], settings: { defaultTemplateId: "general" } };
    const scribe = { sync: async () => answer } as unknown as Remote;
    const onDisk = () => readdirSync(dir).map((entry) => readFileSync(join(dir, entry)).toString("latin1")).join("");
    expect(onDisk()).toContain("page of 2");

    // A run in which the disk doesn't give the pages, once. TanStack DB doesn't ask a second time.
    let failed = false;
    const second = new LocalStore(dir);
    const broken = windowOn(second, SCRIBE, async (request) => {
      const { method, collectionId } = request as { method?: string; collectionId?: string };
      if (collectionId === "details" && method !== "applyCommittedTx" && !failed) {
        failed = true;
        throw new Error("the disk didn't answer");
      }
    });
    await broken.ready();
    expect(await broken.pagesUnreadable()).toBe(true);
    // Why the app closes this store and carries on in memory (store/react.tsx): it takes no sync.
    await expect(syncOnce(broken, scribe)).rejects.toThrow("the disk didn't answer");
    await broken.dispose();
    await second.close();

    const next = windowOn(new LocalStore(dir));
    await next.ready();
    expect(await next.pagesUnreadable()).toBe(false);
    expect(await syncOnce(next, scribe)).toBe("applied");
    expect([...next.details.keys()]).toEqual(["1"]);
    expect(onDisk()).not.toContain("page of 2");
  });

  it("a store that was closed while its pages were being read is not called unreadable", async () => {
    const { disk: local } = disk();
    let release = () => {};
    const store = windowOn(local, SCRIBE, async (request) => {
      const { method, collectionId } = request as { method?: string; collectionId?: string };
      if (collectionId === "details" && method !== "applyCommittedTx") await new Promise<void>((resolve, reject) => (release = () => reject(new Error("closed"))));
    });
    await store.ready();
    const unreadable = store.pagesUnreadable();
    await store.dispose();
    release();
    expect(await unreadable).toBe(false);
  });

  it("a page whose meeting is gone leaves at the first sync, though the pages load after the lists", async () => {
    const { dir, disk: local } = disk();
    const first = windowOn(local);
    await first.ready();
    const page = (id: string) => ({ id, fetchedAt: 1, meeting: { id, title: id } }) as unknown as StoredDetail;
    await write(first, [first.meetings, first.details], () => {
      put(first.meetings, meeting("1"));
      put(first.details, page("1"));
      put(first.details, page("2"));
    });
    await first.dispose();
    await local.close();

    // Deleted (or unshared) while the app was closed: the sync at launch no longer lists it.
    const next = windowOn(new LocalStore(dir));
    await next.ready();
    const answer = { version: "s1", viewer: { id: "u1" }, meetings: [meeting("1")], folders: [], templates: [], settings: { defaultTemplateId: "general" } };
    expect(await syncOnce(next, { sync: async () => answer } as unknown as Remote)).toBe("applied");
    expect([...next.details.keys()]).toEqual(["1"]);
  });

  it("an unchanged answer waits behind an older answer that is still being written, and is asked again", async () => {
    const { disk: local } = disk();
    // The writes to disk can be held back, as on a slow Mac.
    let hold = false;
    let reached = () => {};
    let release = () => {};
    const atTheDisk = new Promise<void>((resolve) => (reached = resolve));
    const store = windowOn(local, SCRIBE, async (request) => {
      if (!hold || request.method !== "applyCommittedTx") return;
      hold = false;
      reached();
      await new Promise<void>((resolve) => (release = resolve));
    });
    await store.ready();
    const answer = (version: string, ...ids: string[]) => ({ version, viewer: { id: "u1" }, meetings: ids.map((id) => meeting(id)), folders: [], templates: [], settings: { defaultTemplateId: "general" } });
    let asked = 0;
    const scribe = {
      sync: async (have?: string) => {
        asked++;
        // 1: the copy is filled. 2: a meeting has just been shared. 3: it was taken back, so for
        // the version this one asked with nothing changed; its answer arrives while 2's is being
        // written. 4 and later: what Scribe has now.
        if (asked === 2) return answer("with-2", "1", "2");
        if (asked === 3) await atTheDisk;
        return have === "only-1" ? { version: "only-1", unchanged: true as const } : answer("only-1", "1");
      },
    } as unknown as Remote;
    expect(await syncOnce(store, scribe)).toBe("applied");

    hold = true;
    const older = syncOnce(store, scribe);
    const newer = syncOnce(store, scribe);
    await atTheDisk;
    for (let i = 0; i < 20; i++) await Promise.resolve();
    release();
    expect(await older).toBe("applied");
    expect(await newer).toBe("applied");
    expect(asked).toBe(4);
    expect([...store.meetings.keys()]).toEqual(["1"]);
  });

  it("starts again from a file it can't read", async () => {
    const { dir, disk: local, log } = disk();
    const first = windowOn(local);
    await first.ready();
    await first.dispose();
    await local.close();
    const [file] = readdirSync(dir).filter((name) => name.endsWith(".sqlite"));
    for (const name of readdirSync(dir)) rmSync(join(dir, name));
    writeFileSync(join(dir, file!), "this is not a database, it only has the name of one");

    const next = windowOn(new LocalStore(dir, (...parts) => log.push(parts.join(" "))));
    await next.ready();
    expect(next.meetings.size).toBe(0);
    expect(log.some((line) => line.includes("starting a new one"))).toBe(true);
    await write(next, [next.meetings], () => put(next.meetings, meeting("1")));
    expect(next.meetings.size).toBe(1);
  });
});

describe("the bridge's checks", () => {
  it("store:persist takes the store's number and one request that names its collection", () => {
    const request = { v: 1, requestId: "r1", method: "loadSubset", collectionId: "meetings", payload: {} };
    expect(validArgs("store:persist", [3, request])).toBe(true);
    expect(validArgs("store:begin", [])).toBe(true);
    expect(validArgs("store:begin", [1])).toBe(false);
    for (const args of [
      [],
      [request],
      ["1", request],
      [0, request],
      [Number.NaN, request],
      [1.5, request],
      [1, request, request],
      [1, "meetings"],
      [1, null],
      [1, { ...request, collectionId: "" }],
      [1, { ...request, v: "1" }],
      [1, { ...request, method: "x".repeat(300) }],
    ]) {
      expect(validArgs("store:persist", args), JSON.stringify(args).slice(0, 80)).toBe(false);
    }
  });

  it("api:sync takes nothing, or the version held", () => {
    expect(validArgs("api:sync", [])).toBe(true);
    expect(validArgs("api:sync", ["abc"])).toBe(true);
    expect(validArgs("api:sync", [undefined])).toBe(true);
    expect(validArgs("api:sync", ["abc", 3])).toBe(true);
    expect(validArgs("api:sync", [undefined, 3])).toBe(true);
    for (const args of [[1], ["a", "b"], ["a", 0], ["a", 1.5], ["a", 3, 4], ["x".repeat(101)], [{}]]) expect(validArgs("api:sync", args)).toBe(false);
  });
});
