import { useState } from "react";
import {
  CheckIcon,
  EnvelopeSimpleIcon,
  GearSixIcon,
  PlusIcon,
  TruckIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { Btn, Panel, Seg } from "@/client/components/optic";
import { contactFor } from "../crm/records";
import { dueLabel, matches, shortDate, type Sample } from "../data/model";
import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import {
  Empty,
  Field,
  FormDialog,
  Item,
  Pick,
  Search,
  Stats,
} from "../ui/shared";
import { Builder } from "./Builder";
import { markSent, markTasted, roasts, sampleQueues } from "./workflow";

function SampleRow({
  sample,
  onSent,
}: {
  sample: Sample;
  onSent: (company: string) => void;
}) {
  const s = useDemo();
  const deal = s.deals.find((d) => d.id === sample.dealId)!;
  const contact = contactFor(s, deal.contactId);
  const task = s.tasks.find((t) => t.id === sample.taskId);
  const draft = s.drafts.find((d) => d.id === sample.draftId);
  const description = contact.name + " · " + deal.name;
  const status = sample.tasted
    ? "Tasted"
    : sample.sent
      ? "Sent " + shortDate(sample.sent)
      : contact.city;
  const send = () => {
    change((d) => markSent(d, deal.id));
    onSent(contact.company);
  };
  return (
    <div className="demo-sample">
      <div className="demo-sample-name">
        <button
          className="demo-link"
          onClick={() => go("crm/deals/" + deal.id)}
        >
          {contact.company}
        </button>
        <span className="demo-hint">{description}</span>
      </div>
      {sample.sent ? (
        <div className="demo-sample-name">
          <span>{sample.roast}</span>
          <span className={sample.tasted ? "demo-good" : "demo-hint"}>
            {status}
          </span>
          {task && !task.done && (
            <button
              className="demo-link"
              onClick={() => go("crm/contacts/" + contact.id)}
            >
              Follow up · {dueLabel(task.due)}
            </button>
          )}
        </div>
      ) : (
        <Pick
          label={"Roast for " + contact.company}
          items={roasts}
          value={sample.roast}
          onChange={(roast) =>
            change((d) => {
              d.custom!.samples.find((m) => m.dealId === deal.id)!.roast =
                roast;
            })
          }
        />
      )}
      <div className="demo-actions">
        {draft && (
          <Btn
            size="sm"
            icon={<EnvelopeSimpleIcon />}
            onClick={() => go("mail/drafts?compose=" + draft.id)}
          >
            Review draft
          </Btn>
        )}
        {!sample.sent ? (
          <Btn icon={<TruckIcon />} onClick={send}>
            Mark sent
          </Btn>
        ) : (
          !sample.tasted && (
            <Btn
              icon={<CheckIcon />}
              size="sm"
              onClick={() => {
                change((d) => markTasted(d, deal.id));
                toast.success("Tasting recorded in OpenCRM");
              }}
            >
              Mark tasted
            </Btn>
          )
        )}
      </div>
    </div>
  );
}
function Queue({ route }: { route: Route }) {
  const s = useDemo();
  const tool = s.custom!;
  const sent = route.page === "sent";
  const [search, setSearch] = useState("");
  const [lastSent, setLastSent] = useState("");
  const {
    queue,
    sent: deliveries,
    waiting,
    tasted,
    available: options,
  } = sampleQueues(s);
  const status = route.query.get("status");
  const filter = status === "waiting" || status === "tasted" ? status : "all";
  const history =
    filter === "tasted" ? tasted : filter === "waiting" ? waiting : deliveries;
  const add = route.query.get("add");
  const [selected, setSelected] = useState("");
  const dealId =
    options.find((o) => o.id === selected || (!selected && o.id === add))?.id ??
    options[0]?.id;
  const [roast, setRoast] = useState(tool.roast);
  const close = () => {
    setSelected("");
    setRoast(tool.roast);
    route.setQuery({ add: undefined });
  };
  const shown = (sent ? history : queue).filter((t) => {
    const deal = s.deals.find((d) => d.id === t.dealId)!;
    const contact = contactFor(s, deal.contactId);
    return matches(search, contact.name, contact.company, t.roast, deal.name);
  });
  const open = () => route.setQuery({ add: "new" });
  function show(path: string) {
    setSearch("");
    go("samples/" + path);
  }
  return (
    <Page
      title={sent ? "Sent samples" : tool.name}
      actions={
        <>
          <Btn icon={<GearSixIcon />} onClick={() => go("samples/settings")}>
            Customize
          </Btn>
          <Btn variant="primary" icon={<PlusIcon />} onClick={open}>
            New request
          </Btn>
        </>
      }
    >
      <Stats
        items={[
          {
            label: "Ready to pack",
            value: queue.length,
            onClick: () => show("queue"),
          },
          {
            label: "Awaiting feedback",
            value: waiting.length,
            onClick: () => show("sent?status=waiting"),
          },
          {
            label: "Tasted",
            value: tasted.length,
            onClick: () => show("sent?status=tasted"),
          },
        ]}
      />
      <div className="demo-tools">
        <Seg
          label="Sample status"
          value={sent ? "sent" : "queue"}
          options={[
            { value: "queue", label: "Ready to pack" },
            { value: "sent", label: "Sent samples" },
          ]}
          onChange={show}
        />
        {sent && (
          <Pick
            label="Feedback"
            value={filter}
            items={[
              { value: "all", label: "All sent samples" },
              { value: "waiting", label: "Awaiting feedback" },
              { value: "tasted", label: "Tasted" },
            ]}
            onChange={(v) =>
              route.setQuery({ status: v === "all" ? undefined : v })
            }
          />
        )}
        <Search
          keys
          label="Search samples"
          value={search}
          onChange={setSearch}
        />
      </div>
      {!sent && (
        <p className="demo-hint demo-sample-feedback" role="status">
          {lastSent ? (
            <>
              <b>{lastSent} marked sent.</b> We added a contact note
            </>
          ) : (
            "Marking a sample sent adds a contact note"
          )}
          {tool.autoTask
            ? (lastSent
                ? " and scheduled a follow-up in "
                : " and schedules a follow-up in ") +
              tool.days +
              " " +
              (tool.days === 1 ? "day" : "days")
            : ""}{" "}
          in OpenCRM.
          {tool.autoDraft
            ? lastSent
              ? " A draft is ready in OpenMail."
              : " You’ll also get a draft in OpenMail."
            : ""}{" "}
          {lastSent ? (
            <button className="demo-link" onClick={() => show("sent")}>
              View sent
            </button>
          ) : (
            "Nothing leaves this demo."
          )}
        </p>
      )}
      <Panel className="demo-clip demo-sample-list">
        {shown.map((t) => (
          <SampleRow key={t.dealId} sample={t} onSent={setLastSent} />
        ))}
        {!shown.length &&
          (search ? (
            <Empty
              title="No matching samples"
              reset={() => setSearch("")}
              action="Clear search"
            />
          ) : sent && filter !== "all" ? (
            <Empty
              title={
                filter === "waiting"
                  ? "No samples awaiting feedback"
                  : "No tastings recorded yet"
              }
              reset={() => show("sent")}
              action="Show all sent samples"
            />
          ) : sent ? (
            <Empty
              title="No samples sent yet"
              body="Mark a sample sent when it leaves the roastery."
              reset={() => go("samples")}
              action="View queue"
            />
          ) : (
            <Empty
              title="All packed"
              body="You can add another request from your deals."
              action="New request"
              reset={open}
            />
          ))}
      </Panel>
      {add && (
        <FormDialog
          title="New sample request"
          save="Add to queue"
          disabled={!dealId}
          onClose={close}
          onSave={() => {
            if (!dealId) return;
            change((d) => {
              d.custom!.samples.unshift({ dealId, roast });
            });
            setSearch("");
            close();
            go("samples", true);
            toast.success("Added to packing queue");
          }}
        >
          {options.length ? (
            <>
              <Field label="OpenCRM deal">
                <Pick
                  label="OpenCRM deal"
                  value={dealId}
                  items={options.map((o) => ({
                    value: o.id,
                    label: contactFor(s, o.contactId).company + " · " + o.name,
                  }))}
                  onChange={setSelected}
                />
              </Field>
              <Field label="Sample">
                <Pick
                  label="Sample"
                  value={roast}
                  items={roasts}
                  onChange={setRoast}
                />
              </Field>
            </>
          ) : (
            <Item
              title="Every open deal has a sample"
              description="Add a deal in OpenCRM to start another request."
              onClick={() => go("crm/deals")}
            />
          )}
        </FormDialog>
      )}
    </Page>
  );
}
export function Samples({ route }: { route: Route }) {
  const s = useDemo();
  if (!s.custom) return <Builder />;
  if (route.page === "settings") return <Builder editing />;
  return <Queue key={route.page} route={route} />;
}
