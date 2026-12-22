// Calendar polling and meeting prompts (docs/scribe.md "Meeting reminders"): ask
// /api/v1/calendar/upcoming every 5 minutes and on wake, prompt one minute before each meeting
// ("Join & take notes" / "Take notes"), nudge once a meeting has started without notes, and ask
// "Record this call?" when the helper sees a call app take the mic. Never records without a click.
// The meeting prompts are Every App's own card (cards.ts, promptWindow.ts), the rest are macOS
// notifications.

import { Notification, powerMonitor } from "electron";
import { EventEmitter } from "node:events";
import type { CalendarEvent } from "@shared/api";
import type { CalendarConnectResult, CalendarSnapshot } from "@shared/ipc";
import type { MeetingPromptAction, MeetingPromptView } from "@shared/meetingPrompt";
import type { AuthService } from "../auth/service";
import { errorMessage } from "../auth/oauth";
import { POLL_INTERVAL_MS } from "../config";
import { CONNECT_GIVE_UP_MS, CONNECT_POLL_MS, connectDone, connectTarget, nextProgress } from "./connect";
import { MeetingCards } from "./cards";
import { dueStartedNudges, planReminders, startedId, type Reminder } from "./planner";
import { parsePromptId, PromptLedger } from "./ledger";

export interface PromptHandlers {
  /** Take notes for an event; `join` also opens its call link. Rejects when they didn't start. */
  takeNotes(event: CalendarEvent, join: boolean): Promise<void>;
  /** Take notes for a call the helper detected. */
  recordCall(appName: string): void;
  isRecording(): boolean;
  recordingEventId(): string | undefined;
  /** How long before a meeting its reminder comes (the setting). Default one minute. */
  reminderLeadMs?(): number;
  /** A notification was shown (true) or macOS refused it (false). */
  notificationResult?(shown: boolean): void;
}

/** The id of the "Still recording?" notification (src/main/stillRecording.ts). */
export const STILL_RECORDING_PROMPT = "recording.still";

