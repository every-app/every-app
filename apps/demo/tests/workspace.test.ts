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
  markSent,
  markTasted,
  sampleQueues,
} from "../src/samples/workflow";
const now = new Date(2026, 5, 17, 14, 30).getTime();
const fresh = () => seed(now);
const first = (s: DemoState) =>
  s.custom!.samples.find((t) => t.dealId === "deal-mara")!;

describe("One fictional workspace", () => {
  it("starts with five apps, made-up addresses and no orphan records", () => {
    const s = fresh();
    expect(apps(s).map((a) => a.name)).toEqual([
      "OpenAnalytics",
      "OpenSEO",
      "OpenMail",
      "OpenCRM",
      "OpenScribe",
    ]);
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
    markSent(s, "deal-mara", now);
    s.templates[0].name = "Changed";
    s.folders[0].name = "Changed";
    s.contacts[0].notes.length = 0;
    s.keywords.length = 0;
    const next = fresh();
    expect(next.session).not.toBe(s.session);
    expect(next.custom).toBeUndefined();
    expect(next.templates[0].name).toBe("General meeting");
    expect(next.folders[0].name).toBe("Wholesale calls");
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
    deal.stage = "Closed won";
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
      "from:mara is:unread label:Wholesale",
    );
    expect(found.map((t) => t.id)).toEqual(["mara"]);
    expect(searchThreads(s.threads, "subject:samples")[0].id).toBe("mara");
    expect(searchThreads(s.threads, "grindermissing")).toHaveLength(0);
    expect(searchThreads(s.threads, "old tasting schedule")).toHaveLength(0);
  });
  it("moves a draft to Sent locally, keeping a reply in its original thread", () => {
    const s = fresh();
    const draft = newDraft({
      to: s.contacts[0].email,
      subject: "Sample box",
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
      markdown: "Bring the plum blend",
      updatedAt: new Date(now).toISOString(),
    };
    expect(liveTranscript(m, 1000).partial.me.length).toBeGreaterThan(0);
    expect(liveTranscript(m, 5000).segments).toHaveLength(1);
    finish(m, s.templates[1], now + 60000);
    s.meetings.unshift(m);
    expect(m.status).toBe("done");
    expect(m.notes?.markdown).toContain("Bring the plum blend");
    expect(searchMeetings([m], "building site")[0].field).toBe("transcript");
    expect(upcoming(s).find((e) => e.id === "mara")?.meetingId).toBe("demo");
  });
});
describe("Custom app", () => {
  it("previews only open wholesale deals and pins the new tool once", () => {
    const s = fresh();
    const preview = initialQueue(s, defaultRules.roast);
    expect(preview.some((t) => t.dealId === "deal-remy")).toBe(false);
    expect(preview.some((t) => t.dealId === "deal-nia")).toBe(false);
    install(s, defaultRules);
    install(s, defaultRules);
    expect(s.custom?.samples).toEqual(preview);
    expect(s.pinned.filter((id) => id === "samples")).toHaveLength(1);
  });
  it("pauses packing for inactive deals without losing requests or sent history", () => {
    const s = fresh();
    install(s, defaultRules);
    const mara = first(s);
    const deal = s.deals.find((d) => d.id === mara.dealId)!;
    const stage = deal.stage;
    const contact = contactFor(s, deal.contactId);
    expect(sampleQueues(s).available.map((d) => d.id)).not.toContain(
      "deal-remy",
    );
    deal.stage = "Closed lost";
    expect(sampleQueues(s).queue).not.toContain(mara);
    markSent(s, deal.id, now);
    expect(mara.sent).toBeUndefined();
    deal.stage = stage;
    contact.archived = true;
    expect(sampleQueues(s).queue).not.toContain(mara);
    markSent(s, deal.id, now);
    expect(mara.sent).toBeUndefined();
    contact.archived = false;
    expect(sampleQueues(s).queue).toContain(mara);
    markSent(s, deal.id, now);
    deal.stage = "Closed won";
    expect(sampleQueues(s).waiting).toEqual([mara]);
    markTasted(s, deal.id, now);
    expect(sampleQueues(s).waiting).toEqual([]);
    expect(sampleQueues(s).tasted).toEqual([mara]);
  });
  it("marks sent once, writes a contact note, drafts the email and schedules the chosen date", () => {
    const s = fresh();
    install(s, { ...defaultRules, days: 5 });
    markSent(s, "deal-mara", now);
    markSent(s, "deal-mara", now);
    const sample = first(s);
    expect(sample.sent).toBe(day(0, now));
    expect(s.drafts).toHaveLength(3);
    expect(s.drafts[0]).toMatchObject({
      id: sample.draftId,
      to: s.contacts[0].email,
    });
    expect(s.drafts[0].body).toContain(sample.roast);
    expect(s.contacts[0].notes[0].body).toContain(sample.roast);
    expect(s.tasks.find((t) => t.sampleFor === "deal-mara")?.done).toBe(true);
    expect(pending(s, "mara")).toMatchObject({
      id: sample.taskId,
      due: day(5, now),
    });
    markTasted(s, "deal-mara", now);
    expect(sample.tasted).toBe(true);
    expect(pending(s, "mara")).toBeUndefined();
  });
  it("respects both opt-outs", () => {
    const s = fresh(),
      before = s.tasks.length;
    install(s, { ...defaultRules, autoTask: false, autoDraft: false });
    markSent(s, "deal-mara", now);
    expect(s.tasks).toHaveLength(before);
    expect(s.drafts).toHaveLength(2);
    expect(first(s).sent).toBeTruthy();
  });
});
