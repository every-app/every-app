// Every notepad's saver: the open ones, and closed ones still holding text that couldn't be saved
// (offline, signed out). Each belongs to the person who typed it, on the Scribe they typed it for.
// Held text is sent again when the window is back online and when that person is signed in there
// again. A saver whose owner is known sends only through the sign-in that is live now, and only
// when that sign-in is its owner's. One whose owner isn't known yet (its notepad opened before the
// local copy's first sync) sends only through the sign-in it was typed under, which main refuses
// once that sign-in is over. Who a sign-in is, is what its copy last said: text typed under it is
// that person's, also when a copy said someone else before. Bridge-free and React-free, for the tests.

import type { Jottings } from "@shared/contract";
import type { DebouncedSaver } from "./saver";

/** A save that was held back: its owner isn't the person signed in now. */
export class NotTheirs extends Error {
  constructor() {
    super("These notes belong to another sign-in.");
  }
}

/** One sign-in's way to save a notepad: its own calls to Scribe and its own local copy. */
export interface Sender {
  save(meetingId: string, markdown: string, updatedAt: string): Promise<{ jottings: Jottings }>;
  /** Put what the server kept into the local copy. */
  remember(meetingId: string, jottings: Jottings): Promise<void>;
}

/** The sign-in the window shows now. `owner`: who it is and on which Scribe, once its copy knows. */
export interface Live extends Sender {
  owner: string | undefined;
}

/** Names a person on a Scribe: the same id on another Scribe is someone else. */
export const ownerKey = (appUrl: string | undefined, viewerId: string | undefined): string | undefined =>
  appUrl && viewerId ? `${appUrl}\n${viewerId}` : undefined;

interface Entry {
  meetingId: string;
  /** Who typed it. Unknown until the sign-in it was typed under has synced once. */
  owner: string | undefined;
  /** The sign-in it was typed under. */
  origin: Sender;
  /** Its notepad is on screen. */
  open: boolean;
  /**
   * Tells its open notepad that the copy has learned who is signed in, with the unsaved text of
   * theirs from a notepad closed before (under an earlier sign-in, say), if there is any.
   */
  learned?: (held: Held | undefined) => void;
}

/** Text a saver couldn't save, with when it was typed. */
export interface Held {
  markdown: string;
  updatedAt: string;
}

const savers = new Map<DebouncedSaver, Entry>();
let live: Live | undefined;
/**
 * Who each sign-in is (by its `save`), as its copy last said. A copy that replaces the first one
 * under the same sign-in (store/react.tsx: the file's pages couldn't be read, so the run goes on
 * in memory) hasn't synced yet and can't say: the sign-in is still that person.
 */
const said = new WeakMap<Sender["save"], string>();

const sameSignIn = (a: Sender, b: Sender) => a.save === b.save;

/**
 * The unsaved text closed notepads of this entry's meeting still hold, when its person typed it:
 * the newest, taken off them, so it is sent from one place only.
 */
function takeHeld(entry: Entry): Held | undefined {
  let held: Held | undefined;
  for (const [other, closed] of savers) {
    if (closed === entry || closed.open || closed.meetingId !== entry.meetingId) continue;
    const theirs = closed.owner === undefined ? sameSignIn(closed.origin, entry.origin) : closed.owner === entry.owner;
    if (!theirs) continue;
    const text = other.unsavedText;
    if (text && (!held || text.updatedAt >= held.updatedAt)) held = text;
    savers.delete(other);
  }
  return held;
}

/**
 * A notepad opened, under this sign-in. When a closed one of the same meeting still holds text
 * this person typed and couldn't save (offline), the new one carries on from it: the text is
 * returned for the page to show, instead of the older one in the local copy, and is this saver's
 * to send from here on. `learned`: see Entry.
 */
export function track(saver: DebouncedSaver, origin: Sender, meetingId: string, learned?: Entry["learned"]): Held | undefined {
  const owner = live && sameSignIn(live, origin) ? live.owner : undefined;
  const entry: Entry = { meetingId, owner, origin, open: true, learned };
  const held = takeHeld(entry);
  savers.set(saver, entry);
  if (held) saver.restore(held);
  return held;
}

/** The copy knows who typed in this notepad (always, but in the moment after a sign-in). */
const ownerKnown = (saver: DebouncedSaver): boolean => savers.get(saver)?.owner !== undefined;

/** Its notepad closed: what is pending goes out now, and the saver is kept while its text is unsaved. */
export async function release(saver: DebouncedSaver): Promise<void> {
  const entry = savers.get(saver);
  if (!entry) return;
  entry.open = false;
  await saver.flush();
  if (!saver.unsaved) savers.delete(saver);
}

