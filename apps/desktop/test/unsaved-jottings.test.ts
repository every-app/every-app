// Notepad text that couldn't be saved (src/renderer/src/unsavedJottings.ts): sent again when the
// person who typed it is signed in, and never through anyone else's sign-in.

import { afterEach, describe, expect, it } from "vitest";
import { DebouncedSaver } from "../src/renderer/src/saver";
import {
  afterSaved,
  heldSavers,
  Notepad,
  NotTheirs,
  ownerKey,
  release,
  retryUnsavedJottings,
  sender,
  signedIn,
  track,
  type Live,
  type Sender,
} from "../src/renderer/src/unsavedJottings";

const SCRIBE = "https://scribe.example";

interface Server {
  online: boolean;
  /** What reached Scribe, with whose sign-in. */
  sent: string[];
  /** While set, an answer waits for it. */
  gate?: Promise<void>;
  /** The notepad as Scribe has it. */
  kept: string;
  /** When each text that reached Scribe says it was typed. */
  times: string[];
}

const server = (kept = ""): Server => ({ online: false, sent: [], kept, times: [] });

/** One sign-in in the window. `over`: main refuses its calls (someone signed in after it). */
function signIn(as: string, to: Server, appUrl = SCRIBE) {
  const state = { over: false };
  const via: Sender = {
    save: async (_meetingId, markdown, updatedAt) => {
      if (state.over) throw new Error("Refused: that sign-in is over.");
      await to.gate;
      if (!to.online) throw new Error("offline");
      to.sent.push(`${as}: ${markdown}`);
      to.times.push(updatedAt);
      to.kept = markdown;
      return { jottings: { markdown, updatedAt } };
    },
    remember: async () => {},
  };
  return {
    via,
    /** What the window shows. `known`: its local copy has learned who it is (the first sync). */
    live: (known = true): Live => ({ ...via, owner: known ? ownerKey(appUrl, as) : undefined }),
    end: () => void (state.over = true),
  };
}

/** A notepad's saver, as jottings.ts makes it. */
function notepad(): DebouncedSaver {
  const saver: DebouncedSaver = new DebouncedSaver(
    async (markdown, updatedAt) => {
      const now = sender(saver);
      if (!now) throw new NotTheirs();
      await now.save("m1", markdown, updatedAt);
    },
    () => {},
    60_000,
  );
  return saver;
}

afterEach(() => signedIn(undefined));

