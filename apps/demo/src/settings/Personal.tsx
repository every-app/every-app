import { useState } from "react";
import { toast } from "sonner";
import {
  EyeIcon,
  PlugsConnectedIcon,
  RobotIcon,
  DesktopIcon,
  SignOutIcon,
} from "@phosphor-icons/react";
import {
  accessSummary,
  connectionName,
  compareConnections,
} from "@/client/lib/oauthProviders";
import { ConnectedAccountSheet } from "@/client/components/ConnectedAccountSheet";
import { ConnectionApps } from "@/client/components/ConnectionApps";
import { ProviderTile } from "@/client/components/ProviderIcon";
import {
  SettingsSection,
  SettingsTab,
} from "@/client/components/SettingsLayout";
import { DateCell } from "@/client/components/table/DateCell";
import { Badge } from "@/client/components/ui/badge";
import { Btn, ConfirmAction, GlassDialog } from "@/client/components/optic";
import { UserTokensTable } from "@/client/components/admin/UserTokensTable";
import { CreateUserTokenModal } from "@/client/components/admin/CreateUserTokenModal";
import { apps, appInfo, owner, uid, type AppId } from "../data/model";
import { change, useDemo } from "../store";
import { go } from "../nav";
import { Detail, Name, Field, FormDialog, field } from "../ui/shared";
import { Add, edit, Menu, Records } from "./controls";
import {
  revokeConnectionAccess,
  setConnection,
  dayMs,
  type Permission,
} from "./workspace";
import { accountView, appRows, tokenRows } from "./adapters";