/** How this saver may send now, or undefined when it may not. */
export function sender(saver: DebouncedSaver): Sender | undefined {
  const entry = savers.get(saver);
  if (!entry) return undefined;
  if (entry.owner === undefined) return entry.origin;
  return live?.owner === entry.owner ? live : undefined;
}

/**
 * The sign-in the window shows changed: a new one (undefined: none, its pages are closing), or the
 * same one whose copy now knows who it is. What was typed under it is that person's, and their
 * held text goes out.
 */
export async function signedIn(next: Live | undefined): Promise<void> {
  if (next?.owner !== undefined) said.set(next.save, next.owner);
  else if (next) next = { ...next, owner: said.get(next.save) };
  live = next;
  if (!next) return;
  const learned: Entry[] = [];
  for (const [saver, entry] of savers) {
    if (sameSignIn(entry.origin, next)) {
      // Typed under this sign-in, so this person's: also when its copy said someone else before
      // (a file that wasn't theirs, which the first sync throws away).
      if (next.owner === undefined || entry.owner === next.owner) continue;
      entry.owner = next.owner;
      if (entry.open && entry.learned) learned.push(entry);
    }
    // Typed under an earlier sign-in that never learned who it was, and closed: it can't be sent as
    // anyone any more (main refuses that sign-in), so it isn't kept to be tried again and again.
    else if (entry.owner === undefined && !entry.open) savers.delete(saver);
  }
  // A notepad opened before the copy knew who is signed in (the page is drawn again at a sign-in)
  // couldn't carry on from what this person typed before. It does now, before anything is sent
  // again: sent on its own, the older text would lose to what the open notepad saves next.
  for (const entry of learned) entry.learned?.(takeHeld(entry));
  await retryUnsavedJottings();
}

/** Send what couldn't be saved, of every saver that may send now. */
export async function retryUnsavedJottings(): Promise<void> {
  await Promise.all(
    [...savers].map(async ([saver, entry]) => {
      if (!sender(saver)) return;
      if (saver.unsaved) await saver.flush();
      if (!saver.unsaved && !entry.open) savers.delete(saver);
    }),
  );
}

/** What a notepad shows, and of which meeting. `typed`: typed in this window, so it leads over what the copy says. */
export interface Shown {
  id: string;
  markdown: string;
  typed: boolean;
}

/**
 * Text typed into a notepad before its meeting's page had loaded (a recording's notepad is there
 * at once), once the page is there: what was saved before stays, with the new text after it.
 * Sent as it was typed, it would have replaced notes the person hadn't been shown yet.
 */
export function afterSaved(saved: string, typed: string): string {
  const before = saved.trimEnd();
  return before ? `${before}\n${typed}` : typed;
}

/** How many savers are held (for the tests). */
export const heldSavers = (): number => savers.size;

const justAfter = (iso: string): string => new Date(Date.parse(iso) + 1).toISOString();

/**
 * One open notepad: what it shows, and where what is typed in it goes.
 *
 * It starts from the saved text. The page opens from the local copy, so a newer text from the
 * server (typed on another Mac) may follow: it is taken until something is typed here; after that
 * the window's text leads. Unsaved text from a notepad of this meeting closed before (offline) is
 * newer than the copy's, so it leads too, loaded or not.
 *
 * A recording's notepad is on screen before its meeting's page has loaded. Until it has, the window
 * hasn't seen what is saved (the notes written before the call; after signing in again during a
 * recording, everything typed so far). Text typed then is held here, unsent, and goes after the
 * saved text when the page arrives, instead of replacing notes the person was never shown. In the
 * moment after a sign-in it also waits for the copy to learn who is signed in: text they couldn't
 * save before leads over the saved one, and what was typed here goes after that instead. A notepad
 * that closes while still waiting can't join anything: its text goes out as typed. So does text
 * that has waited `PAGE_WAIT_MS`: notes are never only in the window for long (Stop writes the
 * meeting's notes from what is saved).
 */
export const PAGE_WAIT_MS = 5_000;

export class Notepad {
  private shown: Shown | null = null;
  /** The notepad as the local copy has it (undefined: the meeting's page hasn't loaded). */
  private saved: string | undefined;
  /** The window's own text, with when it was typed: typed here, or carried on from. Null: the notepad follows the copy. */
  private typed: Held | null;
  /**
   * What is typed is typed over the saved text and goes to the saver: the window has shown the
   * saved text, or its own text leads anyway. False: `typed` was typed into a notepad that hadn't
   * shown anything yet, and waits here.
   */
  private seen: boolean;
  /** Running since the first of the waiting text was typed. */
  private waiting: ReturnType<typeof setTimeout> | undefined;

