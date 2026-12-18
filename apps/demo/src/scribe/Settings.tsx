import { useEffect, useState, useRef, useLayoutEffect } from "react";
import { createPortal } from "react-dom";
import {
  SettingsScreen,
  type SelfTestState,
  type SelfTestReport,
} from "@every-app/desktop-ui";
import { Btn, GlassDialog, ConfirmAction } from "@/client/components/optic";
import { toast } from "sonner";
import { change, setPreferences, useDemo } from "../store";
import { owner } from "../data/model";
import { calendarLinked, setConnection } from "../settings/workspace";
import { edit } from "../settings/controls";
import { go } from "../nav";

const keys = {
  rightCommand: "Right ⌘",
  rightOption: "Right ⌥",
  fn: "Fn",
  custom: "Custom",
};
const side = {
  status: "ok" as const,
  peak: 0.63,
  clipping: false,
  clippedSamples: 0,
  dropouts: 0,
  sampleRate: 48000,
};
const report: SelfTestReport = {
  seconds: 3,
  passed: true,
  mic: { ...side, device: "Demo microphone" },
  system: { ...side, device: "Demo Mac audio" },
};

export function ScribeSettings() {
  const s = useDemo(),
    p = s.preferences.scribe;
  const [dialog, setDialog] = useState<"server" | "model" | "logout">();
  const screen = useRef<HTMLDivElement>(null);
  const [hints, setHints] = useState<{
    speech?: Element | null;
    permissions?: Element | null;
    audio?: Element | null;
  }>({});
  // The desktop screen's help text describes real hardware. Attach local
  // explanations beside those same controls, leaving the Mac package intact.
  useLayoutEffect(() => {
    const root = screen.current;
    setHints({
      speech: root?.querySelector("#settings-speech .o-ws-sec-title"),
      permissions: root?.querySelector("#settings-permissions .o-ws-sec-title"),
      audio: root?.querySelector('[data-slot="selftest"] .o-ws-row-text'),
    });
  }, []);
  const [test, setTest] = useState<SelfTestState>({ kind: "idle" });
  const close = () => setDialog(undefined);
  const set = (patch: Partial<typeof p>) => setPreferences("scribe", patch);
  const mac = s.workspace.devices.find((d) => d.app === "scribe");
  const ready = s.workspace.providers.find((p) => p.id === "google")?.ready;
  useEffect(() => {
    if (test.kind !== "checking") return;
    const timer = setTimeout(() => setTest({ kind: "done", report }), 1500);
    return () => clearTimeout(timer);
  }, [test.kind]);
  return (
    <div
      ref={screen}
      className="scribe-meeting demo-scribe-settings"
      onClickCapture={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('a[href="#/scribe/settings?model=demo"]')
        ) {
          event.preventDefault();
          event.stopPropagation();
          setDialog("model");
        }
      }}
    >
      <div className="scribe-banner">
        <span>Demo Mac · Audio, permissions and downloads are simulated.</span>
        <button
          className="demo-link"
          onClick={() =>
            go(mac ? "connections/accounts" : "connections/devices")
          }
        >
          {mac ? "Linked accounts" : "Sign in to demo Mac"}
        </button>
      </div>
      <SettingsScreen
        account={
          mac
            ? {
                status: "ready",
                data: { ...owner, orgName: s.workspace.name },
              }
            : { status: "error", message: "Signed out on the demo Mac." }
        }
        permissions={{
          status: "ready",
          data: {
            mic: "granted",
            systemAudio: "granted",
            notifications: "granted",
          },
        }}
        calendar={{
          status: "ready",
          data: calendarLinked(s.workspace)
            ? { state: "connected", email: owner.email }
            : { state: "disconnected", reconnect: true },
        }}
        onConnectCalendar={() => {
          if (!ready) {
            go("admin/providers");
            return;
          }
          change((d) => setConnection(d.workspace, "calendar", true));
          toast.success("Demo calendar connected");
        }}
        onOpenCalendarSetup={() => go("admin/providers")}
        detectCalls={p.detectCalls}
        onDetectCallsChange={(detectCalls) => set({ detectCalls })}
        floatingRecorder={p.floating}
        onFloatingRecorderChange={(floating) => set({ floating })}
        autoStop={p.autoStop}
        onAutoStopChange={(autoStop) => set({ autoStop })}
        recordShortcut={p.shortcut}
        onRecordShortcutChange={(shortcut) => set({ shortcut })}
        launchAtLogin={p.launchAtLogin}
        onLaunchAtLoginChange={(launchAtLogin) => set({ launchAtLogin })}
        theme={s.theme}
        onThemeChange={(theme) =>
          change((d) => {
            d.theme = theme;
          })
        }
        accessibility="granted"
        dictation={{
          setUp: true,
          enabled: p.dictation,
          keyChoice: p.keyChoice,
          customKey: p.customKey,
          keyLabel:
            p.keyChoice === "custom"
              ? (p.customKey?.label ?? "Custom")
              : keys[p.keyChoice],
          onEnabledChange: (dictation) => set({ dictation }),
          onKeyChange: (keyChoice, customKey) =>
            set({ keyChoice, customKey: customKey ?? null }),
        }}
        transcription={{
          transcriber: p.transcriber,
          baseUrl: "",
          model: "",
          keySaved: false,
          test: { kind: "idle" },
          onTranscriberChange: (choice) =>
            choice === "server"
              ? setDialog("server")
              : set({ transcriber: choice }),
          local: {
            chosenId: "demo",
            engine: { state: p.modelReady ? "ready" : "off", modelId: "demo" },
            models: [
              {
                id: "demo",
                name: "Demo English",
                description: "Speech model for this simulated Mac",
                pageUrl: "#/scribe/settings?model=demo",
                license: "other",
                languages: ["en"],
                recommended: true,
                picks: ["best"],
                sizeBytes: 152000000,
                hints: ["English only"],
                status: p.modelReady ? { state: "ready" } : { state: "absent" },
              },
            ],
            onDownload: () => {
              set({ modelReady: true });
              toast("Simulated download complete");
            },
            onDelete: () => {
              set({ modelReady: false });
              toast("Demo model removed");
            },
          },
        }}
        selfTest={{
          state: test,
          onStart: () =>
            setTest({ kind: "checking", levels: { mic: 0.6, system: 0.72 } }),
          onStop: () => setTest({ kind: "done", report }),
          onOpenSettings: () => toast("Demo permissions only"),
        }}
        onSignOut={mac ? () => setDialog("logout") : undefined}
      />
      {hints.speech &&
        createPortal(
          <p className="demo-mac-hint">
            {p.transcriber === "local"
              ? "Try a simulated on-device speech model. No download is needed."
              : "The Mac app can use OpenAI. This demo reads a sample transcript and sends no audio."}
          </p>,
          hints.speech,
        )}
      {hints.permissions &&
        createPortal(
          <p className="demo-mac-hint">
            These are sample Mac permissions. Your browser permissions stay
            unchanged.
          </p>,
          hints.permissions,
        )}
      {hints.audio &&
        createPortal(
          <div className="o-ws-row-desc demo-mac-hint" role="status">
            {test.kind === "checking"
              ? "Checking sample audio. Your microphone is off."
              : test.kind === "done"
                ? "Sample check complete. Your microphone stayed off."
                : "Try a sample audio check. Your microphone stays off."}
          </div>,
          hints.audio,
        )}
      {dialog === "logout" && (
        <ConfirmAction
          title="Sign out of the demo Mac?"
          confirmLabel="Sign out"
          onClose={close}
          onConfirm={() => {
            edit(
              "Signed out device",
              "Every App for Mac",
              (w) => {
                w.devices = w.devices.filter((d) => d.app !== "scribe");
              },
              "Demo Mac signed out",
            );
            go("connections/devices");
          }}
        >
          Your meeting notes stay in this browser. You can sign in to the
          simulated Mac again in Devices.
        </ConfirmAction>
      )}
      {(dialog === "server" || dialog === "model") && (
        <GlassDialog
          title={dialog === "server" ? "My own server" : "Demo English"}
          description={
            dialog === "server"
              ? "The Mac app can use a private speech server. The demo uses a sample transcript and never asks for a server address or key."
              : "This is a fictional speech model. It runs no code, and the demo never downloads a file."
          }
          onClose={close}
          actions={<Btn onClick={close}>Done</Btn>}
        />
      )}
    </div>
  );
}
