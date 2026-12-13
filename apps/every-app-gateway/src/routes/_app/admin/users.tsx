import { createFileRoute, Link } from "@tanstack/react-router";
import { useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  ArrowRightIcon,
  UserPlusIcon as UserPlus,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { adminUsersCollection, useQueryFailed } from "@/client/tanstack-db";
import {
  cancelInvitation,
  createPasswordResetLink,
  deactivateUser,
  getEmailStatus,
  getInvitationLink,
  reactivateUser,
  sendPasswordResetEmail,
  updateMemberRole,
} from "@/serverFunctions/admin";
import {
  LinkRevealModal,
  type RevealedLink,
} from "@/client/components/admin/LinkRevealModal";
import { InviteUserModal } from "@/client/components/admin/InviteUserModal";
import { UsersTable } from "@/client/components/admin/UsersTable";
import { ErrorState } from "@/client/components/ErrorState";
import {
  SettingsSection,
  SettingsTab,
} from "@/client/components/SettingsLayout";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/client/components/ui/select";
import { Button } from "@/client/components/ui/button";
import { getServerErrorMessage } from "@/client/errors";
import { useSession } from "@/client/hooks/useSession";
import { authClient } from "@/client/auth-client";

export const Route = createFileRoute("/_app/admin/users")({
  component: UsersPage,
});

const roles = [
  { value: "all", label: "All roles" },
  { value: "owner", label: "Owner" },
  { value: "admin", label: "Admin" },
  { value: "member", label: "Member" },
];

function UsersPage() {
  const [role, setRole] = useState("all");
  const { data: session } = useSession();
  const { data: activeMemberRole } = authClient.useActiveMemberRole();
  const isOwner = activeMemberRole?.role === "owner";
  const canManageInvitations =
    activeMemberRole?.role === "owner" || activeMemberRole?.role === "admin";
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [revealedLink, setRevealedLink] = useState<RevealedLink | null>(null);

  const {
    data: users,
    isLoading,
    isError: isCollectionError,
  } = useLiveQuery((q) => q.from({ user: adminUsersCollection }));
  // A failed fetch leaves the collection "ready" and empty: ask the query.
  const isError = isCollectionError || useQueryFailed(["admin", "users"]);
  // The row menus never offer to change the last owner (the server
  // refuses with LAST_OWNER); deactivated owners count, as on the server.
  const ownerCount = users.filter(
    (user) => user.status !== "pending" && user.role === "owner",
  ).length;

  const visibleUsers = useMemo(
    () =>
      role === "all"
        ? users
        : users.filter((user) =>
            (user.role || "member")
              .split(",")
              .some((name) => name.trim() === role),
          ),
    [users, role],
  );

  const emailStatus = useQuery({
    queryKey: ["admin", "emailStatus"],
    queryFn: () => getEmailStatus(),
  });
  const emailConfigured = emailStatus.data?.configured ?? true;

  const invitationLinkMutation = useMutation({
    mutationFn: (invitationId: string) =>
      getInvitationLink({ data: { invitationId } }),
    onSuccess: (result) => {
      setRevealedLink({
        title: "Invite link",
        description: `Send this link to ${result.email}.`,
        url: result.inviteUrl,
        expiresAt: result.expiresAt,
        restriction: `Only ${result.email} can use it.`,
      });
    },
    onError: (err) => {
      toast.error(getServerErrorMessage(err, "Failed to get invite link"));
    },
  });

  const resetLinkMutation = useMutation({
    mutationFn: (userId: string) =>
      createPasswordResetLink({ data: { userId } }),
    onSuccess: (result) => {
      setRevealedLink({
        title: "Password reset link",
        description: `Send this link to ${result.email}.`,
        url: result.url,
        expiresAt: result.expiresAt,
        restriction:
          "Anyone with it can set the password, so share it privately.",
      });
    },
    onError: (err) => {
      toast.error(
        getServerErrorMessage(err, "Failed to create password reset link"),
      );
    },
  });

  // UserActionsMenu confirms first. The collection deletes optimistically.
  const handleDeleteUser = (userId: string) => {
    adminUsersCollection.delete(userId);
  };

  const sendPasswordResetEmailMutation = useMutation({
    mutationFn: (userId: string) =>
      sendPasswordResetEmail({ data: { userId } }),
    onSuccess: () => {
      toast.success("Password reset email sent");
    },
    onError: (err) => {
      toast.error(
        getServerErrorMessage(err, "Failed to send password reset email"),
      );
    },
  });

  const cancelInvitationMutation = useMutation({
    mutationFn: (invitationId: string) =>
      cancelInvitation({ data: { invitationId } }),
    onSuccess: async () => {
      await adminUsersCollection.utils.refetch();
      toast.success("Invitation canceled");
    },
    onError: () => {
      toast.error("Failed to cancel invitation");
    },
  });

  const changeRoleMutation = useMutation({
    mutationFn: (input: {
      userId: string;
      role: "member" | "admin" | "owner";
    }) => updateMemberRole({ data: input }),
    onSuccess: async (_result, input) => {
      await adminUsersCollection.utils.refetch();
      toast.success(`Role changed to ${input.role}`);
    },
    onError: (err) => {
      toast.error(getServerErrorMessage(err, "Failed to change role"));
    },
  });

  const deactivateMutation = useMutation({
    mutationFn: (userId: string) => deactivateUser({ data: { userId } }),
    onSuccess: async () => {
      await adminUsersCollection.utils.refetch();
      toast.success("User deactivated");
    },
    onError: (err) => {
      toast.error(getServerErrorMessage(err, "Failed to deactivate user"));
    },
  });

  const reactivateMutation = useMutation({
    mutationFn: (userId: string) => reactivateUser({ data: { userId } }),
    onSuccess: async () => {
      await adminUsersCollection.utils.refetch();
      toast.success("User reactivated");
    },
    onError: (err) => {
      toast.error(getServerErrorMessage(err, "Failed to reactivate user"));
    },
  });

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
                {roles.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button onClick={() => setShowInviteModal(true)}>
              <UserPlus data-icon="inline-start" />
              Invite member
            </Button>
          </>
        }
      >
        <UsersTable
          users={visibleUsers}
          isLoading={isLoading && users.length === 0}
          error={
            isError ? (
              <ErrorState
                message="Couldn't load members."
                onRetry={() => void adminUsersCollection.utils.refetch()}
              />
            ) : undefined
          }
          emailConfigured={emailConfigured}
          onSendPasswordResetEmail={(userId) =>
            sendPasswordResetEmailMutation.mutate(userId)
          }
          onCreatePasswordResetLink={(userId) =>
            resetLinkMutation.mutate(userId)
          }
          onCopyInvitationLink={(invitationId) =>
            invitationLinkMutation.mutate(invitationId)
          }
          onDelete={handleDeleteUser}
          onCancelInvitation={(invitationId) =>
            cancelInvitationMutation.mutate(invitationId)
          }
          onChangeRole={(userId, role) =>
            changeRoleMutation.mutate({ userId, role })
          }
          onDeactivate={(userId) => deactivateMutation.mutate(userId)}
          onReactivate={(userId) => reactivateMutation.mutate(userId)}
          isPending={
            sendPasswordResetEmailMutation.isPending ||
            resetLinkMutation.isPending ||
            invitationLinkMutation.isPending ||
            cancelInvitationMutation.isPending ||
            changeRoleMutation.isPending ||
            deactivateMutation.isPending ||
            reactivateMutation.isPending
          }
          canManageInvitations={canManageInvitations}
          isOwner={isOwner}
          ownerCount={ownerCount}
          currentUserId={session?.user.id}
        />
      </SettingsSection>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        {!emailConfigured && (
          <p className="text-(--o-ink-2)">
            Share invite and password reset links until you{" "}
            <a
              className="underline underline-offset-2"
              href="https://everyapp.com/docs/people#send-email"
              target="_blank"
              rel="noreferrer"
            >
              set up email
            </a>
            .
          </p>
        )}
        <Link to="/admin/groups" className="o-gw-related-link ml-auto">
          Manage groups <ArrowRightIcon className="size-4" aria-hidden />
        </Link>
      </div>

      {showInviteModal ? (
        <InviteUserModal
          onClose={() => setShowInviteModal(false)}
          onSuccess={() => {
            setShowInviteModal(false);
            toast.success("Invitation email sent");
          }}
          onInvited={() => adminUsersCollection.utils.refetch()}
        />
      ) : null}

      <LinkRevealModal
        link={revealedLink}
        onClose={() => setRevealedLink(null)}
      />
    </SettingsTab>
  );
}
