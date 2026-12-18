import { useState } from "react";
import { PencilSimpleIcon, UserPlusIcon } from "@phosphor-icons/react";
import {
  SettingsSection,
  SettingsTab,
  SettingsSummary,
  SettingsList,
  SettingsRow,
} from "@/client/components/SettingsLayout";
import { RenameWorkspaceDialog } from "@/client/components/admin/RenameWorkspaceDialog";
import { UsersTable } from "@/client/components/admin/UsersTable";
import { GroupsTable } from "@/client/components/admin/GroupsTable";
import { GroupDialog } from "@/client/components/admin/GroupDialog";
import { Button } from "@/client/components/ui/button";
import { Badge } from "@/client/components/ui/badge";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectValue,
  SelectItem,
} from "@/client/components/ui/select";
import { Btn, GlassDialog, ConfirmAction } from "@/client/components/optic";
import { apps, uid, type AppId } from "../data/model";
import { useDemo } from "../store";
import { FormDialog, Field, field } from "../ui/shared";
import { Add, Choices, edit } from "./controls";
import { groupRow, memberRow } from "./adapters";
import { removeMember, type Member } from "./workspace";

export function General() {
  const s = useDemo(),
    w = s.workspace;
  const [renaming, setRenaming] = useState(false);
  const [reports, setReports] = useState(false);
  const rounded = (count: number) =>
    count < 10 ? count : 10 * Math.floor(count / 10);
  return (
    <SettingsTab>
      <SettingsSummary
        label="Workspace name"
        value={<span className="wrap-anywhere">{w.name}</span>}
        action={
          <Button variant="outline" onClick={() => setRenaming(true)}>
            <PencilSimpleIcon aria-hidden />
            Rename
          </Button>
        }
      />
      <SettingsSection
        title={
          <span className="flex items-center gap-2">
            Data sharing
            {w.reports ? (
              <Badge variant="success">On</Badge>
            ) : (
              <span className="o-ws-status">Off</span>
            )}
          </span>
        }
        hint="Share rounded daily usage counts with EveryApp. Reports exclude your domain, names, emails and app content."
        action={
          <Button
            variant="outline"
            onClick={() =>
              edit(
                w.reports ? "Disabled data sharing" : "Enabled data sharing",
                w.name,
                (d) => {
                  d.reports = !d.reports;
                },
                "Demo preference saved. No data is sent.",
              )
            }
          >
            {w.reports ? "Turn off" : "Turn on"}
          </Button>
        }
        padded
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-(--o-ink-2)">
            {w.reports
              ? "Daily reports are simulated in this browser."
              : "No reports are sent."}
          </p>
          <Button
            variant="outline"
            size="sm"
            aria-expanded={reports}
            onClick={() => setReports(!reports)}
          >
            {reports ? "Hide reports" : "View reports"}
          </Button>
        </div>
      </SettingsSection>
      {reports && (
        <SettingsSection
          level={3}
          title={w.reports ? "The next report" : "Report preview"}
          hint="Only these counts appear in the demo report."
        >
          <SettingsList label="Report fields">
            {[
              ["Installed apps", apps(s).length],
              [
                "Members",
                w.members.filter((m) => !m.pending && !m.inactive).length,
              ],
              ["Connected agents", w.agents.length],
              ["Linked accounts", w.accounts.filter((a) => a.linked).length],
            ].map(([name, n]) => (
              <SettingsRow
                key={name}
                name={name}
                action={
                  <span className="tabular-nums">{rounded(Number(n))}</span>
                }
              />
            ))}
          </SettingsList>
        </SettingsSection>
      )}
      {renaming && (
        <RenameWorkspaceDialog
          name={w.name}
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            edit(
              "Renamed workspace",
              name,
              (d) => {
                d.name = name.trim();
              },
              "Workspace renamed",
            );
            setRenaming(false);
          }}
        />
      )}
    </SettingsTab>
  );
}

