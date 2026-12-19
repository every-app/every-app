// The Dictation page: the history (src/main/dictation/history.ts) and the way to set it up.

import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { DictationScreen } from "@every-app/desktop-ui";
import { dictationStatus, ENGINE_LABELS, keyLabel } from "@shared/dictation";
import { cleanError } from "../api";
import { bridge, useAppState } from "../bridge";
import { allowMic, micOf, openAccessibility, useAccessibility } from "../dictation-setup";
import { useDeviceSettings } from "../device-settings";
import { notify } from "../notice";

export function DictationPage() {
  const state = useAppState();
  const { settings, set } = useDeviceSettings();
  const navigate = useNavigate();
  const revision = state?.dictation?.history.revision ?? 0;
  const history = useQuery({ queryKey: ["dictation-history", revision], queryFn: () => bridge["dictation:history"]() });
  const failed = (e: unknown) => notify(cleanError(e), "error");
  const setUp = !!settings?.dictationSetUp;
  const accessibility = useAccessibility(setUp);
  const status = state?.dictation && setUp ? dictationStatus(state.dictation, accessibility, micOf(state)) : undefined;
  return (
    <DictationScreen
      entries={(history.data ?? []).map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        durationMs: r.durationMs,
        text: r.text,
        app: r.target.app,
        delivered: r.delivered,
        // An entry from 0.2.2 or earlier may name a way to transcribe that is gone: no label then.
        engine: ENGINE_LABELS[r.engine] ?? "",
      }))}
      keep={settings?.dictationHistory ?? true}
      enabled={setUp}
      {...(status?.problem ? { problem: status.problem } : {})}
      onFix={(fix) =>
        fix === "accessibility"
          ? openAccessibility()
          : fix === "mic"
            ? state && allowMic(state)
            : void navigate({ to: "/settings", hash: "settings-speech" })
      }
      keyLabel={settings ? keyLabel(settings.dictationKey, settings.dictationCustomKey) : "Right ⌘"}
      onCopy={(id) =>
        void bridge["dictation:copy"](id).then(
          () => notify("Copied."),
          failed,
        )
      }
      onDelete={(id) => void bridge["dictation:delete"](id).catch(failed)}
      onClear={() => void bridge["dictation:clearHistory"]().catch(failed)}
      onKeepChange={(dictationHistory) => void set({ dictationHistory }).catch(failed)}
      onSetUp={() => void navigate({ to: "/dictation/setup" })}
    />
  );
}
