import { useState } from "react";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { RenameWorkspaceDialog } from "@/client/components/admin/RenameWorkspaceDialog";
import { Btn, GlassDialog } from "@/client/components/optic";
import { Row, Section } from "@/client/components/optic/workspace";
import { ProviderTile } from "@/client/components/ProviderIcon";
import { domain, owner, stages } from "../data/model";
import { rates, currencies } from "../data/preferences";
import { go, type Route } from "../nav";
import { change, setPreferences, useDemo } from "../store";
import { edit as editWorkspace } from "../settings/controls";
import { SettingSwitch, ThemeRow } from "../settings/AppSettings";
import { appConnected, connectApp, setConnection } from "../settings/workspace";
import { Tabs } from "../ui/Tabs";
import { field, Field, FormDialog, Pick } from "../ui/shared";
import type { Edit } from "./forms";
import { activeDeals } from "./records";

const tabs = [
  { path: "crm/settings", label: "Workspace" },
  { path: "crm/settings/connections", label: "Connections" },
  { path: "crm/settings/tracking", label: "Tracking" },
];

function Workspace({ edit }: { edit: Edit }) {
  const s = useDemo(),
    p = s.preferences.crm,
    w = s.workspace;
  const [dialog, setDialog] = useState<"rename" | "export">(),
    close = () => setDialog(undefined);
  const [expanded, expand] = useState(false);
  const set = (patch: Partial<typeof p>) => setPreferences("crm", patch);
  return (
    <>
      <Section title="Workspace">
        <Row label="Name" description={w.name}>
          <Btn onClick={() => setDialog("rename")}>Rename</Btn>
        </Row>
        <Row label="Domain" description={domain}>
          <span className="demo-tag">Demo domain</span>
        </Row>
        <SettingSwitch
          label="Deals"
          description="Track sales with amounts, close dates and a pipeline. Turning this off keeps your deals saved."
          checked={p.deals}
          onChange={(deals) => set({ deals })}
        />
        <ThemeRow />
      </Section>
      <Section title="Members">
        <Row
          label="Team access"
          description="Manage members and groups in Every App."
        >
          <Btn onClick={() => go("admin/users")}>Manage members</Btn>
        </Row>
      </Section>
      {p.deals && (
        <Section
          title="Currencies"
          actions={
            <Btn
              size="sm"
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              {expanded ? "Hide currencies" : p.currency + " · Edit"}
            </Btn>
          }
        >
          {expanded && (
            <>
              <Row
                label="Report totals in"
                description="This changes totals in Companies, Overview and Deals. Individual deals keep their original currency."
              >
                <Pick
                  label="Report totals in"
                  value={p.currency}
                  items={currencies}
                  onChange={(currency) => set({ currency })}
                />
              </Row>
              <Row
                label="Currencies in use"
                description="Fixed rates for the demo."
              >
                1 USD = {rates[p.currency]} {p.currency}
              </Row>
            </>
          )}
        </Section>
      )}
      <Section title="Data">
        <Row
          label="Delete archived records after"
          description="In the demo, archived contacts stay available until reset."
        >
          <Pick
            label="Delete archived records after"
            items={["Never", "30 days", "60 days", "90 days", "1 year"]}
            value={p.retention}
            onChange={(retention) => set({ retention })}
          />
        </Row>
        <Row
          label="Export all"
          description="Preview the records that would be included in your export."
        >
          <Btn onClick={() => setDialog("export")}>Preview export</Btn>
        </Row>
        <Row
          label="Archived contacts"
          description="Restore contacts with their deals and follow-ups."
        >
          <Btn onClick={() => go("crm/contacts?archived=yes")}>
            View archived
          </Btn>
        </Row>
      </Section>
      <Section title="Sales">
        <Row
          label="Contact lists"
          description="Group related contacts for quick access."
        >
          <Btn onClick={() => edit({ type: "list" })}>New list</Btn>
        </Row>
        {p.deals && (
          <Row
            label="Deal view"
            description="Use AI to show the next follow-up under each deal."
          >
            <Btn onClick={() => go("crm/deals?customize=tasks")}>
              Customize view
            </Btn>
          </Row>
        )}
        <Row
          label="Custom tools"
          description="Build a tool for sending and following up on coffee samples."
        >
          <Btn onClick={() => go(s.custom ? "samples/settings" : "build")}>
            {s.custom ? "Customize" : "Build with AI"}
          </Btn>
        </Row>
      </Section>
      {p.deals && (
        <Section title="Deal stages">
          {stages.map((stage) => (
            <Row key={stage} label={stage}>
              {activeDeals(s).filter((d) => d.stage === stage).length} deals
            </Row>
          ))}
        </Section>
      )}
      {dialog === "rename" && (
        <RenameWorkspaceDialog
          name={w.name}
          onClose={close}
          onSubmit={async (name) => {
            editWorkspace(
              "Renamed workspace",
              name,
              (d) => {
                d.name = name.trim();
              },
              "Workspace renamed",
            );
            close();
          }}
        />
      )}
      {dialog === "export" && (
        <GlassDialog
          title="Export preview"
          description="Fictional records in this browser. No file is sent or downloaded."
          onClose={close}
          actions={<Btn onClick={close}>Done</Btn>}
        >
          <div className="o-area-workspace">
            <Row label="Contacts">{s.contacts.length}</Row>
            <Row label="Deals">{s.deals.length}</Row>
            <Row label="Follow-ups">{s.tasks.length}</Row>
          </div>
        </GlassDialog>
      )}
    </>
  );
}

