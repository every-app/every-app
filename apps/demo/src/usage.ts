import type { AppId } from "./data/model";

// OpenAnalytics /collect, using only the fields this demo needs. Loading a
// remote script would give it access to the mailbox, forms and browser store.
const siteId = "6e5043e7-1f2a-4cf7-8a0d-cd709fd07604";
const hostname = "demo.everyapp.com";
type Action =
  | "open_email"
  | "open_record"
  | "open_meeting"
  | "open_report"
  | "check_backlinks"
  | "search_keywords"
  | "build_tracker"
  | "prepare_pitch";
type Milestone =
  | ["intro_step", { step: number }]
  | ["intro_skipped" | "intro_completed" | "second_app_opened" | "demo_reset"]
  | ["app_opened", { app: AppId }]
  | ["demo_action", { action: Action }]
  | ["setup_interest", { source: "intro" | "guide" | "copy" }];

const seen = new Set<string>();
const apps = new Set<AppId>();
let visit: { visitId: string; startedAt: number } | undefined;

async function send(event?: Milestone) {
  if (!visit) return;
  try {
    const payload = {
      siteId,
      hostname,
      pathname: "/",
      ...visit,
      timestamp: Date.now(),
      ...(event
        ? {
            kind: "custom_event",
            eventId: crypto.randomUUID(),
            eventName: event[0],
            eventData: event[1],
          }
        : {
            kind: "pageview",
            referrerUrl: document.referrer.startsWith("https://everyapp.com/")
              ? "https://everyapp.com/"
              : "",
          }),
    };
    await fetch("https://analytics.everyapp.team/collect", {
      method: "POST",
      body: JSON.stringify(payload),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      keepalive: true,
    });
  } catch {
    // An unavailable or blocked collector must never interrupt the demo.
  }
}

export function startVisit() {
  if (
    visit ||
    location.origin !== "https://" + hostname ||
    /^(1|yes)$/i.test(navigator.doNotTrack ?? "") ||
    (navigator as Navigator & { globalPrivacyControl?: boolean })
      .globalPrivacyControl ||
    !crypto.randomUUID
  )
    return;
  visit = { visitId: crypto.randomUUID(), startedAt: Date.now() };
  void send();
}

// Count how far one page load got, even if someone replays the intro or
// resets. No identifier is read from or written to the demo workspace.
export function track(...event: Milestone) {
  if (!visit) return;
  const key = JSON.stringify(event);
  if (seen.has(key)) return;
  seen.add(key);
  void send(event);
  if (event[0] === "app_opened") {
    apps.add(event[1].app);
    if (apps.size === 2) track("second_app_opened");
  }
}
