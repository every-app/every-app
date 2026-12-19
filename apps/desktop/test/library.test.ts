// The library on this Mac (src/main/library): the file, its /api/v1 for main's own calls, the
// loopback server the recorder posts to, and the app using it with no Gateway connected (the
// sign-in service's "local" method, and a recording that ends up in it).

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApiClient, ApiError } from "../src/main/api/client";
import { AccessTokenAuthProvider } from "../src/main/auth/providers";
import { AuthService } from "../src/main/auth/service";
import { SecretStore } from "../src/main/auth/store";
import { HelperSupervisor } from "../src/main/helper/supervisor";
import { LIBRARY_URL, LocalLibrary } from "../src/main/library";
import { libraryFetch, MAX_SEGMENTS_PER_POST } from "../src/main/library/api";
import { Library, speakerLabels } from "../src/main/library/library";
import { RecordingController } from "../src/main/recording";
import type { AuthSnapshot } from "@shared/ipc";
import type { MeetingDetail, SyncSnapshot } from "@shared/contract";
import { FakeServer } from "./fakeServer";
import { fakeCipher, tempStore } from "./helpers";

const dirs: string[] = [];
const closers: (() => Promise<void> | void)[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "everyapp-library-"));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A library in memory, with a clock the test moves. */
function memory() {
  const clock = { at: Date.parse("2026-12-01T10:00:00.000Z") };
  const library = new Library(":memory:", () => {}, () => new Date(clock.at));
  closers.push(() => library.close());
  return { library, clock, tick: (ms = 1000) => (clock.at += ms) };
}

const seg = (seq: number, text: string, speaker: "me" | "them" | null = "me") => ({ seq, startedMs: seq * 1000, endedMs: seq * 1000 + 900, speaker, text });

