import type {
  CalendarEvent,
  SearchField,
  SearchResult,
  Template,
} from "@every-app/desktop-ui";
import { daysFrom, team, type DemoState, type Meeting } from "../data/model";
import { guests, segments } from "../data/meetings";

const calendar = [
  { id: "review", title: "Weekly traffic review", hour: 10, day: 0 },
  { id: "mara", title: "Stack Weekly · publication check", hour: 14, day: 0 },
  { id: "leo", title: "North Pier · keyword research", hour: 10, day: 1 },
  { id: "nia", title: "Hearthline · toolkit review", hour: 11, day: 2 },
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

const review = {
  lines: [
    "Which page gained the most visitors this week?",
    "The backlink checker. Blue Hour linked to it in the handbook.",
    "Can we see what people did next?",
    "I saved a referral report in OpenAnalytics.",
    "Let’s compare it with search traffic before we change the page.",
    "I’ll bring the numbers to our next review.",
  ],
  summary:
    "Blue Hour sent readers to the backlink checker. Compare those visits with organic search traffic.",
  action: "Open the saved referral report and compare the two sources.",
};
const scripts: Record<string, typeof review> = {
  mara: {
    lines: [
      "What are readers trying to do when they open the article?",
      "They want to know who links to their site. Most have never done a backlink check.",
      "Then I’d send them to our backlink checker. They can start with their own domain.",
      "That’s better than sending them to a list of tools. When can you send the URL?",
      "I’ll reply with the exact link today. Is Tuesday still the publication date?",
      "Yes. Give us until Wednesday morning to update the archive too.",
    ],
    summary:
      "Mara is updating Tuesday’s roundup. Readers want to see which sites link to their own domain.",
    action: "Send Mara the direct link and check the roundup on Wednesday.",
  },
  leo: {
    lines: [
      "Which phrase did you pick?",
      "Open source SEO. It’s broad enough for a few interesting results.",
      "I can send a screenshot of the keyword generator.",
      "Please do. We’re publishing next week.",
    ],
    summary: "Leo is comparing keyword tools for founders.",
    action: "Send Leo a screenshot and the keyword generator link.",
  },
  nia: {
    lines: [
      "What makes a useful entry?",
      "A short description and a link to the source.",
      "I’ll include the setup guide too.",
      "Perfect, I’ll add that to the next digest.",
    ],
    summary: "Nia is collecting tools that founders can run themselves.",
    action: "Review the OpenSEO entry before Friday.",
  },
};
export function scriptFor(m: Meeting) {
  return (m.eventId && scripts[m.eventId]) || review;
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
      ? "Editorial notes"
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