const roles = [
  { value: "all", label: "All roles" },
  { value: "owner", label: "Owner" },
  { value: "admin", label: "Admin" },
  { value: "member", label: "Member" },
];
export function Members() {
  const { workspace: w } = useDemo();
  const [role, setRole] = useState("all");
  const [dialog, setDialog] = useState<{
    type: "invite" | "link" | "reset";
    id?: string;
  }>();
  const [error, setError] = useState("");
  const close = () => {
    setDialog(undefined);
    setError("");
  };
  const member = w.members.find((m) => m.id === dialog?.id);
  const update = (id: string, action: string, update: (m: Member) => void) => {
    const user = w.members.find((m) => m.id === id);
    if (user && id !== "ellis")
      edit(action, user.name, (d) => {
        const m = d.members.find((m) => m.id === id);
        if (m) update(m);
      });
  };
  const remove = (id: string, action: string) => {
    const m = w.members.find((m) => m.id === id);
    if (m) edit(action, m.email, (d) => removeMember(d, id));
  };
  const resetPreview = (id: string) => setDialog({ type: "reset", id });
  return (
    <SettingsTab>
      <SettingsSection
        title="People in this workspace"
        action={
          <>
            <Select
              items={roles}
              value={role}
              onValueChange={(next) => setRole(next ?? "all")}
            >
              <SelectTrigger aria-label="Filter members by role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {roles.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button onClick={() => setDialog({ type: "invite" })}>
              <UserPlusIcon data-icon="inline-start" />
              Invite member
            </Button>
          </>
        }
      >
        <UsersTable
          users={w.members
            .filter((m) => role === "all" || m.role === role)
            .map(memberRow)}
          isLoading={false}
          emailConfigured={false}
          canManageInvitations
          isOwner
          currentUserId="ellis"
          ownerCount={w.members.filter((m) => m.role === "owner").length}
          isPending={false}
          onSendPasswordResetEmail={resetPreview}
          onCreatePasswordResetLink={resetPreview}
          onCopyInvitationLink={(id) => setDialog({ type: "link", id })}
          onDelete={(id) => remove(id, "Deleted member")}
          onCancelInvitation={(id) => remove(id, "Canceled invitation")}
          onChangeRole={(id, role) =>
            update(id, "Changed role to " + role, (m) => {
              m.role = role;
            })
          }
          onDeactivate={(id) =>
            update(id, "Deactivated member", (m) => {
              m.inactive = true;
            })
          }
          onReactivate={(id) =>
            update(id, "Reactivated member", (m) => {
              m.inactive = false;
            })
          }
        />
      </SettingsSection>
      {dialog?.type === "invite" && (
        <FormDialog
          title="Invite member"
          save="Create invitation"
          description="Use a fictional address ending in .example. This invitation stays in the demo."
          onClose={close}
          onSave={(data) => {
            const email = field(data, "email").toLowerCase();
            if (!/^[^@\s]+@[^@\s]+\.example$/.test(email))
              return setError(
                "Use a made-up address like sam@finchandfern.example.",
              );
            if (w.members.some((m) => m.email === email))
              return setError(
                "That person already has access or an invitation.",
              );
            const role = field(data, "role") === "admin" ? "admin" : "member",
              id = uid();
            const name =
              email
                .split("@")[0]
                .replace(/[._+-]+/g, " ")
                .replace(/\b\w/g, (c) => c.toUpperCase())
                .trim() || "New member";
            edit(
              "Created invitation",
              email,
              (d) =>
                d.members.unshift({
                  id,
                  name,
                  email,
                  role,
                  joined: Date.now(),
                  pending: true,
                }),
              "Invitation created in this demo",
            );
            setRole("all");
            setError("");
            setDialog({ type: "link", id });
          }}
        >
          <Field label="Email">
            <input
              className="o-input"
              type="email"
              name="email"
              autoComplete="off"
              placeholder="sam@finchandfern.example"
              maxLength={90}
              autoFocus
              required
            />
          </Field>
          <Field label="Role">
            <select className="o-input" name="role">
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </Field>
          {error && (
            <p role="alert" className="demo-settings-error">
              {error}
            </p>
          )}
        </FormDialog>
      )}
      {member && dialog?.type === "link" && (
        <GlassDialog
          title="Invite link"
          onClose={close}
          description={
            "No email was sent. Preview what happens when " +
            member.email +
            " joins the workspace."
          }
          actions={
            <>
              <Btn variant="quiet" onClick={close}>
                Done
              </Btn>
              <Btn
                variant="primary"
                onClick={() => {
                  update(member.id, "Accepted invitation", (m) => {
                    m.pending = false;
                    m.joined = Date.now();
                  });
                  close();
                }}
              >
                Simulate joining
              </Btn>
            </>
          }
        >
          <code>finchandfern.example/invite/demo</code>
        </GlassDialog>
      )}
      {member && dialog?.type === "reset" && (
        <GlassDialog
          title="Password reset link"
          description={
            "This is a preview for " +
            member.name +
            ". No link is active and no email was sent."
          }
          onClose={close}
          actions={<Btn onClick={close}>Done</Btn>}
        >
          <code>finchandfern.example/reset/demo</code>
        </GlassDialog>
      )}
    </SettingsTab>
  );
}

