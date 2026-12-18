import type {
  CalendarEvent,
  SearchField,
  SearchResult,
  Template,
} from "@every-app/desktop-ui";
import { daysFrom, team, type DemoState, type Meeting } from "../data/model";
import { guests, segments } from "../data/meetings";

const calendar = [
  { id: "roast", title: "Weekly roast plan", hour: 10, day: 0 },
  { id: "mara", title: "Larkspur · sample delivery", hour: 14, day: 0 },
  { id: "leo", title: "North Pier · bakery tasting", hour: 10, day: 1 },
  { id: "nia", title: "Hearthline · retail check-in", hour: 11, day: 2 },
];
export function upcoming(s: DemoState): CalendarEvent[] {
  return calendar.map(({ id, title, hour, day }) => {
    const start = new Date(daysFrom(s.created, day));
    start.setHours(hour, 0, 0, 0);
    return {
      id,
      title,
      start: start.toISOString(),
      end: new Date(+start + 1800000).toISOString(),
      attendees: guests(s.contacts.find((c) => c.id === id)),
      conferenceUrl: null,
      location: null,
      meetingId: s.meetings.find((m) => m.eventId === id)?.id ?? null,
    };
  });
}

const roast = {
  lines: [
    "What needs to go into this week’s roast plan?",
    "Riverbend first. We’ve got two new cafés asking for samples, and Blue Hour increased their standing order.",
    "Let’s add one small batch on Monday. How much decaf do we have?",
    "Enough for the week if we set aside two sample bags before packing wholesale orders.",
    "Good. I’ll update the roast sheet. Can you put a recipe card in each box?",
    "Yes, and I’ll label the two boxes for Larkspur and North Pier before lunch.",
    "I’ll check in with both cafés after they taste.",
    "Perfect. I’ll let the delivery team know the boxes are ready.",
  ],
  summary:
    "Add a small batch of Riverbend on Monday to cover new sample requests and Blue Hour’s larger order. Reserve two bags of decaf before packing the wholesale orders.",
  action: "Update the roast sheet and check in after the tastings.",
};
const scripts: Record<string, typeof roast> = {
  mara: {
    lines: [
      "Is the original shop still the best place to send the samples?",
      "Yes, the new place is still a building site. We’d like to taste before Tuesday’s shift.",
      "I’ll send Riverbend and the decaf. We can include cards for both recipes.",
      "Great. Could you include the price at thirty pounds a week too?",
      "Yes. I’ll put the quote in the box and check back after the tasting.",
      "Wednesday morning would be ideal.",
    ],
    summary:
      "Deliver Riverbend, decaf, both recipes and a quote for 30 lb per week to the original café. Mara will taste before the Tuesday shift.",
    action: "Follow up with Mara on Wednesday morning.",
  },
  leo: {
    lines: [
      "Which shot do you want to try first?",
      "Let’s start with the sweeter one. We have the orange loaf ready.",
      "Here’s Riverbend. The chocolate note should work with that glaze.",
      "That’s the one. Could you send a recipe for a double?",
      "I’ll send our dose and yield, plus a second recipe for milk drinks.",
      "Perfect. I can train the morning team tomorrow.",
    ],
    summary:
      "Leo preferred Riverbend with the bakery’s orange loaf. The morning crew will test two recipes.",
    action: "Send Leo the espresso and milk drink recipes.",
  },
  nia: {
    lines: [
      "Are both stores ready for the trial?",
      "Yes. Let’s do twelve cases split between the two stores.",
      "I suggest half Riverbend and half Meadow.",
      "That sounds good. Could you send barcodes before Friday?",
      "I’ll send the sheet today so you can get it into the register.",
      "Thank you. We’ll count the bags at the end of week one.",
    ],
    summary:
      "Split twelve cases between the two markets, half Riverbend and half Meadow. Review remaining stock after the first week.",
    action: "Send the barcode sheet to Nia before Friday.",
  },
};
export function scriptFor(m: Meeting) {
  return (m.eventId && scripts[m.eventId]) || roast;
}
export function liveTranscript(m: Meeting, ms: number) {
  const { lines } = scriptFor(m);
  const all = segments(lines, lines.length * 3200);
  const current = all.find((s) => s.startedMs <= ms && ms < s.endedMs);
  const partial = { me: "", them: "" };
  if (current && current.speaker) {
    const pct =
      (ms - current.startedMs) / (current.endedMs - current.startedMs);
    partial[current.speaker] = current.text.slice(
      0,
      Math.ceil(current.text.length * pct),
    );
  }
  return { segments: all.filter((s) => s.endedMs <= ms), partial };
}

export function writeNotes(
  m: Meeting,
  template: Template,
  summary: string,
  action: string,
  at: string,
) {
  const heading =
    template.id === "sales"
      ? "Customer needs"
      : template.builtIn
        ? "Summary"
        : template.name;
  const jot = m.jottings?.markdown.trim();
  const markdown =
    (template.id === "actions"
      ? ""
      : "## " + heading + "\n" + summary + "\n\n") +
    "## Next steps\n- " +
    action +
    (jot ? "\n\n## From your notes\n" + jot : "");
  m.template = { id: template.id, name: template.name, chosen: true };
  m.notes = { markdown, model: "Demo", generatedAt: at, editedAt: null };
}
// Calendar calls keep their scheduled time on the note. The counter uses
// the time the visitor actually pressed Take notes, including across reloads.
export function elapsed(m: Meeting, now = Date.now()) {
  return Math.max(0, now - (m.timerStartedAt ?? Date.parse(m.startsAt)));
}
export function finish(m: Meeting, template: Template, now = Date.now()) {
  const script = scriptFor(m);
  const duration = Math.max(1000, elapsed(m, now));
  const end = new Date(Date.parse(m.startsAt) + duration).toISOString();
  m.endsAt = end;
  delete m.timerStartedAt;
  m.segments = segments(script.lines, duration);
  m.action = script.action;
  m.status = "done";
  writeNotes(m, template, script.summary, script.action, end);
}

export function searchMeetings(meetings: Meeting[], raw: string) {
  const q = raw.trim().toLowerCase();
  const results: SearchResult[] = [];
  if (!q) return results;
  for (const meeting of meetings) {
    const sources: [SearchField, string | undefined][] = [
      ["title", meeting.title],
      ["notes", meeting.notes?.markdown],
      ["jottings", meeting.jottings?.markdown],
      ["transcript", meeting.segments.map((a) => a.text).join(" ")],
    ];
    for (const [field, text] of sources) {
      if (!text) continue;
      const index = text.toLowerCase().indexOf(q);
      if (index === -1) continue;
      const start = field === "title" ? 0 : Math.max(index - 54, 0);
      const snippet = text.slice(
        start,
        field === "title" ? undefined : index + q.length + 90,
      );
      results.push({
        field,
        meeting,
        snippet: {
          text: snippet,
          ranges: [{ start: index - start, end: index - start + q.length }],
        },
      });
      break;
    }
  }
  return results;
}
export function shareFromRae(meetings: Meeting[]) {
  const m = meetings.find((m) => m.id === "kit")!;
  m.mine = false;
  m.ownerUserId = "rae";
  m.ownerEmail = team[1].email;
  m.jottings = null;
  m.attendees[0] = { ...team[1], self: false };
  if (m.speakers) m.speakers.me = team[1].name;
  return meetings;
}
