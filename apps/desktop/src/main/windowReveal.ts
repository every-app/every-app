// Reveal gating for MainWindow: keeps a newly created window hidden until `ready-to-show` so the
// user never sees a blank/transparent frame flash in, with a fallback timer and load-failure hook
// so a broken renderer can never leave the window permanently invisible. Electron-free for unit tests.

export const READY_SHOW_FALLBACK_MS = 2_500;

export interface RevealHooks {
  reveal(): void;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export class WindowRevealGate {
  private ready = false;
  private wanted = false;
  private timer: unknown;

  constructor(
    private readonly hooks: RevealHooks,
    private readonly fallbackMs = READY_SHOW_FALLBACK_MS,
  ) {}

  get isReady(): boolean {
    return this.ready;
  }

  /** Call when the window is asked to show. Returns true if it revealed immediately. */
  requestShow(): boolean {
    if (this.ready) {
      this.hooks.reveal();
      return true;
    }
    this.wanted = true;
    this.armFallback();
    return false;
  }

  /** Call when `ready-to-show` fires, or on `did-fail-load` / `render-process-gone` fallback. */
  markReady(): void {
    if (this.ready) return;
    this.ready = true;
    this.clearFallback();
    if (this.wanted) {
      this.wanted = false;
      this.hooks.reveal();
    }
  }

  /** Call when the window is closed/hidden before it became ready so it doesn't pop open later. */
  cancelPendingShow(): void {
    this.wanted = false;
    this.clearFallback();
  }

  /** Call when the BrowserWindow is destroyed. */
  reset(): void {
    this.ready = false;
    this.wanted = false;
    this.clearFallback();
  }

  private armFallback(): void {
    if (this.timer !== undefined) return;
    this.timer = this.hooks.setTimer(() => {
      this.timer = undefined;
      this.markReady();
    }, this.fallbackMs);
  }

  private clearFallback(): void {
    if (this.timer === undefined) return;
    this.hooks.clearTimer(this.timer);
    this.timer = undefined;
  }
}