export function Groups() {
  const s = useDemo(),
    w = s.workspace;
  const [dialog, setDialog] = useState<{
    type: "new" | "members" | "apps" | "edit" | "delete";
    id?: string;
  }>();
  const close = () => setDialog(undefined);
  const group = w.groups.find((g) => g.id === dialog?.id);
  const add = <Add onClick={() => setDialog({ type: "new" })}>New group</Add>;
  const members = dialog?.type === "members";
  return (
    <SettingsTab>
      <SettingsSection
        title="Groups"
        action={w.groups.length ? add : undefined}
      >
        <GroupsTable
          groups={w.groups.map(groupRow)}
          isLoading={false}
          createAction={add}
          onManageMembers={(g) => setDialog({ type: "members", id: g.id })}
          onManageApps={(g) => setDialog({ type: "apps", id: g.id })}
          onEdit={(g) => setDialog({ type: "edit", id: g.id })}
          onDelete={(g) => setDialog({ type: "delete", id: g.id })}
        />
      </SettingsSection>
      {(dialog?.type === "new" || (dialog?.type === "edit" && group)) && (
        <GroupDialog
          group={group ? groupRow(group) : null}
          onClose={close}
          onSubmit={async (values) => {
            const name = values.name.trim(),
              description = values.description?.trim() ?? "";
            if (
              w.groups.some(
                (g) =>
                  g.id !== group?.id &&
                  g.name.toLowerCase() === name.toLowerCase(),
              )
            )
              throw new Error("Choose a different group name.");
            edit(
              group ? "Edited group" : "Created group",
              name,
              (d) => {
                if (group) {
                  const current = d.groups.find((g) => g.id === group.id);
                  if (current) Object.assign(current, { name, description });
                } else
                  d.groups.push({
                    id: uid(),
                    name,
                    description,
                    members: [],
                    apps: [],
                    created: Date.now(),
                  });
              },
              group ? "Group updated" : "Group created",
            );
            close();
          }}
        />
      )}
      {group && (members || dialog?.type === "apps") && (
        <FormDialog
          title={(members ? "Members of " : "Apps for ") + group.name}
          description={
            members
              ? "Members inherit access to the apps assigned to this group."
              : "Everyone in the group gets access to the apps you select."
          }
          onClose={close}
          onSave={(data) => {
            const ids = data.getAll("selection").map(String);
            edit(
              members ? "Updated group members" : "Updated group apps",
              group.name,
              (d) => {
                const g = d.groups.find((g) => g.id === group.id);
                if (!g) return;
                if (members) g.members = ids;
                else g.apps = ids as AppId[];
              },
            );
            close();
          }}
        >
          <Choices
            title={members ? "Members" : "Apps"}
            items={
              members
                ? w.members
                    .filter((m) => !m.pending)
                    .map((m) => ({
                      id: m.id,
                      label: m.name,
                      note: m.email,
                      checked: group.members.includes(m.id),
                    }))
                : apps(s).map((a) => ({
                    id: a.id,
                    label: a.name,
                    checked: group.apps.includes(a.id),
                  }))
            }
          />
        </FormDialog>
      )}
      {group && dialog?.type === "delete" && (
        <ConfirmAction
          title={"Delete " + group.name + "?"}
          confirmLabel="Delete group"
          onClose={close}
          onConfirm={() => {
            edit(
              "Deleted group",
              group.name,
              (d) => {
                d.groups = d.groups.filter((g) => g.id !== group.id);
              },
              "Group deleted",
            );
            close();
          }}
        >
          Members lose any access they only had through this group.
        </ConfirmAction>
      )}
    </SettingsTab>
  );
}

// The Gateway's sign-in page is informational. Keep the same distinction
// between Details and Set up without offering credentials or shell commands.
export function SignIn() {
  const { workspace: w } = useDemo();
  const [selected, setSelected] = useState("");
  const on = w.signIn.includes(selected);
  return (
    <SettingsTab>
      <SettingsSection title="Sign-in">
        <SettingsList label="Ways to sign in">
          <SettingsRow
            name="Password"
            status={<span>On</span>}
            detail="Members can sign in with their email and password."
          />
          {[
            "Google",
            "Microsoft",
            "GitHub",
            "Apple",
            "Cloudflare",
            "OpenID Connect",
          ].map((name) => {
            const enabled = w.signIn.includes(name),
              action = enabled ? "Details" : "Set up";
            return (
              <SettingsRow
                key={name}
                name={"Continue with " + name}
                status={
                  <span className={enabled ? "" : "text-muted-foreground"}>
                    {enabled ? "On" : "Off"}
                  </span>
                }
                action={
                  <Button
                    variant={enabled ? "ghost" : "outline"}
                    size="sm"
                    aria-label={action + ": " + name}
                    onClick={() => setSelected(name)}
                  >
                    {action}
                  </Button>
                }
              />
            );
          })}
        </SettingsList>
      </SettingsSection>
      {selected && (
        <GlassDialog
          title={(on ? "Sign in with " : "Set up sign-in with ") + selected}
          description={
            on
              ? "This option is on for the fictional workspace."
              : "A workspace owner would set up " +
                selected +
                " outside this page."
          }
          onClose={() => setSelected("")}
          actions={<Btn onClick={() => setSelected("")}>Done</Btn>}
        >
          <dl className="demo-settings-info">
            <div>
              <dt>Sign-in option</dt>
              <dd>Continue with {selected}</dd>
            </div>
            <div>
              <dt>Demo redirect address</dt>
              <dd>
                finchandfern.example/sign-in/
                {selected.toLowerCase().replaceAll(" ", "-")}
              </dd>
            </div>
            <div>
              <dt>Provider settings</dt>
              <dd>{on ? "Configured in this demo" : "Not configured"}</dd>
            </div>
          </dl>
          <p className="demo-settings-note mt-4">
            This page is read-only. No credentials are needed to try the demo.
          </p>
        </GlassDialog>
      )}
    </SettingsTab>
  );
}
