import { describe, expect, it } from "vitest";
import { seed } from "../src/data/seed";
import { day, apps, type DemoState } from "../src/data/model";
import { meeting } from "../src/data/meetings";
import {
  activeDeals,
  contactFor,
  dealStats,
  dealsByFollowUp,
  followUp,
  pending,
  tasksFor,
} from "../src/crm/records";
import {
  newDraft,
  searchThreads,
  sendDraft,
  inFolder,
} from "../src/mail/actions";
import {
  elapsed,
  finish,
  liveTranscript,
  searchMeetings,
  upcoming,
} from "../src/scribe/simulation";
import {
  defaultRules,
  initialQueue,
  install,
  preparePitch,
  markLinkLive,
  pitchQueues,
} from "../src/outreach/workflow";
const now = new Date(2026, 5, 17, 14, 30).getTime();
const fresh = () => seed(now);
const first = (s: DemoState) =>
  s.custom!.pitches.find((t) => t.dealId === "deal-mara")!;

describe("One fictional workspace", () => {
  it("starts with twelve apps, made-up addresses and no orphan records", () => {
    const s = fresh();
    expect(apps(s).map((a) => a.name)).toEqual([
      "Mission Control",
      "OpenAnalytics",
      "OpenScribe",
      "OpenSEO",
      "Agent Board",
      "Explore Reviews",
      "Knowledge Base",
      "OpenCRM",
      "OpenMail",
      "RepoLens",
      "Session Replay",
      "Signups",
    ]);
    s.appCount = 24;
    expect(apps(s)).toHaveLength(24);
    for (const contact of s.contacts)
      expect(contact.email).toMatch(/\.example$/);
    for (const t of s.threads)
      expect(t.address).toEqual(contactFor(s, t.contactId!).email);
    for (const m of s.meetings) {
      expect(m.segments.length).toBeGreaterThan(0);
      expect(m.notes?.markdown.length).toBeGreaterThan(10);
      expect(m.attendees.every((a) => a.email?.endsWith(".example"))).toBe(
        true,
      );
    }
    for (const item of [...s.deals, ...s.tasks])
      expect(contactFor(s, item.contactId)).toBeDefined();
  });
  it("resets every app with a new session and independent objects", () => {
    const s = fresh();
    install(s, defaultRules);
    preparePitch(s, "deal-mara", now);
    s.templates[0].name = "Changed";
    s.folders[0].name = "Changed";
    s.contacts[0].notes.length = 0;
    s.keywords.length = 0;
    const next = fresh();
    expect(next.session).not.toBe(s.session);
    expect(next.custom).toBeUndefined();
    expect(next.templates[0].name).toBe("General meeting");
    expect(next.folders[0].name).toBe("Editorial calls");
    expect(next.contacts[0].notes).toHaveLength(1);
    expect(next.keywords.length).toBeGreaterThan(20);
    expect(next.drafts).toHaveLength(2);
  });
});
describe("OpenCRM", () => {
  it("prioritizes open tasks by due date and reorders on completion", () => {
    const s = fresh();
    const first = () => dealsByFollowUp(s, "due")[0];
    expect(first().contactId).toBe("leo");
    pending(s, "leo")!.done = true;
    expect(first().contactId).toBe("owen");
    expect(dealsByFollowUp(s, "inline")[0].contactId).toBe("mara");
  });
  it("recalculates the pipeline on a stage change and excludes archived contacts", () => {
    const s = fresh(),
      deal = s.deals[0];
    const before = dealStats(s.deals);
    deal.stage = "Link live";
    const after = dealStats(s.deals);
    expect(after.booked).toBe(before.booked + deal.value);
    expect(after.pipeline).toBe(before.pipeline - deal.value);
    s.contacts[0].archived = true;
    expect(dealStats(activeDeals(s)).booked).toBe(before.booked);
    expect(tasksFor(s).some((t) => t.contactId === "mara")).toBe(false);
  });
  it("edits an existing task once and surfaces the earliest open follow-up", () => {
    const s = fresh(),
      next = {
        id: "custom",
        contactId: "mara",
        title: "Call Mara",
        due: day(-1, now),
        done: false,
      };
    followUp(s, next.contactId, next);
    expect(pending(s, "mara")?.id).toBe(next.id);
    followUp(s, next.contactId, { ...next, done: true });
    expect(pending(s, "mara")?.id).not.toBe(next.id);
    expect(tasksFor(s, "mara").filter((t) => t.id === next.id)).toHaveLength(1);
  });
});
describe("OpenMail", () => {
  it("searches message bodies and combines the app’s search operators", () => {
    const s = fresh();
    const found = searchThreads(
      s.threads,
      "from:mara is:unread label:Outreach",
    );
    expect(found.map((t) => t.id)).toEqual(["mara"]);
    expect(searchThreads(s.threads, "subject:roundup")[0].id).toBe("mara");
    expect(searchThreads(s.threads, "grindermissing")).toHaveLength(0);
    expect(searchThreads(s.threads, "old article outline")).toHaveLength(0);
  });
  it("moves a draft to Sent locally, keeping a reply in its original thread", () => {
    const s = fresh();
    const draft = newDraft({
      to: s.contacts[0].email,
      subject: "Directory submission",
      body: "Try these.",
    });
    s.drafts.unshift(draft);
    const id = sendDraft(s, draft.id, now);
    expect(s.threads[0]).toMatchObject({
      id,
      contactId: "mara",
      folder: "sent",
    });
    expect(sendDraft(s, draft.id, now)).toBeUndefined();
    const thread = s.threads.find((t) => t.id === "mara")!;
    const reply = newDraft({
      to: thread.address,
      threadId: thread.id,
      body: "Yes!",
    });
    s.drafts.unshift(reply);
    expect(sendDraft(s, reply.id, now)).toBe("mara");
    expect(inFolder(thread, "sent")).toBe(true);
    expect(thread.messages.at(-1)?.body).toBe("Yes!");
  });
});
describe("OpenScribe", () => {
  it("keeps calendar time for the note and uses the visitor's timer for duration", () => {
    const s = fresh();
    const event = upcoming(s)[0];
    const start = Date.parse(event.start);
    const m = meeting("scheduled", event.title, start);
    m.timerStartedAt = now;
    expect(elapsed(m, now + 1000)).toBe(1000);
    finish(m, s.templates[0], now + 42000);
    expect(m.startsAt).toBe(event.start);
    expect(Date.parse(m.endsAt!) - start).toBe(42000);
    expect(m.timerStartedAt).toBeUndefined();
    expect(m.segments.at(-1)!.endedMs).toBeLessThanOrEqual(42000);
  });
  it("progresses through a local transcript and includes jottings in a searchable summary", () => {
    const s = fresh();
    const m = meeting("demo", "Test call", now, s.contacts[0]);
    m.eventId = "mara";
    m.jottings = {
      markdown: "Share the direct link",
      updatedAt: new Date(now).toISOString(),
    };
    expect(liveTranscript(m, 1000).partial.me.length).toBeGreaterThan(0);
    expect(liveTranscript(m, 5000).segments).toHaveLength(1);
    finish(m, s.templates[1], now + 60000);
    s.meetings.unshift(m);
    expect(m.status).toBe("done");
    expect(m.notes?.markdown).toContain("Share the direct link");
    expect(searchMeetings([m], "list of tools")[0].field).toBe("transcript");
    expect(upcoming(s).find((e) => e.id === "mara")?.meetingId).toBe("demo");
  });
});
describe("Custom app", () => {
  it("previews only open backlink opportunities and pins the new tool once", () => {
    const s = fresh();
    const preview = initialQueue(s, defaultRules.targetUrl);
    expect(preview.some((t) => t.dealId === "deal-remy")).toBe(false);
    expect(preview.some((t) => t.dealId === "deal-nia")).toBe(false);
    install(s, defaultRules);
    install(s, defaultRules);
    expect(s.custom?.pitches).toEqual(preview);
    expect(s.pinned.filter((id) => id === "outreach")).toHaveLength(1);
  });
  it("pauses outreach for inactive deals without losing requests or pitch history", () => {
    const s = fresh();
    install(s, defaultRules);
    const mara = first(s);
    const deal = s.deals.find((d) => d.id === mara.dealId)!;
    const stage = deal.stage;
    const contact = contactFor(s, deal.contactId);
    expect(pitchQueues(s).available.map((d) => d.id)).not.toContain(
      "deal-remy",
    );
    deal.stage = "Declined";
    expect(pitchQueues(s).queue).not.toContain(mara);
    preparePitch(s, deal.id, now);
    expect(mara.prepared).toBeUndefined();
    deal.stage = stage;
    contact.archived = true;
    expect(pitchQueues(s).queue).not.toContain(mara);
    preparePitch(s, deal.id, now);
    expect(mara.prepared).toBeUndefined();
    contact.archived = false;
    expect(pitchQueues(s).queue).toContain(mara);
    preparePitch(s, deal.id, now);
    expect(pitchQueues(s).waiting).toEqual([mara]);
    deal.stage = "Link live";
    expect(pitchQueues(s).waiting).toEqual([]);
    expect(pitchQueues(s).live).toEqual([mara]);
  });
  it("prepares a pitch once, writes a contact note, drafts the email and schedules the chosen date", () => {
    const s = fresh();
    install(s, { ...defaultRules, days: 5 });
    preparePitch(s, "deal-mara", now);
    preparePitch(s, "deal-mara", now);
    const pitch = first(s);
    expect(pitch.prepared).toBe(day(0, now));
    expect(s.drafts).toHaveLength(3);
    expect(s.drafts[0]).toMatchObject({
      id: pitch.draftId,
      to: s.contacts[0].email,
    });
    expect(s.drafts[0].body).toContain(pitch.targetUrl);
    expect(s.contacts[0].notes[0].body).toContain(pitch.targetUrl);
    expect(s.tasks.find((t) => t.pitchFor === "deal-mara")?.done).toBe(true);
    expect(pending(s, "mara")).toMatchObject({
      id: pitch.taskId,
      due: day(5, now),
    });
    markLinkLive(s, "deal-mara", now);
    expect(s.deals.find((d) => d.id === pitch.dealId)?.stage).toBe("Link live");
    expect(pitchQueues(s).live).toEqual([pitch]);
    expect(pending(s, "mara")).toBeUndefined();
  });
  it("completes only the matching prep task when drafts and follow-ups are off", () => {
    const s = fresh(),
      before = s.tasks.length;
    install(s, { ...defaultRules, autoTask: false, autoDraft: false });
    preparePitch(s, "deal-mara", now);
    expect(s.tasks).toHaveLength(before);
    expect(s.tasks.find((t) => t.pitchFor === "deal-mara")?.done).toBe(true);
    expect(s.tasks.find((t) => t.pitchFor === "deal-lina")?.done).toBe(false);
    expect(s.drafts).toHaveLength(2);
    expect(first(s).prepared).toBeTruthy();
  });
});

it("uses the chosen link across a pitch, the matching editor’s draft and follow-up", () => {
  const s = fresh();
  install(s, defaultRules);
  const pitch = first(s);
  pitch.targetUrl = "openseo.so/keyword-generator";
  preparePitch(s, pitch.dealId, now);
  const editor = s.threads.find((t) => t.id === "mara")!;
  expect(editor.address).toBe("mara@stackweekly.example");
  expect(
    s.meetings.find((m) => m.contactId === editor.contactId)?.notes?.markdown,
  ).toContain("Wednesday");
  const draft = s.drafts.find((d) => d.id === pitch.draftId)!;
  expect(draft.to).toBe(editor.address);
  expect(draft.body).toContain("https://openseo.so/keyword-generator");
  expect(pending(s, "mara")?.title).toContain(pitch.targetUrl);
  expect(s.threads.find((t) => t.id === "mara")?.messages).toHaveLength(4);
});
