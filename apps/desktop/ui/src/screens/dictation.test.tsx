import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DictationCapsule, WAVE_BARS } from "./DictationCapsule";
import { DictationScreen } from "./DictationScreen";
import { DictationCard, DictationSetup, type DictationSetupProps } from "./DictationSetup";
import { DictationSettings, type DictationSettingsProps } from "./DictationSettings";
import type { LocalModelView } from "./LocalModels";
import { OnboardingScreen } from "./OnboardingScreen";

afterEach(cleanup);
const now = new Date("2026-12-09T08:00:07.000Z");

describe("DictationCapsule", () => {
  it("while talking: only a waveform, no timer or hint text (screen readers still hear how to stop)", () => {
    render(<DictationCapsule session={{ phase: "recording", startedAt: "2026-12-09T08:00:00.000Z", hold: false }} keyLabel="Right ⌘" level={0.6} now={now} />);
    const wave = screen.getByTestId("dictation-wave");
    expect(wave.children).toHaveLength(WAVE_BARS);
    // Louder than silence: the bars stand up.
    expect(Number.parseFloat((wave.children[0] as HTMLElement).style.height)).toBeGreaterThan(3);
    expect(screen.queryByText("0:07")).toBeNull();
    expect(screen.getByText("Listening. Right ⌘ to paste, esc to cancel.").className).toContain("sr-only");
  });

  it("flat when silent", () => {
    render(<DictationCapsule session={{ phase: "recording", startedAt: now.toISOString(), hold: false }} keyLabel="Right ⌘" level={0.05} now={now} />);
    for (const bar of screen.getByTestId("dictation-wave").children) expect((bar as HTMLElement).style.height).toBe("3px");
  });

  it("held: release to paste; then Processing", () => {
    const { rerender } = render(<DictationCapsule session={{ phase: "recording", startedAt: now.toISOString(), hold: true }} keyLabel="Right ⌘" level={0} now={now} />);
    expect(screen.getByText("Listening. Release to paste, esc to cancel.")).toBeTruthy();
    rerender(<DictationCapsule session={{ phase: "processing", startedAt: now.toISOString(), durationMs: 3000 }} keyLabel="Right ⌘" level={0} now={now} />);
    expect(screen.getByText("Processing")).toBeTruthy();
  });

  it("an error offers Try again and Close", () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    render(<DictationCapsule session={{ phase: "error", message: "Your transcription server isn't answering.", canRetry: true }} keyLabel="Right ⌘" level={0} onRetry={onRetry} onDismiss={onDismiss} />);
    fireEvent.click(screen.getByText("Try again"));
    fireEvent.click(screen.getByLabelText("Close"));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it("draws nothing when idle", () => {
    const { container } = render(<DictationCapsule session={{ phase: "idle" }} keyLabel="Right ⌘" level={0} />);
    expect(container.innerHTML).toBe("");
  });

  it("bar variant uses Optic's opaque bar class instead of transparent bg-background", () => {
    render(
      <DictationCapsule
        variant="bar"
        session={{ phase: "recording", startedAt: now.toISOString(), hold: false }}
        keyLabel="Right ⌘"
        level={0.4}
        now={now}
        onCancel={() => {}}
      />,
    );
    const status = screen.getByRole("status");
    expect(status.className).toContain("o-mac-dictation-bar");
    expect(status.className).not.toContain("bg-background");
  });
});

describe("DictationCard", () => {
  it("uses its own Optic card layout class so it styles cleanly on Home outside workspace pages", () => {
    render(<DictationCard keyLabel="Right ⌘" onSetUp={() => {}} onDismiss={() => {}} />);
    const card = screen.getByRole("region", { name: "Dictation" });
    expect(card.className).toContain("o-mac-dictation-card");
    expect(card.className).not.toContain("o-ws-row");
  });
});

describe("DictationScreen", () => {
  it("lists entries with Copy and Delete", () => {
    const onCopy = vi.fn();
    const onDelete = vi.fn();
    render(
      <DictationScreen
        entries={[{ id: "a", createdAt: now.toISOString(), durationMs: 4000, text: "Ship it today.", app: "Slack", delivered: "pasted", engine: "On this Mac" }]}
        keep
        enabled
        keyLabel="Right ⌘"
        onCopy={onCopy}
        onDelete={onDelete}
      />,
    );
    expect(screen.getByText("Ship it today.")).toBeTruthy();
    expect(screen.getByText(/Slack · 0:04 · On this Mac/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Copy"));
    fireEvent.click(screen.getByLabelText("Delete"));
    expect(onCopy).toHaveBeenCalledWith("a");
    expect(onDelete).toHaveBeenCalledWith("a");
  });

  it("empty and not set up: offers setup", () => {
    const onSetUp = vi.fn();
    render(<DictationScreen entries={[]} keep enabled={false} keyLabel="Right ⌘" onSetUp={onSetUp} />);
    fireEvent.click(screen.getByText("Set up dictation"));
    expect(onSetUp).toHaveBeenCalledOnce();
  });

  it("set up but broken: says what's wrong above everything, with the one fix", () => {
    const onFix = vi.fn();
    render(
      <DictationScreen
        entries={[]}
        keep
        enabled
        keyLabel="Right ⌘"
        problem={{ message: "The speech model isn't downloaded yet.", fix: "speech" }}
        onFix={onFix}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("The speech model isn't downloaded yet.");
    expect(screen.queryByText("Hold Right ⌘ and talk")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Speech to text" }));
    expect(onFix).toHaveBeenCalledWith("speech");
  });
});

const model: LocalModelView = {
  id: "cohere-transcribe-2.0-nano",
  name: "Cohere Transcribe 2 Nano",
  description: "",
  license: "apache-2.0",
  pageUrl: "https://huggingface.co/x",
  sizeBytes: 420e6,
  languages: ["en"],
  recommended: true,
  picks: ["best"],
  hints: [],
  status: { state: "absent" },
};

describe("first run: the speech model", () => {
  it("one model to download, and nothing to choose", () => {
    const onContinue = vi.fn();
    render(<OnboardingScreen step="speech" appName="Scribe" speech={{ model, onContinue }} />);
    expect(screen.getByText("Step 3 of 4")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Get the speech model" })).toBeTruthy();
    expect(screen.getByText(model.name)).toBeTruthy();
    expect(screen.getByText("420 MB")).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/OpenAI|server/i)).toBeNull();
    fireEvent.click(screen.getByText("Download and continue"));
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it("a download under way shows its real progress and can be paused", () => {
    const onCancelDownload = vi.fn();
    const downloading: LocalModelView = { ...model, status: { state: "downloading", receivedBytes: 210e6, totalBytes: 420e6 } };
    render(<OnboardingScreen step="speech" appName="Scribe" speech={{ model: downloading, onCancelDownload }} />);
    expect(screen.getByText("Downloading… 50%")).toBeTruthy();
    expect(screen.getByText(/carries on while you continue/)).toBeTruthy();
    expect(screen.getByText("Continue")).toBeTruthy();
    fireEvent.click(screen.getByText("Pause"));
    expect(onCancelDownload).toHaveBeenCalledWith(model.id);
  });

  it("says nothing about the models until they are known, and can't be left meanwhile", () => {
    const onContinue = vi.fn();
    render(<OnboardingScreen step="speech" appName="Scribe" speech={{ loading: true, onContinue }} />);
    expect(screen.queryByText("No speech model can run on this Mac.")).toBeNull();
    const next = screen.getByText("Continue").closest("button") as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(onContinue).not.toHaveBeenCalled();
  });

  it("a Mac that can't run any model says so", () => {
    render(<OnboardingScreen step="speech" appName="Scribe" speech={{}} />);
    expect(screen.getByRole("status").textContent).toBe("No speech model can run on this Mac.");
  });
});

describe("DictationSetup (first run's step 4, and Set up dictation)", () => {
  const base: DictationSetupProps = { accessibility: "denied", mic: "granted", keyChoice: "rightCommand", keyLabel: "Right ⌘", speechReady: true, listening: false };

  it("asks for Accessibility first, plainly, and can be skipped", () => {
    const onOpenAccessibility = vi.fn();
    const onSkip = vi.fn();
    render(<OnboardingScreen step="dictation" appName="Scribe" dictation={{ ...base, onOpenAccessibility, onSkip }} />);
    expect(screen.getByText("Step 4 of 4")).toBeTruthy();
    expect((screen.getByText("Continue").closest("button") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Open Accessibility Settings"));
    expect(onOpenAccessibility).toHaveBeenCalledOnce();
    expect(screen.getByText(/Turn on Every App in the list that opened/)).toBeTruthy();
    fireEvent.click(screen.getByText("Not now"));
    expect(onSkip).toHaveBeenCalledOnce();
  });

  it("moves on by itself once Accessibility is on, turns dictation on and offers the box", () => {
    const onStart = vi.fn();
    const { rerender } = render(<DictationSetup {...base} onStart={onStart} />);
    fireEvent.click(screen.getByText("Open Accessibility Settings"));
    rerender(<DictationSetup {...base} accessibility="granted" onStart={onStart} />);
    expect(screen.getByRole("heading", { name: "Try it" })).toBeTruthy();
    expect(onStart).toHaveBeenCalledOnce();
    rerender(<DictationSetup {...base} accessibility="granted" listening session={{ phase: "recording" }} onStart={onStart} />);
    expect(screen.getByLabelText("Try it here")).toBeTruthy();
    expect(screen.getByText(/Listening/)).toBeTruthy();
  });

  it("from Settings: numbered, with speech to text when it isn't settled, and the download's progress while trying", () => {
    const onSpeechContinue = vi.fn();
    const { rerender } = render(<DictationSetup {...base} accessibility="granted" numbered speech={{ model }} onSpeechContinue={onSpeechContinue} />);
    expect(screen.getByText("Step 2 of 3")).toBeTruthy();
    fireEvent.click(screen.getByText("Download and continue"));
    expect(onSpeechContinue).toHaveBeenCalledOnce();
    rerender(<DictationSetup {...base} accessibility="granted" numbered speech={{ model }} speechReady={false} speechWaiting="Downloading Cohere Transcribe 2 Nano… 45%. Try it when it's done." />);
    expect(screen.getByText(/45%/)).toBeTruthy();
  });

  it("the mic is asked for only when it isn't allowed", () => {
    const onAllowMic = vi.fn();
    render(<DictationSetup {...base} mic="needed" onAllowMic={onAllowMic} />);
    fireEvent.click(screen.getByText("Allow"));
    expect(onAllowMic).toHaveBeenCalledOnce();
  });
});

describe("Settings → Dictation", () => {
  const props: DictationSettingsProps = { setUp: false, enabled: false, keyChoice: "rightCommand", customKey: null, keyLabel: "Right ⌘" };

  it("before setup: one row, Set up dictation, no switch", () => {
    const onSetUp = vi.fn();
    render(<DictationSettings {...props} onSetUp={onSetUp} />);
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByText("Set up dictation"));
    expect(onSetUp).toHaveBeenCalledOnce();
  });

  it("after: the switch and the key; a break says what, with the one fix", () => {
    const onFix = vi.fn();
    render(<DictationSettings {...props} setUp enabled problem={{ message: "Accessibility is off, so Every App can't hear the key.", fix: "accessibility" }} onFix={onFix} />);
    expect(screen.getByRole("switch", { name: "Dictate into any app" })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Dictation key" })).toBeTruthy();
    fireEvent.click(screen.getByText("Open Accessibility Settings"));
    expect(onFix).toHaveBeenCalledWith("accessibility");
  });
});