describe("the library's file", () => {
  it("keeps a meeting, its transcript and what was jotted down, which becomes the notes at the end", () => {
    const { library, tick } = memory();
    const row = library.createMeeting({ title: "Weekly sync" });
    expect(row).toMatchObject({ title: "Weekly sync", status: "recording", visibility: "private", mine: true, ownerEmail: null });
    library.appendSegments(row.id, [seg(0, "Hello there"), seg(1, "Hi", "them")]);
    // Sent again (a retry): stored once.
    library.appendSegments(row.id, [seg(1, "Hi", "them"), seg(2, "Shall we start?")]);
    library.saveJottings(row.id, { markdown: "- pricing\n" });
    tick();
    expect(library.editNotes(row.id, "x")).toBe("busy");

    const done = library.finishMeeting(row.id)!;
    expect(done.status).toBe("done");
    expect(done.endsAt).not.toBeNull();
    // Finished once: a second finish (the recorder's and the app's can both arrive) is refused.
    expect(library.finishMeeting(row.id)).toBeNull();

    const page = library.getMeeting(row.id)!;
    expect(page.segments.map((s) => s.text)).toEqual(["Hello there", "Hi", "Shall we start?"]);
    expect(page.notes).toMatchObject({ markdown: "- pricing", model: "manual", editedAt: null });
    expect(page.jottings?.markdown).toBe("- pricing\n");
    expect(page.shareLinks).toEqual([]);
  });

  it("has no notes for a meeting nobody wrote in", () => {
    const { library } = memory();
    const row = library.createMeeting({ title: "Quiet" });
    library.saveJottings(row.id, { markdown: "  \n" });
    library.finishMeeting(row.id);
    expect(library.getMeeting(row.id)!.notes).toBeNull();
  });

  it("lets the notes follow the notepad's last save after Stop, until they are edited", () => {
    const { library, tick } = memory();
    const row = library.createMeeting({ title: "Late keys" });
    library.saveJottings(row.id, { markdown: "first" });
    tick();
    library.finishMeeting(row.id);
    tick();
    // The last words typed before Stop are saved a moment after it.
    library.saveJottings(row.id, { markdown: "first and last" });
    expect(library.getMeeting(row.id)!.notes?.markdown).toBe("first and last");
    tick();
    library.editNotes(row.id, "My own text");
    tick();
    library.saveJottings(row.id, { markdown: "a stray save" });
    expect(library.getMeeting(row.id)!.notes).toMatchObject({ markdown: "My own text", model: "manual" });
    expect(library.getMeeting(row.id)!.notes?.editedAt).not.toBeNull();
  });

  it("makes notes from a notepad whose only save came after Stop", () => {
    const { library, tick } = memory();
    const row = library.createMeeting({ title: "One line" });
    library.finishMeeting(row.id);
    tick();
    library.saveJottings(row.id, { markdown: "typed at the very end" });
    expect(library.getMeeting(row.id)!.notes?.markdown).toBe("typed at the very end");
  });

  it("keeps the newer notepad text, whichever arrives last", () => {
    const { library, clock } = memory();
    const row = library.createMeeting({ title: "Two saves" });
    const newer = new Date(clock.at - 1000).toISOString();
    const older = new Date(clock.at - 5000).toISOString();
    expect(library.saveJottings(row.id, { markdown: "newer", updatedAt: newer })!.applied).toBe(true);
    const late = library.saveJottings(row.id, { markdown: "older", updatedAt: older })!;
    expect(late.applied).toBe(false);
    expect(late.jottings.markdown).toBe("newer");
    // A time ahead of this Mac's clock counts as now, so it can't block every later save.
    const ahead = library.saveJottings(row.id, { markdown: "from the future", updatedAt: new Date(clock.at + 60_000).toISOString() })!;
    expect(ahead.jottings.updatedAt).toBe(new Date(clock.at).toISOString());
    expect(library.saveJottings("nope", { markdown: "x" })).toBeNull();
  });

  it("files meetings in folders, all private", () => {
    const { library } = memory();
    const a = library.createMeeting({ title: "A" });
    const folder = library.createFolder("Customers");
    expect(folder).toMatchObject({ name: "Customers", space: "private" });
    expect(library.fileMeeting(folder.id, a.id)).toBe(true);
    expect(library.fileMeeting(folder.id, "nope")).toBe(false);
    expect(library.listFolders()).toEqual([{ id: folder.id, name: "Customers", space: "private", defaultTemplateId: null, meetingCount: 1 }]);
    expect(library.listMeetings({ folderId: folder.id }).map((m) => m.id)).toEqual([a.id]);
    expect(library.getMeeting(a.id)!.folders).toEqual([{ id: folder.id, name: "Customers", space: "private" }]);
    expect(library.listMeetings({ shared: true })).toEqual([]);
    // The folder goes; its meeting stays.
    expect(library.deleteFolder(folder.id)).toBe(true);
    expect(library.getMeeting(a.id)!.folders).toEqual([]);
  });

  it("gives the window's copy a version that moves only when something changed", () => {
    const { library } = memory();
    const a = library.createMeeting({ title: "A" });
    const first = library.snapshot();
    expect(first.viewer).toEqual({ id: "this-mac" });
    expect(library.snapshot().version).toBe(first.version);
    // Lines that arrive while it records are read live: the page's version stays.
    library.appendSegments(a.id, [seg(0, "one")]);
    expect(library.snapshot().meetings[0]!.version).toBe(first.meetings[0]!.version);
    library.retitle(a.id, "A, renamed");
    const second = library.snapshot();
    expect(second.version).not.toBe(first.version);
    expect(second.meetings[0]).toMatchObject({ title: "A, renamed", folderIds: [] });
    expect(second.meetings[0]!.version).not.toBe(first.meetings[0]!.version);
    library.finishMeeting(a.id);
    const third = library.snapshot();
    // A line that arrives after the end (sent again later) is a change to the page.
    library.appendSegments(a.id, [seg(1, "two")]);
    expect(library.snapshot().meetings[0]!.version).not.toBe(third.meetings[0]!.version);
  });

  it("finds a meeting by its title, notes and transcript, by the start of words", () => {
    const { library, tick } = memory();
    const a = library.createMeeting({ title: "Pricing review" });
    tick();
    const b = library.createMeeting({ title: "Standup" });
    library.appendSegments(b.id, [seg(0, "We should talk about the roadmap and pricing next week")]);
    tick();
    const c = library.createMeeting({ title: "Hiring" });
    library.finishMeeting(c.id);
    library.editNotes(c.id, "Offer goes out Friday. 100% remote.");

    expect(library.search("pric").map((r) => [r.meeting.id, r.field])).toEqual([
      [b.id, "transcript"],
      [a.id, "title"],
    ]);
    const hit = library.search("roadmap pricing")[0]!;
    expect(hit.snippet.ranges.map((r) => hit.snippet.text.slice(r.start, r.end).toLowerCase())).toEqual(["roadmap", "pricing"]);
    expect(library.search("offer friday").map((r) => r.field)).toEqual(["notes"]);
    // The middle of a word isn't a match, and a LIKE wildcard is only a character.
    expect(library.search("icing")).toEqual([]);
    expect(library.search("%")).toEqual([]);
    expect(library.search("100")).toHaveLength(1);
  });

  it("names the two sides of a transcript from the guests", () => {
    expect(speakerLabels([])).toEqual({ me: "Me", them: "Them", guests: null });
    expect(speakerLabels([{ email: "me@x.co", name: null, self: true }, { email: null, name: "Ada  Lovelace", self: false }])).toEqual({ me: "Me", them: "Ada Lovelace", guests: null });
    expect(speakerLabels([{ email: "a@x.co", name: null, self: false }, { email: null, name: "Bo", self: false }, { email: null, name: "Cy", self: false }]).guests).toBe("With a@x.co, Bo and 1 more");
  });

  it("is still there after the app quits, and deletes a meeting with everything of it", () => {
    const file = join(temp(), "library", "library.sqlite");
    const first = new Library(file);
    const row = first.createMeeting({ title: "Kept" });
    first.appendSegments(row.id, [seg(0, "a line")]);
    first.close();
    const again = new Library(file);
    closers.push(() => again.close());
    expect(again.getMeeting(row.id)!.segments).toHaveLength(1);
    expect(again.deleteMeeting(row.id)).toBe(true);
    expect(again.getMeeting(row.id)).toBeNull();
    expect(again.search("line")).toEqual([]);
  });

  it("sets a damaged file aside instead of deleting it, and says where it is", () => {
    const dir = join(temp(), "library");
    const file = join(dir, "library.sqlite");
    const log: string[] = [];
    new Library(file).close();
    writeFileSync(file, "this is not a database, but it may hold someone's meetings");
    const library = new Library(file, (line) => log.push(line));
    closers.push(() => library.close());
    expect(library.listMeetings()).toEqual([]);
    expect(readdirSync(dir).some((name) => name.startsWith("library.sqlite.unreadable-"))).toBe(true);
    expect(library.setAside).toMatch(/library\.sqlite\.unreadable-\d+$/);
    expect(log.join("\n")).toMatch(/kept as .*unreadable/);
    // A library that opened as it was says nothing.
    library.close();
    const again = new LocalLibrary(file);
    closers.push(() => again.close());
    expect(again.setAside).toBeUndefined();
  });

  it("leaves a file it can't open for another reason where it is", () => {
    const dir = join(temp(), "library");
    const file = join(dir, "library.sqlite");
    // Not damaged, only not openable now (a folder stands in for a lock or a permission).
    mkdirSync(file, { recursive: true });
    expect(() => new Library(file)).toThrow();
    expect(readdirSync(dir)).toEqual(["library.sqlite"]);
  });
});

