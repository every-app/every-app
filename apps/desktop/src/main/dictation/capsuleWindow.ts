// The dictation capsule: a wide capsule at the bottom middle of the screen with the cursor while
// you dictate, then "Processing" until the paste lands. Built like the floating recorder
// (pillWindow.ts): a non-activating panel that never takes focus, so the app you're typing in
// keeps it and gets the ⌘V. It ignores the mouse except while an error offers Try again.

import { BrowserWindow, screen } from "electron";
import { join } from "node:path";
import type { DictationView } from "@shared/dictation";
import { capsuleBounds } from "./capsule";

export interface CapsuleWindowOptions {
  preloadPath: string;
  devUrl?: string;
  view: () => DictationView;
  log: (line: string) => void;
}

export class DictationCapsuleWindow {
  private window: BrowserWindow | undefined;
  private wanted = false;
  private mouse = false;

  constructor(private readonly options: CapsuleWindowOptions) {}

  get webContents(): Electron.WebContents | undefined {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : undefined;
  }

  setVisible(visible: boolean): void {
    if (visible === this.wanted) return;
    this.wanted = visible;
    if (visible) this.open();
    else this.close();
  }

  push(): void {
    const view = this.options.view();
    this.send("dictation", view);
    // Clicks only for the error's buttons; otherwise they go to the app underneath.
    const mouse = view.session.phase === "error";
    const w = this.window;
    if (w && !w.isDestroyed() && mouse !== this.mouse) {
      this.mouse = mouse;
      if (mouse) w.setIgnoreMouseEvents(false);
      else w.setIgnoreMouseEvents(true, { forward: true });
    }
  }

  level(level: number): void {
    this.send("dictation-level", level);
  }

  private open(): void {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    // Kept once made (hidden between dictations), so it shows the moment the key goes down.
    const kept = this.window;
    if (kept && !kept.isDestroyed()) {
      kept.setBounds(capsuleBounds(display.workArea));
      this.push();
      kept.showInactive();
      return;
    }
    const mac = process.platform === "darwin";
    const w = new BrowserWindow({
      ...capsuleBounds(display.workArea),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      acceptFirstMouse: true,
      skipTaskbar: true,
      alwaysOnTop: true,
      ...(mac ? { type: "panel" as const } : {}),
      roundedCorners: false,
      title: "Dictation",
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    this.window = w;
    this.mouse = false;
    w.setAlwaysOnTop(true, "floating");
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    if (mac) w.setHiddenInMissionControl(true);
    w.setIgnoreMouseEvents(true, { forward: true });
    w.once("ready-to-show", () => {
      if (this.window !== w || !this.wanted) return;
      w.showInactive();
      this.push();
    });
    w.on("closed", () => {
      if (this.window === w) this.window = undefined;
    });
    if (this.options.devUrl) void w.loadURL(new URL("dictation.html", this.options.devUrl).toString());
    else void w.loadFile(join(__dirname, "../renderer/dictation.html"));
  }

  private close(): void {
    const w = this.window;
    if (w && !w.isDestroyed()) w.hide();
  }

  private send(channel: string, payload: unknown): void {
    this.webContents?.send(channel, payload);
  }
}
