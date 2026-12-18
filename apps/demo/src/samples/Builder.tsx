import { removeApp, audit } from "../settings/workspace";
import { useState } from "react";
import { ArrowLeftIcon, PackageIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { Btn, ConfirmAction, Panel, Switch } from "@/client/components/optic";
import { Row, Section } from "@/client/components/optic/workspace";
import { contactFor } from "../crm/records";
import { go } from "../nav";
import { change, useDemo } from "../store";
import { AppIcon } from "../ui/AppIcon";
import { Item, Pick } from "../ui/shared";
import {
  defaultRules,
  initialQueue,
  install,
  roasts,
  type Rules,
} from "./workflow";

function request(rules: Rules) {
  const { name, roast, days, autoTask, autoDraft } = rules;
  const follow =
    "remind me to follow up in " + days + " " + (days === 1 ? "day" : "days");
  const draft = "write an email for me to review";
  const actions = [autoTask && follow, autoDraft && draft].filter(Boolean);
  return (
    "Build a tracker called " +
    (name.trim() || "Sample desk") +
    " for our coffee samples. Start with open wholesale deals in OpenCRM. Use " +
    roast +
    " as the default. When we mark a sample sent, add a note to the deal’s contact" +
    (actions.length ? ", " + actions.join(" and ") : "") +
    "."
  );
}

function RulesEditor({
  rules,
  onChange,
}: {
  rules: Rules;
  onChange: (patch: Partial<Rules>) => void;
}) {
  return (
    <Section title="Customize the request">
      <Row label="App name" htmlFor="tool-name">
        <input
          id="tool-name"
          className="o-input"
          data-shortcut="name"
          required
          maxLength={30}
          value={rules.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
      </Row>
      <Row label="Default sample">
        <Pick
          label="Default sample"
          value={rules.roast}
          items={roasts}
          onChange={(roast) => onChange({ roast })}
        />
      </Row>
      <Row label="Add a follow-up in OpenCRM">
        <Switch
          aria-label="Add a follow-up in OpenCRM"
          checked={rules.autoTask}
          onCheckedChange={(autoTask) => onChange({ autoTask })}
        />
      </Row>
      {rules.autoTask && (
        <Row label="Follow up after">
          <Pick
            label="Follow up after"
            value={String(rules.days)}
            items={[1, 2, 3, 5, 7, 10, 14].map((n) => ({
              value: String(n),
              label: n + " " + (n === 1 ? "day" : "days"),
            }))}
            onChange={(days) => onChange({ days: Number(days) })}
          />
        </Row>
      )}
      <Row
        label="Prepare a draft in OpenMail"
        description="You review it before sending."
      >
        <Switch
          aria-label="Prepare a draft in OpenMail"
          checked={rules.autoDraft}
          onCheckedChange={(autoDraft) => onChange({ autoDraft })}
        />
      </Row>
    </Section>
  );
}
function Existing() {
  const s = useDemo();
  return (
    <Page title={s.custom!.name}>
      <Panel>
        <Item
          title="Your sample tracker is ready"
          description="Open it to start packing coffee or change the way your team follows up."
          lead={<PackageIcon />}
          onClick={() => go("samples")}
        />
      </Panel>
      <div className="demo-actions">
        <Btn onClick={() => go("samples/settings")}>Customize</Btn>
      </div>
    </Page>
  );
}

export function Builder({ editing = false }: { editing?: boolean }) {
  const s = useDemo();
  const [rules, setRules] = useState<Rules>(s.custom ?? defaultRules);
  const [preview, setPreview] = useState(false);
  const [remove, setRemove] = useState(false);
  const queue = initialQueue(s, rules.roast);
  if (!editing && s.custom) return <Existing />;
  const name = rules.name.trim();
  const apply = () => {
    if (!name) return;
    const next = { ...rules, name };
    change((d) => {
      if (editing && d.custom)
        Object.assign(d.custom, { ...next, samples: d.custom.samples });
      else install(d, next);
    });
    go("samples", true);
    if (editing) toast.success("Customization saved");
  };
  if (preview)
    return (
      <Page
        key="preview"
        title="Preview your app"
        description="This preview uses your current OpenCRM deals. Add it to the workspace to start marking samples sent."
        actions={
          <>
            <Btn icon={<ArrowLeftIcon />} onClick={() => setPreview(false)}>
              Edit request
            </Btn>
            <Btn variant="primary" onClick={apply}>
              Add to workspace
            </Btn>
          </>
        }
      >
        <Section
          title={
            <span className="demo-preview-title">
              <AppIcon id="samples" />
              <span>
                {name} <span className="o-count">{queue.length}</span>
              </span>
            </span>
          }
          description={<span className="demo-preview-sub">Ready to pack</span>}
          flush
        >
          {queue.slice(0, 4).map((t) => {
            const deal = s.deals.find((d) => d.id === t.dealId)!;
            const c = contactFor(s, deal.contactId);
            return (
              <Item
                key={deal.id}
                title={c.company}
                description={c.name + " · " + deal.name}
                meta={t.roast}
              />
            );
          })}
          {queue.length > 4 ? (
            <p className="demo-hint demo-pad">
              And {queue.length - 4} more wholesale deals
            </p>
          ) : !queue.length ? (
            <p className="demo-hint demo-pad">
              Your queue is empty. You can add requests from other deals once
              you’ve added the app.
            </p>
          ) : null}
        </Section>
        <Section title="When you mark a sample sent" flush>
          <Item
            lead={<AppIcon id="crm" />}
            title="OpenCRM"
            description={
              "Add a note" +
              (rules.autoTask
                ? " and schedule a follow-up " +
                  rules.days +
                  " " +
                  (rules.days === 1 ? "day" : "days") +
                  " later."
                : ".")
            }
          />
          {rules.autoDraft && (
            <Item
              lead={<AppIcon id="mail" />}
              title="OpenMail"
              description="Prepare an email to the contact and save it in Drafts."
            />
          )}
        </Section>
      </Page>
    );
  return (
    <Page
      key="rules"
      title={editing ? "Customize " + s.custom?.name : "Build your own app"}
      description={
        editing
          ? "Changes apply to new requests and future deliveries."
          : "Ask an AI coding agent to track samples for the cafés trying your coffee."
      }
    >
      <div className="demo-pair demo-builder">
        <RulesEditor
          rules={rules}
          onChange={(patch) => setRules((r) => ({ ...r, ...patch }))}
        />
        <Section
          title="Your request"
          description="Simulated AI"
          actions={
            <Btn
              variant="primary"
              disabled={!name}
              onClick={() => (editing ? apply() : setPreview(true))}
            >
              {editing ? "Save changes" : "Build app"}
            </Btn>
          }
        >
          <p className="demo-prompt" aria-live="polite">
            {request(rules)}
          </p>
          <div className="demo-tools">
            <span className="demo-hint">
              {editing
                ? "Existing samples keep their original roasts."
                : "You’ll preview the tracker before adding it."}
            </span>
            <Btn variant="quiet" onClick={() => go(editing ? "samples" : "")}>
              Cancel
            </Btn>
          </div>
        </Section>
      </div>
      {editing && (
        <Section title="Remove app">
          <Row
            label="Remove from this workspace"
            description="Keep any notes, follow-ups and drafts it created."
          >
            <Btn onClick={() => setRemove(true)}>Remove app</Btn>
          </Row>
        </Section>
      )}
      {remove && (
        <ConfirmAction
          title={"Remove “" + s.custom?.name + "”?"}
          confirmLabel="Remove app"
          onClose={() => setRemove(false)}
          onConfirm={() => {
            change((d) => {
              audit(
                d.workspace,
                "Removed app",
                d.custom?.name ?? "Sample desk",
              );
              removeApp(d, "samples");
            });
            go("", true);
            toast("App removed");
          }}
        >
          This will delete the sample queue and its delivery history. Your other
          apps keep their records.
        </ConfirmAction>
      )}
    </Page>
  );
}
