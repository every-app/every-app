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

export const roasts = [
  "Riverbend and decaf",
  "Riverbend espresso",
  "Meadow filter roast",
  "Serra single origin",
  "Water-process decaf",
  "Cold brew blend",
];
export type Rules = Omit<CustomTool, "samples">;
export const defaultRules: Rules = {
  name: "Sample desk",
  roast: roasts[0],
  days: 3,
  autoTask: true,
  autoDraft: true,
};

export function initialQueue(s: DemoState, roast: string) {
  return activeDeals(s)
    .filter(
      (d) => isOpen(d.stage) && contactFor(s, d.contactId).list === "Wholesale",
    )
    .map((d) => ({ dealId: d.id, roast }));
}

// Closing a deal or archiving its contact pauses outstanding requests. Keep
// the chosen roast in case the deal reopens, and always retain sent history.
export function sampleQueues(s: DemoState) {
  const samples = s.custom?.samples ?? [];
  const open = activeDeals(s).filter((d) => isOpen(d.stage));
  const eligible = new Set(open.map((d) => d.id));
  const requested = new Set(samples.map((t) => t.dealId));
  const sent = samples
    .filter((t) => t.sent)
    .sort((a, b) => b.sent!.localeCompare(a.sent!));
  return {
    available: open.filter((d) => !requested.has(d.id)),
    queue: samples.filter((t) => !t.sent && eligible.has(t.dealId)),
    sent,
    waiting: sent.filter((t) => !t.tasted),
    tasted: sent.filter((t) => t.tasted),
  };
}

export function install(s: DemoState, rules: Rules) {
  if (s.custom) return;
  s.custom = { ...rules, samples: initialQueue(s, rules.roast) };
  s.pinned.push("samples");
}
export function markSent(s: DemoState, dealId: string, now = Date.now()) {
  const tool = s.custom;
  const sample = tool?.samples.find((t) => t.dealId === dealId);
  const deal = s.deals.find((d) => d.id === dealId);
  if (!tool || !sample || !deal || sample.sent || !isOpen(deal.stage)) return;
  const contact = contactFor(s, deal.contactId);
  if (contact.archived) return;
  sample.sent = day(0, now);
  contact.last = now;
  contact.notes.unshift({
    body: "Sent a sample of " + sample.roast + " for " + deal.name + ".",
    at: now,
  });
  for (const task of s.tasks) if (task.sampleFor === dealId) task.done = true;
  if (tool.autoTask) {
    sample.taskId = uid();
    s.tasks.unshift({
      id: sample.taskId,
      contactId: contact.id,
      title: "Ask how " + contact.company + " liked " + sample.roast,
      due: day(tool.days, now),
      done: false,
    });
  }
  if (tool.autoDraft) {
    const draft = newDraft({
      to: contact.email,
      subject: "Coffee samples for " + contact.company,
      at: now,
      body:
        "Hi " +
        contact.name.split(" ")[0] +
        ",\n\nYour samples are on the way. We packed " +
        sample.roast +
        " for your team to try. What day would be good for a quick tasting together?\n\n" +
        signatureOf(s),
    });
    sample.draftId = draft.id;
    s.drafts.unshift(draft);
  }
}
export function markTasted(s: DemoState, dealId: string, now = Date.now()) {
  const sample = s.custom?.samples.find((t) => t.dealId === dealId);
  const deal = s.deals.find((d) => d.id === dealId);
  if (!sample?.sent || sample.tasted || !deal) return;
  const contact = contactFor(s, deal.contactId);
  sample.tasted = true;
  contact.last = now;
  contact.notes.unshift({
    body: "Finished tasting " + sample.roast + " with " + contact.name + ".",
    at: now,
  });
  const followUp = s.tasks.find((t) => t.id === sample.taskId);
  if (followUp) followUp.done = true;
}
