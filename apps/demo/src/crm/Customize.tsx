import { useState } from "react";
import { Btn, GlassDialog, Switch } from "@/client/components/optic";
import { day, dueLabel, type Deal } from "../data/model";
import { change, useDemo } from "../store";
import { Item } from "../ui/shared";
import { dealsByFollowUp, pending } from "./records";
import type { Edit } from "./forms";

export function NextFollowUp({ deal, edit }: { deal: Deal; edit: Edit }) {
  const s = useDemo();
  const task = pending(s, deal.contactId);
  const status = task ? dueLabel(task.due) : "";
  return (
    <button
      type="button"
      className="crm-next"
      onClick={(e) => {
        e.stopPropagation();
        edit(
          task
            ? { type: "task", task }
            : {
                type: "task",
                contact: s.contacts.find((c) => c.id === deal.contactId),
              },
        );
      }}
    >
      {task ? (
        <>
          <span className={task.due < day() ? "demo-bad" : ""}>
            {status} ·{" "}
          </span>
          {task.title}
        </>
      ) : (
        "Add follow-up"
      )}
    </button>
  );
}

// A second, smaller AI example. The preview and the saved view read the same
// open contact tasks, so completing a task changes the order immediately.
export function Customize({ close }: { close: () => void }) {
  const s = useDemo();
  const [prioritize, setPrioritize] = useState(s.dealView !== "inline");
  const preview = dealsByFollowUp(s, prioritize ? "due" : "inline").slice(0, 3);
  function apply(next?: "inline" | "due") {
    change((d) => {
      d.dealView = next;
    });
    close();
  }
  return (
    <GlassDialog
      size="md"
      title="Customize OpenCRM"
      onClose={close}
      description="Try a request to an AI coding agent. This demo changes your deal list in this browser."
      actions={
        <>
          <Btn variant="quiet" onClick={close}>
            Cancel
          </Btn>
          <Btn
            variant="primary"
            onClick={() => apply(prioritize ? "due" : "inline")}
          >
            Apply change
          </Btn>
        </>
      }
    >
      <div className="demo-stack">
        <p className="crm-request">
          Show the contact’s next follow-up under each open deal.
          {prioritize
            ? " Put overdue follow-ups first so we know who to call today."
            : ""}
        </p>
        <div className="demo-tools">
          <label htmlFor="prioritize">Put overdue follow-ups first</label>
          <Switch
            id="prioritize"
            aria-label="Put overdue follow-ups first"
            checked={prioritize}
            onCheckedChange={setPrioritize}
          />
        </div>
        <div className="crm-deal-preview">
          <h3 className="demo-subhead">Preview</h3>
          {preview.map((deal) => {
            const next = pending(s, deal.contactId);
            return (
              <Item
                key={deal.id}
                title={deal.name}
                description={next?.title ?? "Add follow-up"}
                meta={
                  next ? (
                    <span className={next.due < day() ? "demo-bad" : ""}>
                      {dueLabel(next.due)}
                    </span>
                  ) : null
                }
              />
            );
          })}
          {!preview.length && (
            <p className="demo-hint">
              The next follow-up will appear when you add an open deal.
            </p>
          )}
        </div>
        {s.dealView && (
          <button className="demo-link self-start" onClick={() => apply()}>
            Restore original view
          </button>
        )}
      </div>
    </GlassDialog>
  );
}
