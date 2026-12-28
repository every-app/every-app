import { track, type CopyDetails, type PromptSource } from "@/lib/analytics";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import setupPrompt from "../../content/docs/setup-prompt.txt?raw";
import { github, terminalOnly } from "../explore/catalog";
import type { HomeApp, Starter } from "./apps";
import { AppPreview } from "./previews";

export type PreviewApp = HomeApp & { starter: Starter };
export type DialogRequest =
  | { screen: "app"; app: PreviewApp }
  | { screen: "build"; title?: string; brief: string; source: PromptSource }
  | { screen: "setup"; app?: HomeApp; source: PromptSource };

function CopyButton({
  text,
  source,
  label,
  details,
}: {
  details: CopyDetails;
  text: string;
  source: React.RefObject<HTMLTextAreaElement | null>;
  label: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  useEffect(() => setStatus("idle"), [text]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text.trim());
      track("prompt_or_command_copied", details);
      setStatus("copied");
    } catch {
      const field = source.current;
      if (!field) return;
      const disclosure = field.closest("details");
      if (disclosure) disclosure.open = true;
      field.focus();
      field.select();
      setStatus("manual");
    }
  }
  return (
    <>
      <button
        type="button"
        className="solid"
        onClick={copy}
        disabled={!text.trim()}
      >
        {status === "copied" ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <Copy size={16} aria-hidden="true" />
        )}
        {status === "copied" ? "Copied" : label}
      </button>
      <span className="copy-note" role="status">
        {status === "copied"
          ? "Paste it into your AI coding assistant."
          : status === "manual"
            ? "Text selected. Use your device’s Copy command."
            : ""}
      </span>
    </>
  );
}

function Brief({
  initial,
  source,
  app,
}: {
  initial: string;
  source: PromptSource;
  app?: string;
}) {
  const [text, setText] = useState(initial);
  const input = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      <p>Paste this prompt into your AI agent. You can edit it first.</p>
      <label className="brief-label" htmlFor="ea-brief">
        Your prompt
      </label>
      <textarea
        id="ea-brief"
        ref={input}
        value={text}
        rows={5}
        maxLength={1800}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="dialog-actions">
        <CopyButton
          text={text}
          source={input}
          label="Copy prompt"
          details={{ type: "build", source, app }}
        />
        <a href="/docs/create-an-app" className="text-link">
          Open the guide <ArrowRight size={16} />
        </a>
      </div>
    </>
  );
}

function Setup({ app, source }: { app?: HomeApp; source: PromptSource }) {
  const offered =
    app?.starter &&
    ["crm", "seo", "scribe", "analytics"].includes(app.starter.id);
  const instructions = useRef<HTMLTextAreaElement>(null);
  return (
    <>
      <p>
        Your Gateway gives your team one sign-in for all your apps. Setup takes
        about 20 minutes.
      </p>
      <div className="setup-details">
        <h3>What you’ll need</h3>
        <p>
          EveryApp is free and open source. You’ll need a domain and hosting
          from $5 a month.{" "}
          {app?.starter?.cost ?? "Some apps use paid services."}{" "}
          <a href="/docs/how-it-works#what-it-costs">See all costs</a>
        </p>
      </div>
      <h3>Set up with your AI agent</h3>
      <p>
        Paste the prompt into Claude Code, Codex or Cursor. Your agent will
        guide you through setup.{" "}
        {offered
          ? `Choose ${app.item.name} when it asks which apps to install.`
          : "You choose which starter apps to install."}
      </p>
      <details className="instructions">
        <summary>
          Read the setup prompt <ChevronDown size={16} aria-hidden="true" />
        </summary>
        <textarea
          ref={instructions}
          aria-label="Setup prompt"
          rows={6}
          readOnly
          value={setupPrompt.trim()}
        />
      </details>
      <div className="dialog-actions">
        <CopyButton
          text={setupPrompt}
          source={instructions}
          label="Copy setup prompt"
          details={{ type: "setup", source, app: app?.item.repo }}
        />
        <a href="/docs/quickstart" className="text-link">
          Open setup guide <ArrowRight size={16} />
        </a>
      </div>
      <div className="setup-details">
        {app && terminalOnly(app.item) ? (
          <p>
            Once your Gateway is ready, follow the{" "}
            <a href="/openhawk#set-up">setup guide</a> to add {app.item.name}.
          </p>
        ) : app && !offered ? (
          <p>
            Once your Gateway is ready, return to this page and choose{" "}
            <strong>Install in my workspace</strong> to add {app.item.name}.
          </p>
        ) : (
          <p>
            Once you’re set up, <a href="/docs/people">invite your team</a> and
            choose who can use each app.
          </p>
        )}
        <small>
          EveryApp is in early development.{" "}
          <a href="/docs/early-adopters">What to expect</a>
        </small>
      </div>
    </>
  );
}