export const formatTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export class CalendarService extends EventEmitter<{ change: [CalendarSnapshot]; prompts: [] }> {
  private snapshot: CalendarSnapshot = { connected: true, events: [] };
  private pollTimer: NodeJS.Timeout | undefined;
  private nudgeTimer: NodeJS.Timeout | undefined;
  private scheduled = new Map<string, NodeJS.Timeout>();
  /** Prompts already shown, kept across restarts when a ledger file is given. */
  private readonly ledger: PromptLedger;
  /** Shown notifications, kept so they aren't garbage-collected (their click handlers die with them). */
  private shown = new Map<string, Notification>();
  /** The meeting cards on screen. */
  private readonly cards = new MeetingCards(() => this.emit("prompts"));
  private running = false;
  /** Questions to Scribe are numbered, so a slow answer never replaces a newer one. */
  private asked = 0;
  private answered = 0;
  /** A connect out in the browser: when it began, and the timer asking Scribe meanwhile. */
  private attempt: { since: number; timer: NodeJS.Timeout } | undefined;
  /** For an admin: the Gateway page a Google client is added on (Scribe's `providersUrl`). */
  private setupUrl: string | undefined;

  constructor(
    private readonly auth: AuthService,
    private readonly handlers: PromptHandlers,
    private readonly log: (...parts: unknown[]) => void,
    ledger?: PromptLedger,
  ) {
    super();
    this.ledger = ledger ?? new PromptLedger("");
    powerMonitor.on("resume", () => {
      if (!this.running) return;
      // Timers may have stood still during sleep, and the network may not be back yet: go by the
      // events in hand first.
      this.reconcile();
      this.tick();
      void this.refresh();
    });
  }

  get state(): CalendarSnapshot {
    return this.snapshot;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.refresh();
    this.pollTimer = setInterval(() => void this.refresh(), POLL_INTERVAL_MS);
    this.nudgeTimer = setInterval(() => this.tick(), 30_000);
  }

  stop(): void {
    this.running = false;
    clearInterval(this.pollTimer);
    clearInterval(this.nudgeTimer);
    for (const t of this.scheduled.values()) clearTimeout(t);
    this.scheduled.clear();
    for (const n of this.shown.values()) n.close();
    this.shown.clear();
    this.cards.clear();
    this.endAttempt();
    this.setupUrl = undefined;
    this.snapshot = { connected: true, events: [] };
    this.emit("change", this.snapshot);
  }

  /**
   * "Connect Google Calendar" was clicked: open the connect link in the browser and start waiting
   * for the answer, or say why nothing opened. Without a link in hand, Scribe is asked first, so
   * the reason is today's. `usable`: the links this app will open.
   */
  async connect(open: (url: string) => Promise<void>, usable: (url: string) => boolean, fallbackUrl?: string): Promise<CalendarConnectResult> {
    if (!this.auth.api) return { opened: false, reason: "signed_out" };
    let target = connectTarget(this.snapshot, usable, fallbackUrl);
    if ("refused" in target) {
      await this.refresh();
      if (!this.auth.api) return { opened: false, reason: "signed_out" };
      target = connectTarget(this.snapshot, usable);
    }
    if ("refused" in target) {
      this.log(`calendar: connect opened nothing (${target.refused}${this.snapshot.issue ? `, ${this.snapshot.issue.reason}` : ""})`);
      return { opened: false, reason: target.refused };
    }
    try {
      await open(target.url);
    } catch (error) {
      this.log(`calendar: couldn't open the connect link: ${errorMessage(error)}`);
      return { opened: false, reason: "browser" };
    }
    this.endAttempt();
    const since = Date.now();
    // One question at a time: a slow answer doesn't stack the next ones behind it.
    let asking = false;
    const ask = () => {
      if (asking) return;
      asking = true;
      void this.refresh().finally(() => (asking = false));
    };
    this.attempt = { since, timer: setInterval(ask, CONNECT_POLL_MS) };
    this.snapshot = { ...this.snapshot, connect: { state: "waiting", since: new Date(since).toISOString() } };
    this.log("calendar: connect opened in the browser, waiting");
    this.emit("change", this.snapshot);
    return { opened: true };
  }

  /** The Gateway page where an admin adds a Google client, when Scribe named one. */
  get setupPage(): string | undefined {
    return this.setupUrl;
  }

  private endAttempt(): void {
    if (this.attempt) clearInterval(this.attempt.timer);
    this.attempt = undefined;
  }

  /** After each answer from Scribe: is the connect in the browser done, still out, or abandoned? */
  private advanceConnect(cameBack: boolean): void {
    const before = this.snapshot.connect;
    const connect = nextProgress(before, this.snapshot, { now: Date.now(), cameBack });
    if (before && !connect) this.log(`calendar: connect ended (${connectDone(this.snapshot) ? "connected" : "nothing to connect"})`);
    else if (before?.state === "waiting" && connect?.state === "unfinished") this.log("calendar: connect not finished (back in the app, or five minutes passed)");
    this.snapshot = { ...this.snapshot, connect };
    // Keep asking for the five minutes even after "unfinished": finishing late still counts.
    if (this.attempt && (!connect || Date.now() - this.attempt.since >= CONNECT_GIVE_UP_MS)) this.endAttempt();
  }

  /** `cameBack`: the window just came to the front (the person is back from the browser). */
  async refresh(cameBack = false): Promise<void> {
    const api = this.auth.api;
    if (!api) return;
    const question = ++this.asked;
    // Back from this attempt; one opened since, while Scribe was asked, is still out.
    const attempt = this.attempt;
    const back = () => cameBack && this.attempt === attempt;
    // Signed out, or another Gateway, while it was asked: not this calendar's events anymore.
    const elsewhere = () => !this.running || this.auth.api !== api;
    // Slower than a newer question's answer: nothing to learn, but the person did come back.
    const late = () => {
      if (question > this.answered) return false;
      if (back()) {
        this.advanceConnect(true);
        this.emit("change", this.snapshot);
      }
      return true;
    };
    try {
      const upcoming = await api.upcoming(24);
      if (elsewhere() || late()) return;
      this.answered = question;
      this.setupUrl = upcoming.admin && upcoming.providersUrl?.startsWith("https://") ? upcoming.providersUrl : undefined;
      this.snapshot = {
        connected: upcoming.connected,
        connectUrl: upcoming.connectUrl,
        // Google not answering this once keeps the events already on screen.
        events: upcoming.issue?.reason === "unreachable" ? this.snapshot.events : upcoming.events,
        lastRefresh: new Date().toISOString(),
        issue: upcoming.issue,
        reconnect: upcoming.reconnect,
        admin: upcoming.admin,
        canOpenSetup: this.setupUrl !== undefined,
        connect: this.snapshot.connect,
      };
      // Not every 4 seconds while a connect is out: its end is logged on its own.
      if (!this.attempt) this.log(`calendar: connected ${upcoming.connected}, ${upcoming.events.length} upcoming${upcoming.issue ? `, ${upcoming.issue.reason}` : ""}`);
      this.reconcile();
      this.nudgeStarted();
    } catch (error) {
      if (elsewhere() || late()) return;
      if (!this.auth.handleError(error, api)) this.snapshot = { ...this.snapshot, error: errorMessage(error) };
    }
    this.advanceConnect(back());
    this.emit("change", this.snapshot);
  }

  /** Notes are being taken now: the cards are answered, whichever way the recording was started. */
  recordingStarted(eventId?: string): void {
    for (const [id, timer] of this.scheduled) {
      if (eventId && id.startsWith(`meeting.${eventId}.`)) {
        clearTimeout(timer);
        this.scheduled.delete(id);
      }
    }
    // Stopped within its first minutes, the meeting isn't asked about again.
    const event = this.snapshot.events.find((e) => e.id === eventId);
    if (event) this.ledger.markNudged(startedId(event));
    this.cards.clear();
  }

  /** The cards to draw. */
  get prompts(): MeetingPromptView {
    return this.cards.view();
  }

  /** A click on a meeting's card. */
  act(eventId: string, action: MeetingPromptAction): void {
    const event = this.cards.get(eventId);
    if (!event) return;
    // Closed before the start means no: it isn't asked again when the meeting starts.
    if (action === "dismiss") this.ledger.markNudged(startedId(event));
    this.cards.remove(eventId);
    if (action === "dismiss") return;
    const api = this.auth.api;
    this.handlers.takeNotes(event, action === "join").catch((error) => {
      this.log(`meeting card: notes didn't start: ${errorMessage(error)}`);
      // Back with "Try again", if it's still this Gateway's meeting and still on.
      const current = this.running && this.auth.api === api ? this.snapshot.events.find((e) => startedId(e) === startedId(event)) : undefined;
      if (!current || !this.cards.show(current, errorMessage(error))) this.notify("Scribe couldn't start", errorMessage(error));
    });
  }

  /** The lead time changed: drop the scheduled prompts and plan again. Prompts already delivered
   * stay delivered. */
  replan(): void {
    for (const t of this.scheduled.values()) clearTimeout(t);
    this.scheduled.clear();
    if (this.running) this.reconcile();
  }

  /** Makes the scheduled prompts match the upcoming events. */
  private reconcile(): void {
    const events = this.snapshot.connected ? this.snapshot.events : [];
    this.cards.sync(events);
    // Closed, or notes already taken: not asked again, even before the start.
    const open = events.filter((e) => !this.ledger.nudged.has(startedId(e)));
    const plan = planReminders(open, Date.now(), this.ledger.delivered, this.handlers.recordingEventId(), this.handlers.reminderLeadMs?.());
    // Every timer is set again, not only the new ones: one set before a sleep would come late.
    for (const t of this.scheduled.values()) clearTimeout(t);
    this.scheduled.clear();
    for (const reminder of plan) {
      const delay = Math.max(0, Math.min(reminder.fireAt - Date.now(), 2 ** 31 - 1));
      this.scheduled.set(
        reminder.id,
        setTimeout(() => this.fire(reminder), delay),
      );
    }
  }

  private fire(reminder: Reminder): void {
    this.scheduled.delete(reminder.id);
    this.ledger.markDelivered(reminder.id);
    if (this.handlers.isRecording() && this.handlers.recordingEventId() === reminder.event.id) return;
    this.cards.show(reminder.event);
  }

  private tick(): void {
    this.cards.expire();
    this.nudgeStarted();
  }

  /** A meeting that started with no card up (its reminder's time passed while the Mac slept). */
  private nudgeStarted(): void {
    if (!this.snapshot.connected || !this.auth.api) return;
    for (const event of dueStartedNudges(this.snapshot.events, Date.now(), this.handlers.isRecording(), this.ledger.nudged)) {
      this.ledger.markNudged(startedId(event));
      if (!this.cards.has(event.id)) this.cards.show(event);
    }
  }

  /** "Record this call?" when a call app starts using the mic. */
  callStarted(bundleId: string, appName: string): void {
    if (this.handlers.isRecording() || !this.auth.api) return;
    this.show(`call.${bundleId}`, {
      title: "Record this call?",
      body: `${appName} is using the microphone.`,
      actions: ["Take notes"],
      onAction: () => this.handlers.recordCall(appName),
    });
  }

  callEnded(bundleId: string): void {
    this.dismiss(`call.${bundleId}`);
  }

  /** A question from elsewhere in main ("Still recording?"), asked the way the meeting prompts
   * are. `onFailed`: macOS refused to show it (notifications are off for Every App). */
  prompt(id: string, o: { title: string; body: string; actions: string[]; onAction: (index: number) => void; onFailed?: () => void }): void {
    if (!Notification.isSupported()) return o.onFailed?.();
    this.show(id, o);
  }

  dismiss(id: string): void {
    this.shown.get(id)?.close();
    this.shown.delete(id);
  }

  /** Clicking the notification itself does the first action. */
  private show(id: string, o: { title: string; body: string; actions: string[]; onAction: (index: number) => void; onFailed?: () => void }): void {
    if (!Notification.isSupported()) return;
    this.shown.get(id)?.close();
    const n = new Notification({
      id,
      title: o.title,
      body: o.body,
      actions: o.actions.map((text) => ({ type: "button" as const, text })),
    });
    n.on("click", () => o.onAction(0));
    n.on("show", () => this.handlers.notificationResult?.(true));
    n.on("failed", () => {
      this.handlers.notificationResult?.(false);
      o.onFailed?.();
    });
    n.on("action", (details) => o.onAction(details.actionIndex));
    n.on("close", () => {
      if (this.shown.get(id) === n) this.shown.delete(id);
    });
    this.shown.set(id, n);
    n.show();
  }

  /** After a restart: questions from the last run still in Notification Center are stale (and so
   * are the meeting reminders versions before the card left there). Remove them.
   * (macOS only; an unsigned dev run has no history.) */
  async clearStale(): Promise<void> {
    if (process.platform !== "darwin" || typeof Notification.getHistory !== "function") return;
    try {
      for (const n of await Notification.getHistory()) {
        if (n.id && !this.shown.has(n.id) && (n.id.startsWith("call.") || n.id === STILL_RECORDING_PROMPT || parsePromptId(n.id))) n.close();
      }
    } catch (error) {
      this.log(`notifications: no history (${errorMessage(error)})`);
    }
  }

  /** Generic notification with no actions. */
  notify(title: string, body: string): void {
    if (!Notification.isSupported()) return;
    new Notification({ title, body }).show();
  }
}