describe("unsaved notepads", () => {
  it("a closed notepad's text goes out when its owner is signed in again, without waiting to come back online", async () => {
    const scribe = server();
    const first = signIn("alice", scribe);
    await signedIn(first.live());
    const saver = notepad();
    track(saver, first.via, "m1");
    saver.change("- typed while her sign-in had expired");
    // She leaves the page: the save fails, and the text is held.
    await release(saver);
    expect(heldSavers()).toBe(1);

    // She signs in again. The window starts a new local copy, which learns who she is at its first sync.
    await signedIn(undefined);
    first.end();
    scribe.online = true;
    const again = signIn("alice", scribe);
    await signedIn(again.live(false));
    expect(scribe.sent).toEqual([]);
    await signedIn(again.live());
    expect(scribe.sent).toEqual(["alice: - typed while her sign-in had expired"]);
    expect(heldSavers()).toBe(0);
  });

  it("is kept when the window's copy is replaced under the same sign-in (the file's pages couldn't be read), also before the copy knew who it is", async () => {
    const scribe = server();
    const hers = signIn("alice", scribe);
    // The moment after a sign-in: the first sync hasn't said who she is.
    await signedIn(hers.live(false));
    const saver = notepad();
    track(saver, hers.via, "m1");
    saver.change("- typed offline, right after signing in");
    // The copy is replaced by one in memory: the pages close, the new copy has the same calls to
    // Scribe (store/react.tsx keeps `remote`) and its own way to remember a save.
    await release(saver);
    await signedIn(undefined);
    const inMemory: Sender = { ...hers.via, remember: async () => {} };
    await signedIn({ ...inMemory, owner: undefined });
    expect(heldSavers()).toBe(1);

    scribe.online = true;
    await signedIn({ ...inMemory, owner: hers.live().owner });
    expect(scribe.sent).toEqual(["alice: - typed offline, right after signing in"]);
    expect(heldSavers()).toBe(0);
  });

  it("is carried on from by a notepad opened in the copy that replaced the first one, before that copy's first sync, so text typed next doesn't replace it", async () => {
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const first = notepad();
    track(first, hers.via, "m1");
    first.change("- typed offline during the call");
    // The file's pages can't be read: the pages close and a copy in memory takes over, offline, so
    // it can't sync and doesn't say who is signed in.
    await release(first);
    await signedIn(undefined);
    const inMemory: Sender = { ...hers.via, remember: async () => {} };
    await signedIn({ ...inMemory, owner: undefined });

    // She opens the notepad again: it shows what she typed, and she types on and closes it.
    const second = notepad();
    expect(track(second, inMemory, "m1")?.markdown).toBe("- typed offline during the call");
    expect(heldSavers()).toBe(1);
    second.change("- typed offline during the call\n- and after the copy was replaced");
    await release(second);

    scribe.online = true;
    await signedIn({ ...inMemory, owner: hers.live().owner });
    expect(scribe.kept).toBe("- typed offline during the call\n- and after the copy was replaced");
    expect(heldSavers()).toBe(0);
  });

  it("carried on from in the copy that replaced the first one, it is still hers when that sign-in ends before the copy has synced", async () => {
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const first = notepad();
    track(first, hers.via, "m1");
    first.change("- typed offline during the call");
    await release(first);
    await signedIn(undefined);
    const inMemory: Sender = { ...hers.via, remember: async () => {} };
    await signedIn({ ...inMemory, owner: undefined });
    // Opened again and closed, still offline: the text is in the new notepad's saver now.
    const second = notepad();
    expect(track(second, inMemory, "m1")?.markdown).toBe("- typed offline during the call");
    await release(second);
    expect(heldSavers()).toBe(1);

    // Her sign-in expires before the copy in memory ever synced, and she signs in again.
    await signedIn(undefined);
    hers.end();
    const again = signIn("alice", scribe);
    await signedIn(again.live(false));
    expect(heldSavers()).toBe(1);
    scribe.online = true;
    await signedIn(again.live());
    expect(scribe.sent).toEqual(["alice: - typed offline during the call"]);
    expect(heldSavers()).toBe(0);
  });

  it("what was typed under a sign-in follows what its copy says last, when the first copy had it wrong (a file that wasn't theirs)", async () => {
    const scribe = server();
    // Bob's sign-in, over a file that says Alice (a copy that should have been deleted): the first
    // sync would have thrown it away, but its pages couldn't be read before that.
    const his = signIn("bob", scribe);
    await signedIn({ ...his.via, owner: ownerKey(SCRIBE, "alice") });
    const first = notepad();
    track(first, his.via, "m1");
    first.change("- typed under his sign-in");
    await release(first);
    const elsewhere = notepad();
    track(elsewhere, his.via, "m2");
    elsewhere.change("- his, and never opened again");
    await release(elsewhere);
    await signedIn(undefined);
    const inMemory: Sender = { ...his.via, remember: async () => {} };
    await signedIn({ ...inMemory, owner: undefined });

    // Opened again under the same sign-in, it carries on from what was typed under it.
    const second = notepad();
    const shown: Array<string | undefined> = [];
    expect(track(second, inMemory, "m1", (held) => shown.push(held?.markdown))?.markdown).toBe("- typed under his sign-in");
    second.change("- typed under his sign-in\n- and more");

    // The sync says it is Bob. Both are his from here on: the open one saves as him, and the
    // closed one is held for him, not for Alice.
    await signedIn({ ...inMemory, owner: ownerKey(SCRIBE, "bob") });
    expect(shown).toEqual([undefined]);
    await release(second);
    expect(heldSavers()).toBe(2);
    await signedIn(undefined);
    his.end();
    scribe.online = true;
    await signedIn(signIn("alice", scribe).live());
    expect(scribe.sent).toEqual([]);
    expect(heldSavers()).toBe(2);
    await signedIn(undefined);
    await signedIn(signIn("bob", scribe).live());
    expect(scribe.sent.sort()).toEqual(["bob: - his, and never opened again", "bob: - typed under his sign-in\n- and more"]);
    expect(heldSavers()).toBe(0);
  });

  it("is not carried on from under another sign-in whose copy hasn't said who it is", async () => {
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const first = notepad();
    track(first, hers.via, "m1");
    first.change("- hers");
    await release(first);
    await signedIn(undefined);
    hers.end();
    // Someone signed in after her, and the first sync hasn't said who.
    const next = signIn("bob", scribe);
    await signedIn(next.live(false));
    const second = notepad();
    expect(track(second, next.via, "m1")).toBeUndefined();
    await signedIn(next.live());
    await release(second);
    // Hers is still held for her.
    expect(heldSavers()).toBe(1);
    scribe.online = true;
    await signedIn(signIn("alice", scribe).live());
    expect(scribe.sent).toEqual(["alice: - hers"]);
    expect(heldSavers()).toBe(0);
  });

  it("is dropped when it was typed before the copy knew who signed in and another sign-in took its place", async () => {
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live(false));
    const saver = notepad();
    track(saver, hers.via, "m1");
    saver.change("- nobody can say whose this is");
    await release(saver);
    await signedIn(undefined);
    hers.end();
    await signedIn(signIn("alice", scribe).live(false));
    expect(heldSavers()).toBe(0);
  });

  it("is never sent through someone else's sign-in, not even as its page closes", async () => {
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const saver = notepad();
    track(saver, hers.via, "m1");
    saver.change("- hers");
    scribe.online = true;

    // Her sign-in expired with the notepad open, and Bob signed in from the banner: his sign-in
    // is live by the time her page closes (and flushes), before and after his copy knows it is him.
    hers.end();
    const his = signIn("bob", scribe);
    await signedIn(his.live(false));
    await release(saver);
    await retryUnsavedJottings();
    await signedIn(his.live());
    await retryUnsavedJottings();
    await saver.flush();
    // Nobody signed in at all.
    await signedIn(undefined);
    await saver.flush();
    // The same id on another Scribe (two test servers both call their one user "alice").
    const elsewhere = signIn("alice", scribe, "https://other.example");
    await signedIn(elsewhere.live());
    await saver.flush();
    expect(scribe.sent).toEqual([]);
    expect(saver.unsaved).toBe(true);

    await signedIn(signIn("alice", scribe).live());
    expect(scribe.sent).toEqual(["alice: - hers"]);
    expect(heldSavers()).toBe(0);
  });

  it("a save that fails after its notepad closed is still held", async () => {
    const scribe = server();
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const saver = notepad();
    track(saver, hers.via, "m1");
    // The pause after typing ended: the save is on its way when she leaves the page.
    let answer!: () => void;
    scribe.gate = new Promise((resolve) => (answer = resolve));
    saver.change("- slow");
    const sending = saver.flush();
    const closing = release(saver);
    scribe.online = false;
    answer();
    await Promise.all([sending, closing]);
    expect(saver.unsaved).toBe(true);
    expect(heldSavers()).toBe(1);

    scribe.online = true;
    await retryUnsavedJottings();
    expect(scribe.sent).toEqual(["alice: - slow"]);
    expect(heldSavers()).toBe(0);
  });

  it("a notepad opened before the copy knew who is signed in saves through its own sign-in, also as it closes", async () => {
    const scribe = server();
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live(false));
    const quick = notepad();
    track(quick, hers.via, "m1");
    // Typed and left within the pause: the last text still goes out.
    quick.change("- quick");
    await release(quick);
    expect(scribe.sent).toEqual(["alice: - quick"]);
    expect(heldSavers()).toBe(0);

    // Offline instead: held, and hers once her copy says who she is, wherever she signs in next.
    scribe.online = false;
    const early = notepad();
    track(early, hers.via, "m1");
    early.change("- early");
    await release(early);
    expect(heldSavers()).toBe(1);
    await signedIn(hers.live());
    hers.end();
    await signedIn(undefined);
    scribe.online = true;
    await signedIn(signIn("bob", scribe).live());
    await early.flush();
    expect(scribe.sent).toEqual(["alice: - quick"]);
    await signedIn(signIn("alice", scribe).live());
    expect(scribe.sent).toEqual(["alice: - quick", "alice: - early"]);
    expect(heldSavers()).toBe(0);
  });

  it("text nobody is known to have typed never leaves through a later sign-in: main refuses its own once it is over", async () => {
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live(false));
    const saver = notepad();
    track(saver, hers.via, "m1");
    saver.change("- before the first sync");
    await release(saver);
    // Her sign-in ended before its copy ever synced, and Bob signed in.
    hers.end();
    scribe.online = true;
    const held = heldSavers();
    await signedIn(signIn("bob", scribe).live());
    await retryUnsavedJottings();
    expect(scribe.sent).toEqual([]);
    expect(saver.unsaved).toBe(true);
    // It can't be sent as anyone any more, so it isn't kept to be tried again at every sign-in.
    expect(heldSavers()).toBe(held - 1);
  });

  it("a notepad reopened while its text is still unsaved carries on from that text, not from the older saved one", async () => {
    const held = heldSavers();
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    // Offline: "A" is what Scribe and the local copy have, and she adds B.
    const first = notepad();
    expect(track(first, hers.via, "m1")).toBeUndefined();
    first.change("A B");
    const typedAt = first.unsavedText!.updatedAt;
    await release(first);
    expect(first.unsaved).toBe(true);
    // Another meeting's notepad starts from its own text.
    const other = notepad();
    expect(track(other, hers.via, "m2")).toBeUndefined();
    await release(other);
    // Ten minutes later she opens the meeting again, still offline: the page shows what she typed.
    const second = notepad();
    expect(track(second, hers.via, "m1")).toEqual({ markdown: "A B", updatedAt: typedAt });
    expect(second.unsavedText?.markdown).toBe("A B");
    second.change("A B C");
    scribe.online = true;
    await retryUnsavedJottings();
    expect(scribe.sent).toEqual(["alice: A B C"]);
    await release(second);
    expect(heldSavers()).toBe(held);
  });

  it("someone else's unsaved text never opens in a notepad", async () => {
    const held = heldSavers();
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const first = notepad();
    track(first, hers.via, "m1");
    first.change("- hers");
    await release(first);
    hers.end();
    const his = signIn("bob", scribe);
    await signedIn(his.live());
    const second = notepad();
    expect(track(second, his.via, "m1")).toBeUndefined();
    await release(second);
    // Hers is still held for her.
    expect(heldSavers()).toBe(held + 1);
    scribe.online = true;
    const again = signIn("alice", scribe);
    await signedIn(again.live());
    expect(scribe.sent).toEqual(["alice: - hers"]);
    expect(heldSavers()).toBe(held);
  });

  it("an open notepad is retried when the window is back online", async () => {
    const held = heldSavers();
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const saver = notepad();
    track(saver, hers.via, "m1");
    saver.change("- open");
    await saver.flush();
    expect(saver.unsaved).toBe(true);
    scribe.online = true;
    await retryUnsavedJottings();
    expect(scribe.sent).toEqual(["alice: - open"]);
    await release(saver);
    expect(heldSavers()).toBe(held);
  });

  it("a notepad shows the copy's text until something is typed, and unsaved text from before as typed", async () => {
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const first = new Notepad(notepad(), hers.via, "m1");
    // Nothing of its own while the page loads.
    expect(first.page(undefined)).toBeNull();
    const fresh = first.page("from the copy");
    expect(fresh).toEqual({ id: "m1", markdown: "from the copy", typed: false });
    // Nothing changed: the same object, so the page doesn't draw again.
    expect(first.page("from the copy")).toBe(fresh);
    // A newer text arrives from another Mac before anything is typed here: taken.
    expect(first.page("from another Mac")).toEqual({ id: "m1", markdown: "from another Mac", typed: false });
    // Typed here: the window's text leads, whatever the copy says later, also while its page is away.
    const typed = first.type("typed here");
    expect(first.page("from another Mac, again")).toBe(typed);
    expect(first.page(undefined)).toBe(typed);
    await first.close();
    // Another meeting's notepad starts from its own text; this one's, opened again, from what is unsaved.
    const other = new Notepad(notepad(), hers.via, "m2");
    expect(other.page(undefined)).toBeNull();
    expect(other.page("other")).toEqual({ id: "m2", markdown: "other", typed: false });
    await other.close();
    const again = new Notepad(notepad(), hers.via, "m1");
    expect(again.page("from another Mac")).toEqual({ id: "m1", markdown: "typed here", typed: true });
    scribe.online = true;
    await again.close();
  });

  it("text typed before the saved text was seen goes after it", () => {
    expect(afterSaved("", "typed")).toBe("typed");
    expect(afterSaved("before the call\n", "typed")).toBe("before the call\ntyped");
    // Nothing is guessed from how the two look: a saved line is never taken for the start of the typed one.
    expect(afterSaved("budget\n$1", "$10 taxi")).toBe("budget\n$1\n$10 taxi");
  });
});

