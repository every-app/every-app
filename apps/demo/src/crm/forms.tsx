import { useState } from "react";
import { toast } from "sonner";
import {
  day,
  stages,
  team,
  uid,
  type Contact,
  type Deal,
  type Stage,
  type Task,
} from "../data/model";
import { go } from "../nav";
import { change, useDemo } from "../store";
import { Field, FormDialog, field } from "../ui/shared";
import { currentContacts, followUp } from "./records";

export type Editor =
  | {
      type: "contact";
      contact?: Contact;
      company?: string;
      list?: string;
      newCompany?: boolean;
    }
  | { type: "deal"; deal?: Deal; contact?: Contact }
  | { type: "task"; contact?: Contact; task?: Task }
  | { type: "list" }
  | { type: "loss"; deal: Deal; stage: Stage };
export type Edit = (editor: Editor) => void;

export function EditorDialog({
  edit,
  close,
}: {
  edit: Editor;
  close: () => void;
}) {
  const s = useDemo();
  const [error, setError] = useState("");
  const active = currentContacts(s);
  const message = error ? (
    <p className="demo-bad" role="alert">
      {error}
    </p>
  ) : null;
  if (edit.type === "list")
    return (
      <FormDialog
        title="New list"
        save="Create list"
        description="Group contacts so you can find them together in the sidebar."
        onClose={close}
        onSave={(data) => {
          const name = field(data, "name");
          if (
            !name ||
            s.lists.some((l) => l.toLowerCase() === name.toLowerCase())
          )
            return setError("Choose a unique list name.");
          change((d) => {
            d.lists.push(name);
          });
          close();
          go("crm/contacts?list=" + encodeURIComponent(name), true);
        }}
      >
        <Field label="List name">
          <input
            className="o-input"
            name="name"
            autoFocus
            required
            maxLength={50}
          />
        </Field>
        {message}
      </FormDialog>
    );
  if (edit.type === "loss")
    return (
      <FormDialog
        title={"Mark as " + edit.stage.toLowerCase()}
        description={edit.deal.name}
        save="Update stage"
        onClose={close}
        onSave={(data) => {
          const reason = field(data, "reason");
          if (!reason) return setError("Add a reason first.");
          change((d) => {
            const deal = d.deals.find((a) => a.id === edit.deal.id)!;
            deal.notes += "\n" + edit.stage + " — " + reason;
            deal.stage = edit.stage;
            deal.updated = Date.now();
          });
          close();
          toast("Deal updated");
        }}
      >
        <Field label="Reason">
          <textarea
            name="reason"
            className="o-input"
            required
            autoFocus
            maxLength={500}
          />
        </Field>
        {message}
      </FormDialog>
    );
  if (edit.type === "contact") {
    const c = edit.contact;
    return (
      <FormDialog
        title={
          c
            ? "Edit contact"
            : edit.newCompany
              ? "Add a company and its first contact"
              : "New contact"
        }
        onClose={close}
        wide
        save={c ? "Save changes" : "Create contact"}
        onSave={(data) => {
          const name = field(data, "name"),
            email = field(data, "email"),
            company = field(data, "company");
          if (!name || !company) return setError("Add a name and company.");
          if (
            s.contacts.some(
              (p) =>
                p.id !== c?.id && p.email.toLowerCase() === email.toLowerCase(),
            )
          )
            return setError("This email is already in Contacts.");
          const next: Contact = {
            id: c?.id ?? uid(),
            notes: c?.notes ?? [],
            archived: c?.archived,
            name,
            email,
            company,
            role: field(data, "role"),
            city: field(data, "city"),
            owner: field(data, "owner"),
            list: field(data, "list"),
            last: Date.now(),
          };
          change((d) => {
            if (c) Object.assign(d.contacts.find((p) => p.id === c.id)!, next);
            else d.contacts.unshift(next);
          });
          close();
          if (!c) go("crm/contacts/" + next.id);
          toast.success(c ? "Contact saved" : "Contact created");
        }}
      >
        <Field label="Name">
          <input
            className="o-input"
            name="name"
            required
            maxLength={80}
            defaultValue={c?.name}
            autoFocus
          />
        </Field>
        <Field label="Email">
          <input
            className="o-input"
            name="email"
            type="email"
            required
            maxLength={150}
            placeholder="name@example.com"
            defaultValue={c?.email}
          />
        </Field>
        <div className="demo-fields-pair">
          <Field label="Company">
            <input
              className="o-input"
              name="company"
              required
              list="companies"
              maxLength={80}
              defaultValue={c?.company ?? edit.company}
            />
          </Field>
          <datalist id="companies">
            {[...new Set(active.map((p) => p.company))].map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
          <Field label="Title">
            <input
              className="o-input"
              name="role"
              maxLength={64}
              defaultValue={c?.role}
            />
          </Field>
          <Field label="City">
            <input
              className="o-input"
              name="city"
              maxLength={64}
              defaultValue={c?.city}
            />
          </Field>
          <Field label="Owner">
            <select className="o-input" name="owner" defaultValue={c?.owner}>
              {team.map((p) => (
                <option key={p.name}>{p.name}</option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="List">
          <select
            name="list"
            className="o-input"
            defaultValue={c?.list ?? edit.list ?? ""}
          >
            <option value="">No list</option>
            {s.lists.map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </Field>
        {message}
      </FormDialog>
    );
  }
  const contactId =
    edit.contact?.id ??
    (edit.type === "task" ? edit.task?.contactId : edit.deal?.contactId);
  const contact = (
    <Field label="Contact">
      <select
        required
        className="o-input"
        name="contact"
        defaultValue={contactId ?? ""}
      >
        <option value="" disabled>
          Select a contact
        </option>
        {s.contacts
          .filter((c) => !c.archived || c.id === contactId)
          .map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.company}
            </option>
          ))}
      </select>
    </Field>
  );
  if (edit.type === "task") {
    const task = edit.task;
    return (
      <FormDialog
        title={task ? "Edit follow-up" : "New follow-up"}
        save={task ? "Save changes" : "Add follow-up"}
        onClose={close}
        onSave={(data) => {
          const title = field(data, "title"),
            contactId = field(data, "contact");
          if (!title) return setError("Enter a task.");
          change((d) =>
            followUp(d, contactId, {
              title,
              contactId,
              id: task?.id ?? uid(),
              due: field(data, "due"),
              done: task?.done ?? false,
            }),
          );
          close();
          toast.success(task ? "Follow-up saved" : "Follow-up added");
        }}
      >
        <Field label="What needs to happen?">
          <input
            className="o-input"
            name="title"
            required
            autoFocus
            defaultValue={task?.title}
            maxLength={200}
          />
        </Field>
        {contact}
        <Field label="Due date">
          <input
            type="date"
            name="due"
            className="o-input"
            required
            defaultValue={task?.due ?? day(1)}
          />
        </Field>
        {message}
      </FormDialog>
    );
  }
  const deal = edit.deal;
  return (
    <FormDialog
      title={deal ? "Edit deal" : "New deal"}
      save={deal ? "Save changes" : "Create deal"}
      wide
      onClose={close}
      onSave={(data) => {
        const name = field(data, "name");
        if (!name) return setError("Add a name for the deal.");
        const next: Deal = {
          id: deal?.id ?? uid(),
          name,
          value: Number(field(data, "amount")),
          contactId: field(data, "contact"),
          stage: field(data, "stage") as Stage,
          close: field(data, "close"),
          notes: field(data, "notes"),
          updated: Date.now(),
        };
        if (["Closed lost", "Unqualified"].includes(next.stage) && !next.notes)
          return setError("Add a reason in Notes.");
        change((d) => {
          if (deal) Object.assign(d.deals.find((a) => a.id === deal.id)!, next);
          else d.deals.unshift(next);
        });
        close();
        if (!deal) go("crm/deals/" + next.id);
        toast.success(deal ? "Deal saved" : "Deal created");
      }}
    >
      <Field label="Deal name">
        <input
          className="o-input"
          name="name"
          required
          defaultValue={deal?.name}
          autoFocus
          maxLength={100}
        />
      </Field>
      {contact}
      <div className="demo-fields-pair">
        <Field label="Amount (USD)">
          <input
            name="amount"
            className="o-input"
            type="number"
            min={0}
            max={999999999}
            required
            defaultValue={deal?.value}
          />
        </Field>
        <Field label="Close date">
          <input
            name="close"
            className="o-input"
            type="date"
            defaultValue={deal?.close ?? day(14)}
            required
          />
        </Field>
      </div>
      <Field label="Stage">
        <select name="stage" className="o-input" defaultValue={deal?.stage}>
          {stages.map((stage) => (
            <option key={stage}>{stage}</option>
          ))}
        </select>
      </Field>
      <Field label="Notes">
        <textarea
          className="o-input"
          name="notes"
          defaultValue={deal?.notes}
          maxLength={2000}
        />
      </Field>
      {message}
    </FormDialog>
  );
}