describe("the library behind /api/v1", () => {
  const client = (library: Library) => new ApiClient(new AccessTokenAuthProvider(LIBRARY_URL, "unused"), libraryFetch(library));

  it("answers main's client as a Scribe would, with nobody signed in and no calendar", async () => {
    const { library } = memory();
    const api = client(library);
    expect(await api.me()).toMatchObject({ email: "", orgName: undefined });
    expect((await api.upcoming()).events).toEqual([]);
    const id = await api.createMeeting({ title: "From the app" });
    await api.appendSegments(id, [{ seq: 0, startedMs: 0, endedMs: 500, speaker: "me", text: "hello" }]);
    await api.finish(id);
    expect(await api.meeting(id)).toMatchObject({ id, title: "From the app", status: "done" });
    const snapshot = (await api.sync()) as SyncSnapshot;
    expect(snapshot.meetings.map((m) => m.id)).toEqual([id]);
    expect(await api.sync(snapshot.version)).toEqual({ version: snapshot.version, unchanged: true });
    await api.deleteMeeting(id);
    expect(await api.meetings()).toEqual([]);
  });

  it("says a Gateway is needed for what needs other people or a model", async () => {
    const { library } = memory();
    const api = client(library);
    const id = await api.createMeeting({ title: "Mine" });
    const needs = { kind: "server", status: 403, code: "needs_gateway", message: expect.stringMatching(/needs an Every App Gateway/) };
    await expect(api.call("PATCH", `api/v1/meetings/${id}`, { body: { visibility: "team" } })).rejects.toMatchObject(needs);
    await expect(api.call("POST", `api/v1/meetings/${id}/share`)).rejects.toMatchObject(needs);
    await expect(api.call("POST", "api/v1/folders", { body: { name: "Team", space: "team" } })).rejects.toMatchObject(needs);
    await expect(api.call("POST", "api/v1/templates", { body: { name: "Mine", instructions: "x" } })).rejects.toMatchObject(needs);
    // The calendar card says a Gateway brings one.
    expect(await api.call("GET", "api/v1/me")).toMatchObject({ calendar: { available: false, reason: "this_mac" } });
    expect(await api.call("GET", "api/v1/templates")).toMatchObject({ templates: [{ id: "general", builtIn: true }], defaultTemplateId: "general" });
  });

  it("checks what it is sent, as the contract does", async () => {
    const { library } = memory();
    const fetch = libraryFetch(library);
    const call = async (method: string, path: string, body?: unknown) => {
      const response = await fetch(`${LIBRARY_URL}/api/v1/${path}`, { method, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
      return { status: response.status, body: (await response.json()) as { error?: string; id?: string } };
    };
    expect((await call("POST", "meetings", { title: "  " })).status).toBe(400);
    expect((await call("POST", "meetings", { title: "x".repeat(301) })).status).toBe(400);
    expect((await call("POST", "meetings", { title: "ok", owner: "someone" })).body.error).toBe("invalid_body");
    expect((await call("POST", "meetings", "{not json")).body.error).toBe("invalid_json");
    const made = await call("POST", "meetings", { title: "ok" });
    expect(made.status).toBe(201);
    const id = made.body.id!;
    expect((await call("POST", `meetings/${id}/segments`, { segments: [] })).status).toBe(400);
    expect((await call("POST", `meetings/${id}/segments`, { segments: [{ seq: -1, startedMs: 0, endedMs: 1, text: "x" }] })).status).toBe(400);
    expect((await call("POST", `meetings/${id}/segments`, { segments: [{ seq: 0, startedMs: 0, endedMs: 1, text: "x".repeat(10_001) }] })).status).toBe(400);
    const tooMany = Array.from({ length: MAX_SEGMENTS_PER_POST + 1 }, (_, i) => ({ seq: i, startedMs: 0, endedMs: 1, text: "x" }));
    expect((await call("POST", `meetings/${id}/segments`, { segments: tooMany })).status).toBe(400);
    expect((await call("POST", `meetings/${id}/segments`, { segments: tooMany.slice(1) })).status).toBe(200);
    expect((await call("PUT", `meetings/${id}/notes`, { markdown: "x" })).status).toBe(409);
    expect((await call("PUT", `meetings/${id}/jottings`, { markdown: "x", updatedAt: "yesterday-ish" })).status).toBe(400);
    expect((await call("POST", "meetings/nope/finish")).status).toBe(404);
    expect((await call("GET", "meetings/..%2F..%2Fetc")).status).toBe(404);
    expect((await call("GET", "search?q=")).status).toBe(400);
    expect((await call("GET", "nothing/here")).status).toBe(404);
    expect((await call("POST", "folders", { name: "x".repeat(81), space: "private" })).status).toBe(400);
  });
});

describe("the recorder's server", () => {
  let library: LocalLibrary;
  let url: string;
  beforeEach(async () => {
    library = new LocalLibrary(join(temp(), "library.sqlite"));
    closers.push(() => library.close());
    url = await library.start();
  });
  const meeting = async () => (await new ApiClient(new AccessTokenAuthProvider(LIBRARY_URL, library.token), library.fetch).createMeeting({ title: "Live" }));
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/v1/${path}`, { method: "POST", headers: { authorization: `Bearer ${library.token}`, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  it("listens on this Mac only, and takes a meeting's lines and its end with the launch's token", async () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(library.recorderUrl).toBe(url);
    const id = await meeting();
    expect((await post(`meetings/${id}/segments`, { segments: [seg(0, "over the wire")] })).status).toBe(200);
    expect((await post(`meetings/${id}/finish`, undefined)).status).toBe(200);
    const page = (await (await library.fetch(`${LIBRARY_URL}/api/v1/meetings/${id}`)).json()) as { meeting: MeetingDetail };
    expect(page.meeting).toMatchObject({ status: "done", segments: [{ text: "over the wire" }] });
  });

  it("refuses a caller without the token, a browser, and another Host", async () => {
    const id = await meeting();
    const path = `meetings/${id}/segments`;
    const body = { segments: [seg(0, "x")] };
    expect((await post(path, body, { authorization: "Bearer wrong" })).status).toBe(401);
    expect((await post(path, body, { authorization: "" })).status).toBe(401);
    // A web page that can reach 127.0.0.1 sends an Origin; a rebound name sends its own Host.
    expect((await post(path, body, { origin: "https://evil.example" })).status).toBe(403);
    const rebound = await new Promise<number>((resolve, reject) => {
      void import("node:http").then(({ request }) => {
        const req = request(`${url}/api/v1/${path}`, { method: "POST", headers: { host: "evil.example", authorization: `Bearer ${library.token}` } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        req.on("error", reject);
        req.end(JSON.stringify(body));
      });
    });
    expect(rebound).toBe(403);
  });

  it("serves nothing but the recorder's two calls", async () => {
    const id = await meeting();
    const auth = { authorization: `Bearer ${library.token}` };
    expect((await fetch(`${url}/api/v1/meetings/${id}`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${url}/api/v1/meetings`, { headers: auth })).status).toBe(404);
    expect((await fetch(`${url}/api/v1/meetings/${id}`, { method: "DELETE", headers: auth })).status).toBe(404);
    expect((await post("meetings", { title: "Another" })).status).toBe(404);
    expect((await post(`meetings/${id}/segments`, "{broken")).status).toBe(400);
  });
});

