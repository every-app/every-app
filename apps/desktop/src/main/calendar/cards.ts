// Which meeting cards are up. A card stays until it's answered or closed, the meeting is moved or
// cancelled, or the meeting has been going for five minutes. No Electron import (tested).

import type { CalendarEvent } from "@shared/api";
import { PROMPT, type MeetingPromptView } from "@shared/meetingPrompt";
import { promptOver } from "./planner";

interface Card {
  event: CalendarEvent;
  error?: string;
}

/** The space between the cards and the work area's top and right edges. */
const MARGIN = 8;

/** The window for `count` cards: the top-right corner of a work area, at most as tall as it (the
 * page then scrolls). */
export function promptBounds(workArea: { x: number; y: number; width: number; height: number }, count: number) {
  const width = PROMPT.width + 2 * PROMPT.inset;
  return {
    x: workArea.x + workArea.width - width - MARGIN + PROMPT.inset,
    y: workArea.y + MARGIN - PROMPT.inset,
    width,
    height: Math.min(count * PROMPT.cardHeight + Math.max(0, count - 1) * PROMPT.gap + 2 * PROMPT.inset, workArea.height),
  };
}

export class MeetingCards {
  private readonly cards = new Map<string, Card>();

  constructor(
    private readonly changed: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  has(eventId: string): boolean {
    return this.cards.has(eventId);
  }

  get(eventId: string): CalendarEvent | undefined {
    return this.cards.get(eventId)?.event;
  }

  /** False when it's too late for a card. */
  show(event: CalendarEvent, error?: string): boolean {
    if (promptOver(event, this.now())) return false;
    this.cards.set(event.id, { event, error });
    this.changed();
    return true;
  }

  remove(eventId: string): void {
    if (this.cards.delete(eventId)) this.changed();
  }

  clear(): void {
    if (this.cards.size === 0) return;
    this.cards.clear();
    this.changed();
  }

  /** The calendar as it is now: a renamed meeting's card follows, a moved or cancelled one goes. */
  sync(events: CalendarEvent[]): void {
    const fresh = new Map(events.map((e) => [e.id, e]));
    let changed = false;
    for (const [id, card] of this.cards) {
      const event = fresh.get(id);
      if (!event || Date.parse(event.start) !== Date.parse(card.event.start)) this.cards.delete(id);
      else if (event.title !== card.event.title || event.conferenceUrl !== card.event.conferenceUrl) this.cards.set(id, { ...card, event });
      else continue;
      changed = true;
    }
    if (changed) this.changed();
  }

  /** Drops the cards of meetings that are well under way or over. */
  expire(): void {
    const over = [...this.cards.values()].filter((c) => promptOver(c.event, this.now()));
    for (const c of over) this.cards.delete(c.event.id);
    if (over.length) this.changed();
  }

  /** Soonest first. */
  view(): MeetingPromptView {
    const cards = [...this.cards.values()]
      .sort((a, b) => Date.parse(a.event.start) - Date.parse(b.event.start))
      .map(({ event, error }) => ({ id: event.id, title: event.title, start: event.start, canJoin: !!event.conferenceUrl, error }));
    return { cards };
  }
}
