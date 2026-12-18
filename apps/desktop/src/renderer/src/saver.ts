// Waits for typing to pause, then saves the newest text with when it was typed. A save that fails
// (offline, signed out) keeps its text for the next flush, unless newer text is waiting or was
// kept already, so the text typed last is never dropped; the server keeps the newest by `updatedAt`. Electron-free and bridge-free, for the tests.

export const SAVE_DELAY_MS = 800;

type Save = (markdown: string, updatedAt: string) => Promise<unknown>;
/** `typed`: counts the changes, so two texts of the same millisecond still have an order. */
interface Text {
  markdown: string;
  updatedAt: string;
  typed: number;
}

export class DebouncedSaver {
  private pending: Text | null = null;
  /** The text typed last. */
  private last: Text | null = null;
  private typed = 0;
  /** The newest text the server has taken. */
  private saved = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The saves on their way, until each has answered. */
  private readonly sending = new Set<Promise<void>>();

  constructor(
    private readonly save: Save,
    private readonly onError: (error: unknown) => void = () => {},
    private readonly delay = SAVE_DELAY_MS,
    private readonly now: () => Date = () => new Date(),
  ) {}

  change(markdown: string): void {
    this.take(markdown, this.now().toISOString());
  }

  /** Carry on with text another saver of the same notepad couldn't save, with the time it was typed. */
  restore(text: { markdown: string; updatedAt: string }): void {
    this.take(text.markdown, text.updatedAt);
  }

  private take(markdown: string, updatedAt: string): void {
    this.pending = this.last = { markdown, updatedAt, typed: ++this.typed };
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.delay);
  }

  /**
   * Send what is pending, at once (also while an earlier save is still on its way: the window may
   * be closing). It resolves when nothing is on its way any more, so the caller can tell from
   * `unsaved` whether everything typed has reached the server.
   */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    const next = this.pending;
    if (next) {
      this.pending = null;
      const sending = this.send(next);
      this.sending.add(sending);
      void sending.then(() => this.sending.delete(sending));
    }
    while (this.sending.size > 0) await Promise.all(this.sending);
  }

  private async send(next: Text): Promise<void> {
    try {
      await this.save(next.markdown, next.updatedAt);
      this.saved = Math.max(this.saved, next.typed);
      // An older text that failed meanwhile and was kept: the server has a newer one now.
      if (this.pending && this.pending.typed < next.typed) this.pending = null;
    } catch (error) {
      // Keep it for the next flush, unless something newer was typed, kept or saved meanwhile:
      // two saves can be on their way at once, and the older one may fail first or last.
      if (next.typed > this.saved && (!this.pending || this.pending.typed < next.typed)) this.pending = next;
      this.onError(error);
    }
  }

  /** The text typed last, while the server doesn't have it yet (waiting, on its way, or failed). */
  get unsavedText(): { markdown: string; updatedAt: string } | null {
    const last = this.last;
    return last && last.typed > this.saved ? { markdown: last.markdown, updatedAt: last.updatedAt } : null;
  }

  /** Text that hasn't reached the server: waiting, or on its way. */
  get unsaved(): boolean {
    return this.pending !== null || this.sending.size > 0;
  }
}
