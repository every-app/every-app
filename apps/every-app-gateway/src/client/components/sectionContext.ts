import { createContext, useContext } from "react";

/**
 * Inside a settings section's panel (`SettingsSection`). What sits there (a
 * table, a list, a message) drops its own surface, since the panel is the
 * surface, and a table's search goes in the section's head: `toolbar` is the
 * element it is rendered into.
 */
interface SectionSlots {
  toolbar: HTMLElement | null;
}

export const SectionContext = createContext<SectionSlots | null>(null);

/** The section this renders in, or null outside one. */
export function useInSection(): SectionSlots | null {
  return useContext(SectionContext);
}
