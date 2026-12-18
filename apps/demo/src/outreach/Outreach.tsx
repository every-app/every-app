import { track } from "../usage";
import { useState } from "react";
import {
  CheckIcon,
  EnvelopeSimpleIcon,
  GearSixIcon,
  PlusIcon,
  PaperPlaneTiltIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { Btn, Panel, Seg } from "@/client/components/optic";
import { contactFor } from "../crm/records";
import {
  dueLabel,
  isOpen,
  matches,
  shortDate,
  type Pitch,
} from "../data/model";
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
import {
  preparePitch,
  markLinkLive,
  targetUrls,
  pitchQueues,
} from "./workflow";

function PitchRow({
  pitch,
  onPrepared,
}: {
  pitch: Pitch;
  onPrepared: (company: string) => void;
}) {
  const s = useDemo();
  const deal = s.deals.find((d) => d.id === pitch.dealId)!;
  const contact = contactFor(s, deal.contactId);
  const task = s.tasks.find((t) => t.id === pitch.taskId);
  const draft = s.drafts.find((d) => d.id === pitch.draftId);
  const description = contact.name + " · " + deal.name;
  const live = deal.stage === "Link live";
  const status = live
    ? "Link live"
    : pitch.prepared
      ? "Prepared " + shortDate(pitch.prepared)
      : contact.city;
  const prepare = () => {
    change((d) => preparePitch(d, deal.id));
    track("demo_action", { action: "prepare_pitch" });
    onPrepared(contact.company);
  };
  return (
    <div className="demo-pitch">
      <div className="demo-pitch-name">
        <button
          className="demo-link"
          onClick={() => go("crm/deals/" + deal.id)}
        >
          {contact.company}
        </button>
        <span className="demo-hint">{description}</span>
      </div>
      {pitch.prepared ? (
        <div className="demo-pitch-name">
          <span>{pitch.targetUrl}</span>
          <span className={live ? "demo-good" : "demo-hint"}>{status}</span>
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
          label={"URL for " + contact.company}
          items={targetUrls}
          value={pitch.targetUrl}
          onChange={(targetUrl) =>
            change((d) => {
              d.custom!.pitches.find((m) => m.dealId === deal.id)!.targetUrl =
                targetUrl;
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
        {!pitch.prepared ? (
          <Btn icon={<PaperPlaneTiltIcon />} onClick={prepare}>
            Prepare pitch
          </Btn>
        ) : (
          !live &&
          isOpen(deal.stage) &&
          !contact.archived && (
            <Btn
              icon={<CheckIcon />}
              size="sm"
              onClick={() => {
                change((d) => markLinkLive(d, deal.id));
                toast.success("Link marked live in OpenCRM");
              }}
            >
              Mark link live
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
  const prepared = route.page === "prepared";
  const [search, setSearch] = useState("");
  const [lastPrepared, setLastPrepared] = useState("");
  const {
    queue,
    prepared: preparedPitches,
    waiting,
    live,
    available: options,
  } = pitchQueues(s);
  const status = route.query.get("status");
  const filter = status === "waiting" || status === "live" ? status : "all";
  const history =
    filter === "live" ? live : filter === "waiting" ? waiting : preparedPitches;
  const add = route.query.get("add");
  const [selected, setSelected] = useState("");
  const dealId =
    options.find((o) => o.id === selected || (!selected && o.id === add))?.id ??
    options[0]?.id;
  const [targetUrl, setTargetUrl] = useState(tool.targetUrl);
  const close = () => {
    setSelected("");
    setTargetUrl(tool.targetUrl);
    route.setQuery({ add: undefined });
  };
  const shown = (prepared ? history : queue).filter((t) => {
    const deal = s.deals.find((d) => d.id === t.dealId)!;
    const contact = contactFor(s, deal.contactId);
    return matches(
      search,
      contact.name,
      contact.company,
      t.targetUrl,
      deal.name,
    );
  });
  const open = () => route.setQuery({ add: "new" });
  function show(path: string) {
    setSearch("");
    go("outreach/" + path);
  }
  return (
    <Page
      title={prepared ? "Prepared pitches" : tool.name}
      actions={
        <>
          <Btn icon={<GearSixIcon />} onClick={() => go("outreach/settings")}>
            Customize
          </Btn>
          <Btn variant="primary" icon={<PlusIcon />} onClick={open}>
            New pitch
          </Btn>
        </>
      }
    >
      <Stats
        items={[
          {
            label: "Ready to pitch",
            value: queue.length,
            onClick: () => show("queue"),
          },
          {
            label: "Awaiting link",
            value: waiting.length,
            onClick: () => show("prepared?status=waiting"),
          },
          {
            label: "Link live",
            value: live.length,
            onClick: () => show("prepared?status=live"),
          },
        ]}
      />
      <div className="demo-tools">
        <Seg
          label="Pitch status"
          value={prepared ? "prepared" : "queue"}
          options={[
            { value: "queue", label: "Ready to pitch" },
            { value: "prepared", label: "Prepared pitches" },
          ]}
          onChange={show}
        />
        {prepared && (
          <Pick
            label="Publication"
            value={filter}
            items={[
              { value: "all", label: "All pitches" },
              { value: "waiting", label: "Awaiting link" },
              { value: "live", label: "Link live" },
            ]}
            onChange={(v) =>
              route.setQuery({ status: v === "all" ? undefined : v })
            }
          />
        )}
        <Search
          keys
          label="Search pitches"
          value={search}
          onChange={setSearch}
        />
      </div>
      {!prepared && (
        <p className="demo-hint demo-pitch-feedback" role="status">
          {lastPrepared ? (
            <>
              <b>{lastPrepared} pitch ready.</b> We added a contact note
            </>
          ) : (
            "Preparing a pitch adds a contact note"
          )}
          {tool.autoTask
            ? (lastPrepared
                ? " and scheduled a follow-up in "
                : " and schedules a follow-up in ") +
              tool.days +
              " " +
              (tool.days === 1 ? "day" : "days")
            : ""}{" "}
          in OpenCRM.
          {tool.autoDraft
            ? lastPrepared
              ? " A draft is ready in OpenMail."
              : " You’ll also get a draft in OpenMail."
            : ""}{" "}
          {lastPrepared ? (
            <button className="demo-link" onClick={() => show("prepared")}>
              View pitches
            </button>
          ) : (
            "Nothing leaves this demo."
          )}
        </p>
      )}
      <Panel className="demo-clip demo-pitch-list">
        {shown.map((t) => (
          <PitchRow key={t.dealId} pitch={t} onPrepared={setLastPrepared} />
        ))}
        {!shown.length &&
          (search ? (
            <Empty
              title="No matching pitches"
              reset={() => setSearch("")}
              action="Clear search"
            />
          ) : prepared && filter !== "all" ? (
            <Empty
              title={
                filter === "waiting"
                  ? "No pending links"
                  : "No links verified yet"
              }
              reset={() => show("prepared")}
              action="Show all pitches"
            />
          ) : prepared ? (
            <Empty
              title="No pitches prepared yet"
              body="Choose a target URL and prepare a pitch."
              reset={() => go("outreach")}
              action="View queue"
            />
          ) : (
            <Empty
              title="All pitches prepared"
              body="You can add another pitch from your deals."
              action="New pitch"
              reset={open}
            />
          ))}
      </Panel>
      {add && (
        <FormDialog
          title="New pitch"
          save="Add to queue"
          disabled={!dealId}
          onClose={close}
          onSave={() => {
            if (!dealId) return;
            change((d) => {
              d.custom!.pitches.unshift({ dealId, targetUrl });
            });
            setSearch("");
            close();
            go("outreach", true);
            toast.success("Added to pitch queue");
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
              <Field label="Target URL">
                <Pick
                  label="Target URL"
                  value={targetUrl}
                  items={targetUrls}
                  onChange={setTargetUrl}
                />
              </Field>
            </>
          ) : (
            <Item
              title="Every open deal has a pitch"
              description="Add a deal in OpenCRM to start another pitch."
              onClick={() => go("crm/deals")}
            />
          )}
        </FormDialog>
      )}
    </Page>
  );
}
export function Outreach({ route }: { route: Route }) {
  const s = useDemo();
  if (!s.custom) return <Builder />;
  if (route.page === "settings") return <Builder editing />;
  return <Queue key={route.page} route={route} />;
}
