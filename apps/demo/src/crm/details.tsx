import { useState } from "react";
import {
  ArchiveIcon,
  ArrowUUpLeftIcon,
  CheckSquareIcon,
  EnvelopeSimpleIcon,
  NotePencilIcon,
  PencilSimpleIcon,
  PlusIcon,
  WaveformIcon,
} from "@phosphor-icons/react";
import { Btn, Checkbox } from "@/client/components/optic";
import { toast } from "sonner";
import {
  day,
  dueLabel,
  isOpen,
  money,
  shortDate,
  stages,
  when,
  type Contact,
  type Deal,
  type Stage,
  type Task,
} from "../data/model";
import { go } from "../nav";
import { change, useDemo } from "../store";
import { compose } from "../mail/compose";
import { Detail, IconButton, Item, Name } from "../ui/shared";
import { contactFor, tasksFor } from "./records";
import type { Edit } from "./forms";

export function StageField({ deal, edit }: { deal: Deal; edit: Edit }) {
  const idx = stages.indexOf(deal.stage);
  return (
    <label
      onClick={(e) => e.stopPropagation()}
      className="crm-stage"
      data-tone={
        ["gray", "blue", "blue", "orange", "green", "red", "gray"][idx]
      }
    >
      <i aria-hidden />
      <select
        aria-label={"Stage for " + deal.name}
        value={deal.stage}
        onKeyDown={(e) => e.stopPropagation()}
        onChange={(e) => {
          const stage = e.target.value as Stage;
          if (stage === "Declined" || stage === "Not a fit") {
            edit({ type: "loss", deal, stage });
            return;
          }
          change((d) => {
            const a = d.deals.find((t) => t.id === deal.id)!;
            a.stage = stage;
            a.updated = Date.now();
          });
          toast.success(deal.name + " · " + stage);
        }}
      >
        {stages.map((a) => (
          <option key={a}>{a}</option>
        ))}
      </select>
    </label>
  );
}
export function TaskRow({
  task,
  edit,
  detail = false,
}: {
  task: Task;
  edit: Edit;
  detail?: boolean;
}) {
  const s = useDemo();
  const c = contactFor(s, task.contactId);
  return (
    <div className="crm-task" data-done={task.done}>
      <Checkbox
        checked={task.done}
        label={task.title}
        onChange={(done) => {
          change((d) => {
            d.tasks.find((t) => t.id === task.id)!.done = done;
            contactFor(d, task.contactId).last = Date.now();
          });
          toast(done ? "Follow-up completed" : "Follow-up reopened", {
            action: {
              label: "Undo",
              onClick: () =>
                change((d) => {
                  const t = d.tasks.find((t) => t.id === task.id);
                  if (t) t.done = !done;
                }),
            },
          });
        }}
      />
      <div className="crm-task-text">
        <button onClick={() => edit({ type: "task", task })}>
          {task.title}
        </button>
        {!detail && (
          <button
            className="demo-faint"
            onClick={() => go("crm/contacts/" + c.id)}
          >
            {c.name} · {c.company}
          </button>
        )}
      </div>
      <time
        className={!task.done && task.due < day() ? "demo-bad" : "demo-soft"}
      >
        {dueLabel(task.due)}
      </time>
      <IconButton
        label={"Edit " + task.title}
        size="sm"
        onClick={() => edit({ type: "task", task })}
      >
        <PencilSimpleIcon />
      </IconButton>
    </div>
  );
}

function FollowUps({ contact, edit }: { contact: Contact; edit: Edit }) {
  const s = useDemo();
  const tasks = tasksFor(s, contact.id);
  return (
    <section>
      <div className="demo-tools">
        <h3>Follow-ups</h3>
        <Btn
          size="sm"
          onClick={() => edit({ type: "task", contact })}
          icon={<PlusIcon />}
        >
          Follow-up
        </Btn>
      </div>
      {tasks.length ? (
        tasks.map((task) => (
          <TaskRow key={task.id} task={task} edit={edit} detail />
        ))
      ) : (
        <p className="demo-faint mt-3">
          Add a task to remember your next step.
        </p>
      )}
    </section>
  );
}

