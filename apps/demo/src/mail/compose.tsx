import { useRef, useState } from "react";
import {
  PaperPlaneTiltIcon,
  PencilLineIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Btn, ConfirmAction, GlassDialog } from "@/client/components/optic";
import { owner, type Draft, type Thread } from "../data/model";

import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import { IconButton } from "../ui/shared";
import {
  newDraft,
  sendDraft,
  suggestReply,
  signatureOf,
  signatureForBody,
  mailboxReady,
} from "./actions";

export function compose(fields: Partial<Draft>) {
  const draft = newDraft(fields);
  change((s) => {
    s.drafts.unshift(draft);
  });
  go("mail/drafts?compose=" + draft.id);
}

export function Compose({ route, id }: { route: Route; id: string }) {
  const s = useDemo();
  const existing = s.drafts.find((d) => d.id === id);
  const [blank] = useState(() => newDraft());
  const draft = existing ?? blank;
  const thread = s.threads.find((t) => t.id === draft.threadId);
  const body = useRef<HTMLTextAreaElement>(null);
  const [discard, setDiscard] = useState(false);
  const [suggestion, setSuggestion] = useState("");
  function update(patch: Partial<Draft>) {
    change((d) => {
      const old = d.drafts.find((m) => m.id === draft.id);
      const next = { ...patch, at: Date.now() };
      if (old) Object.assign(old, next);
      else d.drafts.unshift({ ...draft, ...next });
    });
    if (!existing) route.setQuery({ compose: draft.id });
  }
  function close() {
    const hasText =
      draft.body.trim() || draft.to.trim() || draft.subject.trim();
    if (!hasText && existing)
      change((d) => {
        d.drafts = d.drafts.filter((m) => m.id !== draft.id);
      });
    route.setQuery({ compose: undefined });
    if (hasText && existing) toast("Saved to Drafts");
  }
  function suggest() {
    const first = s.contacts
      .find((c) => c.email === draft.to)
      ?.name.split(" ")[0];
    const topic = draft.subject.trim() || "your coffee order";
    const text = thread
      ? suggestReply(s, thread)
      : "Hi" +
        (first ? " " + first : "") +
        ",\n\nI’m following up about " +
        topic +
        ". Would you like to taste Riverbend and our decaf side by side? I can bring a pair of samples and recipe cards this week.\n\n" +
        signatureOf(s);
    if (draft.body.trim()) setSuggestion(text);
    else {
      update({ body: text });
      body.current?.focus();
      toast("Demo draft ready to review");
    }
  }
  return (
    <>
      <GlassDialog
        size="lg"
        title={thread ? "Reply" : "New message"}
        description={"From " + s.preferences.mail.sender + " · " + owner.email}
        onClose={close}
        closeButton
        className="mail-compose"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            let sent: string | undefined;
            change((d) => {
              sent = sendDraft(d, draft.id);
            });
            if (sent) {
              go("mail/sent/" + sent, true);
              toast.success("Moved to Sent. No email was delivered.");
            }
          }}
        >
          <div className="mail-envelope">
            <label>
              To
              <input
                aria-label="To"
                type="email"
                list="mail-contacts"
                value={draft.to}
                required
                readOnly={!!thread}
                autoFocus={!draft.to}
                placeholder="name@example.com"
                onChange={(e) => update({ to: e.target.value })}
              />
            </label>
            <datalist id="mail-contacts">
              {s.contacts
                .filter((c) => !c.archived)
                .map((c) => (
                  <option value={c.email} key={c.id}>
                    {c.name}
                  </option>
                ))}
            </datalist>
            <label>
              Subject
              <input
                aria-label="Subject"
                value={draft.subject}
                readOnly={!!thread}
                maxLength={200}
                onChange={(e) => update({ subject: e.target.value })}
              />
            </label>
            <textarea
              ref={body}
              aria-label="Message"
              placeholder="Write a message…"
              autoFocus={!!draft.to}
              rows={9}
              value={draft.body}
              required
              onChange={(e) => update({ body: e.target.value })}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter")
                  e.currentTarget.form?.requestSubmit();
              }}
            />
          </div>
          {signatureForBody(s, draft.body) && (
            <div className="demo-hint whitespace-pre-line">
              {signatureOf(s)}
            </div>
          )}
          {suggestion && (
            <div className="mail-suggestion">
              <b>Suggested draft</b>
              <p>{suggestion}</p>
              <div className="demo-actions">
                <Btn
                  size="sm"
                  onClick={() => {
                    update({ body: suggestion });
                    setSuggestion("");
                  }}
                >
                  Use this draft
                </Btn>
                <Btn
                  size="sm"
                  variant="quiet"
                  onClick={() => setSuggestion("")}
                >
                  Keep mine
                </Btn>
              </div>
            </div>
          )}
          <div className="mail-compose-foot">
            <p className="demo-hint">
              {mailboxReady(s) ? (
                "Demo only. Sending saves a copy in Sent. No email leaves this browser."
              ) : (
                <>
                  Gmail is disconnected.{" "}
                  <button
                    className="demo-link"
                    type="button"
                    onClick={() => go("mail/settings")}
                  >
                    Open settings
                  </button>
                </>
              )}
            </p>
            <div className="demo-tools">
              <div className="demo-actions">
                <Btn
                  type="submit"
                  variant="primary"
                  disabled={
                    !mailboxReady(s) || !draft.body.trim() || !draft.to.trim()
                  }
                  icon={<PaperPlaneTiltIcon />}
                >
                  Send
                </Btn>
                <Btn onClick={suggest} icon={<PencilLineIcon />}>
                  Draft with AI
                </Btn>
              </div>
              <div className="demo-actions">
                <Btn variant="quiet" onClick={close}>
                  {existing ? "Save draft" : "Cancel"}
                </Btn>
                {existing && (
                  <IconButton
                    label="Discard draft"
                    onClick={() => setDiscard(true)}
                  >
                    <TrashIcon />
                  </IconButton>
                )}
              </div>
            </div>
          </div>
        </form>
      </GlassDialog>
      {discard && (
        <ConfirmAction
          title="Discard this draft?"
          confirmLabel="Discard"
          onClose={() => setDiscard(false)}
          onConfirm={() => {
            change((d) => {
              d.drafts = d.drafts.filter((m) => m.id !== draft.id);
            });
            route.setQuery({ compose: undefined });
            toast("Draft discarded");
          }}
        >
          {draft.subject || "This message"} will be removed from Drafts.
        </ConfirmAction>
      )}
    </>
  );
}

export function reply(route: Route, thread: Thread, ai = false) {
  let id = "";
  change((s) => {
    const pending = s.drafts.find((d) => d.threadId === thread.id);
    if (pending) {
      id = pending.id;
      return;
    }
    const draft = newDraft({
      threadId: thread.id,
      to: thread.address,
      subject: "Re: " + thread.subject.replace(/^re:\s*/i, ""),
      body: ai ? suggestReply(s, thread) : "",
    });
    id = draft.id;
    s.drafts.unshift(draft);
  });
  route.setQuery({ compose: id });
}
