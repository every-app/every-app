// The window the meeting cards are drawn in: the top-right corner of the screen with the cursor.
// Not a macOS notification: those vanish after a few seconds, and are never seen with
// notifications off or a Focus on. Built like the floating recorder (pillWindow.ts): a
// non-activating panel over every app and Space that never takes focus.

import { BrowserWindow, screen } from "electron";
import { join } from "node:path";
import type { MeetingPromptView } from "@shared/meetingPrompt";
import { promptBounds } from "./cards";

export interface MeetingPromptWindowOptions {
  preloadPath: string;
  devUrl?: string;
  view: () => MeetingPromptView;
  log: (line: string) => void;
}

export class MeetingPromptWindow {
  private window: BrowserWindow | undefined;
  /** The display it opened on: it stays there while it's up. */
  private displayId: number | undefined;

  constructor(private readonly options: MeetingPromptWindowOptions) {
    const place = () => this.place();
    screen.on("display-added", place);
    screen.on("display-removed", place);
    screen.on("display-metrics-changed", place);
  }

  /** The cards changed: open, redraw or close. */
  update(): void {
    const view = this.options.view();
    const w = this.window;
    if (view.cards.length === 0) {
      this.window = undefined;
      if (w && !w.isDestroyed()) w.destroy();
      return;
    }
    if (!w || w.isDestroyed()) return this.open();
    this.place();
    w.webContents.send("meetingPrompt", view);
  }

  private bounds() {
    const display = screen.getAllDisplays().find((d) => d.id === this.displayId) ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    this.displayId = display.id;
    return promptBounds(display.workArea, this.options.view().cards.length);
  }

  private place(): void {
    if (this.window && !this.window.isDestroyed()) this.window.setBounds(this.bounds());
  }

  private open(): void {
    this.displayId = undefined;
    const mac = process.platform === "darwin";
    const w = new BrowserWindow({
      ...this.bounds(),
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
      title: "Meeting reminder",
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
    w.setAlwaysOnTop(true, "floating");
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    if (mac) w.setHiddenInMissionControl(true);
    w.once("ready-to-show", () => {
      if (this.window !== w) return;
      w.showInactive();
      this.options.log("meeting card shown");
    });
    w.on("closed", () => {
      if (this.window === w) this.window = undefined;
    });
    if (this.options.devUrl) void w.loadURL(new URL("meetingPrompt.html", this.options.devUrl).toString());
    else void w.loadFile(join(__dirname, "../renderer/meetingPrompt.html"));
  }
}