function History({ contact }: { contact: Contact }) {
  const s = useDemo();
  const [note, setNote] = useState("");
  const items = [
    ...contact.notes.map((n) => ({
      at: n.at,
      description: "Note",
      title: n.body,
      lead: <NotePencilIcon />,
      onClick: undefined,
    })),
    ...s.threads
      .filter((t) => t.contactId === contact.id && t.folder !== "trash")
      .map((t) => ({
        at: t.messages.at(-1)!.at,
        description: t.messages.at(-1)!.fromMe
          ? "Sent · OpenMail"
          : "Received · OpenMail",
        title: t.subject,
        lead: <EnvelopeSimpleIcon />,
        onClick: () => go("mail/" + t.folder + "/" + t.id),
      })),
    ...s.meetings
      .filter((m) => m.contactId === contact.id)
      .map((m) => ({
        at: new Date(m.startsAt).getTime(),
        description: "Meeting · OpenScribe",
        title: m.title,
        lead: <WaveformIcon />,
        onClick: () => go("scribe/meeting/" + m.id),
      })),
  ].sort((a, b) => b.at - a.at);
  return (
    <section>
      <h3>Activity</h3>
      <form
        className="crm-note"
        onSubmit={(e) => {
          e.preventDefault();
          if (!note.trim()) return;
          change((d) => {
            const c = contactFor(d, contact.id);
            c.last = Date.now();
            c.notes.unshift({ at: c.last, body: note.trim() });
          });
          setNote("");
          toast("Note added");
        }}
      >
        <textarea
          className="o-input"
          aria-label="Note"
          placeholder="Add a note…"
          value={note}
          maxLength={2000}
          onChange={(e) => setNote(e.target.value)}
        />
        <Btn type="submit" size="sm" disabled={!note.trim()}>
          Add note
        </Btn>
      </form>
      {items.map((item, i) => (
        <Item key={i} {...item} meta={when(item.at)} />
      ))}
    </section>
  );
}
type Info = { contact: Contact; edit: Edit; close: () => void };

export function ContactSheet({ contact, edit, close }: Info) {
  const s = useDemo();
  const deals = s.deals.filter((a) => a.contactId === contact.id);
  return (
    <Detail
      title={<Name name={contact.name} />}
      description={[contact.role, contact.company, contact.city]
        .filter(Boolean)
        .join(" · ")}
      onClose={close}
      actions={
        <>
          <Btn
            icon={<EnvelopeSimpleIcon />}
            onClick={() => compose({ to: contact.email })}
          >
            Email
          </Btn>
          <Btn
            icon={<PencilSimpleIcon />}
            onClick={() => edit({ type: "contact", contact })}
          >
            Edit
          </Btn>
          <Btn
            variant="quiet"
            icon={contact.archived ? <ArrowUUpLeftIcon /> : <ArchiveIcon />}
            onClick={() => {
              change((d) => {
                contactFor(d, contact.id).archived = !contact.archived;
              });
              close();
              toast(
                contact.archived ? "Contact restored" : "Contact archived",
                {
                  action: {
                    label: "Undo",
                    onClick: () =>
                      change((d) => {
                        const c = d.contacts.find((c) => c.id === contact.id);
                        if (c) c.archived = contact.archived;
                      }),
                  },
                },
              );
            }}
          >
            {contact.archived ? "Restore" : "Archive"}
          </Btn>
        </>
      }
    >
      <section>
        <dl className="crm-facts">
          <dt>Email</dt>
          <dd>
            <button
              className="demo-link"
              onClick={() => compose({ to: contact.email })}
            >
              {contact.email}
            </button>
          </dd>
          <dt>Company</dt>
          <dd>
            <button
              className="demo-link"
              onClick={() => go("crm/companies/" + contact.id)}
            >
              {contact.company}
            </button>
          </dd>
          <dt>Owner</dt>
          <dd>{contact.owner}</dd>
          <dt>List</dt>
          <dd>
            {contact.list ? (
              <button
                className="demo-link"
                onClick={() =>
                  go("crm/contacts?list=" + encodeURIComponent(contact.list))
                }
              >
                {contact.list}
              </button>
            ) : (
              "—"
            )}
          </dd>
        </dl>
      </section>
      {s.preferences.crm.deals && (
        <section>
          <div className="demo-tools">
            <h3>Deals</h3>
            <Btn
              size="sm"
              icon={<PlusIcon />}
              onClick={() => edit({ type: "deal", contact })}
            >
              New deal
            </Btn>
          </div>
          {deals.length ? (
            deals.map((a) => (
              <Item
                key={a.id}
                title={a.name}
                description={a.stage}
                meta={a.stage}
                onClick={() => go("crm/deals/" + a.id)}
              />
            ))
          ) : (
            <p className="demo-faint mt-3">No deals for this contact yet.</p>
          )}
        </section>
      )}
      <FollowUps contact={contact} edit={edit} />
      <History key={contact.id} contact={contact} />
    </Detail>
  );
}