function Connections() {
  const s = useDemo(),
    w = s.workspace;
  return (
    <>
      <Section
        title="Email and calendar"
        description="Link a demo mailbox to show email and calendar activity on your contacts."
      >
        {["google", "microsoft"].map((id) => {
          const provider = w.providers.find((p) => p.id === id);
          if (!provider) return null;
          const key = "crm-" + id,
            linked = appConnected(w, key, "crm");
          return (
            <Row
              key={id}
              label={
                <span className="inline-flex items-center gap-2">
                  <ProviderTile
                    id={id === "google" ? "google-workspace" : "microsoft-365"}
                    name={provider.name}
                  />
                  {provider.name}
                </span>
              }
              description={
                <span className="block pl-9">
                  {linked
                    ? owner.email
                    : provider.ready
                      ? "Not connected"
                      : "Set up this provider in Every App first."}
                </span>
              }
            >
              <Btn
                onClick={() => {
                  if (!provider.ready && !linked) {
                    go("admin/providers");
                    return;
                  }
                  change(({ workspace: w }) => {
                    if (linked) setConnection(w, key, false);
                    else
                      connectApp(
                        w,
                        key,
                        id,
                        "crm",
                        provider.name + " email and calendar",
                      );
                  });
                  toast.success(
                    linked
                      ? "Demo mailbox disconnected"
                      : "Demo mailbox connected",
                  );
                }}
              >
                {linked
                  ? "Disconnect " + provider.name
                  : provider.ready
                    ? "Connect " + provider.name
                    : "Set up " + provider.name}
              </Btn>
            </Row>
          );
        })}
        <Row
          label="Member mailboxes"
          description="Review accounts across your workspace."
        >
          <Btn onClick={() => go("admin/member-accounts")}>View accounts</Btn>
        </Row>
      </Section>
      <Section title="AI clients">
        <Row
          label="Connected agents"
          description="Choose which agents can use this workspace."
        >
          <Btn onClick={() => go("connections/agents")}>Manage agents</Btn>
        </Row>
        <Row
          label="API tokens"
          description="Manage tokens used to access your apps."
        >
          <Btn onClick={() => go("admin/tokens")}>View API tokens</Btn>
        </Row>
      </Section>
    </>
  );
}
function Tracking() {
  const p = useDemo().preferences.crm;
  const [adding, add] = useState(false),
    [error, setError] = useState("");
  const set = (patch: Partial<typeof p>) => setPreferences("crm", patch);
  return (
    <>
      <Section
        title="Tracking script"
        description="Use sample visits to see how tracking works. This demo sets no cookies and makes no requests."
      >
        <Row
          label={domain}
          description={
            !p.tracking
              ? "Tracking paused"
              : p.verified
                ? "Verified on the demo website"
                : "Check your installation with a sample visit."
          }
        >
          <Btn
            disabled={!p.tracking}
            onClick={() => {
              set({ verified: true });
              toast.success("Sample page view received");
            }}
          >
            {p.verified ? "Check again" : "Verify installation"}
          </Btn>
        </Row>
        <SettingSwitch
          label="Pause tracking"
          checked={!p.tracking}
          onChange={(paused) => set({ tracking: !paused })}
        />
      </Section>
      <Section
        title="Allowed domains"
        actions={
          <Btn
            size="sm"
            onClick={() => {
              setError("");
              add(true);
            }}
          >
            Add domain
          </Btn>
        }
      >
        <Row label={domain}>Primary</Row>
        {p.otherDomains.map((name) => (
          <Row key={name} label={name}>
            <Btn
              onClick={() =>
                set({ otherDomains: p.otherDomains.filter((d) => d !== name) })
              }
            >
              Remove
            </Btn>
          </Row>
        ))}
      </Section>
      <Section title="Tracking rules">
        <SettingSwitch
          label="Automatic cross-domain linking"
          checked={p.crossDomain}
          onChange={(crossDomain) => set({ crossDomain })}
        />
        <SettingSwitch
          label="Limit tracking to the domains above"
          checked={p.limitDomains}
          onChange={(limitDomains) => set({ limitDomains })}
        />
      </Section>
      <Section title="Cookies">
        <SettingSwitch
          label="Limit cookies to subdomains"
          checked={p.subdomains}
          onChange={(subdomains) => set({ subdomains })}
        />
        <SettingSwitch
          label="Use secure cookies only"
          checked={p.secureCookies}
          onChange={(secureCookies) => set({ secureCookies })}
        />
        <SettingSwitch
          label="Honour Do Not Track"
          checked={p.dnt}
          onChange={(dnt) => set({ dnt })}
        />
        <Row label="Cookie lifetime">
          <Pick
            label="Cookie lifetime"
            items={["7 days", "30 days", "90 days", "1 year"]}
            value={p.cookieLife}
            onChange={(cookieLife) => set({ cookieLife })}
          />
        </Row>
      </Section>
      <Section title="Traffic sources">
        <Row
          label="Referral traffic"
          description="See which visits led to wholesale inquiries."
        >
          <Btn onClick={() => go("analytics/overview")}>Open analytics</Btn>
        </Row>
      </Section>
      {adding && (
        <FormDialog
          title="Add domain"
          save="Add domain"
          description="Use a fictional domain ending in .example."
          onClose={() => add(false)}
          onSave={(form) => {
            const name = field(form, "domain").toLowerCase();
            if (
              !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+example$/.test(name) ||
              [domain, ...p.otherDomains].includes(name)
            )
              return setError("Enter a new .example domain.");
            set({ otherDomains: [...p.otherDomains, name] });
            add(false);
          }}
        >
          <Field label="Domain">
            <input
              name="domain"
              className="o-input"
              placeholder="shop.finchandfern.example"
              autoFocus
              autoComplete="off"
              required
              maxLength={90}
            />
          </Field>
          {error && (
            <p role="alert" className="demo-settings-error">
              {error}
            </p>
          )}
        </FormDialog>
      )}
    </>
  );
}
export function CRMSettings({ route, edit }: { route: Route; edit: Edit }) {
  const tab = tabs.find((t) => t.path === route.path) ?? tabs[0];
  return (
    <Page
      key={tab.path}
      title="Settings"
      nav={<Tabs label="Settings" active={tab.path} tabs={tabs} />}
    >
      {route.id === "tracking" ? (
        <Tracking />
      ) : route.id === "connections" ? (
        <Connections />
      ) : (
        <Workspace edit={edit} />
      )}
    </Page>
  );
}