export function HomeDialog({
  request,
  dismiss,
}: {
  request: DialogRequest;
  dismiss: () => void;
}) {
  const [screen, setScreen] = useState<DialogRequest["screen"] | "edit">(
    request.screen,
  );
  const box = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const backTo = useRef<HTMLButtonElement | null>(null);
  const app = request.screen === "app" ? request.app : undefined;
  const showBack = !!app && screen !== "app";
  const source = request.screen === "app" ? "preview" : request.source;
  const repo = request.screen === "build" ? undefined : request.app?.item.repo;
  useEffect(() => {
    if (screen === "setup") track("setup_opened", { source, app: repo });
    else if (screen === "build" || screen === "edit")
      track("build_opened", { source, app: repo });
    else if (repo) track("app_previewed", { app: repo });
  }, [screen, source, repo]);
  useEffect(() => {
    const dialog = box.current!;
    if (!dialog.open) dialog.showModal();
    content.current!.scrollTop = 0;
    if (screen === "app" && backTo.current) {
      backTo.current.focus({ preventScroll: true });
      backTo.current.scrollIntoView({ block: "nearest" });
    } else {
      title.current?.focus({ preventScroll: true });
    }
  }, [screen]);
  return (
    <dialog
      ref={box}
      aria-labelledby="ea-title"
      className="home-dialog"
      onClose={dismiss}
      onClick={(e) => {
        if (e.target === e.currentTarget) box.current?.close();
      }}
    >
      <div className="dialog-head">
        {showBack && (
          <button type="button" onClick={() => setScreen("app")}>
            <ArrowLeft size={16} /> Back to {app.item.name}
          </button>
        )}
        <h2 id="ea-title" ref={title} tabIndex={-1}>
          {screen === "setup" &&
            (app || (request.screen === "setup" && request.app)
              ? "Set up your Gateway"
              : "Set up EveryApp")}
          {screen === "app" && app?.item.name}
          {screen === "edit" && app && `Customize ${app.item.name}`}
          {request.screen === "build" && (request.title ?? "Describe your app")}
        </h2>
        <button
          type="button"
          className="close"
          onClick={() => box.current?.close()}
          aria-label="Close"
        >
          <X size={20} />
        </button>
      </div>
      <div className="dialog-content" ref={content}>
        {app && (
          <div hidden={screen !== "app"}>
            <p>{app.starter.details}</p>
            <div className="product-sample">
              <AppPreview id={app.starter.id} />
              <small>Example · Sample data</small>
            </div>
            <div className="dialog-actions">
              <button
                type="button"
                className="solid"
                onClick={(e) => {
                  backTo.current = e.currentTarget;
                  setScreen("setup");
                }}
              >
                Set up your Gateway
              </button>
              <button
                type="button"
                className="text-link"
                onClick={(e) => {
                  backTo.current = e.currentTarget;
                  setScreen("edit");
                }}
              >
                Customize it
              </button>
            </div>
            <div className="source-links">
              {app.starter.id !== "log" && (
                <a href={app.starter.guide}>
                  {app.starter.id === "scribe" ? "Get the Mac app" : "Guide"}
                </a>
              )}
              <a href={github(app.item)} target="_blank" rel="noreferrer">
                Source code <ArrowUpRight size={14} />
              </a>
            </div>
          </div>
        )}
        {app && (
          <div hidden={screen !== "edit"}>
            <Brief
              source="preview"
              app={app.item.repo}
              initial={`Customize our copy of ${app.item.name} in EveryApp. ${app.starter.request}`}
            />
          </div>
        )}
        {screen === "setup" && (
          <Setup
            source={source}
            app={request.screen === "setup" ? request.app : app}
          />
        )}
        {request.screen === "build" && (
          <Brief source={source} initial={request.brief} />
        )}
      </div>
    </dialog>
  );
}