export function Accounts({ members = false }: { members?: boolean } = {}) {
  const s = useDemo(),
    w = s.workspace;
  const [selected, setSelected] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [remove, setRemove] = useState<AppId>();
  const close = () => {
    setSelected(undefined);
    setConfirm(false);
    setRemove(undefined);
  };
  const account = w.accounts.find((a) => a.id === selected);
  const person = w.members.find((m) => m.id === account?.user);
  const linked = w.accounts
    .filter((a) => members || a.user === "ellis")
    .map((account) => ({ account, view: accountView(s, account) }))
    .sort((a, b) => compareConnections(a.view, b.view));
  const selectedServer = w.mcp.find(
    (server) => server.id === account?.provider,
  );
  const appNames = (ids: AppId[]) =>
    ids.map((id) => appInfo(s, id).name).join(", ");
  const provider = w.providers.find((p) => p.id === account?.provider);
  function update(id: string, linked: boolean) {
    change((d) => setConnection(d.workspace, id, linked));
    toast.success(linked ? "Demo account connected" : "Account disconnected");
    close();
  }
  return (
    <SettingsTab>
      <SettingsSection
        title={members ? "Member accounts" : "Accounts used by your apps"}
        hint={
          members
            ? "Review accounts linked by everyone in this workspace. Only the person who linked an account can reconnect it."
            : undefined
        }
      >
        <Records
          noun="accounts"
          clickable
          headings={
            members
              ? ["Who", "Provider", "Apps", "Scopes", "Status", "Last used"]
              : ["Account", "Access", "Last used"]
          }
          rows={linked.map(({ account: a, view }) => {
            const name = connectionName(view);
            const summary = name.mcp ? accessSummary(view) : a.permissions;
            const user = w.members.find((m) => m.id === a.user)!;
            const provider =
              w.providers.find((p) => p.id === a.provider)?.name ?? "Google";
            const names = view.apps.map((item) => item.name).join(", ");
            const chips = <ConnectionApps apps={view.apps} />;
            const open = () => setSelected(a.id);
            const status = a.revokedApps?.length
              ? "Reconnect"
              : a.linked
                ? "Connected"
                : "Disconnected";
            const last = <DateCell value={a.last} />;
            const actions = (
              <Menu
                name={members ? user.name + "’s " + name.title : name.title}
                items={[
                  { label: "View details", run: open, icon: <EyeIcon /> },
                  ...(a.revokedApps?.length && a.user === "ellis"
                    ? [{ label: "Reconnect", run: open }]
                    : []),
                  ...(a.linked
                    ? [
                        {
                          label: "Disconnect",
                          danger: true,
                          icon: <PlugsConnectedIcon />,
                          run: () => {
                            open();
                            setConfirm(true);
                          },
                        },
                      ]
                    : a.user === "ellis"
                      ? [{ label: "Reconnect", run: open }]
                      : []),
                ]}
              />
            );
            return {
              id: a.id,
              open,
              actions,
              values: members
                ? [
                    user.name + " " + user.email,
                    provider,
                    names,
                    summary,
                    status,
                    a.last,
                  ]
                : [
                    name.title + " " + (name.subtitle ?? ""),
                    names + " " + summary + " " + status,
                    a.last,
                  ],
              cells: members
                ? [
                    <Name name={user.name} sub={user.email} avatar={false} />,
                    provider,
                    chips,
                    summary,
                    <Badge
                      variant={
                        a.revokedApps?.length
                          ? "warning"
                          : a.linked
                            ? "success"
                            : "state"
                      }
                    >
                      {status}
                    </Badge>,
                    last,
                  ]
                : [
                    <div className="flex min-w-0 items-center gap-3">
                      <ProviderTile id={name.mark} name={name.title} />
                      <Name
                        name={name.title}
                        sub={name.subtitle}
                        avatar={false}
                      />
                    </div>,
                    a.revokedApps?.length ? (
                      <Badge variant="warning">Reconnect</Badge>
                    ) : a.linked ? (
                      name.mcp ? (
                        summary
                      ) : (
                        chips
                      )
                    ) : (
                      <Badge variant="state">Disconnected</Badge>
                    ),
                    last,
                  ],
            };
          })}
        />
      </SettingsSection>
      {!members && w.composio && (
        <SettingsSection
          title="Composio"
          hint="Use one connection for accounts you’ve linked with Composio."
          action={
            <Btn
              onClick={() =>
                edit(
                  w.composioLinked
                    ? "Disconnected Composio"
                    : "Connected Composio",
                  owner.name,
                  (d) => {
                    d.composioLinked = !d.composioLinked;
                  },
                  "Demo connection updated",
                )
              }
            >
              {w.composioLinked ? "Disconnect" : "Connect Composio"}
            </Btn>
          }
        />
      )}
      {account &&
        person &&
        (remove ? (
          <ConfirmAction
            title={"Remove " + appInfo(s, remove).name + "’s access?"}
            confirmLabel="Remove access"
            onClose={close}
            onConfirm={() => {
              change((d) =>
                revokeConnectionAccess(d.workspace, account.id, remove),
              );
              close();
              toast.success("App access removed");
            }}
          >
            The app will lose access to {account.permissions} in this demo.
            Reconnect to restore access.
          </ConfirmAction>
        ) : !confirm && account.user === "ellis" && account.linked ? (
          <ConnectedAccountSheet
            account={accountView(s, account)}
            isReconnecting={false}
            onClose={close}
            onReconnect={() => {
              if (!provider?.ready) go("admin/providers");
              else update(account.id, true);
            }}
            onDisconnect={() => setConfirm(true)}
            onRemoveApp={({ app }) => {
              if (selectedServer) setConfirm(true);
              else setRemove(account.apps.find((id) => id === app.id));
            }}
          />
        ) : !confirm ? (
          <Detail
            title={selectedServer?.name ?? account.permissions}
            description={selectedServer ? "MCP server" : person.email}
            onClose={close}
            actions={
              account.linked ? (
                <Btn onClick={() => setConfirm(true)}>Disconnect</Btn>
              ) : account.user !== "ellis" ? undefined : provider?.ready ? (
                <Btn variant="primary" onClick={() => update(account.id, true)}>
                  Reconnect
                </Btn>
              ) : (
                <Btn onClick={() => go("admin/providers")}>
                  Set up {provider?.name}
                </Btn>
              )
            }
          >
            <section className="demo-stack">
              <dl className="demo-settings-info">
                <div>
                  <dt>Provider</dt>
                  <dd>{provider?.name}</dd>
                </div>
                <div>
                  <dt>Status</dt>
                  <dd>{account.linked ? "Connected" : "Disconnected"}</dd>
                </div>
                <div>
                  <dt>Used by</dt>
                  <dd>{selectedServer?.name ?? appNames(account.apps)}</dd>
                </div>
                <div>
                  <dt>Access</dt>
                  <dd>
                    {selectedServer
                      ? accessSummary(accountView(s, account))
                      : account.permissions === "Gmail"
                        ? "Read conversations and manage drafts."
                        : account.permissions === "Google Calendar"
                          ? "Read meeting titles, times and guests."
                          : "Read search queries, positions and clicks."}
                  </dd>
                </div>
                <div>
                  <dt>Last used</dt>
                  <dd>
                    <DateCell value={account.last} withTime />
                  </dd>
                </div>
              </dl>
              <p className="demo-settings-note">
                {account.user === "ellis"
                  ? "Changes affect this demo only. No real account is connected."
                  : "Only " + person.name + " can reconnect this account."}
              </p>
            </section>
          </Detail>
        ) : (
          <ConfirmAction
            title={
              "Disconnect " +
              (selectedServer?.name ?? account.permissions) +
              "?"
            }
            confirmLabel="Disconnect"
            onClose={close}
            onConfirm={() => update(account.id, false)}
          >
            {selectedServer
              ? "Your agents will lose access to this MCP server."
              : appNames(account.apps) +
                " will lose access to this account."}{" "}
            Existing demo records will stay in place.
          </ConfirmAction>
        ))}
    </SettingsTab>
  );
}