  /** `show`: called when what the notepad shows changes without anyone typing or the page changing. */
  constructor(
    private readonly saver: DebouncedSaver,
    origin: Sender,
    private readonly meetingId: string,
    private readonly show: (shown: Shown | null) => void = () => {},
    private readonly wait = PAGE_WAIT_MS,
    private readonly now: () => Date = () => new Date(),
  ) {
    // Unsaved text from before was typed here, so it leads over what is saved.
    this.typed = track(saver, origin, meetingId, (held) => this.learned(held)) ?? null;
    this.seen = this.typed !== null;
  }

  /** The notepad as the local copy has it now (undefined: the meeting's page hasn't loaded). Returns what to show. */
  page(saved: string | undefined): Shown | null {
    this.saved = saved;
    return this.settle();
  }

  /** Something was typed. Returns what to show. */
  type(markdown: string): Shown {
    this.typed = { markdown, updatedAt: this.now().toISOString() };
    if (this.seen) this.saver.restore(this.typed);
    else this.waiting ??= setTimeout(() => (this.handOver(), this.show(this.view())), this.wait);
    return this.view()!;
  }

  /** The window is unloading (a quit, a reload): what was typed goes out now. */
  unload(): void {
    this.handOver();
    void this.saver.flush();
  }

  /** The page closed: what was typed goes out now, and is held while it can't be saved. */
  close(): Promise<void> {
    this.handOver();
    return release(this.saver);
  }

  /** What to show, once the saved text has arrived and waiting text has joined it, if it can by now. */
  private settle(): Shown | null {
    if (!this.seen && this.saved !== undefined) {
      if (!this.typed?.markdown.trim()) {
        // Nothing typed, or typed and deleted again: the notepad shows the saved text from here
        // on and follows the copy, and what is typed next is an edit of what is on screen.
        this.rest();
        this.typed = null;
      } else if (ownerKnown(this.saver)) {
        // Who signed in is known, and nothing of theirs from before was found (`learned`).
        this.rest();
        this.lead(afterSaved(this.saved, this.typed.markdown), this.typed.updatedAt);
      }
    }
    return this.view();
  }

  /** The window's text, or the copy's. The same object while nothing changed, so the page isn't drawn again. */
  private view(): Shown | null {
    const markdown = this.typed?.markdown ?? this.saved;
    const typed = this.typed !== null;
    if (markdown === undefined || (this.shown?.markdown === markdown && this.shown.typed === typed)) return this.shown;
    return (this.shown = { id: this.meetingId, markdown, typed });
  }

  /**
   * The copy has learned who is signed in. Text they typed before and couldn't save leads over the
   * saved one; what was typed here since goes after it. Nothing from before: the saved text is it.
   */
  private learned(held: Held | undefined): void {
    if (held) {
      const mine = this.typed;
      this.rest();
      // With text of the window's own, the two make a new one: typed just after both, so it is the
      // one Scribe keeps whichever of their saves lands last. Her text from before is never
      // dropped for it, also when what the window has is a notepad she emptied.
      if (mine) this.lead(mine.markdown.trim() ? afterSaved(held.markdown, mine.markdown) : held.markdown, justAfter(mine.updatedAt > held.updatedAt ? mine.updatedAt : held.updatedAt));
      else this.lead(held.markdown, held.updatedAt);
    }
    this.show(this.settle());
  }

  /** This text is the notepad's from here on, as typed when it says: shown, and saved. */
  private lead(markdown: string, typedAt: string): void {
    this.typed = { markdown, updatedAt: typedAt };
    this.saver.restore(this.typed);
  }

  /**
   * Text still waiting goes out, rather than nowhere, and leads from here on: as typed without the
   * page, after the saved text with it (then it only waited to learn who signed in).
   */
  private handOver(): void {
    clearTimeout(this.waiting);
    this.waiting = undefined;
    if (this.seen || !this.typed?.markdown.trim()) return;
    this.seen = true;
    this.lead(this.saved === undefined ? this.typed.markdown : afterSaved(this.saved, this.typed.markdown), this.typed.updatedAt);
  }

  /** Nothing waits any more: what is typed from here on goes to the saver. */
  private rest(): void {
    clearTimeout(this.waiting);
    this.waiting = undefined;
    this.seen = true;
  }
}
