import { useState } from "react";
import { DownloadSimpleIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { AppsTable, McpAppsTable } from "@/client/components/admin/AppsTable";
import {
  SettingsTab,
  SettingsSection,
} from "@/client/components/SettingsLayout";
import { Button } from "@/client/components/ui/button";
import { Btn, GlassDialog, ConfirmAction } from "@/client/components/optic";
import { MCP_APP_COPY } from "@/client/lib/mcpAppCopy";
import type { AppWithAccessCount } from "@/types/app";
import { useDemo, change } from "../store";
import { go } from "../nav";
import { type AppId } from "../data/model";
import { Field, FormDialog, field } from "../ui/shared";
import { mcpExample } from "./mcpExamples";
import { appRows } from "./adapters";
import { Add, Choices, edit } from "./controls";
import { appSettings, audit, removeApp, type Workspace } from "./workspace";

type Dialog = {
  type: "add" | "mcp" | "access" | "edit" | "remove" | "use";
  id?: string;
};
function preferences(w: Workspace, app: AppWithAccessCount) {
  return app.tier === "provider"
    ? w.mcp.find((server) => server.id === app.id)
    : appSettings(w, app.id as AppId);
}

export function Installed() {
  const s = useDemo(),
    w = s.workspace;
  const [dialog, setDialog] = useState<Dialog>();
  const [error, setError] = useState("");
  const close = () => {
    setDialog(undefined);
    setError("");
  };
  const rows = appRows(s),
    pages = rows.filter((r) => r.tier !== "provider"),
    servers = rows.filter((r) => r.tier === "provider");
  const app = rows.find((row) => row.id === dialog?.id);
  const mcp = app?.tier === "provider";
  const example = app && mcpExample(app.id);
  const disconnected =
    example &&
    !w.accounts.some(
      (a) => a.provider === example.id && a.user === "ellis" && a.linked,
    );
  const common = {
    isLoading: false,
    isAdmin: true,
    onSetup: () => go("admin/providers"),
    onManageAccess: (app: AppWithAccessCount) =>
      setDialog({ type: "access", id: app.id }),
    onEdit: (app: AppWithAccessCount) =>
      setDialog({ type: "edit", id: app.id }),
    onDelete: (app: AppWithAccessCount) =>
      setDialog({ type: "remove", id: app.id }),
  };
  const add = (
    <Add secondary onClick={() => setDialog({ type: "add" })}>
      Add app
    </Add>
  );
  const copy = MCP_APP_COPY.section;
  return (
    <SettingsTab>
      <SettingsSection
        title="Apps"
        action={
          <>
            <Button onClick={() => go("directory")}>
              <DownloadSimpleIcon data-icon="inline-start" />
              Install app
            </Button>
            {pages.length > 0 && add}
          </>
        }
      >
        <AppsTable apps={pages} addAction={add} {...common} />
      </SettingsSection>
      <SettingsSection
        title={copy.title}
        hint={copy.hint}
        action={
          <Add secondary onClick={() => setDialog({ type: "mcp" })}>
            {copy.add}
          </Add>
        }
      >
        <McpAppsTable
          apps={servers}
          {...common}
          onUseMcp={(row) => setDialog({ type: "use", id: row.id })}
          onToggleMcpStatus={(row) =>
            edit(
              row.status === "active" ? "Disabled MCP app" : "Enabled MCP app",
              row.name,
              (d) => {
                const server = d.mcp.find((r) => r.id === row.id);
                if (server) server.enabled = !server.enabled;
              },
            )
          }
        />
      </SettingsSection>
      {dialog?.type === "add" && (
        <GlassDialog
          title="Add an app"
          description="Choose an app from the directory or customize a tool for your team."
          onClose={close}
          closeButton
          actions={
            <>
              <Btn onClick={() => go("directory")}>App directory</Btn>
              <Btn
                variant="primary"
                onClick={() => go(s.custom ? "samples/settings" : "build")}
              >
                {s.custom ? "Customize " + s.custom.name : "Build your own"}
              </Btn>
            </>
          }
        />
      )}
      {dialog?.type === "mcp" && (
        <FormDialog
          title="Add an MCP server"
          description="Try giving your agents access to a fictional coffee inventory. The demo never connects to a server."
          save="Add server"
          onClose={close}
          onSave={(data) => {
            const name = field(data, "name");
            const id =
              "mcp-" +
              name
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "");
            if (
              id === "mcp-" ||
              rows.some(
                (r) =>
                  r.id === id || r.name.toLowerCase() === name.toLowerCase(),
              )
            )
              return setError("Choose a unique name using letters or numbers.");
            edit(
              "Added MCP server",
              name,
              (d) => d.mcp.push({ id, name, enabled: true }),
              "Demo server added",
            );
            close();
          }}
        >
          <Field label="URL">
            <input
              className="o-input"
              value="https://inventory.example/mcp"
              readOnly
            />
          </Field>
          <Field label="Name">
            <input
              className="o-input"
              name="name"
              defaultValue="Coffee inventory"
              maxLength={48}
              required
            />
          </Field>
          <Field label="Credential">
            <input className="o-input" value="None" readOnly />
          </Field>
          {error && (
            <p role="alert" className="demo-settings-error">
              {error}
            </p>
          )}
        </FormDialog>
      )}
      {app && dialog?.type === "use" && (
        <GlassDialog
          title={"Use " + app.name + " from your agent"}
          description={
            app.status !== "active"
              ? "Turn on this MCP app to make its tools available."
              : disconnected
                ? "Reconnect this account to use its tools."
                : "This example uses fictional data. No request leaves the demo."
          }
          onClose={close}
          actions={
            <>
              <Btn variant="quiet" onClick={close}>
                Done
              </Btn>
              {disconnected ? (
                <Btn onClick={() => go("connections/accounts")}>
                  Linked accounts
                </Btn>
              ) : (
                <Btn onClick={() => go("connections/agents")}>View agents</Btn>
              )}
            </>
          }
        >
          {app.status === "active" && !disconnected && (
            <div className="demo-stack">
              <b>
                {example?.question ??
                  "How many tasting packs can we send this week?"}
              </b>
              <p>
                {example?.answer ??
                  "There are 24 packs ready at the roastery. Six are reserved, leaving 18 available for cafés."}
              </p>
            </div>
          )}
        </GlassDialog>
      )}
      {app && dialog?.type === "access" && (
        <FormDialog
          title={"Manage access to " + app.name}
          description={
            app.everyone
              ? "Everyone can open this app. People checked here keep it if that’s turned off."
              : "Owners and admins can always open it."
          }
          onClose={close}
          onSave={(data) => {
            edit(
              "Changed app access",
              app.name,
              (d) => {
                const target = preferences(d, app);
                if (target)
                  target.members = data.getAll("selection").map(String);
              },
              "Access updated",
            );
            close();
          }}
        >
          <Choices
            title="Members"
            items={w.members
              .filter((m) => !m.inactive && !m.pending)
              .map((m) => {
                const groups = w.groups.filter(
                  (g) =>
                    g.members.includes(m.id) &&
                    g.apps.includes(app.id as AppId),
                );
                const grants = mcp
                  ? w.mcp.find((r) => r.id === app.id)?.members
                  : w.apps[app.id as AppId]?.members;
                const inherent = m.role !== "member";
                return {
                  id: m.id,
                  label: m.name,
                  checked: inherent || !!grants?.includes(m.id),
                  disabled: inherent,
                  note: inherent
                    ? m.role === "owner"
                      ? "Owner"
                      : "Admin"
                    : groups.length
                      ? "Access through " + groups.map((g) => g.name).join(", ")
                      : m.email,
                };
              })}
          />
          {app.everyone && (
            <p className="demo-settings-note">
              To restrict access, turn off “Available to everyone” in Edit app.
            </p>
          )}
        </FormDialog>
      )}
      {app && dialog?.type === "edit" && (
        <FormDialog
          title={mcp ? "Edit MCP app" : "Edit app"}
          save="Save changes"
          onClose={close}
          onSave={(data) => {
            const name = field(data, "name"),
              description = field(data, "description");
            if (
              !name ||
              rows.some(
                (row) =>
                  row.id !== app.id &&
                  row.name.toLowerCase() === name.toLowerCase(),
              )
            )
              return setError("Choose a unique app name.");
            change((d) => {
              const settings = preferences(d.workspace, app);
              if (!settings) return;
              if (app.id === "samples" && d.custom) d.custom.name = name;
              else settings.name = name;
              settings.description = description;
              settings.everyone = data.has("everyone");
              audit(d.workspace, "Edited app", name);
            });
            toast.success("App updated");
            close();
          }}
        >
          <Field label="App name">
            <input
              className="o-input"
              name="name"
              defaultValue={app.name}
              required
              maxLength={48}
            />
          </Field>
          <Field label="Description">
            <textarea
              className="o-input"
              name="description"
              rows={3}
              defaultValue={app.description}
              maxLength={180}
            />
          </Field>
          <Choices
            name="everyone"
            title="Access"
            items={[
              {
                id: "all",
                label: "Available to everyone",
                checked: app.everyone,
                note: "Include people who join this workspace later.",
              },
            ]}
          />
          {error && (
            <p role="alert" className="demo-settings-error">
              {error}
            </p>
          )}
        </FormDialog>
      )}
      {app && dialog?.type === "remove" && (
        <ConfirmAction
          title={(mcp ? "Remove " : "Delete ") + app.name + "?"}
          confirmLabel={mcp ? "Remove MCP app" : "Delete app"}
          onClose={close}
          onConfirm={() => {
            change((d) => {
              if (mcp) {
                d.workspace.accounts = d.workspace.accounts.filter(
                  (a) => a.provider !== app.id,
                );
                d.workspace.mcp = d.workspace.mcp.filter(
                  (server) => server.id !== app.id,
                );
              } else removeApp(d, app.id as AppId);
              audit(d.workspace, "Removed app", app.name);
            });
            toast.success("App removed");
            close();
          }}
        >
          {mcp
            ? "Your agents will lose access to this demo server."
            : app.id === "samples"
              ? "This deletes the sample queue and delivery history. Other apps keep their records."
              : "This removes the app for everyone in the demo. You can reinstall it with its saved data from the app directory."}
        </ConfirmAction>
      )}
    </SettingsTab>
  );
}