describe("a recording's notepad, open before its meeting's page has loaded", () => {
  it("what is typed then is held, and goes after the saved text when the page arrives", async () => {
    const held = heldSavers();
    // The notes written before the call are saved as the recording starts.
    const scribe = server("- before the call");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const saver = notepad();
    const pad = new Notepad(saver, hers.via, "m1");
    expect(pad.page(undefined)).toBeNull();
    expect(pad.type("- typed at once")).toEqual({ id: "m1", markdown: "- typed at once", typed: true });
    expect(pad.page(undefined)).toEqual({ id: "m1", markdown: "- typed at once", typed: true });
    // Nothing is sent over notes the window hasn't shown yet.
    await saver.flush();
    expect(scribe.sent).toEqual([]);
    // The page arrives: the notepad shows both, and that is what is saved, once.
    const joined = "- before the call\n- typed at once";
    expect(pad.page("- before the call")).toEqual({ id: "m1", markdown: joined, typed: true });
    await saver.flush();
    expect(scribe.sent).toEqual([`alice: ${joined}`]);
    // From here on the window's text leads: a correction replaces, and deleting everything is saved as that.
    pad.type("- before the call\n- corrected");
    expect(pad.page(joined)).toEqual({ id: "m1", markdown: "- before the call\n- corrected", typed: true });
    pad.type("");
    await pad.close();
    expect(scribe.sent).toEqual([`alice: ${joined}`, "alice: "]);
    expect(heldSavers()).toBe(held);
  });

  it("typed and deleted again before the page arrives, the notepad is as saved and follows the copy", async () => {
    const scribe = server("- before the call");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const saver = notepad();
    const pad = new Notepad(saver, hers.via, "m1");
    pad.page(undefined);
    pad.type("x");
    pad.type("");
    expect(pad.page("- before the call")).toEqual({ id: "m1", markdown: "- before the call", typed: false });
    // Not an edit: a newer text from another Mac is still taken, and nothing is sent.
    expect(pad.page("- from another Mac")).toEqual({ id: "m1", markdown: "- from another Mac", typed: false });
    await pad.close();
    expect(scribe.sent).toEqual([]);
  });

  it("offline, typed, left and opened again before the page ever loaded: the notepad shows what was typed, and all of it is saved", async () => {
    const held = heldSavers();
    const scribe = server();
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    // The connection dropped before the page was fetched.
    const first = new Notepad(notepad(), hers.via, "m1");
    expect(first.page(undefined)).toBeNull();
    first.type("A B");
    await first.close();
    expect(heldSavers()).toBe(held + 1);
    // Back on the page, still offline and not loaded: what she typed is there, and she adds to it.
    const second = new Notepad(notepad(), hers.via, "m1");
    expect(second.page(undefined)).toEqual({ id: "m1", markdown: "A B", typed: true });
    second.type("A B x");
    await second.close();
    expect(scribe.sent).toEqual([]);
    scribe.online = true;
    await retryUnsavedJottings();
    expect(scribe.sent).toEqual(["alice: A B x"]);
    expect(heldSavers()).toBe(held);
  });

  it("a notepad that closes before its page arrived sends what was typed as it is, and carries on from it when opened again", async () => {
    const scribe = server("- before the call");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const first = new Notepad(notepad(), hers.via, "m1");
    first.page(undefined);
    first.type("typed");
    await first.close();
    // Nothing to join it to without the page: it goes as typed, as every keystroke did before.
    expect(scribe.sent).toEqual(["alice: typed"]);
    // Opened again with the page there: the copy's text, never the two joined a second time.
    const second = new Notepad(notepad(), hers.via, "m1");
    expect(second.page("typed")).toEqual({ id: "m1", markdown: "typed", typed: false });
    await second.close();
    expect(scribe.sent).toEqual(["alice: typed"]);
  });

  it("a window that unloads before the page arrived sends what was typed, as it is", async () => {
    const scribe = server("- before the call");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const saver = notepad();
    const pad = new Notepad(saver, hers.via, "m1");
    pad.page(undefined);
    pad.type("typed");
    pad.unload();
    await saver.flush();
    expect(scribe.sent).toEqual(["alice: typed"]);
    await pad.close();
  });

  it("the joined text keeps the time it was typed, so a save made elsewhere since is still the newer one", async () => {
    const scribe = server("- before the call");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    let clock = "2026-12-16T10:00:06.000Z";
    const saver = notepad();
    const pad = new Notepad(saver, hers.via, "m1", undefined, undefined, () => new Date(clock));
    pad.page(undefined);
    pad.type("typed at :06");
    // Another Mac saves at :07; a page fetched before that arrives at :08.
    clock = "2026-12-16T10:00:08.000Z";
    pad.page("- before the call");
    expect(saver.unsavedText).toEqual({ markdown: "- before the call\ntyped at :06", updatedAt: "2026-12-16T10:00:06.000Z" });
    await pad.close();
    // Handed over as it closes, it keeps its time too.
    const closing = notepad();
    const second = new Notepad(closing, hers.via, "m2", undefined, undefined, () => new Date(clock));
    second.page(undefined);
    second.type("typed at :08");
    clock = "2026-12-16T10:00:09.000Z";
    scribe.online = false;
    await second.close();
    expect(closing.unsavedText).toEqual({ markdown: "typed at :08", updatedAt: "2026-12-16T10:00:08.000Z" });
    scribe.online = true;
    await retryUnsavedJottings();
  });

  it("text that has waited long enough for its page goes out as typed, and leads from there", async () => {
    const scribe = server("- before the call");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const saver = notepad();
    const pad = new Notepad(saver, hers.via, "m1", undefined, 20);
    pad.page(undefined);
    pad.type("typed");
    pad.type("typed, and more");
    expect(saver.unsavedText).toBeNull();
    await new Promise((done) => setTimeout(done, 60));
    // Notes are never only in the window for long: Stop writes the meeting's notes from what is saved.
    expect(saver.unsavedText?.markdown).toBe("typed, and more");
    await saver.flush();
    expect(scribe.sent).toEqual(["alice: typed, and more"]);
    // The page arrives after all: nothing is joined to what the window sent itself.
    expect(pad.page("typed, and more")).toEqual({ id: "m1", markdown: "typed, and more", typed: true });
    await pad.close();
    expect(scribe.sent).toEqual(["alice: typed, and more"]);
  });

  it("a loaded page's notepad carries on from unsaved text typed over what was saved, as it is", async () => {
    const scribe = server("A");
    const hers = signIn("alice", scribe);
    await signedIn(hers.live());
    const first = new Notepad(notepad(), hers.via, "m1");
    expect(first.page("A")).toEqual({ id: "m1", markdown: "A", typed: false });
    // A newer text from another Mac is taken until something is typed here.
    expect(first.page("A, from another Mac")).toEqual({ id: "m1", markdown: "A, from another Mac", typed: false });
    first.type("B");
    expect(first.page("A, from another Mac")).toEqual({ id: "m1", markdown: "B", typed: true });
    await first.close();
    // Reopened before its page is back from the copy, then with it: her text, not joined to anything.
    const second = new Notepad(notepad(), hers.via, "m1");
    expect(second.page(undefined)).toEqual({ id: "m1", markdown: "B", typed: true });
    second.type("B C");
    expect(second.page("A, from another Mac")).toEqual({ id: "m1", markdown: "B C", typed: true });
    scribe.online = true;
    await second.close();
    expect(scribe.sent).toEqual(["alice: B C"]);
  });
});

