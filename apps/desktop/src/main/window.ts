// The main window: hidden-inset title bar, vibrancy, remembers its size and place. Closing it
// hides it (the app stays in the tray); the Dock icon shows only while it's open.

import { app, BrowserWindow, screen } from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HelperEvent } from "@shared/protocol";
import { reachesWindow } from "./windowEvents";
import { WindowRevealGate } from "./windowReveal";

interface Bounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

const DEFAULT: Bounds = { width: 1100, height: 720 };

function boundsFile(): string {
  return join(app.getPath("userData"), "window-state.json");
}

function loadBounds(): Bounds {
  try {
    if (!existsSync(boundsFile())) return DEFAULT;
    const b = JSON.parse(readFileSync(boundsFile(), "utf8")) as Bounds;
    if (typeof b.width !== "number" || typeof b.height !== "number") return DEFAULT;
    // Only keep a position that's still on a screen.
    if (typeof b.x === "number" && typeof b.y === "number") {
      const visible = screen.getAllDisplays().some(({ workArea: a }) => b.x! < a.x + a.width - 50 && b.x! + b.width > a.x + 50 && b.y! >= a.y - 10 && b.y! < a.y + a.height - 50);
      if (!visible) return { width: b.width, height: b.height };
    }
    return b;
  } catch {
    return DEFAULT;
  }
}

export class MainWindow {
  private window: BrowserWindow | undefined;
  private reveal: WindowRevealGate | undefined;
  quitting = false;
  /** The window came to the front or left it (focus, hide, minimise, close): see `facts`. */
  onFrontChange: (() => void) | undefined;

  constructor(private readonly preloadPath: string) {}

  get webContents(): Electron.WebContents | undefined {
    return this.window?.webContents;
  }

  /** For pill.ts's `mainWindowInFront`; undefined when there is no window. */
  get facts(): { visible: boolean; minimized: boolean; focused: boolean } | undefined {
    const w = this.window;
    if (!w || w.isDestroyed()) return undefined;
    return { visible: w.isVisible(), minimized: w.isMinimized(), focused: w.isFocused() };
  }

  /** One helper event for the page: the meters' levels, ten a second, only while it can be seen. */
  helperEvent(event: HelperEvent): void {
    if (reachesWindow(event, this.facts)) this.send("helper", event);
  }

  show(): void {
    if (!this.window) this.create();
    void app.dock?.show();
    this.reveal?.requestShow();
  }

  private create(): void {
    const b = loadBounds();
    const w = new BrowserWindow({
      ...b,
      minWidth: 720,
      minHeight: 480,
      show: false,
      title: app.getName(),
      titleBarStyle: "hiddenInset",
      vibrancy: "sidebar",
      visualEffectState: "followWindow",
      backgroundColor: "#00000000",
      webPreferences: {
        preload: this.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
      },
    });
    this.window = w;
    const gate = new WindowRevealGate({
      reveal: () => {
        if (this.window !== w || w.isDestroyed()) return;
        if (w.isMinimized()) w.restore();
        w.show();
        w.focus();
      },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
    });
    this.reveal = gate;
    w.once("ready-to-show", () => gate.markReady());
    // If the renderer fails to load or crashes before first paint, still reveal so the window isn't stuck hidden.
    w.webContents.once("did-fail-load", () => gate.markReady());
    w.webContents.once("render-process-gone", () => gate.markReady());
    const save = () => {
      if (w.isDestroyed() || w.isFullScreen() || w.isMinimized()) return;
      try {
        writeFileSync(boundsFile(), JSON.stringify(w.getNormalBounds()));
      } catch {
        // Not important.
      }
    };
    w.on("resized", save);
    w.on("moved", save);
    w.on("close", (e) => {
      save();
      gate.cancelPendingShow();
      if (this.quitting) return;
      // Keep running in the tray.
      e.preventDefault();
      w.hide();
      app.dock?.hide();
    });
    w.on("closed", () => {
      gate.reset();
      if (this.window === w) {
        this.window = undefined;
        this.reveal = undefined;
      }
      this.onFrontChange?.();
    });
    for (const event of ["focus", "blur", "show", "hide", "minimize", "restore"] as const) {
      w.on(event as "focus", () => this.onFrontChange?.());
    }
    // Navigation and window.open are guarded for every webContents in index.ts (navigation.ts).
    if (process.env.ELECTRON_RENDERER_URL && !app.isPackaged) {
      void w.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
      void w.loadFile(join(__dirname, "../renderer/index.html"));
    }
  }

  /** Shows the window and sends once its page has loaded (a fresh window would miss it). */
  showAndSend(channel: string, payload: unknown): void {
    this.show();
    const wc = this.window?.webContents;
    if (!wc || wc.isDestroyed()) return;
    if (wc.isLoading()) wc.once("did-finish-load", () => this.send(channel, payload));
    else this.send(channel, payload);
  }

  send(channel: string, payload: unknown): void {
    const wc = this.window?.webContents;
    if (wc && !wc.isDestroyed()) wc.send(channel, payload);
  }
}
