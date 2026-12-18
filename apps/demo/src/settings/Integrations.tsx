import { useState } from "react";
import {
  CopyIcon,
  GlobeIcon,
  KeyIcon,
  ListIcon,
  PlugsConnectedIcon,
  TrashIcon,
} from "@phosphor-icons/react";
import { ConnectionApps } from "@/client/components/ConnectionApps";
import { ProviderMark } from "@/client/components/ProviderIcon";
import { EventSubscriptionsTable } from "@/client/components/admin/EventSubscriptionsTable";
import {
  SettingsSection,
  SettingsTab,
  SettingsList,
  SettingsRow,
} from "@/client/components/SettingsLayout";
import { Badge } from "@/client/components/ui/badge";
import { Button } from "@/client/components/ui/button";
import { DateCell } from "@/client/components/table/DateCell";
import { Btn, ConfirmAction, GlassDialog } from "@/client/components/optic";
import type { EventSubscription } from "@/types/events";
import { appInfo, uid } from "../data/model";
import { useDemo } from "../store";
import { Detail, FormDialog, Field, field, Name } from "../ui/shared";
import { Add, edit, Menu, Records } from "./controls";
import { type Provider, type Subscription } from "./workspace";

const mark: Record<string, string> = {
  google: "google-workspace",
  microsoft: "microsoft-365",
  notion: "notion-oauth",
  github: "github-oauth",
  linear: "linear-oauth",
};
const rank = (p: Provider) => (p.ready ? 1 : p.apps.length || p.custom ? 0 : 2);
export function Providers() {
  const s = useDemo(),
    w = s.workspace;
  const [dialog, setDialog] = useState<{
    type:
      | "copy"
      | "new"
      | "setup"
      | "disconnect"
      | "remove"
      | "composio"
      | "about";
    id?: string;
  }>();
  const [error, setError] = useState("");
  const close = () => {
    setDialog(undefined);
    setError("");
  };
  const selected = w.providers.find((p) => p.id === dialog?.id);
  const kind = selected?.oauth ? "client" : "key";
  function providerApps(provider: Provider) {
    const list: { rowId: string; name: string }[] = provider.apps
      .filter((id) => !w.apps[id]?.removed)
      .map((rowId) => ({ rowId, name: appInfo(s, rowId).name }));
    const server = w.mcp.find((m) => m.id === provider.id);
    if (server) list.push({ rowId: server.id, name: server.name });
    return list;
  }
  const providers = [...w.providers].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      b.apps.length - a.apps.length ||
      a.name.localeCompare(b.name),
  );
  return (
    <SettingsTab>
      <SettingsSection
        title={
          <span className="flex items-center gap-2">
            Composio
            {w.composio ? (
              <Badge variant="success">On</Badge>
            ) : (
              <span className="o-ws-status">Off</span>
            )}
          </span>
        }
        hint={
          <>
            Gateway users can optionally use Composio to link their accounts.{" "}
            <button
              className="underline"
              onClick={() => setDialog({ type: "about" })}
            >
              How it works
            </button>
          </>
        }
        action={
          <Button
            variant="outline"
            onClick={() => setDialog({ type: "composio" })}
          >
            {w.composio ? "Turn off" : "Turn on"}
          </Button>
        }
      />
      <SettingsSection
        title="Providers"
        hint="Set up the outside services your apps use, like OpenAI or Google."
        action={
          <Add onClick={() => setDialog({ type: "new" })}>
            Add OAuth provider
          </Add>
        }
      >
        <Records
          noun="providers"
          headings={["Provider", "Apps", "Status"]}
          rows={providers.map((p) => {
            const list = providerApps(p);
            const status = p.ready
              ? "Ready"
              : list.length || p.custom
                ? "Needs setup"
                : "Not set";
            const kind = p.oauth ? "client" : "key";
            const setup = () => setDialog({ type: "setup", id: p.id });
            return {
              id: p.id,
              values: [
                p.name + " " + p.id,
                list.map((a) => a.name).join(" "),
                status,
              ],
              cells: [
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex size-5 shrink-0 items-center justify-center">
                    {p.custom || p.id === "dataforseo" || p.id === "context" ? (
                      <GlobeIcon className="size-4.5" aria-hidden />
                    ) : (
                      <ProviderMark
                        id={mark[p.id] ?? p.id}
                        className="size-4.5"
                      />
                    )}
                  </span>
                  <Name
                    name={p.name}
                    avatar={false}
                    sub={
                      p.oauth
                        ? "OAuth"
                        : p.id === "openrouter"
                          ? "AI default"
                          : "API key"
                    }
                  />
                </div>,
                list.length ? (
                  <ConnectionApps apps={list} />
                ) : (
                  <span className="text-muted-foreground">none</span>
                ),
                <div className="demo-settings-actions">
                  <Badge
                    variant={
                      p.ready
                        ? "success"
                        : status === "Needs setup"
                          ? "warning"
                          : "state"
                    }
                  >
                    {status}
                  </Badge>
                  {status === "Needs setup" && (
                    <Button variant="outline" size="sm" onClick={setup}>
                      Set up
                    </Button>
                  )}
                </div>,
              ],
              actions: (
                <Menu
                  name={p.name}
                  items={[
                    {
                      label: "Copy ID",
                      icon: <CopyIcon />,
                      run: () => setDialog({ type: "copy", id: p.id }),
                    },
                    {
                      label: (p.ready ? "Replace " : "Set ") + kind,
                      icon: <KeyIcon />,
                      run: setup,
                    },
                    ...(p.ready
                      ? [
                          {
                            label: "Remove " + kind,
                            icon: <PlugsConnectedIcon />,
                            run: () =>
                              setDialog({ type: "disconnect", id: p.id }),
                          },
                        ]
                      : []),
                    ...(p.custom
                      ? [
                          {
                            label: "Remove provider",
                            danger: true,
                            icon: <TrashIcon />,
                            run: () => setDialog({ type: "remove", id: p.id }),
                          },
                        ]
                      : []),
                  ]}
                />
              ),
            };
          })}
        />
      </SettingsSection>
      {dialog?.type === "new" && (
        <FormDialog
          title="Add OAuth provider"
          save="Add provider"
          onClose={close}
          description="Try a fictional provider. All connection details are simulated."
          onSave={(data) => {
            const name = field(data, "name");
            const id = name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "");
            if (!id || w.providers.some((p) => p.id === id))
              return setError("Choose a unique name using letters or numbers.");
            edit(
              "Added provider",
              name,
              (d) =>
                d.providers.push({
                  id,
                  name,
                  ready: false,
                  oauth: true,
                  custom: true,
                  apps: [],
                }),
              "Provider added",
            );
            setDialog({ type: "setup", id });
            setError("");
          }}
        >
          <Field label="Provider name">
            <input
              name="name"
              autoFocus
              className="o-input"
              maxLength={44}
              defaultValue="Roastery inventory"
              required
            />
          </Field>
          <Field label="Authorization URL">
            <input
              value="https://inventory.example/authorize"
              readOnly
              className="o-input"
            />
          </Field>
          <Field label="Token URL">
            <input
              value="https://inventory.example/token"
              readOnly
              className="o-input"
            />
          </Field>
          {error && (
            <p role="alert" className="demo-settings-error">
              {error}
            </p>
          )}
        </FormDialog>
      )}
      {dialog?.type === "copy" && selected && (
        <GlassDialog
          title={selected.name + " ID"}
          description="Copying is simulated. Your clipboard hasn’t changed."
          onClose={close}
          actions={<Btn onClick={close}>Done</Btn>}
        >
          <code>{selected.id}</code>
        </GlassDialog>
      )}
      {dialog?.type === "setup" && selected && (
        <GlassDialog
          title={
            (selected.ready ? "Replace " : "Set up ") +
            selected.name +
            " " +
            kind
          }
          description={
            "Use a simulated " +
            kind +
            " in this browser. No credentials are needed."
          }
          onClose={close}
          actions={
            <>
              <Btn onClick={close} variant="quiet">
                Cancel
              </Btn>
              <Btn
                variant="primary"
                onClick={() => {
                  edit(
                    selected.ready
                      ? "Replaced provider " + kind
                      : "Connected provider",
                    selected.name,
                    (d) => {
                      const p = d.providers.find((p) => p.id === selected.id);
                      if (p) p.ready = true;
                    },
                    "Demo provider ready",
                  );
                  close();
                }}
              >
                Use demo {kind}
              </Btn>
            </>
          }
        >
          <dl className="demo-settings-info">
            <div>
              <dt>Provider</dt>
              <dd>{selected.name}</dd>
            </div>
            {selected.oauth && (
              <div>
                <dt>Demo redirect address</dt>
                <dd>finchandfern.example/connect/{selected.id}/callback</dd>
              </div>
            )}
            <div>
              <dt>Used by</dt>
              <dd>
                {providerApps(selected)
                  .map((app) => app.name)
                  .join(", ") || "No apps yet"}
              </dd>
            </div>
          </dl>
        </GlassDialog>
      )}
      {dialog?.type === "disconnect" && selected && (
        <ConfirmAction
          title={"Remove the " + selected.name + " " + kind + "?"}
          confirmLabel={"Remove " + kind}
          onClose={close}
          onConfirm={() => {
            edit("Removed provider " + kind, selected.name, (d) => {
              const p = d.providers.find((p) => p.id === selected.id);
              if (p) p.ready = false;
            });
            close();
          }}
        >
          New connections stop until you set up the {kind} again. Your demo
          records stay in this browser.
        </ConfirmAction>
      )}
      {dialog?.type === "remove" && selected && (
        <ConfirmAction
          title={"Remove " + selected.name + "?"}
          confirmLabel="Remove provider"
          onClose={close}
          onConfirm={() => {
            edit("Removed provider", selected.name, (d) => {
              d.providers = d.providers.filter((p) => p.id !== selected.id);
            });
            close();
          }}
        >
          This removes the provider from your demo workspace.
        </ConfirmAction>
      )}
      {dialog?.type === "composio" && (
        <ConfirmAction
          title={w.composio ? "Turn off Composio?" : "Turn on Composio?"}
          confirmLabel={w.composio ? "Turn off" : "Turn on"}
          tone={w.composio ? "danger" : "default"}
          onClose={close}
          onConfirm={() => {
            edit(
              w.composio ? "Disabled Composio" : "Enabled Composio",
              w.name,
              (d) => {
                d.composio = !d.composio;
                d.composioLinked = false;
              },
              "Demo preference saved",
            );
            close();
          }}
        >
          {w.composio
            ? "This removes the simulated Composio connection."
            : "Members can try connecting through Composio in Linked accounts. No data leaves the demo."}
        </ConfirmAction>
      )}
      {dialog?.type === "about" && (
        <GlassDialog
          title="How Composio works"
          description="Members link their accounts through Composio and decide which apps can use them. This demo simulates the connection locally."
          onClose={close}
          actions={<Btn onClick={close}>Done</Btn>}
        />
      )}
    </SettingsTab>
  );
}

