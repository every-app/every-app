// The notepad saves itself: each change waits a moment for more typing, then PUT /jottings
// sends the whole text with when it was typed (the server keeps the newest). A pending save goes
// out at once when the page changes or the window closes. What the server kept goes into the local
// copy (store/), so the notepad opens with it next time, offline too. A save goes out only through
// a sign-in of the person who typed the text, on the Scribe they typed it for (unsavedJottings.ts).

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Jottings } from "@shared/contract";
import { notify } from "./notice";
import { connectionOf } from "./connection";
import { DebouncedSaver } from "./saver";
import { currentSnapshot, useAppState } from "./bridge";
import { useEdits, useRemote, useViewerId } from "./store/react";
import { Notepad, NotTheirs, ownerKey, sender, signedIn, type Sender, type Shown } from "./unsavedJottings";

/** This sign-in's way to save a notepad (the same object for as long as its local copy lives). */
function useSender(): Sender {
  const remote = useRemote();
  const edit = useEdits();
  return useMemo(() => ({ save: remote.saveJottings, remember: edit.rememberJottings }), [remote, edit]);
}

/**
 * Mounted once inside the local copy: tells the savers which sign-in is live and, as soon as the
 * copy knows, who it is. Notes that person typed before (a sign-in that expired) go out then.
 * These are layout effects, here and below: what a notepad shows can change in them (text joined
 * or carried over), and it must be on screen before the next key is typed over the old one.
 */
export function useUnsavedJottings(): void {
  const owner = ownerKey(useAppState()?.auth.appUrl, useViewerId());
  const via = useSender();
  useLayoutEffect(() => {
    void signedIn({ ...via, owner });
    return () => void signedIn(undefined);
  }, [owner, via]);
}

/** The notepad text for a meeting, starting from what's saved, saved as it changes. */
export function useJottings(
  meetingId: string,
  saved: Jottings | null | undefined,
  loaded: boolean,
): [string, (markdown: string) => void] {
  const [text, setText] = useState<Shown | null>(null);
  const padRef = useRef<Notepad | null>(null);
  const via = useSender();

  useLayoutEffect(() => {
    let closed = false;
    const saver: DebouncedSaver = new DebouncedSaver(
      async (markdown, updatedAt) => {
        const now = sender(saver);
        if (!now) throw new NotTheirs();
        const { jottings } = await now.save(meetingId, markdown, updatedAt);
        // After a sign-out the copy is gone; the save itself went through.
        await now.remember(meetingId, jottings).catch(() => {});
      },
      (error) => {
        // Offline or signed out: the banner says so, and the text saves when it's back. A retry
        // after the notepad closed fails quietly (it may be under someone else's sign-in by then).
        if (!closed && !(error instanceof NotTheirs) && connectionOf(currentSnapshot()) === "online") {
          notify("Couldn't save your notes. They'll save on your next change.", "error");
        }
      },
    );
    // Text typed here before and not saved yet (offline, say) is carried on from: the effect below
    // shows it instead of the local copy's older one.
    const pad = new Notepad(saver, via, meetingId, setText);
    padRef.current = pad;
    const onClose = () => pad.unload();
    window.addEventListener("beforeunload", onClose);
    return () => {
      window.removeEventListener("beforeunload", onClose);
      void pad.close().finally(() => (closed = true));
    };
  }, [meetingId, via]);

  // What the local copy has for the meeting, each time it changes: see Notepad for what is shown.
  const savedText = saved?.markdown ?? "";
  useLayoutEffect(() => {
    setText(padRef.current?.page(loaded ? savedText : undefined) ?? null);
  }, [loaded, meetingId, savedText, via]);

  const onChange = useCallback((markdown: string) => setText(padRef.current?.type(markdown) ?? null), []);

  return [text?.id === meetingId ? text.markdown : (saved?.markdown ?? ""), onChange];
}
