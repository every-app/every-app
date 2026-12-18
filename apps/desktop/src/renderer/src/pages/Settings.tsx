import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { PermissionKind } from "@shared/ipc";
import { SettingsScreen, useThemePreference, type SelfTestState, type ThemePreference, type TranscriptionTest } from "@every-app/desktop-ui";
import { BASE_URL_HINT, parseTranscriptionBaseUrl } from "@shared/transcriptionServer";
import { api, cleanError, keys } from "../api";
import { useDeviceSettings } from "../device-settings";
import { accountFrom, calendarConnectionFrom, calendarConnectionOf, loadable } from "../map";
import { connectCalendar, openCalendarSetup } from "../connectCalendar";
import { notify } from "../notice";
import { grantPermission, loginItemHint, selfTestBlockedReason, uiPermissions } from "../settings-logic";
import { resetSelfTestProgress, useLevels, useSelfTestProgress } from "../live";
import { bridge, useAppState } from "../bridge";
import { allowMic, micOf, openAccessibility, useAccessibility } from "../dictation-setup";
import { dictationStatus, keyLabel } from "@shared/dictation";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { localModelsView, useLocalModels } from "../local-models";

const granted: Record<PermissionKind, string> = {
  mic: "Microphone is on.",
  systemAudio: "System audio is on.",
  notifications: "Notifications are on.",
};

