// Only public repo names and fixed labels belong here. OpenAnalytics attaches
// the current page and session. Never pass form values, prompts or link URLs.
export type PromptSource =
  | "hero"
  | "header"
  | "footer"
  | "listing"
  | "preview"
  | "mission_control"
  | "replacement"
  | "directory"
  | "quickstart"
  | "docs"
  | "openhawk"
  | "openscribe";

export type CopyDetails = {
  type: "setup" | "build" | "install" | "cli" | "gateway";
  source: PromptSource;
  app?: string;
};

type Event =
  | ["prompt_or_command_copied", CopyDetails]
  | ["setup_opened" | "build_opened", { source: PromptSource; app?: string }]
  | [
      (
        | "app_previewed"
        | "workspace_install_opened"
        | "workspace_review_clicked"
        | "terminal_install_opened"
        | "github_clicked"
      ),
      { app: string },
    ]
  | ["demo_clicked" | "updates_subscribed"];

declare global {
  interface Window {
    openAnalytics?: {
      track(name: string, properties?: Record<string, string>): void;
    };
  }
}

export function isPrivatePage(path: string) {
  return /^\/explore\/(submit|status)(?:\/|$)/.test(path);
}

export function track(...[name, details]: Event) {
  try {
    if (
      window.location.origin !== "https://everyapp.com" ||
      isPrivatePage(window.location.pathname)
    )
      return;
    const properties: Record<string, string> = {};
    if (details?.app) properties.app = details.app;
    if (details && "source" in details) properties.source = details.source;
    if (details && "type" in details) properties.type = details.type;
    window.openAnalytics?.track(name, properties);
  } catch {
    // A missing or blocked tracker must never change a copy, signup or link.
  }
}

export function trackGitHub(target: EventTarget) {
  if (!(target instanceof Element)) return;
  const link = target.closest("a");
  if (link?.hostname !== "github.com") return;
  const repo = link.pathname.match(/^\/(every-app\/[\w.-]+)\/?$/i)?.[1];
  if (repo) track("github_clicked", { app: repo.toLowerCase() });
}
