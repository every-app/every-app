// The meeting card: "this meeting is about to start, join and take notes?", in the top-right corner
// of the screen. Main decides which cards are up (src/main/calendar/cards.ts), the window draws
// them (src/main/calendar/promptWindow.ts). No Electron import.

export interface MeetingPromptCard {
  /** The calendar event's id. */
  id: string;
  title: string;
  start: string;
  /** It has a call link, so "Join & take notes" is offered. */
  canJoin: boolean;
  /** Notes were asked for and didn't start: why. */
  error?: string;
}

export interface MeetingPromptView {
  cards: MeetingPromptCard[];
}

export type MeetingPromptAction = "join" | "notes" | "dismiss";

/** Sizes in points. The window is exactly its cards plus `inset` around them (for the shadow), so
 * the drawing (MeetingPrompt.tsx) uses these too. */
export const PROMPT = { width: 344, cardHeight: 112, gap: 8, inset: 10 } as const;