/** "Set up my own server": the Transcription section, further down. */
const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export function SettingsPage() {
  const state = useAppState();
  const me = useQuery({ queryKey: keys.me, queryFn: api.me });
  const { themePreference, setThemePreference } = useThemePreference();
  const { settings, set } = useDeviceSettings();
  const [hints, setHints] = useState<Partial<Record<PermissionKind, string>>>({});
  const [test, setTest] = useState<SelfTestState>({ kind: "idle" });
  const [serverTest, setServerTest] = useState<TranscriptionTest>({ kind: "idle" });
  const [baseUrlError, setBaseUrlError] = useState<string>();
  const levels = useLevels(); // the helper's levels, live while the check runs
  const localModels = useLocalModels();
  const progress = useSelfTestProgress();
  // The audio check runs until Stop, or until the person leaves Settings or hides the window.
  const checking = useRef(false);
  checking.current = test.kind === "checking";
  useEffect(() => {
    const stop = () => {
      if (checking.current) void bridge["selftest:stop"]().catch(() => {});
    };
    const onVisibility = () => document.visibilityState === "hidden" && stop();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      stop();
    };
  }, []);
  const permissions = uiPermissions(state?.permissions);

  const change = (patch: Parameters<typeof set>[0]) =>
    void set(patch).catch((e: unknown) => notify(`Couldn't save that. ${cleanError(e)}`, "error"));

  const account = accountFrom(me.data, state?.auth);
  // Main's calendar snapshot, the one Home draws: why there's nothing to connect, and how a
  // connect in the browser is going. /me answers until main has asked Scribe once.
  const calendar = calendarConnectionOf(state?.calendar, me.data?.user.email ?? state?.auth.email, me.data?.user.orgName ?? state?.auth.orgName);
  const accessibility = useAccessibility();
  const status = state?.dictation ? dictationStatus(state.dictation, accessibility, micOf(state)) : undefined;
  const navigate = useNavigate();
  // Opened at a section (the Dictation page's "Open Speech to text"): go there once it's drawn.
  const hash = useLocation({ select: (l) => l.hash });
  useEffect(() => {
    if (!hash) return;
    const t = setTimeout(() => scrollTo(hash), 50);
    return () => clearTimeout(t);
  }, [hash]);

  return (
    <SettingsScreen
      account={
        account
          ? { status: "ready", data: account }
          : me.isPending
            ? { status: "loading" }
            : { status: "error", message: "Couldn't load your account." }
      }
      permissions={state ? { status: "ready", data: permissions } : { status: "loading" }}
      permissionHints={hints}
      calendar={calendar ? { status: "ready", data: calendar } : loadable(me, calendarConnectionFrom)}
      launchAtLogin={settings?.launchAtLogin ?? false}
      detectCalls={settings?.callDetection ?? true}
      recordShortcut={settings?.recordShortcut}
      recordShortcutStatus={state?.recordShortcut}
      onRecordShortcutChange={(recordShortcut) => change({ recordShortcut })}
      floatingRecorder={settings?.floatingRecorder}
      onFloatingRecorderChange={(floatingRecorder) => change({ floatingRecorder })}
      autoStop={settings?.autoStop}
      onAutoStopChange={(autoStop) => change({ autoStop })}
      theme={themePreference}
      version={state?.version}
      launchAtLoginHint={loginItemHint(state?.loginItem?.status, settings?.launchAtLogin ?? false)}
      onSignOut={() => void bridge["auth:signOut"]()}
      onGrant={(kind) =>
        void grantPermission(bridge, kind, permissions[kind]).then(
          ({ status, hint }) => {
            setHints((h) => ({ ...h, [kind]: hint }));
            if (status === "granted") notify(granted[kind]);
          },
          (e: unknown) => notify(cleanError(e), "error"),
        )
      }
      onOpenSystemSettings={(kind) => void bridge["permissions:openSettings"](kind).catch((e: unknown) => notify(cleanError(e), "error"))}
      selfTest={{
        state: test.kind === "checking" ? { kind: "checking", progress, levels } : test,
        disabledReason: selfTestBlockedReason(state, test.kind === "checking"),
        onStart: () => {
          resetSelfTestProgress();
          setTest({ kind: "checking", levels: { mic: 0, system: 0 } });
          void bridge["selftest:run"]().then(
            (report) => setTest({ kind: "done", report }),
            (e: unknown) => setTest({ kind: "error", message: cleanError(e) }),
          );
        },
        onStop: () => void bridge["selftest:stop"]().catch((e: unknown) => notify(cleanError(e), "error")),
        onOpenSettings: (pane) =>
          void bridge["permissions:openSettings"](pane).catch((e: unknown) => notify(cleanError(e), "error")),
      }}
      dictation={
        settings && state?.dictation
          ? {
              setUp: settings.dictationSetUp,
              enabled: settings.dictation,
              keyChoice: settings.dictationKey,
              customKey: settings.dictationCustomKey,
              keyLabel: keyLabel(settings.dictationKey, settings.dictationCustomKey),
              ...(status?.problem ? { problem: status.problem } : {}),
              onSetUp: () => void navigate({ to: "/dictation/setup" }),
              onEnabledChange: (dictation) => change({ dictation }),
              onKeyChange: (dictationKey, custom) => change(custom ? { dictationKey, dictationCustomKey: custom } : { dictationKey }),
              onFix: (fix) => (fix === "accessibility" ? openAccessibility() : fix === "mic" ? allowMic(state) : scrollTo("settings-speech")),
            }
          : undefined
      }
      accessibility={accessibility}
      onOpenAccessibility={openAccessibility}
      transcription={
        settings && state
          ? {
              transcriber: settings.transcriber,
              onTranscriberChange: (transcriber) => change({ transcriber }),
              local: {
                ...localModelsView(localModels, settings.localModel),
                onChoose: (localModel) => change({ localModel }),
                onDownload: (id) => void bridge["localModels:download"](id).catch((e: unknown) => notify(cleanError(e), "error")),
                onCancel: (id) => void bridge["localModels:cancel"](id).catch((e: unknown) => notify(cleanError(e), "error")),
                onDelete: (id) => void bridge["localModels:delete"](id).catch((e: unknown) => notify(cleanError(e), "error")),
              },
              baseUrl: settings.transcriptionBaseUrl,
              model: settings.transcriptionModel,
              keySaved: state.transcriptionKey?.saved ?? false,
              baseUrlError,
              test: serverTest,
              onBaseUrlChange: (text) => {
                const parsed = text ? parseTranscriptionBaseUrl(text) : "";
                setBaseUrlError(parsed === null ? BASE_URL_HINT : undefined);
                setServerTest({ kind: "idle" });
                if (parsed !== null) change({ transcriptionBaseUrl: parsed });
              },
              onModelChange: (transcriptionModel) => {
                setServerTest({ kind: "idle" });
                change({ transcriptionModel });
              },
              onKeyChange: (key) => {
                setServerTest({ kind: "idle" });
                void bridge["transcription:setKey"](key).catch((e: unknown) => notify(`Couldn't save that. ${cleanError(e)}`, "error"));
              },
              onTest: () => {
                setServerTest({ kind: "testing" });
                void bridge["transcription:test"]().then(
                  (result) => setServerTest({ kind: "ok", ms: result.ms }),
                  (e: unknown) => setServerTest({ kind: "error", message: cleanError(e) }),
                );
              },
            }
          : undefined
      }
      onConnectCalendar={connectCalendar}
      onOpenCalendarSetup={openCalendarSetup}
      onLaunchAtLoginChange={(launchAtLogin) => change({ launchAtLogin })}
      onDetectCallsChange={(callDetection) => change({ callDetection })}
      onThemeChange={(theme: ThemePreference) => {
        setThemePreference(theme);
        change({ theme });
      }}
    />
  );
}

