import {
  day,
  isOpen,
  type Contact,
  type Deal,
  type DemoState,
  type Task,
} from "../data/model";

export function currentContacts(s: DemoState) {
  return s.contacts.filter((c) => !c.archived);
}
export function contactFor(s: DemoState, id: string) {
  return s.contacts.find((c) => c.id === id)!;
}
export function activeDeals(s: DemoState) {
  return s.deals.filter((d) => !contactFor(s, d.contactId).archived);
}
export function tasksFor(s: DemoState, contactId?: string) {
  return s.tasks
    .filter((t) =>
      contactId
        ? t.contactId === contactId
        : !contactFor(s, t.contactId).archived,
    )
    .sort(
      (a, b) => Number(a.done) - Number(b.done) || a.due.localeCompare(b.due),
    );
}
export function pending(s: DemoState, id: string) {
  return tasksFor(s, id).find((t) => !t.done);
}
export function followUp(s: DemoState, contactId: string, task: Task) {
  const contact = contactFor(s, contactId);
  const existing = s.tasks.find((t) => t.id === task.id);
  if (existing) Object.assign(existing, task);
  else s.tasks.unshift(task);
  contact.last = Date.now();
}
export function dealStats(deals: Deal[]) {
  const live = deals.filter((d) => isOpen(d.stage)),
    won = deals.filter((d) => d.stage === "Closed won");
  const sum = (list: Deal[]) => list.reduce((total, d) => total + d.value, 0);
  return {
    live,
    won,
    pipeline: sum(live),
    booked: sum(won),
    due: live.filter((d) => d.close < day()).length,
  };
}
export function companies(people: Contact[]) {
  const grouped = new Map<string, Contact[]>();
  for (const c of people) {
    const key = c.company.trim().toLowerCase();
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(c);
  }
  return [...grouped.values()].map((group) => ({
    id: group[0].id,
    company: group[0].company,
    city: group[0].city,
    group,
    last: Math.max(...group.map((c) => c.last)),
  }));
}

export function dealsByFollowUp(s: DemoState, view = s.dealView) {
  const open = activeDeals(s).filter((d) => isOpen(d.stage));
  if (view !== "due") return open;
  const deadlines = new Map<string, string>();
  for (const t of tasksFor(s))
    if (!t.done && !deadlines.has(t.contactId))
      deadlines.set(t.contactId, t.due);
  return open.sort((a, b) =>
    (deadlines.get(a.contactId) ?? "9999-12-31").localeCompare(
      deadlines.get(b.contactId) ?? "9999-12-31",
    ),
  );
}
