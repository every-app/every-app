// The window: first-run permissions (and, when a Gateway must come first, its sign-in) until
// they're done, then the app frame around the routed page, with "Enjoy Every App" over it while
// the window is out of sight (splash.ts). With no Gateway the app uses the library on this Mac,
// and "Connect a Gateway" is a page opened over it (gateway.ts).

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { confirmSpeech, DICTATION_CARD_KEY, dictationSetupProps, speechModelProps, useAccessibility } from "../dictation-setup";
import { useLocalModels } from "../local-models";
import { useDeviceSettings } from "../device-settings";
import { DictationBar } from "../DictationBar";
import { Outlet, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { AppSnapshot, Located } from "@shared/ipc";
import type { NavTarget, PermissionKind, SetupCommandId, Space } from "@every-app/desktop-ui";
import { backendAppIds, SCRIBE } from "@shared/features";
import { GATEWAY_GUIDE_URL, SETUP_COMMANDS } from "@shared/setup";
import { AppFrame, OfflineBanner, OnboardingScreen, SignInAgainBanner, SPLASH_TIMING, TitleBar, WelcomeSplash } from "@every-app/desktop-ui";
import { useRecordingElapsed } from "../useRecordingElapsed";
import { onRecordingPage, wantTranscript } from "../recording";
import { Button } from "@every-app/desktop-ui/components/button";
import { clearDrafts, useCancelledStart, useFollowRecording, useStartRecording, useStopRecording } from "../actions";
import { cleanError, meOptions } from "../api";
import { LocalCopy, useEdits, useFolders } from "../store/react";
import { grantPermission, newNoteBlockedReason, uiPermissions } from "../settings-logic";
import { cameBackOnline, connectionOf, gateOf, recorderBarNotes, signInAgainOf, type Gate, type Snapshot } from "../connection";
import { useUnsavedJottings } from "../jottings";
import { retryUnsavedJottings } from "../unsavedJottings";
import { installUpdate, rememberDeferred, updatePillOf } from "../update";
import { useLevels } from "../live";
import { splashShownOf } from "../splash";
import { useWindowAway } from "../useSplash";
import { accountFrom } from "../map";
import { notify } from "../notice";
import { bridge, useAppState } from "../bridge";
import { closeGateway, onThisMac, useGatewayOpen } from "../gateway";

const ONBOARDED_KEY = "everyapp.onboarded";
/** Permissions were taken before the sign-in: speech and dictation follow it. */
const FIRST_RUN_REST_KEY = "everyapp.firstRunRest";

// Only needed when someone adds a folder: keep Base UI's dialog out of the first chunk.
const NameDialog = lazy(() => import("../dialogs").then((m) => ({ default: m.NameDialog })));
// ⌘K: loaded the first time it opens.
const Palette = lazy(() => import("../Palette").then((m) => ({ default: m.Palette })));

export function Root() {
  const state = useAppState();
  const [onboarded, setOnboarded] = useState(() => localStorage.getItem(ONBOARDED_KEY) === "1");
  const [rest, setRest] = useState(() => localStorage.getItem(FIRST_RUN_REST_KEY) === "1");
  // An expired sign-in keeps the app on screen (see connection.ts); only a real sign-out leaves.
  const gateRef = useRef<Gate>("loading");
  const gate = gateOf(state, gateRef.current);
  gateRef.current = gate;
  const local = onThisMac(state);
  const gatewayOpen = useGatewayOpen();
  const recordingNow = !!state && state.recording.state !== "idle";
  // The recording's bar and its Stop are on the app's pages, and connecting would end it.
  const connecting = gatewayOpen && local && !recordingNow;
  useEffect(() => {
    if (!gatewayOpen || !local || !recordingNow) return;
    closeGateway();
    notify("Stop the recording first. Then connect a Gateway.");
  }, [gatewayOpen, local, recordingNow]);
  const place = local ? "this-mac" : state?.auth.status === "signedIn" || state?.auth.expired ? "gateway" : "none";
  const placeBefore = useRef(place);
  useEffect(() => {
    // Connected: the page that asked is done. On this Mac there is no calendar, so no before-call
    // drafts of its own: any left are a Gateway account's, and that account is gone.
    if (local) clearDrafts();
    else closeGateway();
  }, [local]);
  useEffect(() => {
    // The Gateway's meetings just left the window: say what took their place.
    if (place === "this-mac" && placeBefore.current === "gateway") notify("Signed out. Showing the meetings kept on this Mac.");
    placeBefore.current = place;
  }, [place]);
  if (!state) return <div className="o-mac-window"><TitleBar className="w-full" /></div>;
  const finishOnboarding = () => {
    localStorage.setItem(ONBOARDED_KEY, "1");
    setOnboarded(true);
  };
  // Signed out: the Gateway first. When the Gateway hasn't got the app yet, permissions and
  // "add the app" come before the sign-in (which needs the app), all on this screen.
  // Before the sign-in, permissions done: the rest of first run waits for it.
  const permissionsFirst = () => {
    localStorage.setItem(FIRST_RUN_REST_KEY, "1");
    setRest(true);
    finishOnboarding();
  };
  const finishRest = () => {
    localStorage.removeItem(FIRST_RUN_REST_KEY);
    setRest(false);
  };
  // Signed out of a Gateway that can't be used now (its sign-in expired before the app was opened,
  // or this build can't read it): "Not now" goes on with the library on this Mac.
  if (gate === "welcome") {
    return (
      <Welcome
        state={state}
        onboarded={onboarded}
        onPermissionsDone={permissionsFirst}
        onNotNow={state.thisMac ? () => void bridge["auth:signOut"]().catch((e: unknown) => notify(cleanError(e), "error")) : undefined}
      />
    );
  }
  // The first time: permissions, speech to text, dictation, then the home page.
  if (!onboarded) return <FirstRun state={state} optionalGateway={local} onDone={finishOnboarding} />;
  if (rest) return <FirstRun state={state} from="speech" onDone={finishRest} />;
  // The local copy belongs to one sign-in on one Scribe: it is made here and dropped on the way
  // out. Signing in again (after an expiry, perhaps as someone else) starts a new, empty one. Main
  // counts the sign-ins, so two that follow each other with no sign-out between are two as well.
  return (
    <>
      <LocalCopy key={`${state.auth.appUrl ?? ""}|${state.auth.signIn ?? 0}`} fallback={connecting ? null : <TitleBar />}>
        {!connecting && <Layout state={state} />}
        <Splash state={state} />
      </LocalCopy>
      {/* Not inside the copy: a sign-in that couldn't be kept gives the library a new copy, and
          this page stays as it was, with the address and why it failed. */}
      {connecting && <Welcome state={state} onboarded onPermissionsDone={() => {}} onNotNow={closeGateway} over />}
    </>
  );
}

function Splash({ state }: { state: AppSnapshot }) {
  const away = useWindowAway(SPLASH_TIMING.awayDelay);
  return <WelcomeSplash shown={splashShownOf({ away, recording: state.recording.state })} />;
}

/** The address field's first value: the last app signed in to, shown as its Gateway when it's at
 * `<appId>.<gateway host>` (the field takes either). */
function addressFrom(appUrl: string | undefined): string {
  if (!appUrl) return "";
  try {
    const url = new URL(appUrl);
    const prefix = backendAppIds(SCRIBE)
      .map((appId) => `${appId}.`)
      .find((p) => url.host.startsWith(p));
    const host = prefix ? url.host.slice(prefix.length) : url.host;
    return url.protocol === "http:" ? `http://${host}` : host;
  } catch {
    return "";
  }
}

/** A command's copy button: copied for two seconds. */
function useCopyCommand() {
  const [copied, setCopied] = useState<SetupCommandId | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = useCallback((id: SetupCommandId) => {
    bridge["clipboard:copySetup"](id).then(
      () => setCopied(id),
      (e: unknown) => notify(cleanError(e), "error"),
    );
  }, []);
  return { copied, copy };
}

/** The permissions step's state and actions, before or after the sign-in. */
function usePermissionsStep(state: AppSnapshot) {
  const permissions = uiPermissions(state.permissions);
  const [systemAudioAsked, setSystemAudioAsked] = useState(false);
  const onGrant = (kind: PermissionKind) => {
    if (kind === "systemAudio") setSystemAudioAsked(true);
    void grantPermission(bridge, kind, permissions[kind]).then(
      // System audio that isn't reported either way is "asked" on the row, not an error.
      ({ hint, status }) => hint && !(kind === "systemAudio" && (status === "unknown" || status === "undetermined")) && notify(hint),
      (e: unknown) => notify(cleanError(e), "error"),
    );
  };
  return { permissions, systemAudioAsked, onGrant };
}

/**
 * The Gateway's address and its sign-in. `onNotNow`: the library on this Mac can be used instead,
 * so the Gateway is optional. `over`: opened over the app while it uses that library ("Connect a
 * Gateway"), which stays in use until the sign-in lands.
 */
function Welcome({
  state,
  onboarded,
  onPermissionsDone,
  onNotNow,
  over = false,
}: {
  state: AppSnapshot;
  onboarded: boolean;
  onPermissionsDone: () => void;
  onNotNow?: () => void;
  over?: boolean;
}) {
  const optional = onNotNow !== undefined;
  // Signed out: before-call drafts and cached query data belong to the account that wrote them.
  const client = useQueryClient();
  useEffect(() => {
    if (over) return;
    clearDrafts();
    client.clear();
  }, [client, over]);
  // The page is left with a browser sign-in under way: that sign-in is called off with it.
  useEffect(() => {
    if (!over) return;
    return () => void bridge["auth:cancelSignIn"]();
  }, [over]);
  // Each thing asked of this page (Continue, Check again, a token, Not now) has a number, and
  // only the last one goes on after a wait: an address still being looked up when the person
  // chose Not now, or when the page was left for a recording, starts no sign-in.
  const asked = useRef(0);
  useEffect(() => () => void asked.current++, []);
  const notNow =
    onNotNow &&
    (() => {
      asked.current++;
      onNotNow();
    });
  const [step, setStep] = useState<"gateway" | "permissions" | "add-app">("gateway");
  const [address, setAddress] = useState(() => (over ? "" : addressFrom(state.auth.appUrl)));
  // Over the app, main's last sign-in error may be from an earlier visit: only this one's is shown.
  const [tried, setTried] = useState(false);
  const [missing, setMissing] = useState<Extract<Located, { kind: "missing" }> | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { copied, copy } = useCopyCommand();
  const grant = usePermissionsStep(state);
  const signingIn = state.auth.status === "signingIn" || !!state.auth.connecting;

  const signIn = async (appUrl: string) => {
    setTried(true);
    await bridge["auth:signIn"](appUrl).catch((e: unknown) => setError(cleanError(e)));
  };

  const connect = async () => {
    const mine = ++asked.current;
    setError(null);
    setChecking(true);
    try {
      const found = await bridge["auth:locate"](address.trim());
      if (asked.current !== mine) return;
      if (found.kind === "app") {
        setChecking(false);
        await signIn(found.appUrl);
        return;
      }
      setMissing(found);
      setStep(onboarded ? "add-app" : "permissions");
    } catch (e) {
      setError(cleanError(e));
    } finally {
      setChecking(false);
    }
  };

  const checkAgain = async () => {
    if (!missing) return;
    const mine = ++asked.current;
    setError(null);
    setChecking(true);
    try {
      const found = await bridge["auth:locate"](missing.gatewayUrl);
      if (asked.current !== mine) return;
      if (found.kind === "app") {
        setChecking(false);
        await signIn(found.appUrl);
      } else {
        setError(`${SCRIBE.label} isn't on ${new URL(missing.gatewayUrl).host} yet. Install it, then check again.`);
      }
    } catch (e) {
      setError(cleanError(e));
    } finally {
      setChecking(false);
    }
  };

  const shownError = error ?? (over && !tried ? null : state.auth.error) ?? null;
  return (
    <OnboardingScreen
      step={step}
      appName={SCRIBE.label}
      address={address}
      onAddressChange={(next) => {
        setAddress(next);
        setError(null);
      }}
      onConnect={() => void connect()}
      connecting={checking ? "checking" : signingIn ? "browser" : null}
      onCancelConnect={() => void bridge["auth:cancelSignIn"]()}
      error={shownError}
      optionalGateway={optional}
      signInAgain={optional && !over}
      onNotNow={notNow}
      onSubmitToken={(token) => {
        const mine = ++asked.current;
        setTried(true);
        void bridge["auth:locate"](address.trim())
          .then((found) => found.appUrl, () => address.trim())
          .then((appUrl) => (asked.current === mine ? bridge["auth:signInWithToken"](appUrl, token) : undefined))
          .catch((e: unknown) => setError(cleanError(e)));
      }}
      setupCommands={SETUP_COMMANDS}
      onCopyCommand={copy}
      copiedCommand={copied}
      guideUrl={GATEWAY_GUIDE_URL}
      {...grant}
      onContinue={() => {
        onPermissionsDone();
        setStep("add-app");
      }}
      gatewayHost={missing ? new URL(missing.gatewayUrl).host : undefined}
      onCheckAgain={() => void checkAgain()}
      checking={checking || signingIn}
    />
  );
}

/** The first time: permissions, the speech model, then dictation (skippable), then the home
 * page. `from` "speech": permissions were taken before the sign-in (the Gateway hadn't got the
 * app yet). `optionalGateway`: no Gateway came first, and none is needed. */
function FirstRun({
  state,
  from = "permissions",
  optionalGateway = false,
  onDone,
}: {
  state: AppSnapshot;
  from?: "permissions" | "speech";
  optionalGateway?: boolean;
  onDone: () => void;
}) {
  const grant = usePermissionsStep(state);
  const [step, setStep] = useState<"permissions" | "speech" | "dictation">(from);
  const models = useLocalModels();
  const accessibility = useAccessibility(step === "dictation");
  const { set } = useDeviceSettings();
  const finish = () => {
    // This was the setup: Home's dictation card isn't needed.
    localStorage.setItem(DICTATION_CARD_KEY, "1");
    onDone();
  };
  const speech = speechModelProps(state, models);
  return (
    <OnboardingScreen
      step={step}
      appName={SCRIBE.label}
      optionalGateway={optionalGateway}
      {...grant}
      onContinue={() => setStep("speech")}
      speech={{
        ...speech,
        onContinue: () => {
          confirmSpeech(speech);
          setStep("dictation");
        },
      }}
      dictation={dictationSetupProps({ state, models, accessibility, set, done: finish })}
    />
  );
}

function navFrom(pathname: string): NavTarget | null {
  if (pathname === "/") return { to: "home" };
  if (pathname === "/shared") return { to: "shared" };
  if (pathname === "/search") return { to: "search" };
  if (pathname === "/templates") return { to: "templates" };
  if (pathname === "/dictation") return { to: "dictation" };
  if (pathname === "/settings") return { to: "settings" };
  const folder = /^\/folders\/([^/]+)$/.exec(pathname);
  if (folder) return { to: "folder", id: decodeURIComponent(folder[1]!) };
  return null;
}

/** Offline, or the sign-in ran out: a strip over the page, which stays as it is. */
function ConnectionStrip({ state }: { state: Snapshot }) {
  const again = signInAgainOf(state);
  const failed = (e: unknown) => notify(cleanError(e), "error");
  if (again?.kind === "token") {
    return (
      <SignInAgainBanner
        kind="token"
        error={again.error}
        onSubmitToken={(token) => void bridge["auth:signInWithToken"](again.appUrl, token).catch(failed)}
      />
    );
  }
  if (again) {
    return (
      <SignInAgainBanner
        kind={again.kind}
        signingIn={again.signingIn}
        error={again.error}
        onSignIn={() => void bridge["auth:signIn"](again.appUrl).catch(failed)}
        onCancel={() => void bridge["auth:cancelSignIn"]()}
      />
    );
  }
  if (connectionOf(state) === "offline") return <OfflineBanner />;
  return null;
}

/** Back online, or signed in again: sync and refetch what failed meanwhile, the calendar included. */
function useRefetchOnReconnect(state: Snapshot) {
  const client = useQueryClient();
  const connection = connectionOf(state);
  const previous = useRef(connection);
  useEffect(() => {
    if (cameBackOnline(previous.current, connection)) {
      void retryUnsavedJottings();
      void client.invalidateQueries();
      // Coming up is main's calendar snapshot, not a query: ask main to refresh it now rather
      // than at its next poll, so an error from the outage clears with everything else.
      void bridge["calendar:refresh"]().catch(() => {});
    }
    previous.current = connection;
  }, [client, connection]);
}

function Layout({ state }: { state: AppSnapshot }) {
  const navigate = useNavigate();
  const router = useRouter();
  const edit = useEdits();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const folders = useFolders();
  const me = useQuery(meOptions);
  const levels = useLevels();
  const start = useStartRecording();
  const stop = useStopRecording();
  const [adding, setAdding] = useState<Space | null>(null);
  const [searching, setSearching] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const deferredRef = useRef(false);
  deferredRef.current = rememberDeferred(deferredRef.current, state);
  const pill = updatePillOf(state, deferredRef.current);
  const local = onThisMac(state);
  const account = accountFrom(me.data, state.auth);
  const orgName = account?.orgName ?? "Team";

  useRefetchOnReconnect(state);
  useUnsavedJottings();
  const rec = state.recording;
  const onRecording = useCancelledStart();
  const followRecording = useFollowRecording();
  useEffect(() => {
    onRecording(rec);
    followRecording(rec);
  }, [rec, onRecording, followRecording]);
  const recordingId = rec.state !== "idle" ? rec.meetingId : undefined;
  const elapsedMs = useRecordingElapsed(rec);

  const onNavigate = (target: NavTarget) => {
    if (target.to === "home") void navigate({ to: "/" });
    else if (target.to === "shared") void navigate({ to: "/shared" });
    else if (target.to === "search") void navigate({ to: "/search", search: {} });
    else if (target.to === "templates") void navigate({ to: "/templates", search: {} });
    else if (target.to === "dictation") void navigate({ to: "/dictation" });
    else if (target.to === "settings") void navigate({ to: "/settings" });
    else void navigate({ to: "/folders/$id", params: { id: target.id } });
  };

  // ⌘N starts a note now, as the menu bar's "Take notes now" does.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey && event.key.toLowerCase() === "n" && !event.shiftKey) {
        event.preventDefault();
        if (!recordingId && !newNoteBlockedReason(state)) void start({});
      }
      // ⌘K: the search palette, from anywhere (again closes it).
      if (event.metaKey && event.key.toLowerCase() === "k" && !event.shiftKey) {
        event.preventDefault();
        setSearching((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recordingId, start, navigate, state]);

  const deep = pathname.startsWith("/meetings/") || pathname.startsWith("/upcoming/");

  return (
    <>
      <AppFrame
        banner={<ConnectionStrip state={state} />}
        recorder={
          recordingId
            ? {
                recording: {
                  meetingId: recordingId,
                  title: rec.title ?? "Meeting",
                  startedAt: rec.startedAt ?? new Date().toISOString(),
                  mic: rec.mic ?? "ok",
                  system: rec.system ?? "ok",
                },
                levels,
                elapsedMs,
                stopping: rec.stopping === true || rec.state === "stopping",
                here: onRecordingPage(pathname, recordingId),
                ...recorderBarNotes(state),
                onOpen: () => void navigate({ to: "/meetings/$id", params: { id: recordingId } }),
                onTranscript: () => {
                  wantTranscript(recordingId);
                  void navigate({ to: "/meetings/$id", params: { id: recordingId } });
                },
                onStop: () => void stop(),
              }
            : null
        }
        sidebar={{
          current: navFrom(pathname),
          onNavigate,
          folders,
          orgName,
          account,
          team: !local,
          onNewFolder: setAdding,
          onNewNote: () => void start({}),
          newNoteDisabledReason: newNoteBlockedReason(state),
          onSearch: () => setSearching(true),
          featureLabel: SCRIBE.label,
          dictation: true,
          update: pill
            ? {
                ...pill,
                restarting,
                onRestart: () => {
                  setRestarting(true);
                  void installUpdate(bridge)
                    .then((result) => {
                      if (result.deferred) notify("Every App restarts to update after this recording.");
                    })
                    .catch((e: unknown) => notify(cleanError(e), "error"))
                    .finally(() => setRestarting(false));
                },
              }
            : null,
        }}
        titleBar={
          deep && (
            <Button variant="ghost" size="icon-sm" aria-label="Back" onClick={() => router.history.back()}>
              <ArrowLeftIcon />
            </Button>
          )
        }
        bottomBar={<DictationBar />}
      >
        <Outlet />
      </AppFrame>
      {searching && (
        <Suspense fallback={null}>
          <Palette open={searching} onOpenChange={setSearching} />
        </Suspense>
      )}
      {adding !== null && (
        <Suspense fallback={null}>
          <NameDialog
            open={adding !== null}
            onOpenChange={(open) => !open && setAdding(null)}
            title={adding === "team" ? `New folder in ${orgName}` : "New folder"}
            description={adding === "team" ? "Everyone on the team sees this folder and the notes in it." : "Only you see this folder."}
            submitLabel="Create folder"
            placeholder="Customer calls"
            onSubmit={async (name) => {
              if (!adding) return;
              try {
                const folder = await edit.createFolder({ name, space: adding });
                setAdding(null);
                await navigate({ to: "/folders/$id", params: { id: folder.id } });
              } catch (error) {
                notify(`Couldn't create the folder. ${cleanError(error)}`, "error");
              }
            }}
          />
        </Suspense>
      )}
    </>
  );
}