describe("a notepad opened in the moment after a sign-in, before the copy knows who signed in", () => {
  /** Alice typed "A B" over the saved "A"; her sign-in expired before it could be saved, and she signs in again. */
  async function signedInAgain() {
    const scribe = server("A");
    const first = signIn("alice", scribe);
    await signedIn(first.live());
    const before = new Notepad(notepad(), first.via, "m1");
    before.page("A");
    before.type("A B");
    await before.close();
    await signedIn(undefined);
    first.end();
    scribe.online = true;
    const again = signIn("alice", scribe);
    // The window is drawn again for the new sign-in, whose copy is empty: nobody is known yet.
    await signedIn(again.live(false));
    return { scribe, again };
  }

  it("what she couldn't save before comes into the open notepad once the copy knows her, with what she typed since after it", async () => {
    const held = heldSavers();
    const { scribe, again } = await signedInAgain();
    const shown: unknown[] = [];
    const saver = notepad();
    const pad = new Notepad(saver, again.via, "m1", (now) => shown.push(now));
    expect(pad.page(undefined)).toBeNull();
    pad.type("C");
    // The page arrives first, with the text from before her edit: nothing is joined to it yet.
    expect(pad.page("A")).toEqual({ id: "m1", markdown: "C", typed: true });
    await saver.flush();
    expect(scribe.sent).toEqual([]);
    // The first sync says who she is: her text from before leads, and "C" goes after it.
    await signedIn(again.live());
    expect(shown).toEqual([{ id: "m1", markdown: "A B\nC", typed: true }]);
    await pad.close();
    // Sent from one place: "A B" on its own would have lost to the notepad's next save.
    expect(scribe.sent).toEqual(["alice: A B\nC"]);
    expect(heldSavers()).toBe(held);
  });

  it("with nothing typed since, the notepad shows what she couldn't save, as typed when it was", async () => {
    const { scribe, again } = await signedInAgain();
    const shown: unknown[] = [];
    const saver = notepad();
    const pad = new Notepad(saver, again.via, "m1", (now) => shown.push(now));
    expect(pad.page("A")).toEqual({ id: "m1", markdown: "A", typed: false });
    await signedIn(again.live());
    expect(shown).toEqual([{ id: "m1", markdown: "A B", typed: true }]);
    expect(pad.page("A")).toEqual({ id: "m1", markdown: "A B", typed: true });
    await pad.close();
    expect(scribe.sent).toEqual(["alice: A B"]);
  });

  it("with nothing of hers from before, what she typed goes after the saved text once the copy knows her", async () => {
    const scribe = server("A");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live(false));
    const shown: unknown[] = [];
    const saver = notepad();
    const pad = new Notepad(saver, hers.via, "m1", (now) => shown.push(now));
    pad.page(undefined);
    pad.type("C");
    pad.page("A");
    expect(saver.unsavedText).toBeNull();
    await signedIn(hers.live());
    expect(shown).toEqual([{ id: "m1", markdown: "A\nC", typed: true }]);
    await pad.close();
    expect(scribe.sent).toEqual(["alice: A\nC"]);
  });

  it("text the page already shows is edited as it is: nothing is joined when the copy learns who she is", async () => {
    const scribe = server("A");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live(false));
    const shown: unknown[] = [];
    const saver = notepad();
    const pad = new Notepad(saver, hers.via, "m1", (now) => shown.push(now));
    // The page is there before the first sync has said who signed in.
    expect(pad.page("A")).toEqual({ id: "m1", markdown: "A", typed: false });
    pad.type("A C");
    expect(saver.unsavedText?.markdown).toBe("A C");
    await signedIn(hers.live());
    expect(shown).toEqual([{ id: "m1", markdown: "A C", typed: true }]);
    // Deleting everything is saved as that, too.
    pad.type("");
    expect(pad.page("A")).toEqual({ id: "m1", markdown: "", typed: true });
    await pad.close();
    expect(scribe.sent).toEqual(["alice: A C", "alice: "]);
  });

  it("an edit of the text the page shows and her text from before are both kept, each whole", async () => {
    const { scribe, again } = await signedInAgain();
    const shown: unknown[] = [];
    const pad = new Notepad(notepad(), again.via, "m1", (now) => shown.push(now));
    // The page beats the first sync, and she types under what it shows.
    pad.page("A");
    pad.type("A C");
    await signedIn(again.live());
    // Nothing tells which parts the two share: the start they have in common is there twice.
    expect(shown).toEqual([{ id: "m1", markdown: "A B\nA C", typed: true }]);
    await pad.close();
    expect(scribe.sent.at(-1)).toBe("alice: A B\nA C");
  });

  it("text that waited too long to learn who signed in goes after the saved text when the page is there", async () => {
    const scribe = server("- before the call");
    scribe.online = true;
    const hers = signIn("alice", scribe);
    await signedIn(hers.live(false));
    const saver = notepad();
    const shown: unknown[] = [];
    const pad = new Notepad(saver, hers.via, "m1", (now) => shown.push(now), 20);
    pad.page(undefined);
    pad.type("x");
    expect(pad.page("- before the call")).toEqual({ id: "m1", markdown: "x", typed: true });
    await new Promise((done) => setTimeout(done, 60));
    expect(saver.unsavedText?.markdown).toBe("- before the call\nx");
    // The notepad shows it too, so the next key is typed under both.
    expect(shown).toEqual([{ id: "m1", markdown: "- before the call\nx", typed: true }]);
    expect(pad.page("- before the call")).toBe(shown[0]);
    await pad.close();
    expect(scribe.sent).toEqual(["alice: - before the call\nx"]);
  });

  it("the two joined are typed just after both, so Scribe keeps them whichever save lands last", async () => {
    const { scribe, again } = await signedInAgain();
    scribe.online = false;
    const saver = notepad();
    const pad = new Notepad(saver, again.via, "m1", undefined, undefined, () => new Date("2099-01-01T10:00:07.000Z"));
    pad.page("A");
    // Her edit of the shown text is on its way, as typed at :07, when the copy learns who she is.
    pad.type("A C");
    expect(saver.unsavedText).toEqual({ markdown: "A C", updatedAt: "2099-01-01T10:00:07.000Z" });
    await signedIn(again.live());
    expect(saver.unsavedText).toEqual({ markdown: "A B\nA C", updatedAt: "2099-01-01T10:00:07.001Z" });
    scribe.online = true;
    await pad.close();
  });

  it("a notepad she emptied gets her text from before back, as the one Scribe keeps", async () => {
    const { scribe, again } = await signedInAgain();
    const shown: unknown[] = [];
    const pad = new Notepad(notepad(), again.via, "m1", (now) => shown.push(now), undefined, () => new Date("2099-01-01T10:00:07.000Z"));
    pad.page("A");
    pad.type("");
    await pad.unload();
    expect(scribe.sent.at(-1)).toBe("alice: ");
    await signedIn(again.live());
    // What she couldn't save is never dropped for a deletion that didn't know of it.
    expect(shown).toEqual([{ id: "m1", markdown: "A B", typed: true }]);
    await pad.close();
    expect(scribe.sent.at(-1)).toBe("alice: A B");
    expect(scribe.times.at(-1)).toBe("2099-01-01T10:00:07.001Z");
  });

  it("text that went out after waiting keeps the time it was typed when her text from before joins it", async () => {
    const { scribe, again } = await signedInAgain();
    let clock = "2099-01-01T10:00:07.000Z";
    const saver = notepad();
    const pad = new Notepad(saver, again.via, "m1", undefined, 20, () => new Date(clock));
    pad.page(undefined);
    pad.type("C, typed at :07");
    await new Promise((done) => setTimeout(done, 60));
    expect(saver.unsavedText).toEqual({ markdown: "C, typed at :07", updatedAt: "2099-01-01T10:00:07.000Z" });
    // The copy learns who she is at :13: the joined text is still one typed at :07.
    clock = "2099-01-01T10:00:13.000Z";
    await signedIn(again.live());
    expect(pad.page(undefined)).toEqual({ id: "m1", markdown: "A B\nC, typed at :07", typed: true });
    await pad.close();
    expect(scribe.sent.at(-1)).toBe("alice: A B\nC, typed at :07");
    expect(scribe.times.at(-1)).toBe("2099-01-01T10:00:07.001Z");
  });

  it("someone else's unsaved text never comes into it", async () => {
    const held = heldSavers();
    const scribe = server("A");
    const first = signIn("alice", scribe);
    await signedIn(first.live());
    const before = new Notepad(notepad(), first.via, "m1");
    before.page("A");
    before.type("A, and what alice typed");
    await before.close();
    await signedIn(undefined);
    first.end();
    scribe.online = true;
    const bob = signIn("bob", scribe);
    await signedIn(bob.live(false));
    const shown: unknown[] = [];
    const pad = new Notepad(notepad(), bob.via, "m1", (now) => shown.push(now));
    expect(pad.page("A")).toEqual({ id: "m1", markdown: "A", typed: false });
    await signedIn(bob.live());
    expect(shown).toEqual([{ id: "m1", markdown: "A", typed: false }]);
    await pad.close();
    expect(scribe.sent).toEqual([]);
    expect(heldSavers()).toBe(held + 1);
    // Alice is back: hers goes out.
    await signedIn(undefined);
    bob.end();
    await signedIn(signIn("alice", scribe).live());
    expect(scribe.sent).toEqual(["alice: A, and what alice typed"]);
    expect(heldSavers()).toBe(held);
  });
});