export function DealSheet({
  deal,
  edit,
  close,
}: {
  deal: Deal;
  edit: Edit;
  close: () => void;
}) {
  const s = useDemo();
  const c = contactFor(s, deal.contactId);
  const pitch = s.custom?.pitches.find((a) => a.dealId === deal.id);
  return (
    <Detail
      title={deal.name}
      description={c.company + " · " + deal.stage}
      onClose={close}
      actions={
        <>
          <Btn
            onClick={() => edit({ type: "deal", deal })}
            icon={<PencilSimpleIcon />}
          >
            Edit deal
          </Btn>
          <Btn
            onClick={() => compose({ to: c.email, subject: deal.name })}
            icon={<EnvelopeSimpleIcon />}
          >
            Email
          </Btn>
        </>
      }
    >
      <section>
        <dl className="crm-facts">
          <dt>Stage</dt>
          <dd>
            <StageField deal={deal} edit={edit} />
          </dd>
          <dt>Amount</dt>
          <dd>{deal.value ? money(deal.value) : "—"}</dd>
          <dt>Close date</dt>
          <dd>{shortDate(deal.close)}</dd>
          <dt>Contact</dt>
          <dd>
            <button
              className="demo-link"
              onClick={() => go("crm/contacts/" + c.id)}
            >
              {c.name}
            </button>
          </dd>
          <dt>Owner</dt>
          <dd>{c.owner}</dd>
        </dl>
        {deal.notes && <p className="mt-4 demo-soft">{deal.notes}</p>}
      </section>
      <FollowUps contact={c} edit={edit} />
      {!s.custom &&
        !c.archived &&
        c.list === "Backlink outreach" &&
        isOpen(deal.stage) && (
          <section>
            <h3>Backlink outreach</h3>
            <button className="demo-link" onClick={() => go("build")}>
              Build an outreach tracker from your backlink prospects
            </button>
          </section>
        )}
      {s.custom && (pitch?.prepared || (!c.archived && isOpen(deal.stage))) && (
        <section>
          <h3>{s.custom.name}</h3>
          {pitch ? (
            <Item
              title={pitch.targetUrl}
              description={
                deal.stage === "Link live"
                  ? "Link live"
                  : pitch.prepared
                    ? "Prepared " + shortDate(pitch.prepared)
                    : "Ready to pitch"
              }
              onClick={() =>
                go(pitch.prepared ? "outreach/prepared" : "outreach")
              }
            />
          ) : (
            <Btn onClick={() => go("outreach?add=" + deal.id)}>Add pitch</Btn>
          )}
        </section>
      )}
      <History key={c.id} contact={c} />
    </Detail>
  );
}

export function CompanySheet({ contact, edit, close }: Info) {
  const s = useDemo();
  const group = s.contacts.filter(
    (c) =>
      c.company.toLowerCase() === contact.company.toLowerCase() && !c.archived,
  );
  const deals = s.deals.filter((d) => group.some((c) => c.id === d.contactId));
  return (
    <Detail
      title={contact.company}
      description={contact.city}
      onClose={close}
      actions={
        <Btn
          onClick={() => edit({ type: "contact", company: contact.company })}
          icon={<PlusIcon />}
        >
          New contact
        </Btn>
      }
    >
      <section>
        <h3>Contacts</h3>
        {group.map((c) => (
          <Item
            key={c.id}
            title={c.name}
            description={c.role}
            onClick={() => go("crm/contacts/" + c.id)}
          />
        ))}
      </section>
      {s.preferences.crm.deals && (
        <section>
          <h3>Deals</h3>
          {deals.map((a) => (
            <Item
              key={a.id}
              title={a.name}
              description={a.stage}
              meta={a.stage}
              onClick={() => go("crm/deals/" + a.id)}
            />
          ))}
          {!deals.length && (
            <Btn onClick={() => edit({ type: "deal", contact })}>New deal</Btn>
          )}
        </section>
      )}
      <section>
        <h3>Follow-ups</h3>
        {s.tasks
          .filter((t) => group.some((c) => c.id === t.contactId))
          .map((t) => (
            <TaskRow task={t} edit={edit} detail key={t.id} />
          ))}
        <Btn
          onClick={() => edit({ type: "task", contact })}
          icon={<CheckSquareIcon />}
        >
          Add follow-up
        </Btn>
      </section>
    </Detail>
  );
}