export function Agents() {
  const s = useDemo(),
    w = s.workspace;
  const [dialog, setDialog] = useState<string>();
  const agent = w.agents.find((a) => a.id === dialog);
  const close = () => setDialog(undefined);
  const add = <Add onClick={() => setDialog("add")}>Connect an agent</Add>;
  return (
    <SettingsTab>
      <SettingsSection
        title="Agents"
        hint="Claude, ChatGPT and other AI apps that use your apps through this Gateway."
        action={w.agents.length ? add : undefined}
      >
        <Records
          noun="agents"
          headings={["Agent", "Access", "Last used"]}
          empty="No agents connected"
          action={add}
          rows={w.agents.map((a) => {
            const names =
              a.apps === "all"
                ? "All apps"
                : a.apps.map((id) => appInfo(s, id).name).join(", ") ||
                  "No apps";
            const permission =
              a.access === "read" ? "Read only" : "Read and write";
            return {
              id: a.id,
              values: [a.name, names + " " + permission, a.last],
              cells: [
                <span className="demo-settings-row">
                  <RobotIcon />
                  {a.name}
                </span>,
                <>
                  {names}
                  <span className="demo-settings-muted"> · {permission}</span>
                </>,
                <DateCell value={a.last} />,
              ],
              actions: (
                <Menu
                  name={a.name}
                  items={[
                    {
                      label: "Revoke connection",
                      icon: <PlugsConnectedIcon />,
                      danger: true,
                      run: () => setDialog(a.id),
                    },
                  ]}
                />
              ),
            };
          })}
        />
      </SettingsSection>
      {agent && (
        <ConfirmAction
          title={"Revoke " + agent.name + "?"}
          confirmLabel="Revoke connection"
          onClose={close}
          onConfirm={() => {
            edit(
              "Revoked agent",
              agent.name,
              (w) => {
                w.agents = w.agents.filter((a) => a.id !== agent.id);
              },
              "Connection revoked",
            );
            close();
          }}
        >
          It loses access to your apps.
        </ConfirmAction>
      )}
      {dialog === "add" && (
        <FormDialog
          title="Connect an agent"
          description="Choose the apps an agent could use as Ellis. The demo won’t contact the agent or share any data."
          save="Connect agent"
          onClose={close}
          onSave={(data) => {
            const app = field(data, "app"),
              name = field(data, "agent");
            edit(
              "Connected agent",
              name,
              (w) => {
                w.agents = w.agents.filter((a) => a.name !== name);
                w.agents.unshift({
                  id: uid(),
                  name,
                  access: field(data, "access") as Permission,
                  apps: app === "all" ? "all" : [app as AppId],
                  last: Date.now(),
                });
              },
              "Demo agent connected",
            );
            close();
          }}
        >
          <Field label="Agent">
            <select name="agent" className="o-input">
              {["Claude Code", "Claude", "ChatGPT", "Codex"].map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </Field>
          <Field label="Apps">
            <select name="app" className="o-input">
              <option value="all">All apps</option>
              {apps(s).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Access">
            <select name="access" className="o-input">
              <option value="read">Read only</option>
              <option value="full">Read and write</option>
            </select>
          </Field>
        </FormDialog>
      )}
    </SettingsTab>
  );
}
export function Devices() {
  const s = useDemo();
  const [id, setId] = useState<string>();
  const device = s.workspace.devices.find((d) => d.id === id);
  const action = (
    <Btn
      onClick={() =>
        edit(
          "Connected device",
          "Every App for Mac",
          (w) => {
            w.devices = [
              {
                id: "mac",
                name: "Every App for Mac",
                app: "scribe",
                last: Date.now(),
              },
            ];
          },
          "Signed in to the demo device",
        )
      }
    >
      Sign in to demo Mac
    </Btn>
  );
  return (
    <SettingsTab>
      <SettingsSection title="Apps on your devices">
        <Records
          noun="apps"
          headings={["Device", "Opens", "Last used"]}
          empty="No apps on your devices"
          action={action}
          rows={s.workspace.devices.map((d) => {
            const app = appInfo(s, d.app).name;
            return {
              id: d.id,
              values: [d.name, app, d.last],
              cells: [
                <span className="demo-settings-row">
                  <DesktopIcon />
                  {d.name}
                </span>,
                app,
                <DateCell value={d.last} />,
              ],
              actions: (
                <Menu
                  name={d.name}
                  items={[
                    {
                      label: "Sign out",
                      icon: <SignOutIcon />,
                      danger: true,
                      run: () => setId(d.id),
                    },
                  ]}
                />
              ),
            };
          })}
        />
      </SettingsSection>
      {device && (
        <ConfirmAction
          title={"Sign " + device.name + " out?"}
          confirmLabel="Sign out"
          onClose={() => setId(undefined)}
          onConfirm={() => {
            edit(
              "Signed out device",
              device.name,
              (w) => {
                w.devices = w.devices.filter((d) => d.id !== id);
              },
              "Signed out",
            );
            setId(undefined);
          }}
        >
          You’ll sign in again on that device to use it. This browser demo stays
          open.
        </ConfirmAction>
      )}
    </SettingsTab>
  );
}

export function Tokens() {
  const s = useDemo();
  const [dialog, setDialog] = useState<string>();
  const close = () => setDialog(undefined);
  const token = s.workspace.tokens.find((t) => t.id === dialog);
  const add = <Add onClick={() => setDialog("new")}>New token</Add>;
  return (
    <SettingsTab>
      <SettingsSection
        title="Personal access tokens"
        hint="Let scripts and other tools access your apps on your behalf."
        action={s.workspace.tokens.length ? add : undefined}
      >
        <UserTokensTable
          tokens={tokenRows(s)}
          isLoading={false}
          isRevoking={false}
          onRevoke={(t) => setDialog(t.id)}
          createAction={add}
        />
      </SettingsSection>
      {dialog === "new" && (
        <CreateUserTokenModal
          apps={appRows(s).filter((app) => app.tier !== "provider")}
          onClose={close}
          onCreate={async ({ name, access, appId, expiresInDays }) => {
            if (access === "deploy") return;
            const created = Date.now();
            edit("Created demo token", name, (w) =>
              w.tokens.unshift({
                name,
                id: uid(),
                created,
                access,
                app: (appId ?? "all") as AppId | "all",
                expires: created + expiresInDays * dayMs,
              }),
            );
            setDialog("preview");
          }}
        />
      )}
      {dialog === "preview" && (
        <GlassDialog
          title="New personal access token"
          description={
            "This simulates a token for " +
            owner.name +
            ". No working credential was created."
          }
          onClose={close}
          actions={
            <Btn onClick={close} variant="primary">
              Done
            </Btn>
          }
        >
          <code>demo ••••••••</code>
        </GlassDialog>
      )}
      {token && (
        <ConfirmAction
          title={"Revoke “" + token.name + "”?"}
          confirmLabel="Revoke token"
          onClose={close}
          onConfirm={() => {
            edit(
              "Revoked token",
              token.name,
              (w) => {
                const item = w.tokens.find((t) => t.id === token.id);
                if (item) item.revoked = Date.now();
              },
              "Token revoked",
            );
            close();
          }}
        >
          Anything using this token will lose access to your apps.
        </ConfirmAction>
      )}
    </SettingsTab>
  );
}
