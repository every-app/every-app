// Every App's main process: sign-in and tokens, the tray, the window, calendar prompts, the updater,
// and the helper supervisor. The renderer reaches it only through the typed preload bridge.

import { app, BrowserWindow, clipboard, dialog, globalShortcut, net, Notification, powerMonitor, session, shell, safeStorage, systemPreferences } from "electron";
import { statSync } from "node:fs";
import { join } from "node:path";
import type { AppSnapshot, LoginItemSnapshot, PermissionKind, StartRecordingRequest } from "@shared/ipc";
import type { CalendarEvent } from "@shared/api";
import { AuthService } from "./auth/service";
import { SecretStore } from "./auth/store";
import { errorMessage } from "./auth/oauth";
import { CalendarService, formatTime, STILL_RECORDING_PROMPT } from "./calendar/service";
import { isOpenLink, parseDeepLink, resolveDeepLink } from "./calendar/deepLink";
import { names, pinStorage, restoreDisplayName, urlSchemes } from "./identity";
import { PromptLedger } from "./calendar/ledger";
import { MeetingPromptWindow } from "./calendar/promptWindow";
import { devSignIn, helperPath, isDevFlavor, keychainDisabled } from "./config";
import { HelperSupervisor } from "./helper/supervisor";
import { registerIpc } from "./ipc";
import { isCopyableUrl, normalizedLink } from "./clipboard";
import { SETUP_COMMANDS } from "@shared/setup";
import { log, logPath, logTail } from "./log";
import { Connectivity } from "./connectivity";
import { PendingUploads } from "./pending";
import { LocalStore } from "./localStore";
import { LocalLibrary } from "./library";
import type { StoreRequest } from "./localStore/request";
import { buildDiagnostics } from "./diagnostics";
import { RecordingController } from "./recording";
import { scaled, STILL_RECORDING, StillRecordingGuard } from "./stillRecording";
import { TrayController, trayStateFor } from "./tray";
import { createUpdater } from "./updater";
import type { UpdateController } from "./updates";
import { RecordShortcut } from "./shortcut";
import { MainWindow } from "./window";
import { LiveTranscriptBuffer } from "./liveTranscript";
import { mainWindowInFront, PILL_RETURN_MS, PillPlacesStore, shouldShowPill } from "./pill";
import { RecorderPillWindow } from "./pillWindow";
import { AppMenu } from "./menu";
import { isSignInEndpoint, typedAppUrl } from "./auth/url";
import { guardNavigation, type AppOrigin } from "./navigation";
import { helperIdentity, PermissionProbe } from "./permissions";
import { SettingsStore } from "./settings";
import { fetchSpeechModelAfterUpdate, recordingTranscription, standInSpeechServer, stopsFetchAfterUpdate } from "./transcription";
import { createLocalModels } from "./localModels/electron";
import { freshProfileDir, removeFreshProfile } from "./devProfile";
import { SelfTestController } from "./selftest";
import { DictationController } from "./dictation/controller";
import { DictationCapsuleWindow } from "./dictation/capsuleWindow";
import { DictationHistory } from "./dictation/history";
import { ACCESSIBILITY_PANE, applyLoginItem, applyTheme, loginItemStatus, requestNotificationPermission, settingsPaneUrl } from "./system";

// Local data, logs and the Keychain item live under fixed names (identity.json), never the display
// name; a dev build ("Every App Dev", or `electron-vite dev`) has its own, apart from the installed
// Every App. An explicit --user-data-dir (a test driver's throwaway profile) wins, so it never
// shares the installed app's userData or single-instance lock.
pinStorage();

/** EVERYAPP_DESKTOP_DEV_FRESH=1 in a dev build: a brand-new profile for this run, deleted on quit
 * (devProfile.ts). Onboarding shows again; the normal Every App Dev profile isn't touched. */
const freshProfile = freshProfileDir(process.env, isDevFlavor());
if (freshProfile) {
  app.setPath("userData", freshProfile);
  app.on("quit", () => removeFreshProfile(freshProfile));
}

/** Every App's own page: the bundled renderer, or the electron-vite dev server in an unpackaged run.
 * Navigation guards and IPC sender checks both use it. */
const origin: AppOrigin = {
  rendererFile: join(__dirname, "../renderer/index.html"),
  otherPages: [join(__dirname, "../renderer/pill.html"), join(__dirname, "../renderer/dictation.html"), join(__dirname, "../renderer/meetingPrompt.html")],
  devUrl: !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined,
};

const pendingUrls: string[] = [];
let handleUrl: ((url: string) => void) | undefined;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (handleUrl) handleUrl(url);
    else pendingUrls.push(url);
  });
  // Only Every App's own page loads in a window; https links go to the browser; no webviews.
  app.on("web-contents-created", (_e, contents) => {
    guardNavigation(contents, origin, (url) => void shell.openExternal(url), log);
  });
  void app.whenReady().then(main);
}