const events = [
  ["app.paused_cap", "Usage limit reached"],
  ["member.joined", "Member joined"],
  ["member.invited", "Member invited"],
  ["app.installed", "App installed"],
  ["provider.connected", "Provider connected"],
  ["*", "All events"],
];
function subscriptionRow(s: Subscription, created: number): EventSubscription {
  const email = s.channel === "Email";
  const at = new Date(s.created ?? created).toISOString();
  return {
    id: s.id,
    name: s.name,
    enabled: s.enabled,
    sink: email ? "email" : "webhook",
    events: [s.event],
    url: email ? null : "https://inventory.finchandfern.example/events",
    recipients: email ? "admins" : null,
    builtin: s.id === "caps" ? "cap_alerts" : null,
    description: null,
    createdAt: at,
    updatedAt: at,
    lastDeliveryAt: s.deliveries?.[0]
      ? new Date(s.deliveries[0]).toISOString()
      : null,
    lastDeliveryStatus: s.deliveries?.length ? "delivered" : null,
    consecutiveFailures: 0,
  };
}
export function Events() {
  const s = useDemo(),
    w = s.workspace;
  const [dialog, setDialog] = useState<{
    type: "new" | "edit" | "remove" | "deliveries";
    id?: string;
  }>();
  const close = () => setDialog(undefined);
  const selected = w.subscriptions.find((item) => item.id === dialog?.id);
  const deliveries = w.subscriptions
    .filter((item) => !selected || item.id === selected.id)
    .flatMap((item) =>
      (item.deliveries ?? []).map((time) => ({
        time,
        name: item.name,
        channel: item.channel,
      })),
    )
    .sort((a, b) => b.time - a.time);
  const add = (
    <Add onClick={() => setDialog({ type: "new" })}>Add subscription</Add>
  );
  function toggle(id: string, enabled: boolean) {
    const name = w.subscriptions.find((item) => item.id === id)?.name;
    if (name)
      edit(
        enabled ? "Enabled subscription" : "Disabled subscription",
        name,
        (d) => {
          const row = d.subscriptions.find((item) => item.id === id);
          if (row) row.enabled = enabled;
        },
      );
  }
  return (
    <SettingsTab>
      <SettingsSection
        title="Event subscriptions"
        hint="Send a webhook or email when something happens in this workspace."
        action={
          w.subscriptions.length ? (
            <>
              <Button
                variant="outline"
                onClick={() => setDialog({ type: "deliveries" })}
              >
                <ListIcon data-icon="inline-start" />
                Deliveries
              </Button>
              {add}
            </>
          ) : undefined
        }
      >
        <EventSubscriptionsTable
          subscriptions={w.subscriptions.map((item) =>
            subscriptionRow(item, s.created),
          )}
          isLoading={false}
          togglingId={null}
          testingId={null}
          addAction={add}
          onToggle={(item, enabled) => toggle(item.id, enabled)}
          onTest={(item) => {
            edit(
              "Simulated test delivery",
              item.name,
              (d) => {
                const row = d.subscriptions.find((r) => r.id === item.id);
                if (row)
                  row.deliveries = [
                    Date.now(),
                    ...(row.deliveries ?? []),
                  ].slice(0, 20);
              },
              "Test simulated. Nothing was sent.",
            );
            setDialog({ type: "deliveries", id: item.id });
          }}
          onDeliveries={(item) =>
            setDialog({ type: "deliveries", id: item.id })
          }
          onEdit={(item) => setDialog({ type: "edit", id: item.id })}
          onRemove={(item) => setDialog({ type: "remove", id: item.id })}
        />
      </SettingsSection>
      {(dialog?.type === "new" || (dialog?.type === "edit" && selected)) && (
        <FormDialog
          title={selected ? "Edit subscription" : "Add subscription"}
          description="Try a sample destination. No emails or webhooks leave this browser."
          save={selected ? "Save changes" : "Add subscription"}
          onClose={close}
          onSave={(data) => {
            const name = field(data, "name");
            if (!name) return;
            const values = {
              name,
              channel: field(data, "channel") as Subscription["channel"],
              event: field(data, "event"),
            };
            edit(
              selected ? "Edited subscription" : "Added subscription",
              name,
              (d) => {
                const current = d.subscriptions.find(
                  (item) => item.id === selected?.id,
                );
                if (current) Object.assign(current, values);
                else
                  d.subscriptions.push({
                    ...values,
                    id: uid(),
                    enabled: true,
                    created: Date.now(),
                  });
              },
            );
            close();
          }}
        >
          <Field label="Name">
            <input
              name="name"
              className="o-input"
              required
              pattern=".*\S.*"
              defaultValue={selected?.name ?? "New teammates"}
              maxLength={60}
            />
          </Field>
          <Field label="Target">
            <select
              name="channel"
              className="o-input"
              defaultValue={selected?.channel}
            >
              <option value="Email">Email owners and admins</option>
              <option value="Webhook">
                Webhook to inventory.finchandfern.example
              </option>
            </select>
          </Field>
          <Field label="Events">
            <select
              className="o-input"
              name="event"
              defaultValue={selected?.event ?? "member.joined"}
            >
              {events.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </FormDialog>
      )}
      {dialog?.type === "remove" && selected && (
        <ConfirmAction
          title={"Remove " + selected.name + "?"}
          confirmLabel={selected.id === "caps" ? "Disable" : "Remove"}
          onClose={close}
          onConfirm={() => {
            if (selected.id === "caps") toggle(selected.id, false);
            else
              edit("Removed subscription", selected.name, (d) => {
                d.subscriptions = d.subscriptions.filter(
                  (item) => item.id !== selected.id,
                );
              });
            close();
          }}
        >
          {selected.id === "caps"
            ? "This turns off the built-in cap alerts."
            : "This stops future demo deliveries."}
        </ConfirmAction>
      )}
      {dialog?.type === "deliveries" && (
        <Detail
          title="Deliveries"
          description={selected?.name ?? "All event subscriptions"}
          onClose={close}
        >
          <section className="demo-stack">
            <p className="demo-settings-note">
              Deliveries are simulated. Nothing leaves this browser.
            </p>
            {deliveries.length ? (
              <SettingsList label="Deliveries">
                {deliveries.map((d) => (
                  <SettingsRow
                    key={d.time}
                    name={d.name}
                    detail={
                      <>
                        {d.channel} · <DateCell value={d.time} withTime />
                      </>
                    }
                    status={<Badge variant="success">Simulated</Badge>}
                  />
                ))}
              </SettingsList>
            ) : (
              <p>
                No deliveries yet. Choose Send test in a subscription’s menu.
              </p>
            )}
          </section>
        </Detail>
      )}
    </SettingsTab>
  );
}