describe("the app with no Gateway", () => {
  let fake: FakeServer;
  beforeEach(async () => {
    fake = await new FakeServer().start();
    closers.push(() => fake.stop());
  });

  async function local() {
    const library = new LocalLibrary(join(temp(), "library.sqlite"));
    closers.push(() => library.close());
    await library.start();
    return library;
  }
  /** The system browser: follows the authorize endpoint, then loads the loopback redirect. */
  const browser = async (url: string) => void (await fetch(fake.authorize(url)));

  it("starts on the library, which counts as signed in", async () => {
    const library = await local();
    const auth = new AuthService({ store: tempStore().store, local: library, openBrowser: () => {} });
    auth.restore();
    expect(auth.state).toEqual({ status: "signedIn", method: "local", appUrl: LIBRARY_URL, signIn: 0, error: undefined });
    expect(auth.onThisMac).toBe(true);
    expect(auth.recorderBase).toBe(library.recorderUrl);
    expect(await auth.accessToken()).toBe(library.token);
    await auth.loadMe();
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", email: "" });
    // Nothing to sign out of.
    await auth.signOut();
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", signIn: 0 });
  });

  it("starts on a stored Gateway sign-in when there is one, and asks again for one it can't read", async () => {
    const library = await local();
    const { store, path } = tempStore();
    store.setCredentials({ kind: "token", appUrl: fake.origin, token: "epat_good" });
    const auth = new AuthService({ store: new SecretStore(path, fakeCipher), local: library, openBrowser: () => {} });
    auth.restore();
    expect(auth.state).toMatchObject({ status: "signedIn", method: "token", appUrl: fake.origin });
    expect(auth.onThisMac).toBe(false);
    expect(auth.recorderBase).toBe(fake.origin);

    const broken = new AuthService({ store: new SecretStore(path, { ...fakeCipher, decrypt: () => { throw new Error("keychain"); } }), local: library, openBrowser: () => {} });
    broken.restore();
    expect(broken.state.status).toBe("signedOut");
    expect(broken.state.error).toMatch(/can't read the saved sign-in/);
  });

  it("uses the dev sign-in, unstored, in place of the library", async () => {
    const library = await local();
    const { store } = tempStore();
    const auth = new AuthService({ store, local: library, openBrowser: () => {} });
    auth.restore({ kind: "token", appUrl: fake.origin, token: "epat_good" });
    expect(auth.state).toMatchObject({ status: "signedIn", method: "token", signIn: 0 });
    expect(store.credentials).toBeUndefined();
  });

  it("keeps the library in use while a Gateway sign-in is under way, and moves to the Gateway when it lands", async () => {
    const library = await local();
    const { store } = tempStore();
    const wiped: string[] = [];
    const auth = new AuthService({ store, local: library, openBrowser: browser, signInTimeoutMs: 5000, beforeNewSignIn: async () => void wiped.push("wiped") });
    auth.restore();
    const seen: AuthSnapshot[] = [];
    auth.on("change", (a) => seen.push(a));
    await auth.signIn(fake.origin);
    // Never "signing in" or signed out on the way: the window keeps the app it is showing.
    expect(seen.every((a) => a.status === "signedIn")).toBe(true);
    expect(seen[0]).toMatchObject({ method: "local", connecting: fake.origin, appUrl: LIBRARY_URL });
    expect(auth.state).toMatchObject({ status: "signedIn", method: "oauth", appUrl: fake.origin, signIn: 1, email: "ben@example.com" });
    expect(auth.state.connecting).toBeUndefined();
    expect(auth.onThisMac).toBe(false);
    expect(wiped).toEqual(["wiped"]);
    expect(store.credentials?.kind).toBe("oauth");

    // Disconnected: back on the library, as a new sign-in for the window (a new, empty copy).
    await auth.signOut();
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", appUrl: LIBRARY_URL, signIn: 2 });
    expect(auth.onThisMac).toBe(true);
    expect(store.credentials).toBeUndefined();
    expect(fake.revoked.length).toBe(1);
  });

  it("stays on the library when a Gateway sign-in is cancelled or fails", async () => {
    const library = await local();
    const auth = new AuthService({ store: tempStore().store, local: library, openBrowser: () => {}, signInTimeoutMs: 5000 });
    auth.restore();
    const pending = auth.signIn(fake.origin);
    await new Promise((r) => setTimeout(r, 50));
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", connecting: fake.origin });
    auth.cancelSignIn();
    await pending;
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", appUrl: LIBRARY_URL, signIn: 0 });
    expect(auth.state.connecting).toBeUndefined();
    expect(auth.state.error).toBeUndefined();

    fake.echoResource = "https://other.example.com";
    const failing = new AuthService({ store: tempStore().store, local: library, openBrowser: browser, signInTimeoutMs: 5000 });
    failing.restore();
    await failing.signIn(fake.origin);
    expect(failing.state).toMatchObject({ status: "signedIn", method: "local", appUrl: LIBRARY_URL });
    expect(failing.state.connecting).toBeUndefined();
    expect(failing.state.error).toMatch(/token is for https:\/\/other/);
    expect(failing.onThisMac).toBe(true);

    // A refused token says so and asks for nothing in the app itself.
    await failing.signInWithToken(fake.origin, "epat_bad");
    expect(failing.state).toMatchObject({ status: "signedIn", method: "local" });
    expect(failing.state.error).toBeTruthy();
    expect(failing.state.needsEveryAppSignIn).toBeUndefined();
  });

  it("says why a Gateway sign-in couldn't be kept, and goes on with the library as a new sign-in", async () => {
    const library = await local();
    const auth = new AuthService({
      store: tempStore().store,
      local: library,
      openBrowser: () => {},
      beforeNewSignIn: async () => {
        throw new Error("Couldn't remove the last sign-in's notes from this Mac.");
      },
    });
    auth.restore();
    // Main asks who is signed in at each new sign-in number: the library's answer keeps the reason.
    auth.on("change", (a) => a.signIn === 1 && !a.error && void auth.loadMe());
    await auth.signInWithToken(fake.origin, "epat_good");
    await auth.loadMe();
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", signIn: 1, error: "Couldn't remove the last sign-in's notes from this Mac." });
    expect(auth.onThisMac).toBe(true);
  });

  /** A fetch that holds back the Gateway's answer to "who is this", until `release`. */
  function heldMe() {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = () => {};
    const waiting = new Promise<void>((resolve) => (asked = resolve));
    const fetchImpl: typeof fetch = async (input, init) => {
      if (String(input).endsWith("/api/v1/me")) {
        asked();
        await held;
      }
      return fetch(input, init);
    };
    return { fetchImpl, release, waiting };
  }

  it("a token still being checked isn't put in place after Not now, on either screen", async () => {
    const library = await local();
    // Over the app ("Connect a Gateway"): Not now closes the page, which calls the sign-in off.
    const over = heldMe();
    const { store } = tempStore();
    const auth = new AuthService({ store, local: library, openBrowser: () => {}, fetchImpl: over.fetchImpl });
    auth.restore();
    const pasted = auth.signInWithToken(fake.origin, "epat_good");
    await over.waiting;
    auth.cancelSignIn();
    over.release();
    await pasted;
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", signIn: 0 });
    expect(auth.state.error).toBeUndefined();
    expect(store.credentials).toBeUndefined();

    // Signed out of a Gateway whose sign-in expired: Not now is a sign-out.
    const out = heldMe();
    const expired = tempStore();
    expired.store.expire(fake.origin);
    const again = new AuthService({ store: expired.store, local: library, openBrowser: () => {}, fetchImpl: out.fetchImpl });
    again.restore();
    expect(again.state.status).toBe("signedOut");
    const late = again.signInWithToken(fake.origin, "epat_good");
    await out.waiting;
    await again.signOut();
    out.release();
    await late;
    expect(again.state).toMatchObject({ status: "signedIn", method: "local" });
    expect(expired.store.credentials).toBeUndefined();
  });

  it("a sign-in called off while it is being put in place isn't kept, token or browser", async () => {
    const library = await local();
    const { store } = tempStore();
    // The last copy is being removed for the new sign-in: held until the test lets it go on.
    let reached = () => {};
    let go = () => {};
    let waiting: Promise<void>;
    let held: Promise<void>;
    const arm = () => {
      waiting = new Promise((resolve) => (reached = resolve));
      held = new Promise((resolve) => (go = resolve));
    };
    arm();
    const auth = new AuthService({
      store,
      local: library,
      openBrowser: browser,
      signInTimeoutMs: 5000,
      beforeNewSignIn: async () => {
        reached();
        await held;
      },
    });
    auth.restore();

    const pasted = auth.signInWithToken(fake.origin, "epat_good");
    await waiting!;
    // "Not now" on the Connect page, or a recording that closed it.
    auth.cancelSignIn();
    go();
    await pasted;
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", appUrl: LIBRARY_URL });
    expect(auth.state.error).toBeUndefined();
    expect(store.credentials).toBeUndefined();

    arm();
    const inBrowser = auth.signIn(fake.origin);
    await waiting!;
    auth.cancelSignIn();
    go();
    await inBrowser;
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", appUrl: LIBRARY_URL });
    expect(auth.state.connecting).toBeUndefined();
    expect(auth.state.error).toBeUndefined();
    expect(auth.onThisMac).toBe(true);
    expect(store.credentials).toBeUndefined();
    // The grant the browser gave isn't left valid.
    await expect.poll(() => fake.revoked.length).toBe(1);

    // Still wanted: it lands.
    arm();
    const kept = auth.signInWithToken(fake.origin, "epat_good");
    await waiting!;
    go();
    await kept;
    expect(auth.state).toMatchObject({ status: "signedIn", method: "token", appUrl: fake.origin });
  });

  it("a browser sign-in called off while its grant is being fetched leaves nothing behind", async () => {
    const library = await local();
    const { store } = tempStore();
    // The browser has come back with its code; the Gateway's answer to the exchange is held.
    let reached = () => {};
    const waiting = new Promise<void>((resolve) => (reached = resolve));
    let go = () => {};
    const held = new Promise<void>((resolve) => (go = resolve));
    const fetchImpl: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if (new URL(String(input)).pathname === "/gw/token") {
        reached();
        await held;
      }
      return answer;
    };
    const auth = new AuthService({ store, local: library, openBrowser: browser, signInTimeoutMs: 5000, fetchImpl });
    auth.restore();
    const inBrowser = auth.signIn(fake.origin);
    await waiting;
    expect(auth.state).toMatchObject({ method: "local", connecting: fake.origin });
    auth.cancelSignIn();
    go();
    await inBrowser;
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", appUrl: LIBRARY_URL });
    expect(auth.state.connecting).toBeUndefined();
    expect(store.credentials).toBeUndefined();
    await expect.poll(() => fake.revoked.length).toBe(1);

    // The same from the signed-out screen: not left "signing in".
    const out = tempStore();
    out.store.expire(fake.origin);
    let reachedAgain = () => {};
    const waitingAgain = new Promise<void>((resolve) => (reachedAgain = resolve));
    let goAgain = () => {};
    const heldAgain = new Promise<void>((resolve) => (goAgain = resolve));
    const signedOut = new AuthService({
      store: out.store,
      openBrowser: browser,
      signInTimeoutMs: 5000,
      fetchImpl: async (input, init) => {
        const answer = await fetch(input, init);
        if (new URL(String(input)).pathname === "/gw/token") {
          reachedAgain();
          await heldAgain;
        }
        return answer;
      },
    });
    signedOut.restore();
    const again = signedOut.signIn(fake.origin);
    await waitingAgain;
    expect(signedOut.state.status).toBe("signingIn");
    signedOut.cancelSignIn();
    goAgain();
    await again;
    expect(signedOut.state.status).toBe("signedOut");
    expect(out.store.credentials).toBeUndefined();
  });

  it("remembers an expiry the moment a refresh is refused, whoever asked", async () => {
    const library = await local();
    const { store, path } = tempStore();
    const auth = new AuthService({ store, local: library, openBrowser: browser, signInTimeoutMs: 5000 });
    auth.restore();
    await auth.signIn(fake.origin);
    expect(auth.state.method).toBe("oauth");
    // The Gateway forgets the grant; a caller that reports nothing to the service asks for a token.
    fake.accessTokens.clear();
    fake.refreshTokens.clear();
    await expect(auth.api!.me()).rejects.toMatchObject({ kind: "signedOut" });
    expect(store.credentials).toBeUndefined();
    const next = new AuthService({ store: new SecretStore(path, fakeCipher), local: library, openBrowser: () => {} });
    next.restore();
    expect(next.state).toMatchObject({ status: "signedOut", appUrl: fake.origin, error: "Your sign-in expired. Sign in again." });
  });

  it("stays signed out, in place, when a Gateway's sign-in expires", async () => {
    const library = await local();
    const auth = new AuthService({ store: tempStore().store, local: library, openBrowser: () => {} });
    auth.restore();
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.state).toMatchObject({ method: "token", signIn: 1 });
    expect(auth.handleError(new ApiError("signedOut", "You're signed out. Sign in again."))).toBe(true);
    // Not the library: what the person was doing on the Gateway waits for "Sign in again".
    expect(auth.state).toMatchObject({ status: "signedOut", expired: true, appUrl: fake.origin, method: "token" });
    expect(auth.onThisMac).toBe(false);
  });

  it("an expiry during a browser sign-in over the same Gateway is still an expiry, not the library", async () => {
    const library = await local();
    const { store } = tempStore();
    const auth = new AuthService({ store, local: library, openBrowser: () => {}, signInTimeoutMs: 5000 });
    auth.restore();
    await auth.signInWithToken(fake.origin, "epat_good");
    // "Sign in with Every App" from the app's prompt: the token sign-in is still the one in use.
    const inBrowser = auth.signIn(fake.origin);
    await new Promise((r) => setTimeout(r, 50));
    expect(auth.state.status).toBe("signingIn");
    expect(auth.handleError(new ApiError("signedOut", "You're signed out. Sign in again."), auth.api)).toBe(true);
    expect(auth.state).toMatchObject({ status: "signedOut", expired: true, appUrl: fake.origin });
    expect(auth.onThisMac).toBe(false);
    expect(store.expiredAppUrl).toBe(fake.origin);
    // Called off: nothing of the ended sign-in is put back, and it is still an expiry.
    auth.cancelSignIn();
    await inBrowser;
    expect(auth.state).toMatchObject({ status: "signedOut", expired: true, appUrl: fake.origin });
    expect(auth.api).toBeUndefined();
  });

  it("asks for the Gateway again after an expiry and a relaunch, until the person signs in or chooses this Mac", async () => {
    const library = await local();
    const { store, path } = tempStore();
    const first = new AuthService({ store, local: library, openBrowser: () => {} });
    first.restore();
    await first.signInWithToken(fake.origin, "epat_good");
    first.handleError(new ApiError("signedOut", "You're signed out. Sign in again."));
    expect(store.credentials).toBeUndefined();

    // The next launch: not the library, as if there had never been a Gateway.
    const launch = () => {
      const auth = new AuthService({ store: new SecretStore(path, fakeCipher), local: library, openBrowser: () => {} });
      auth.restore();
      return auth;
    };
    const again = launch();
    expect(again.state).toMatchObject({ status: "signedOut", appUrl: fake.origin, error: "Your sign-in expired. Sign in again." });
    expect(again.state.expired).toBeUndefined();
    expect(again.onThisMac).toBe(false);
    // A dev sign-in still comes first.
    const dev = new AuthService({ store: new SecretStore(path, fakeCipher), local: library, openBrowser: () => {} });
    dev.restore({ kind: "token", appUrl: fake.origin, token: "epat_good" });
    expect(dev.state).toMatchObject({ status: "signedIn", method: "token" });

    // "Not now": the library, and that is where the app starts from then on.
    await again.signOut();
    expect(again.state).toMatchObject({ status: "signedIn", method: "local", appUrl: LIBRARY_URL });
    expect(again.state.error).toBeUndefined();
    expect(launch().state).toMatchObject({ status: "signedIn", method: "local" });

    // Signing in again after an expiry forgets it too.
    first.handleError(new ApiError("signedOut", "You're signed out. Sign in again."));
    await first.signInWithToken(fake.origin, "epat_good");
    expect(first.state).toMatchObject({ status: "signedIn", method: "token" });
    expect(launch().state).toMatchObject({ status: "signedIn", method: "token", appUrl: fake.origin });
    await first.signOut();
    expect(launch().state).toMatchObject({ status: "signedIn", method: "local" });
  });

  it("a sign-out during a sign-in in the browser calls it off and stays where the sign-out left the app", async () => {
    const library = await local();
    const { store, path } = tempStore();
    // Signed out with a Gateway to ask for (its sign-in expired before this launch).
    store.expire(fake.origin);
    const auth = new AuthService({ store: new SecretStore(path, fakeCipher), local: library, openBrowser: () => {}, signInTimeoutMs: 5000 });
    auth.restore();
    const pending = auth.signIn(fake.origin);
    await new Promise((r) => setTimeout(r, 50));
    expect(auth.state.status).toBe("signingIn");
    // "Not now".
    await auth.signOut();
    await pending;
    expect(auth.state).toMatchObject({ status: "signedIn", method: "local", appUrl: LIBRARY_URL });
    expect(auth.onThisMac).toBe(true);
  });

  /** A recorder (the fake helper) and its controller, on that sign-in. */
  async function recorder(auth: AuthService) {
    const helper = new HelperSupervisor({
      path: join(import.meta.dirname, "..", "scripts", "fake-helper.mjs"),
      freshToken: () => recording.recorderToken(true),
      env: { FAKE_HELPER_LINE_MS: "50" },
      initialBackoffMs: 20,
      log: () => {},
    });
    closers.push(() => helper.stop());
    const recording: RecordingController = new RecordingController(auth, helper);
    recording.transcription = async () => fake.speech;
    helper.start();
    await until(() => (helper.state.status === "ready" && helper.state.permissions ? true : undefined));
    return recording;
  }
  const localMeetings = async (library: LocalLibrary) =>
    ((await (await library.fetch(`${LIBRARY_URL}/api/v1/meetings`)).json()) as { meetings: unknown[] }).meetings;

  it("starts nothing when a Gateway is connected while a recording was starting", async () => {
    const library = await local();
    const auth = new AuthService({ store: tempStore().store, local: library, openBrowser: () => {} });
    auth.restore();
    const recording = await recorder(auth);
    // Connected while the speech model was being got ready: before any meeting is made.
    recording.transcription = async () => {
      await auth.signInWithToken(fake.origin, "epat_good");
      return fake.speech;
    };
    await expect(recording.start({ title: "Moved early" })).rejects.toThrow(/changed where it keeps your meetings/);
    expect(recording.state.state).toBe("idle");
    expect(await localMeetings(library)).toEqual([]);
    expect(fake.meetings).toEqual([]);

    // And back, this time after the meeting was made: it is removed where it was made, and the
    // recorder is never given the other place's address or token.
    recording.transcription = async () => fake.speech;
    const token = auth.accessToken.bind(auth);
    auth.accessToken = async () => {
      await auth.signOut();
      return token();
    };
    await expect(recording.start({ title: "Moved late" })).rejects.toThrow(/changed where it keeps your meetings/);
    auth.accessToken = token;
    expect(auth.onThisMac).toBe(true);
    expect(recording.state.state).toBe("idle");
    await until(() => (fake.deleted.length === 1 ? true : undefined));
    expect(fake.requests.some((r) => r.path.endsWith("/segments"))).toBe(false);
    expect(await localMeetings(library)).toEqual([]);
  });

  it("gives the recorder a token only for the place its recording posts to", async () => {
    const library = await local();
    const auth = new AuthService({ store: tempStore().store, local: library, openBrowser: () => {} });
    auth.restore();
    const recording = await recorder(auth);
    expect(await recording.recorderToken()).toBeUndefined(); // nothing is recording
    await recording.start({ title: "On this Mac" });
    expect(await recording.recorderToken(true)).toBe(library.token);
    // A Gateway is connected while it records: the Gateway's token is not for the library's
    // recorder, and the library's would not be for the Gateway.
    await auth.signInWithToken(fake.origin, "epat_good");
    expect(auth.onThisMac).toBe(false);
    expect(await recording.recorderToken()).toBeUndefined();
    expect(await recording.recorderToken(true)).toBeUndefined();
    await recording.stop();

    await recording.start({ title: "On the Gateway" });
    expect(await recording.recorderToken()).toBe("epat_good");
    await auth.signOut();
    expect(auth.onThisMac).toBe(true);
    expect(await recording.recorderToken(true)).toBeUndefined();
    await recording.stop();
    // The sign-in changes while the token is being fetched.
    await recording.start({ title: "On this Mac again" });
    const fresh = auth.freshAccessToken.bind(auth);
    auth.freshAccessToken = async () => {
      await auth.signInWithToken(fake.origin, "epat_good");
      return fresh();
    };
    expect(await recording.recorderToken(true)).toBeUndefined();
    await recording.stop();
  });

  it("says so, and makes no meeting, when the recorder's server can't be started", async () => {
    const library = await local();
    const noServer = { appUrl: library.appUrl, fetch: library.fetch, token: library.token, recorderUrl: undefined };
    const auth = new AuthService({ store: tempStore().store, local: noServer, openBrowser: () => {} });
    auth.restore();
    const recording = await recorder(auth);
    await expect(recording.start({ title: "Nowhere to post" })).rejects.toThrow(/couldn't open its library on this Mac/);
    expect(await localMeetings(library)).toEqual([]);
    // What must be up first can also refuse (main tries the server once more there).
    recording.prepare = async () => {
      throw new Error("Every App couldn't open its library on this Mac. Quit Every App and open it again.");
    };
    await expect(recording.start({ title: "Still nowhere" })).rejects.toThrow(/couldn't open its library/);
    expect(recording.state.state).toBe("idle");
  });

  it("records into the library: the recorder posts to this Mac and the meeting is done at Stop", async () => {
    const library = await local();
    const auth = new AuthService({ store: tempStore().store, local: library, openBrowser: () => {} });
    auth.restore();
    const recording = await recorder(auth);
    await recording.start({ title: "No Gateway" });
    expect(recording.place).toBe(LIBRARY_URL);
    const meetingId = recording.state.meetingId!;
    await until(() => recording.state.lastLine);
    await recording.stop();
    expect(recording.state.state).toBe("idle");
    const page = await auth.api!.meeting(meetingId);
    expect(page).toMatchObject({ id: meetingId, title: "No Gateway", status: "done" });
    expect(((await auth.api!.call("GET", `api/v1/meetings/${meetingId}`)) as { meeting: MeetingDetail }).meeting.segments.length).toBeGreaterThan(0);
    // Nothing went to a Gateway.
    expect(fake.requests.filter((r) => r.path.startsWith("/api/"))).toEqual([]);
  });
});

function until<T>(f: () => T | undefined, ms = 4000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      const v = f();
      if (v) return resolve(v);
      if (Date.now() - t0 > ms) return reject(new Error("timed out"));
      setTimeout(tick, 10);
    };
    tick();
  });
}
