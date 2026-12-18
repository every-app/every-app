import { signatureOf } from "../mail/actions";
import { activeDeals, contactFor } from "../crm/records";
import {
  day,
  isOpen,
  uid,
  type CustomTool,
  type DemoState,
} from "../data/model";
import { newDraft } from "../mail/actions";

export const targetUrls = [
  "openseo.so/backlink-checker",
  "openseo.so/keyword-generator",
  "openseo.so/seo-report",
  "openseo.so/open-source-seo",
  "openseo.so/competitor-analysis",
  "openseo.so",
];
export type Rules = Omit<CustomTool, "pitches">;
export const defaultRules: Rules = {
  name: "Link tracker",
  targetUrl: targetUrls[0],
  days: 3,
  autoTask: true,
  autoDraft: true,
};

export function initialQueue(s: DemoState, targetUrl: string) {
  return activeDeals(s)
    .filter(
      (d) =>
        isOpen(d.stage) &&
        contactFor(s, d.contactId).list === "Backlink outreach",
    )
    .map((d) => ({ dealId: d.id, targetUrl }));
}

// Closing a deal or archiving its contact pauses outstanding requests. Keep
// the target URL in case the deal reopens, and always retain prepared history.
export function pitchQueues(s: DemoState) {
  const pitches = s.custom?.pitches ?? [];
  const open = activeDeals(s).filter((d) => isOpen(d.stage));
  const eligible = new Set(open.map((d) => d.id));
  const requested = new Set(pitches.map((t) => t.dealId));
  const published = new Set(
    s.deals.filter((d) => d.stage === "Link live").map((d) => d.id),
  );
  const prepared = pitches
    .filter((t) => t.prepared)
    .sort((a, b) => b.prepared!.localeCompare(a.prepared!));
  return {
    available: open.filter((d) => !requested.has(d.id)),
    queue: pitches.filter((t) => !t.prepared && eligible.has(t.dealId)),
    prepared,
    waiting: prepared.filter((t) => eligible.has(t.dealId)),
    live: prepared.filter((t) => published.has(t.dealId)),
  };
}

export function install(s: DemoState, rules: Rules) {
  if (s.custom) return;
  s.custom = { ...rules, pitches: initialQueue(s, rules.targetUrl) };
  s.pinned.push("outreach");
}
export function preparePitch(s: DemoState, dealId: string, now = Date.now()) {
  const tool = s.custom;
  const pitch = tool?.pitches.find((t) => t.dealId === dealId);
  const deal = s.deals.find((d) => d.id === dealId);
  if (!tool || !pitch || !deal || pitch.prepared || !isOpen(deal.stage)) return;
  const contact = contactFor(s, deal.contactId);
  if (contact.archived) return;
  pitch.prepared = day(0, now);
  contact.last = now;
  contact.notes.unshift({
    body: "Prepared a pitch for " + pitch.targetUrl + " in " + deal.name + ".",
    at: now,
  });
  for (const task of s.tasks) if (task.pitchFor === dealId) task.done = true;
  if (tool.autoTask) {
    pitch.taskId = uid();
    s.tasks.unshift({
      id: pitch.taskId,
      contactId: contact.id,
      title: "Check " + contact.company + " for the link to " + pitch.targetUrl,
      due: day(tool.days, now),
      done: false,
    });
  }
  if (tool.autoDraft) {
    const draft = newDraft({
      to: contact.email,
      subject: "OpenSEO link for " + contact.company,
      at: now,
      body:
        "Hi " +
        contact.name.split(" ")[0] +
        ",\n\nHere’s the direct link for your readers: https://" +
        pitch.targetUrl +
        ". Thanks for including OpenSEO!\n\n" +
        signatureOf(s),
    });
    pitch.draftId = draft.id;
    s.drafts.unshift(draft);
  }
}
export function markLinkLive(s: DemoState, dealId: string, now = Date.now()) {
  const pitch = s.custom?.pitches.find((t) => t.dealId === dealId);
  const deal = s.deals.find((d) => d.id === dealId);
  if (!pitch?.prepared || !deal || !isOpen(deal.stage)) return;
  const contact = contactFor(s, deal.contactId);
  if (contact.archived) return;
  deal.stage = "Link live";
  deal.updated = now;
  contact.last = now;
  contact.notes.unshift({
    body:
      "Marked the link live for " +
      pitch.targetUrl +
      " on " +
      contact.company +
      ".",
    at: now,
  });
  const followUp = s.tasks.find((t) => t.id === pitch.taskId);
  if (followUp) followUp.done = true;
}
