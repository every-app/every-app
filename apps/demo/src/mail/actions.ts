import { appConnected } from "../settings/workspace";
import {
  matches,
  owner,
  uid,
  type DemoState,
  type Draft,
  type Thread,
} from "../data/model";
import { replyText } from "../data/mail";
import { parseSearchQuery } from "./search-parser";

export function inFolder(t: Thread, folder: string, label?: string | null) {
  if (folder === "trash" || folder === "spam") return t.folder === folder;
  if (t.folder === "trash" || t.folder === "spam") return false;
  if (folder === "starred") return t.starred;
  if (folder === "sent") return t.messages.some((m) => m.fromMe);
  if (folder === "label") return t.label === label;
  return t.folder === folder;
}

export function searchThreads(threads: Thread[], query: string) {
  const f = parseSearchQuery(query);
  return threads.filter((t) => {
    if (f.has_attachment) return false;
    if (
      f.folder
        ? !inFolder(t, f.folder)
        : t.folder === "trash" || t.folder === "spam"
    )
      return false;
    if (f.is_read !== undefined && f.is_read === t.unread) return false;
    if (f.is_starred !== undefined && f.is_starred !== t.starred) return false;
    if (f.subject && !matches(f.subject, t.subject)) return false;
    if (f.label && t.label.toLowerCase() !== f.label.toLowerCase())
      return false;
    const from = [t.address, t.sender],
      me = ["me", owner.name, owner.email];
    return t.messages.some((m) => {
      if (
        f.from &&
        !matches(f.from, ...(m.fromMe ? [...me, m.fromName ?? ""] : from))
      )
        return false;
      if (f.to && !matches(f.to, ...(m.fromMe ? from : me))) return false;
      if (f.date_start && m.at < new Date(f.date_start).getTime()) return false;
      if (f.date_end && m.at >= new Date(f.date_end).getTime()) return false;
      return matches(f.query, t.subject, t.address, t.sender, m.body);
    });
  });
}

export function newDraft(fields: Partial<Draft> = {}): Draft {
  return {
    id: uid(),
    to: "",
    body: "",
    subject: "",
    at: Date.now(),
    ...fields,
  };
}

export function sendDraft(s: DemoState, id: string, now = Date.now()) {
  const draft = s.drafts.find((d) => d.id === id);
  if (!mailboxReady(s) || !draft || !draft.body.trim() || !draft.to.trim())
    return;
  const contact = s.contacts.find(
    (c) => c.email.toLowerCase() === draft.to.trim().toLowerCase(),
  );
  const msg = {
    fromMe: true,
    fromName: s.preferences.mail.sender,
    signature: signatureForBody(s, draft.body),
    at: now,
    body: draft.body.trim(),
  };
  const reply = s.threads.find(
    (t) => t.id === draft.threadId && t.address === draft.to,
  );
  let threadId = reply?.id;
  if (reply) {
    reply.messages.push(msg);
    reply.unread = false;
    if (reply.folder === "trash" || reply.folder === "spam")
      reply.folder = "inbox";
  } else {
    threadId = uid();
    s.threads.unshift({
      id: threadId,
      contactId: contact?.id,
      address: draft.to.trim(),
      sender: contact?.name ?? draft.to.split("@")[0],
      subject: draft.subject.trim() || "(No subject)",
      messages: [msg],
      folder: "sent",
      unread: false,
      starred: false,
      label: "",
    });
  }
  if (contact) contact.last = now;
  s.drafts = s.drafts.filter((d) => d.id !== id);
  return threadId;
}

export function mailboxReady(s: DemoState) {
  return (
    !s.preferences.mail.archived && appConnected(s.workspace, "mail", "mail")
  );
}

export const signatureOf = (s: DemoState) =>
  s.preferences.mail.useSignature ? s.signature.trim() : "";
export function signatureForBody(s: DemoState, body: string) {
  const signature = signatureOf(s);
  return signature && !body.trimEnd().endsWith(signature)
    ? signature
    : undefined;
}

export function suggestReply(s: DemoState, thread: Thread) {
  const instructions = s.preferences.mail.instructions;
  return replyText(thread, {
    short: /\b(short|brief|concise|shorter|one sentence)\b/i.test(instructions),
    friendly: /\b(warm|friendly|casual)\b/i.test(instructions),
    signature: signatureOf(s),
  });
}

// A repeatable incoming message lets visitors see what their agent settings do.
export function incomingSample(s: DemoState) {
  const contact = s.contacts.find((c) => c.id === "mara");
  if (!contact || !mailboxReady(s)) return;
  const now = Date.now();
  const thread: Thread = {
    id: uid(),
    address: contact.email,
    contactId: contact.id,
    sender: contact.name,
    subject: "A tasting for the baristas",
    folder: "inbox",
    label: "Wholesale",
    starred: false,
    unread: true,
    messages: [
      {
        fromMe: false,
        at: now,
        body: "Could you bring the two sample roasts to the café on Thursday for a staff tasting? We have six baristas on shift.\n\nMara",
      },
    ],
    suggestion:
      "Thursday works for us. I’ll bring enough Riverbend and decaf for all six baristas to try both. Would 10 in the morning work for your team?",
  };
  s.threads.unshift(thread);
  contact.last = now;
  if (s.preferences.mail.automatic)
    s.drafts.unshift(
      newDraft({
        threadId: thread.id,
        to: thread.address,
        subject: "Re: " + thread.subject,
        body: suggestReply(s, thread),
      }),
    );
  return thread.id;
}
