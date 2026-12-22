import { addMcpExamples } from "./settings/mcpExamples";
import { preferences, type Preferences } from "./data/preferences";
import { workspace } from "./settings/workspace";
import { useSyncExternalStore } from "react";
import { defaultPins, type DemoState } from "./data/model";
import { seed } from "./data/seed";
import { go } from "./nav";

export const storageKey = "everyapp-demo:openseo:v1";
let memoryOnly = false;
const listeners = new Set<() => void>();
function read() {
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const s = JSON.parse(raw) as DemoState & { calendar?: boolean };
      if (
        typeof s?.session === "string" &&
        Number.isFinite(s.created) &&
        [
          s.pinned,
          s.contacts,
          s.lists,
          s.tasks,
          s.deals,
          s.threads,
          s.drafts,
          s.labels,
          s.meetings,
          s.folders,
          s.templates,
          s.keywords,
          s.tracked,
          s.saved,
          s.searches,
          s.briefs,
          s.auditDone,
          s.reports,
          s.seenAlerts,
        ].every(Array.isArray) &&
        (!s.custom || Array.isArray(s.custom.pitches))
      ) {
        // Upgrade an existing demo in place, including its calendar preference.
        // Show the builder introduction once without discarding previous edits.
        s.builderIntroSeen ??= false;
        s.appCount ??= 12;
        s.workspace ??= workspace(s.created, s.calendar);
        addMcpExamples(s.workspace, s.created);
        // Only replace the old starter pins once. Keep visitors’ own selections.
        if (!s.pinDefaultsVersion) {
          if (s.pinned.join(",") === "crm,mail,scribe")
            s.pinned = defaultPins().filter(
              (id) => !s.workspace.apps[id]?.removed,
            );
          s.pinDefaultsVersion = 2;
        }
        if (!s.preferences) {
          s.preferences = preferences();
          for (const provider of s.workspace.providers) {
            if (
              (provider.id === "google" || provider.id === "microsoft") &&
              !provider.apps.includes("crm")
            )
              provider.apps.push("crm");
          }
        }
        delete s.calendar;
        return s;
      }
    }
  } catch {
    /* A private browsing session can refuse storage. */
  }
  return seed();
}

let state = read();
function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    memoryOnly = false;
  } catch {
    memoryOnly = true;
  }
}
save();
window.addEventListener("storage", (e) => {
  if (e.key !== storageKey) return;
  const next = read();
  // A reset in another tab must also leave its old detail or compose URL.
  if (next.session !== state.session) go("", true);
  state = next;
  listeners.forEach((listener) => listener());
});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const useDemo = () => useSyncExternalStore(subscribe, () => state);
export const isTemporary = () => memoryOnly;

// Keep related edits atomic, including edits that span apps. Inputs only ever
// reach this in-browser store. No service, worker, or request adapter exists.
export function change(mutate: (draft: DemoState) => void) {
  const next = structuredClone(state);
  mutate(next);
  state = next;
  save();
  listeners.forEach((listener) => listener());
}
export function reset() {
  state = seed();
  save();
  listeners.forEach((listener) => listener());
}

export function setPreferences<K extends keyof Preferences>(
  app: K,
  patch: Partial<Preferences[K]>,
) {
  change((d) => {
    Object.assign(d.preferences[app], patch);
  });
}