async function main(): Promise<void> {
  restoreDisplayName();
  log(`Every App ${app.getVersion()} (${app.getName()}) starting; packaged ${app.isPackaged}`);
  if (freshProfile) log(`dev: a fresh profile for this run (EVERYAPP_DESKTOP_DEV_FRESH), deleted on quit: ${freshProfile}`);
  // The renderer needs no device or other permission; the helper does the capturing.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  const settings = new SettingsStore(join(app.getPath("userData"), "settings.json"), log);
  settings.load();
  applyTheme(settings.value.theme);
  const probe = new PermissionProbe(join(app.getPath("userData"), "permissions.json"), log);
  probe.load();
  // The login item can be removed in System Settings: what macOS says wins over the saved setting.
  let loginItem: LoginItemSnapshot = loginItemStatus();
  if (loginItem.status === "enabled" && !settings.value.launchAtLogin) settings.set({ launchAtLogin: true });
  if (loginItem.status === "disabled" && settings.value.launchAtLogin) settings.set({ launchAtLogin: false });

  const noKeychain = keychainDisabled();
  if (noKeychain) log("dev: the Keychain is off; sign-ins last until quit (EVERYAPP_DESKTOP_DEV_KEYCHAIN=1 to keep them)");
  const store = new SecretStore(
    join(app.getPath("userData"), "signin.bin"),
    {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (data) => safeStorage.decryptString(data),
    },
    noKeychain,
  );
  // The library on this Mac: what the app uses while no Gateway is connected (src/main/library).
  // If it can't be opened the app still starts, and asks for a Gateway as it did before there was
  // one. Either way the person is told: their meetings are missing from the app, not gone.
  let library: LocalLibrary | undefined;
  try {
    library = new LocalLibrary(join(app.getPath("userData"), "library", "library.sqlite"), log);
    if (library.setAside) {
      void dialog.showMessageBox({
        type: "warning",
        message: "Every App started a new library on this Mac",
        detail: `It couldn't read the meetings kept on this Mac, so it started again with none. The old file is kept at ${library.setAside}.`,
        buttons: ["OK"],
      });
    }
  } catch (error) {
    log(`library: couldn't open it: ${errorMessage(error)}`);
    void dialog.showMessageBox({
      type: "warning",
      message: "Every App couldn't open its meetings on this Mac",
      detail: `${errorMessage(error)}\n\nThe meetings are still on this Mac. Quit Every App and open it again. Until it can open them, it needs a Gateway.`,
      buttons: ["OK"],
    });
  }
  // Its server for the recorder. Without it the meetings are still there to read: a recording
  // tries once more to start it, and says so if it can't (`recording.prepare`).
  await library?.start().catch((error) => log(`library: couldn't start the recorder's server: ${errorMessage(error)}`));
  let connectivity: Connectivity | undefined;
  const auth = new AuthService({
    store,
    local: library,
    // Only ever a Gateway's authorize URL; discovery already refuses other schemes (auth/url.ts).
    openBrowser: async (url) => {
      if (!isSignInEndpoint(url)) throw new Error("Refused to open a sign-in page that isn't https.");
      await shell.openExternal(url);
    },
    log,
    onApiOutcome: (error) => connectivity?.report(error),
    // The window's copy belongs to the sign-in it was made under: it is gone before the next one is kept.
    // If it can't be deleted, nobody new is signed in over it (the next launch must not find one
    // person's sign-in beside another's notes). The library on this Mac isn't that copy and stays.
    beforeNewSignIn: async () => {
      if (!(await localStore.wipe())) throw new Error("Couldn't remove the last sign-in's notes from this Mac. Quit Every App, open it again and sign in.");
    },
  });
  connectivity = new Connectivity({
    probe: async () => {
      const api = auth.api;
      if (!api) return undefined;
      try {
        await api.me();
        return undefined;
      } catch (error) {
        auth.handleError(error, api);
        return error;
      }
    },
    signedIn: () => auth.state.status === "signedIn",
    log,
  });
  const online = connectivity;
  const pending = new PendingUploads(join(app.getPath("userData"), "pending"), log);
  // The local copy of Scribe's data, which the window opens from (src/main/localStore).
  const localStore = new LocalStore(join(app.getPath("userData"), "store"), log);

  const helper = new HelperSupervisor({
    path: helperPath(),
    // Only for the place the recording posts to: never another sign-in's token (recording.ts).
    freshToken: (): Promise<string | undefined> => recording.recorderToken(true),
    log,
  });
  const recording: RecordingController = new RecordingController(auth, helper, log);
  const theLibrary = library;
  recording.prepare = async () => {
    if (!auth.onThisMac || !theLibrary || theLibrary.recorderUrl) return;
    await theLibrary.start().catch((error) => {
      log(`library: couldn't start the recorder's server: ${errorMessage(error)}`);
      throw new Error("Every App couldn't open its library on this Mac. Quit Every App and open it again.");
    });
  };
  recording.saveFailuresExpected = () => online.state !== "online";
  // Speech to text on this Mac: the models, their downloads, the engine and its local server.
  const localModels = createLocalModels(log);
  const standInSpeech = standInSpeechServer(process.env, { devBuild: isDevFlavor(), fakeHelper: helperPath().endsWith("fake-helper.mjs") });
  // Not for a run that never uses a model (the stand-in), whatever its profile's settings say.
  let launched = () => {};
  const afterLaunch = new Promise<void>((resolve) => (launched = resolve));
  const fetchingSpeechModel = fetchSpeechModelAfterUpdate({
    moved: settings.movedToThisMac && !standInSpeech,
    settings: settings.value,
    models: localModels,
    settle: () => settings.settleSpeech(),
    useSuggested: () => settings.useSuggestedModel(),
    // Asked once the window is up, so the question isn't the first thing on screen.
    ask: async (id) => {
      await afterLaunch;
      const bytes = localModels.snapshot().models.find((m) => m.id === id)?.sizeBytes;
      const { response } = await dialog.showMessageBox({
        type: "question",
        message: "Download the speech model to record and dictate",
        detail: `Every App now turns speech into text on this Mac, so your audio stays here. That needs a one-time download${bytes ? ` (${Math.round(bytes / 1_000_000)} MB)` : ""}. Until it is here, recording and dictation don't work. You can also get it later in Settings → Speech to text.`,
        buttons: ["Download", "Not now"],
        defaultId: 0,
        cancelId: 1,
      });
      return response === 0;
    },
    log,
  });
  if (standInSpeech) log(`dev: recordings use a stand-in speech server (EVERYAPP_DESKTOP_E2E_SPEECH_URL=${standInSpeech.baseUrl})`);
  recording.transcription = async () => standInSpeech ?? recordingTranscription(settings.value, localModels);
  /** Sends what earlier recordings couldn't save, when the app is reachable and signed in. */
  const replayPending = async () => {
    try {
      await pending.replay(() => (online.state === "online" ? auth.api : undefined));
    } catch (error) {
      log(`pending replay failed: ${errorMessage(error)}`);
    }
  };
  const window = new MainWindow(join(__dirname, "../preload/index.js"));
  /** The floating recorder (pill.ts): its live transcript, in memory only, bounded. */
  const liveTranscript = new LiveTranscriptBuffer();
  const pill = new RecorderPillWindow({
    preloadPath: join(__dirname, "../preload/index.js"),
    devUrl: origin.devUrl,
    recording: () => recording.state,
    transcript: liveTranscript,
    places: new PillPlacesStore(join(app.getPath("userData"), "recorder-position.json"), log),
    log,
  });
  const syncPill = () => {
    const r = recording.state;
    // Each recording starts clean; nothing is kept once it ends.
    if (r.state === "idle") liveTranscript.reset();
    else if (r.meetingId && r.meetingId !== liveTranscript.value.meetingId) liveTranscript.reset(r.meetingId);
    pill.setVisible(shouldShowPill(r.state, settings.value.floatingRecorder, mainWindowInFront(window.facts)));
    pill.push();
  };
  // The pill hides the moment the main window comes to the front (its recorder bar takes over),
  // and comes back a beat after the window leaves it.
  let pillReturn: NodeJS.Timeout | undefined;
  window.onFrontChange = () => {
    syncCapsule();
    if (pillReturn) clearTimeout(pillReturn);
    pillReturn = undefined;
    if (mainWindowInFront(window.facts)) syncPill();
    else pillReturn = setTimeout(syncPill, PILL_RETURN_MS).unref();
  };
  // Dictation (voice typing): the key, the mic in the helper's memory, the engine, ⌘V.
  // src/main/dictation/. It transcribes with the same speech model as meetings (Settings →
  // Speech to text).
  /** The last 50 dictations' text, encrypted like the sign-in. */
  const history = new DictationHistory(
    join(app.getPath("userData"), "dictations.bin"),
    { isAvailable: () => safeStorage.isEncryptionAvailable(), encrypt: (p) => safeStorage.encryptString(p), decrypt: (d) => safeStorage.decryptString(d) },
    noKeychain,
    log,
  );
  // The history page handles its own IPC errors. A background failure must
  // be visible too, without interrupting sign-out or delivery of the text.
  const updateHistory = (change: () => void) => {
    try {
      change();
    } catch (error) {
      void dialog.showMessageBox({ type: "warning", message: errorMessage(error) });
    }
  };
  updateHistory(() => history.load(settings.value.dictationHistory));
  history.on("change", () => broadcast());
  const dictation = new DictationController({
    request: (cmd, params) => helper.request(cmd, params),
    settings: () => settings.value,
    models: localModels,
    meetingActive: () => recording.isActive,
    writeClipboard: (text) => clipboard.writeText(text),
    log,
    onDictated: (record) => {
      if (settings.value.dictationHistory) updateHistory(() => history.add(record));
    },
  });
  /** Copy last dictation: this run's, else the history's newest. */
  const copyLastDictation = () => {
    if (dictation.copyLast()) return;
    const last = history.newest;
    if (last) clipboard.writeText(last.text);
  };
  const capsule = new DictationCapsuleWindow({
    preloadPath: join(__dirname, "../preload/index.js"),
    devUrl: origin.devUrl,
    view: () => dictation.view,
    log,
  });
  /** The capsule shows while dictating, unless the window is in front (its bar shows there) or the
   * meeting pill is up (never both). */
  function syncCapsule(): void {
    const phase = dictation.view.session.phase;
    capsule.setVisible(phase !== "idle" && !mainWindowInFront(window.facts) && recording.state.state === "idle");
  }
  dictation.on("change", () => {
    syncCapsule();
    capsule.push();
    broadcast();
  });
  dictation.on("level", (level) => {
    capsule.level(level);
    window.send("dictation-level", level);
  });
  // A model finishing (or being deleted) changes whether dictation can run: tell the window then,
  // not on every progress report.
  let readyModels = "";
  localModels.on("change", () => {
    const ready = localModels.readyModelIds().join(",");
    if (ready === readyModels) return;
    readyModels = ready;
    broadcast();
  });

  const selfTest = new SelfTestController(helper, () => recording.isActive, log);
  recording.startBlocked = () =>
    selfTest.state.running ? "Every App is checking your microphone and Mac audio. Stop the check in Settings, then start recording." : undefined;

  let updates: UpdateController | undefined;
  /** Why the updater didn't start, in a build that has a feed. */
  let updatesFailed: string | undefined;
  /** Restart into a downloaded update. The window hides instead of closing, so mark the quit
   * first, or the updater would wait for it forever; during a recording the controller defers. */
  const installUpdate = (): { deferred: boolean } => {
    if (!updates) return { deferred: false };
    if (!recording.isActive && updates.state.state === "ready") window.quitting = true;
    const result = updates.install();
    if (result.deferred) calendar.notify("Update after this recording", "Every App will offer to restart when you stop recording.");
    return result;
  };

  const notifyError = (title: string, error: unknown) => calendar.notify(title, errorMessage(error));

  const startRecording = async (req: StartRecordingRequest & { event?: CalendarEvent }) => {
    const event = req.event ?? (req.calendarEventId ? calendar.state.events.find((e) => e.id === req.calendarEventId) : undefined);
    if (req.join && event?.conferenceUrl?.startsWith("https://")) void shell.openExternal(event.conferenceUrl);
    const options = event
      ? RecordingController.titleFor(event)
      : { title: req.title?.trim() || RecordingController.nowTitle(), calendarEventId: req.calendarEventId };
    if (!recording.isActive) stillRecording.setCalendarEnd(event?.end ? Date.parse(event.end) : undefined);
    await recording.start(options);
    if (recording.isActive) calendar.recordingStarted(options.calendarEventId);
  };

  const calendar = new CalendarService(
    auth,
    {
      takeNotes: (event, join) => startRecording({ event, join }),
      recordCall: (appName) =>
        void startRecording({ title: `${appName} call` }).catch((e) => notifyError("Scribe couldn't start", e)),
      isRecording: () => recording.isActive,
      recordingEventId: () => (recording.isActive ? recording.state.calendarEventId : undefined),
      reminderLeadMs: () => settings.value.reminderLeadMinutes * 60_000,
      notificationResult: (shown) => probe.notificationResult(shown),
    },
    log,
    new PromptLedger(join(app.getPath("userData"), "prompts.json")).load(),
  );
  const meetingPrompt = new MeetingPromptWindow({
    preloadPath: join(__dirname, "../preload/index.js"),
    devUrl: origin.devUrl,
    view: () => calendar.prompts,
    log,
  });
  calendar.on("prompts", () => meetingPrompt.update());

  /** "Still recording?": asks when a recording looks forgotten, and stops it if nobody answers. */
  let stillDialog: AbortController | undefined;
  const stillRecording = new StillRecordingGuard({
    enabled: () => settings.value.autoStop,
    now: () => Date.now(),
    ask: (prompt, answer) =>
      calendar.prompt(STILL_RECORDING_PROMPT, {
        ...prompt,
        onAction: answer,
        // Notifications are off for Every App: ask in a dialog, so the question is never unseen.
        onFailed: () => {
          stillDialog?.abort();
          const asking = (stillDialog = new AbortController());
          void dialog
            .showMessageBox({ type: "question", message: prompt.title, detail: prompt.body, buttons: [...prompt.actions], defaultId: 0, cancelId: 0, signal: asking.signal })
            .then((r) => {
              if (!asking.signal.aborted) answer(r.response);
            })
            .catch(() => {});
        },
      }),
    dismiss: () => {
      calendar.dismiss(STILL_RECORDING_PROMPT);
      stillDialog?.abort();
      stillDialog = undefined;
    },
    notify: (title, body) => calendar.notify(title, body),
    stop: () => void recording.stop().catch((e) => notifyError("Scribe couldn't stop", e)),
    time: (ms) => formatTime(new Date(ms).toISOString()),
    log,
    // Dev builds only: EVERYAPP_DESKTOP_STILL_RECORDING_SPEEDUP=10 makes every wait ten times shorter.
    config: isDevFlavor() ? scaled(STILL_RECORDING, Number(process.env.EVERYAPP_DESKTOP_STILL_RECORDING_SPEEDUP)) : STILL_RECORDING,
  });
  setInterval(() => stillRecording.tick(), 5_000).unref();

  const tray = new TrayController({
    copyLastDictation: () => copyLastDictation(),
    retryDictation: () => void dictation.retry(),
    open: () => window.show(),
    start: () => void startRecording({}).catch((e) => notifyError("Scribe couldn't start", e)),
    stop: () => void recording.stop().catch((e) => notifyError("Scribe couldn't stop", e)),
    quit: () => app.quit(),
    installUpdate: () => void installUpdate(),
  });

  /** ⌃⌥⌘R from anywhere (the setting is off by default): start a recording, or stop the one running. */
  const shortcut = new RecordShortcut(
    {
      register: (accelerator, fn) => globalShortcut.register(accelerator, fn),
      unregister: (accelerator) => globalShortcut.unregister(accelerator),
    },
    () => {
      if (recording.isActive) void recording.stop().catch((e) => notifyError("Scribe couldn't stop", e));
      else void startRecording({}).catch((e) => notifyError("Scribe couldn't start", e));
    },
    log,
  );
  app.on("will-quit", () => shortcut.set(false));

  /** About Every App: the app and recorder versions (from the helper's hello). */
  const setAbout = () =>
    app.setAboutPanelOptions({
      applicationName: app.getName(),
      applicationVersion: app.getVersion(),
      version: helper.state.version ? `recorder ${helper.state.version}` : "recorder not running",
      copyright: "Every App",
      credits: "Help → Copy Diagnostics copies what support needs.",
    });
  setAbout();

  const menu = new AppMenu({
    open: () => window.show(),
    resetRecorderPosition: () => pill.resetPosition(),
    settings: () => window.showAndSend("navigate", { to: "settings" }),
    start: () => void startRecording({}).catch((e) => notifyError("Scribe couldn't start", e)),
    stop: () => void recording.stop().catch((e) => notifyError("Scribe couldn't stop", e)),
    checkForUpdates: () => {
      if (!updates && updatesFailed) {
        void dialog.showMessageBox({
          type: "warning",
          message: "The updater didn't start",
          detail: `${app.getName()} ${app.getVersion()} can't check for updates: ${updatesFailed}`,
          buttons: ["OK"],
        });
        log(`updates: Check for Updates… but the updater didn't start: ${updatesFailed}`);
        return;
      }
      if (!updates) {
        // No feed in this build (EVERYAPP_DESKTOP_UPDATE_URL wasn't set when it was built).
        void dialog.showMessageBox({
          type: "info",
          message: "Updates aren't set up in this build",
          detail: `This copy of ${app.getName()} (${app.getVersion()}) was built without an update feed, so it can't check for updates. Release builds check by themselves.`,
          buttons: ["OK"],
        });
        log("updates: Check for Updates… in a build without a feed");
        return;
      }
      void updates.check(true).then(() => {
        const u = updates?.state;
        if (u?.state === "upToDate") calendar.notify("Every App is up to date", `You have ${app.getVersion()}.`);
        else if (u?.state === "error") calendar.notify("Couldn't check for updates", u.error ?? "");
      });
    },
    installUpdate: () => void installUpdate(),
    // Dev builds: show first run again, without touching anything else in the profile.
    resetOnboarding: isDevFlavor()
      ? () => {
          window.show();
          const wc = window.webContents;
          if (!wc || wc.isDestroyed()) return;
          void wc
            .executeJavaScript('localStorage.removeItem("everyapp.onboarded")')
            .then(() => wc.reload())
            .then(() => log("dev: onboarding reset"))
            .catch((e: unknown) => log(`dev: couldn't reset onboarding: ${errorMessage(e)}`));
        }
      : undefined,
    showLogs: () => {
      const path = logPath();
      if (path) shell.showItemInFolder(path);
    },
    copyDiagnostics: () => {
      clipboard.writeText(
        buildDiagnostics({
          snapshot: snapshot(),
          versions: {
            app: app.getVersion(),
            electron: process.versions.electron,
            chrome: process.versions.chrome,
            node: process.versions.node,
            os: `${process.platform} ${process.getSystemVersion()}`,
            arch: process.arch,
          },
          recordingCrashes: recording.crashCount,
          pendingUploads: pending.count,
          logTail: logTail(50),
          localModels: localModels.snapshot(),
        }),
      );
      log("diagnostics copied to the clipboard");
    },
  });

  const snapshot = (): AppSnapshot => {
    const s = {
      version: app.getVersion(),
      auth: auth.state,
      helper: helper.state,
      recording: recording.state,
      calendar: calendar.state,
      updater: updates?.state ?? { enabled: false, state: "idle" as const },
      recordShortcut: shortcut.status,
      selfTest: selfTest.state,
      settings: settings.value,
      connection: online.state,
      permissions: probe.snapshot(helper.state.permissions),
      loginItem,
      dictation: { ...dictation.snapshot, hasLast: dictation.snapshot.hasLast || !!history.newest, history: { count: history.list().length, revision: history.revision } },
      thisMac: !!library,
    };
    return { ...s, tray: trayStateFor(s) };
  };
  let queued = false;
  const broadcast = () => {
    if (queued) return;
    queued = true;
    setImmediate(() => {
      queued = false;
      const s = snapshot();
      tray.update(s);
      menu.update(s);
      window.send("state", s);
    });
  };

  let wasSignedIn = false;
  let clearedPrompts = false;
  /** The OS's network state matters only for a Gateway: the library on this Mac is always there. */
  const syncOsOnline = () => online.setOsOnline(auth.onThisMac || net.isOnline());
  /** Call detection runs while signed in (to a Gateway, or with the library on this Mac), if the setting is on. */
  const syncDetection = () => void helper.setDetection(wasSignedIn && settings.value.callDetection).catch(() => {});
  /** The sign-in (`AuthSnapshot.signIn`) the local copy last opened for. */
  let admitted: number | undefined;
  auth.on("change", (a) => {
    const signedIn = a.status === "signedIn";
    // A sign-in was put in place: the window's stores from here on are its own. A later change of
    // the same sign-in opens nothing, so a store begun while its copy is being removed for the
    // next one stays closed.
    const another = signedIn && a.signIn !== admitted;
    if (another) {
      admitted = a.signIn;
      // Back on the library (a Gateway was signed out of, or the app just started): the copy on
      // disk goes first, a Gateway's with it. The library's own is made again from the library.
      if (auth.onThisMac) void localStore.wipe();
      localStore.admit();
    } else if (a.status === "signedOut" && !a.expired) admitted = undefined;
    // A Gateway sign-in that failed while the library is in use asks for nothing in the app itself.
    online.setSignInNeeded(!auth.onThisMac && (!!a.expired || !!a.needsEveryAppSignIn));
    syncOsOnline();
    // A recording belongs to where it started: when the app is put somewhere else (the library to
    // a Gateway or back, another Gateway, also after an expiry) it ends there, saved.
    if (another && recording.isActive && recording.place !== auth.api?.appUrl) {
      void recording.stop().catch((e) => log(`stop after a change of sign-in failed: ${errorMessage(e)}`));
    }
    if (another && wasSignedIn) {
      // From the library to a Gateway or back, or to another Gateway, with no sign-out between.
      online.reset();
      calendar.stop();
      calendar.start();
      void auth.loadMe();
      void replayPending();
    }
    if (signedIn && !wasSignedIn) {
      void auth.loadMe();
      // Signed in again during a recording (after an expiry): unblock the helper's posts now.
      if (recording.isActive) {
        // Nothing for a recording that posts somewhere else (it is being stopped, above).
        void recording
          .recorderToken()
          .then(async (accessToken) => {
            if (accessToken) await helper.request("token.update", { accessToken });
          })
          .catch((e) => log(`token.update after sign-in failed: ${errorMessage(e)}`));
      }
      void replayPending();
      calendar.start();
      if (!clearedPrompts) {
        clearedPrompts = true;
        void calendar.clearStale();
      }
      wasSignedIn = true;
      syncDetection();
    } else if (!signedIn && wasSignedIn) {
      calendar.stop();
      wasSignedIn = false;
      syncDetection();
      if (a.expired) {
        // Not the person's choice: keep recording. The helper queues segments until a new sign-in
        // sends token.update; the window asks to sign in again in place.
        log("sign-in expired; waiting for a new sign-in" + (recording.isActive ? " (the recording continues)" : ""));
      } else {
        online.reset();
        dictation.forget();
        updateHistory(() => history.clear());
        // Signed out. A browser sign-in that has only started (`signingIn`) can still be cancelled,
        // and then this sign-in goes on with its copy; a confirmed one removes it (beforeNewSignIn).
        if (a.status === "signedOut") void localStore.wipe();
        if (recording.isActive) void recording.stop().catch(() => {});
      }
    }
    wasSignedIn = signedIn;
    broadcast();
  });
  let loggedPermissions = "";
  let helperHello = "";
  helper.on("status", (h) => {
    // A (re)started helper said hello: key "system audio verified" to this binary, and never let
    // the fake helper's made-up levels count.
    const hello = h.status === "ready" ? `${h.version}|${h.macos}|${h.restarts}` : "";
    if (hello && hello !== helperHello) {
      const path = helperPath();
      let stat: { size?: number; mtimeMs?: number } = {};
      try {
        const st = statSync(path);
        stat = { size: st.size, mtimeMs: st.mtimeMs };
      } catch {
        // Gone: no identity, so nothing counts.
      }
      probe.setHelper(helperIdentity({ path, ...stat, version: h.version, macos: h.macos }));
      setAbout();
      // A new helper knows no dictation key and holds no clips.
      dictation.helperRestarted();
    }
    helperHello = hello || helperHello;
    const key = JSON.stringify(h.permissions ?? null);
    if (h.permissions && key !== loggedPermissions) {
      loggedPermissions = key;
      const p = probe.snapshot(h.permissions);
      log(`permissions: mic ${p.mic}, systemAudio ${p.systemAudio} (helper: ${h.permissions.systemAudio}), notifications ${p.notifications}`);
    }
    broadcast();
  });
  probe.on("change", broadcast);
  // Downloads report a few times a second: on their own channel, not the whole snapshot.
  localModels.on("change", (models) => window.send("localModels", models));
  selfTest.on("change", broadcast);
  settings.on("change", (value, changed) => {
    log(`settings changed: ${Object.keys(changed).join(", ")}`);
    if (changed.theme !== undefined) applyTheme(value.theme);
    if (changed.callDetection !== undefined) {
      syncDetection();
      if (!value.callDetection) stillRecording.callsUnknown();
    }
    if (changed.autoStop !== undefined) stillRecording.enabledChanged(recording.state);
    if (changed.reminderLeadMinutes !== undefined) calendar.replan();
    if (changed.launchAtLogin !== undefined) loginItem = applyLoginItem(value.launchAtLogin, log);
    if (changed.recordShortcut !== undefined) shortcut.set(value.recordShortcut);
    if (changed.floatingRecorder !== undefined) syncPill();
    if (changed.dictation !== undefined || changed.dictationKey !== undefined || changed.dictationCustomKey !== undefined) void dictation.syncKey();
    if (changed.dictationHistory === false) updateHistory(() => history.clear());
    broadcast();
  });
  let wasRecording = false;
  recording.on("change", (r) => {
    // A restart asked for during the recording waits for it to end.
    const active = r.state !== "idle";
    if (wasRecording && !active) updates?.recordingStopped();
    wasRecording = active;
    stillRecording.recordingChanged(r);
    if (active) dictation.meetingStarted();
    syncPill();
    syncCapsule();
    broadcast();
  });
  recording.on("audioDropped", (message) => calendar.notify("Part of the meeting wasn't written down", message));
  recording.on("crashed", () => {
    calendar.notify("Recording stopped unexpectedly", "Notes are being written from what was captured. Every App is restarting its recorder.");
  });
  recording.on("unsaved", ({ meetingId, appUrl, segments, needsFinish }) => {
    try {
      pending.add(meetingId, appUrl, segments, needsFinish);
    } catch (error) {
      log(`couldn't keep unsaved segments for ${meetingId}: ${errorMessage(error)}`);
    }
    void replayPending();
  });
  online.on("change", (c) => {
    log(`connection: ${c}`);
    if (c === "online") void replayPending();
    broadcast();
  });
  powerMonitor.on("resume", () => online.resumed());
  // Back in the window from System Settings or the browser (connecting Google Calendar): read
  // again what may have changed out there.
  app.on("browser-window-focus", (_event, focused) => {
    if (focused.webContents !== window.webContents) return;
    if (helper.state.status === "ready") void helper.refreshPermissions().catch((e) => log(`permissions.status failed: ${errorMessage(e)}`));
    // Back from a connect in the browser: finished, or not (the card says which).
    if (!calendar.state.connected || calendar.state.issue || calendar.state.connect) void calendar.refresh(true);
  });
  setInterval(syncOsOnline, 15_000).unref();
  calendar.on("change", (c) => {
    // The meeting being recorded was moved or extended: its end time follows.
    const recorded = recording.isActive ? c.events.find((e) => e.id === recording.state.calendarEventId) : undefined;
    if (recorded?.end) stillRecording.setCalendarEnd(Date.parse(recorded.end));
    broadcast();
  });
  helper.on("exit", () => stillRecording.callsUnknown());
  helper.on("event", (event) => {
    stillRecording.helperEvent(event);
    probe.observe(event);
    window.helperEvent(event);
    liveTranscript.observe(event);
    pill.helperEvent(event);
    dictation.helperEvent(event);
    if (event.event === "call.started") calendar.callStarted(event.bundleId, event.appName);
    if (event.event === "call.ended") calendar.callEnded(event.bundleId);
  });

  /** Accessibility, as the helper (whose tap needs it) sees it; Electron's answer for Every App
   * itself while the helper is down. They should agree: macOS charges the helper to Every App. */
  const accessibility = async (): Promise<{ trusted: boolean }> => {
    if (helper.state.status === "ready") {
      try {
        return await helper.request("accessibility.status");
      } catch {
        // Fall through.
      }
    }
    return { trusted: systemPreferences.isTrustedAccessibilityClient(false) };
  };

  const requireApi = () => {
    const api = auth.api;
    if (!api) throw new Error("Sign in to Scribe first.");
    return api;
  };
  /**
   * A call the window makes for one of its stores is sent only while that store's sign-in lasts: a
   * request that waited in the window while someone else signed in never goes out as them.
   */
  const sameSignIn = (session: number | undefined) => {
    if (session !== undefined && !localStore.serves(session)) throw new Error("Refused: that sign-in is over.");
  };
  const withAuth = async <T>(f: () => Promise<T>): Promise<T> => {
    // The sign-in the call is made with: its failure says nothing about a later one.
    const api = auth.api;
    try {
      return await f();
    } catch (error) {
      auth.handleError(error, api);
      throw error;
    }
  };

  registerIpc({
    "state:get": () => snapshot(),
    "auth:locate": (text) => auth.locate(text),
    "auth:signIn": (appUrl) => auth.signIn(appUrl),
    "auth:cancelSignIn": () => auth.cancelSignIn(),
    "auth:signInWithToken": (appUrl, token) => auth.signInWithToken(appUrl, token),
    "auth:signOut": async () => {
      // Signed out first (the store then refuses the window), then the local copy goes. Back on
      // the library on this Mac, the change of sign-in above has removed it already.
      const signedOut = auth.signOut();
      if (!auth.onThisMac) await localStore.wipe();
      await signedOut;
    },
    "recording:start": (req) => startRecording(req),
    "recording:stop": () => recording.stop(),
    "helper:requestPermission": async (kind) => {
      await helper.requestPermission(kind);
    },
    "permissions:get": async () => {
      if (helper.state.status === "ready") await helper.refreshPermissions().catch((e) => log(`permissions.status failed: ${errorMessage(e)}`));
      return probe.snapshot(helper.state.permissions);
    },
    "permissions:request": async (kind: PermissionKind) => {
      if (kind === "notifications") {
        const shown = await requestNotificationPermission();
        if (shown !== undefined) probe.notificationResult(shown);
      } else {
        await helper.requestPermission(kind);
      }
      return probe.snapshot(helper.state.permissions);
    },
    "permissions:openSettings": async (pane) => {
      await shell.openExternal(settingsPaneUrl(pane, names.appId));
    },
    "settings:get": () => settings.value,
    "settings:set": (patch) => {
      settings.set(patch);
      // The login item may need approval or may fail: report what macOS says.
      if (patch.launchAtLogin !== undefined && loginItem.status === "disabled" && settings.value.launchAtLogin) {
        settings.set({ launchAtLogin: false });
      }
      return settings.value;
    },
    "calendar:refresh": () => calendar.refresh(),
    // A click always gets an answer: the browser opens (and the snapshot says "waiting"), or the
    // result says why not and the window shows it.
    "calendar:connect": () =>
      calendar.connect(
        (url) => shell.openExternal(url),
        (url) => url.startsWith("https://") || !!typedAppUrl(url),
        auth.user?.connectUrl,
      ),
    "calendar:openSetup": async () => {
      const url = calendar.setupPage;
      if (!url) return false;
      await shell.openExternal(url);
      return true;
    },
    "api:me": () => withAuth(() => requireApi().me()),
    "api:meetings": () => withAuth(() => requireApi().meetings()),
    "api:meeting": (id) => withAuth(() => requireApi().meeting(id)),
    "api:updateMeeting": (id, patch) => withAuth(() => requireApi().updateMeeting(id, patch)),
    "api:call": (method, path, opts) => {
      sameSignIn(opts?.session);
      return withAuth(() => requireApi().call(method, path, { query: opts?.query, body: opts?.body }));
    },
    "api:sync": (have, session) => {
      sameSignIn(session);
      return withAuth(() => requireApi().sync(have));
    },
    "store:begin": () => localStore.begin(),
    "store:persist": (session, request) => {
      // While signed in, and while an expired sign-in keeps the app on screen: never after a sign-out.
      const a = auth.state;
      if (a.status !== "signedIn" && !a.expired) throw new Error("Refused: nobody is signed in.");
      return localStore.persist(a.appUrl, session, request as StoreRequest);
    },
    "update:install": () => installUpdate(),
    "meetingPrompt:get": () => calendar.prompts,
    "meetingPrompt:act": (eventId, action) => calendar.act(eventId, action),
    "pill:get": () => pill.view(),
    "pill:openMeeting": () => {
      const meetingId = recording.state.meetingId;
      if (meetingId) window.showAndSend("navigate", { to: "meeting", meetingId });
      else window.show();
    },
    "pill:dragStart": (at) => pill.dragStart(at),
    "pill:dragEnd": () => pill.dragEnd(),
    "dictation:get": () => dictation.view,
    "dictation:retry": () => dictation.retry(),
    "dictation:dismiss": () => dictation.dismiss(),
    "dictation:cancel": () => dictation.cancel(),
    "dictation:accessibility": () => accessibility(),
    "dictation:requestAccessibility": async () => {
      const trusted = helper.state.status === "ready" ? (await helper.request("accessibility.request")).trusted : systemPreferences.isTrustedAccessibilityClient(true);
      if (!trusted) await shell.openExternal(ACCESSIBILITY_PANE);
      log(`accessibility: asked (${trusted ? "on" : "off"})`);
      return { trusted };
    },
    "dictation:copyLast": () => copyLastDictation(),
    "dictation:history": () => history.list(),
    "dictation:copy": (id) => {
      const record = history.get(id);
      if (record?.text) clipboard.writeText(record.text);
    },
    "dictation:delete": (id) => history.remove(id),
    "dictation:clearHistory": () => history.clear(),
    "selftest:run": () => selfTest.run(),
    "selftest:stop": () => selfTest.stop(),
    "localModels:get": () => localModels.snapshot(),
    "localModels:download": (id) => {
      // Answers once it's started; how it goes arrives on the "localModels" channel.
      localModels.download(id).catch((error) => log(`local models: ${errorMessage(error)}`));
    },
    "localModels:cancel": (id) => {
      // Stopping the download that followed an update is the person's answer: don't start it again.
      const state = localModels.snapshot().models.find((m) => m.id === id)?.status.state;
      if (stopsFetchAfterUpdate(id, fetchingSpeechModel, state)) settings.settleSpeech();
      return localModels.cancel(id);
    },
    "localModels:delete": async (id) => {
      // The model the recording started with, which may no longer be the one chosen in Settings.
      if (recording.speechModel === id) throw new Error("This recording is using that model. Stop it first, then delete the model.");
      await localModels.delete(id);
      log(`local models: ${id} deleted`);
    },
    "clipboard:writeText": (text) => {
      if (!isCopyableUrl(text, auth.onThisMac ? undefined : auth.api?.appUrl)) throw new Error("Refused: only https links or this Scribe's own links can be copied.");
      clipboard.writeText(normalizedLink(text));
    },
    "clipboard:copySetup": (id) => {
      clipboard.writeText(SETUP_COMMANDS[id]);
    },
    "app:openInBrowser": async (meetingId) => {
      // The library on this Mac has no page in a browser.
      const base = auth.onThisMac ? undefined : auth.api?.appUrl;
      if (!base) return;
      await shell.openExternal(meetingId ? `${base}/meetings/${encodeURIComponent(meetingId)}` : base);
    },
  }, origin);

  // everyapp://scribe/record links (from the Scribe web app). Any page can open one, so always ask.
  let handlingUrl = false;
  handleUrl = (raw) => {
    if (isOpenLink(raw, urlSchemes)) return window.show();
    const request = parseDeepLink(raw, urlSchemes);
    if (!request) return log(`ignored a URL with scheme ${raw.split(":")[0]}`);
    if (auth.state.status !== "signedIn") return window.show();
    if (recording.isActive) {
      return calendar.notify("Scribe is already taking notes", `For “${recording.state.title ?? "a meeting"}”. Stop it from the menu bar to start another.`);
    }
    if (handlingUrl) return;
    handlingUrl = true;
    void (async () => {
      try {
        if (!calendar.state.lastRefresh) await calendar.refresh();
        const action = resolveDeepLink(request, calendar.state.events, RecordingController.nowTitle());
        window.show();
        const parent = BrowserWindow.getFocusedWindow();
        const options = {
          type: "question" as const,
          message: "join" in action && action.join
            ? `Join “${action.title}” and start taking notes?`
            : `Start taking notes for “${action.title}”?`,
          detail: "Scribe will transcribe your microphone and your Mac's sound.",
          buttons: ["join" in action && action.join ? "Join and Take Notes" : "Take Notes", "Cancel"],
          defaultId: 1,
          cancelId: 1,
        };
        const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
        if (response !== 0 || recording.isActive || auth.state.status !== "signedIn") return;
        if ("event" in action) return await startRecording({ event: action.event, join: action.join });
        await recording.start({ title: action.title, startsAt: action.start, calendarEventId: action.eventId });
        if (recording.isActive) calendar.recordingStarted(action.eventId);
      } catch (error) {
        notifyError("Scribe couldn't start", error);
      } finally {
        handlingUrl = false;
      }
    })();
  };

  // Quit: stop a recording first (the helper posts its last segments), then the helper.
  let quitReady = false;
  app.on("before-quit", (e) => {
    window.quitting = true;
    if (quitReady) return;
    calendar.stop(); // no card to click, or reminder, while the recorder shuts down
    e.preventDefault();
    void (async () => {
      try {
        if (recording.isActive) await recording.stop();
      } catch (error) {
        log(`stop on quit failed: ${errorMessage(error)}`);
      }
      await helper.stop();
      await localModels.dispose().catch((error) => log(`local models: ${errorMessage(error)}`));
      await localStore.close();
      await library?.close().catch((error) => log(`library: ${errorMessage(error)}`));
      tray.destroy();
      quitReady = true;
      app.quit();
    })();
  });
  app.on("second-instance", (_e, argv) => {
    for (const arg of argv) if (urlSchemes.some((s) => arg.startsWith(`${s}:`))) handleUrl?.(arg);
    window.show();
  });
  app.on("activate", () => window.show());
  // Closing the last window keeps Every App in the tray.
  app.on("window-all-closed", () => {});

  tray.create();
  // The dev sign-in (a token in the environment) is used when no sign-in is stored.
  const dev = devSignIn();
  const devUrl = dev ? typedAppUrl(dev.appUrl) : undefined;
  const devCredentials = dev && devUrl ? ({ kind: "token", appUrl: devUrl, token: dev.token } as const) : undefined;
  // No sign-in is stored (never signed in, one that expired before the app quit, or a sign-out
  // the app didn't finish): a Gateway's copy left on disk is nobody's to read. It goes before
  // anything is put in place.
  store.load();
  if (!store.credentials) void localStore.wipe();
  auth.restore(devCredentials);
  if (devCredentials && auth.state.method === "token" && !store.credentials) log(`dev sign-in with a token for ${new URL(devCredentials.appUrl).host}`);
  helper.start();
  window.show();
  launched();
  broadcast();
  shortcut.set(settings.value.recordShortcut);
  // A failed start must not stop the rest of launch: the app runs without updates and says why.
  try {
    updates = await createUpdater({
      appUrl: () => auth.api?.appUrl,
      accessToken: () => auth.accessToken(),
      freshAccessToken: () => auth.freshAccessToken(),
      // The feed is public: with the library on this Mac in use, being online is enough.
      canCheck: () => (auth.onThisMac ? net.isOnline() : auth.state.status === "signedIn" && online.state === "online"),
      isRecording: () => recording.isActive,
      log,
    });
  } catch (e) {
    updatesFailed = e instanceof Error ? e.message : String(e);
    log(`updates: the updater didn't start: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
  if (updates) {
    updates.on("change", broadcast);
    updates.on("ready", ({ version }) => window.send("update", { state: "ready", version }));
    updates.on("offer", ({ version }) => {
      if (!Notification.isSupported()) return;
      const n = new Notification({ title: "Restart to update Every App", body: `Every App ${version} is ready. Click to restart now.` });
      n.on("click", () => void installUpdate());
      n.show();
    });
    updates.start();
    // A check that was skipped (signed out or offline at launch) runs once that changes.
    online.on("change", (c) => c === "online" && void updates?.check(false));
    auth.on("change", (a) => a.status === "signedIn" && void updates?.check(false));
  }
  broadcast();
  for (const url of pendingUrls.splice(0)) handleUrl(url);
}
