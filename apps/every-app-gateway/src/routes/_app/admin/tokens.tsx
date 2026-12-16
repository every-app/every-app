import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQuery } from "@tanstack/react-query";
import { PlusIcon as Plus } from "@phosphor-icons/react";
import { toast } from "sonner";
import { adminAppsCollection } from "@/client/tanstack-db";
import { queryClient } from "@/client/tanstack-db";
import { ConfirmDialog } from "@/client/components/ConfirmDialog";
import { ErrorState } from "@/client/components/ErrorState";
import {
  SettingsSection,
  SettingsTab,
} from "@/client/components/SettingsLayout";
import { Button } from "@/client/components/ui/button";
import { UserTokensTable } from "@/client/components/admin/UserTokensTable";
import { CreateUserTokenModal } from "@/client/components/admin/CreateUserTokenModal";
import { UserTokenRevealModal } from "@/client/components/admin/UserTokenRevealModal";
import {
  createUserToken,
  listUserTokens,
  revokeUserToken,
} from "@/serverFunctions/userTokens";
import type { z } from "zod";
import type { createUserTokenSchema } from "@/schemas/user-token";
import type { UserAccessToken } from "@/types/user-token";

export const Route = createFileRoute("/_app/admin/tokens")({
  component: TokensPage,
});

function TokensPage() {
  const [showCreateUserTokenModal, setShowCreateUserTokenModal] =
    useState(false);
  const [revealedUserToken, setRevealedUserToken] = useState<string | null>(
    null,
  );
  const [revokingUserToken, setRevokingUserToken] =
    useState<UserAccessToken | null>(null);

  const { data: apps, isLoading: isAppsLoading } = useLiveQuery((q) =>
    q.from({ app: adminAppsCollection }),
  );

  const userTokensQuery = useQuery({
    queryKey: ["admin", "userTokens"],
    queryFn: () => listUserTokens(),
  });

  const createUserTokenMutation = useMutation({
    mutationFn: createUserToken,
    onSuccess: async (data) => {
      await queryClient.invalidateQueries({
        queryKey: ["admin", "userTokens"],
      });
      setRevealedUserToken(data.plaintext);
    },
  });

  const revokeUserTokenMutation = useMutation({
    mutationFn: revokeUserToken,
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["admin", "userTokens"],
      });
      toast.success("Token revoked");
      setRevokingUserToken(null);
    },
    onError: () => {
      toast.error("Failed to revoke the token");
    },
  });

  // A failure rejects, so the create dialog shows the error and stays open.
  const handleCreateUserToken = async (
    input: z.input<typeof createUserTokenSchema>,
  ) => {
    await createUserTokenMutation.mutateAsync({ data: input });
    setShowCreateUserTokenModal(false);
  };

  const createAction = (
    <Button
      onClick={() => setShowCreateUserTokenModal(true)}
      disabled={isAppsLoading}
    >
      <Plus data-icon="inline-start" />
      New token
    </Button>
  );
  const tokens = userTokensQuery.data?.tokens ?? [];

  return (
    <SettingsTab>
      {/* TODO: move to a member-accessible settings page (admin layout is owner/admin-gated) */}
      <SettingsSection
        title="Personal access tokens"
        hint="Let scripts and other tools access your apps on your behalf."
        // With no tokens yet the empty state carries "New token" instead.
        action={
          userTokensQuery.isLoading ||
          userTokensQuery.isError ||
          tokens.length > 0
            ? createAction
            : null
        }
      >
        <UserTokensTable
          tokens={tokens}
          createAction={createAction}
          isLoading={userTokensQuery.isLoading}
          error={
            userTokensQuery.isError ? (
              <ErrorState
                message="Couldn't load tokens."
                onRetry={() => void userTokensQuery.refetch()}
                isRetrying={userTokensQuery.isFetching}
              />
            ) : null
          }
          onRevoke={setRevokingUserToken}
          isRevoking={revokeUserTokenMutation.isPending}
        />
      </SettingsSection>

      {showCreateUserTokenModal ? (
        <CreateUserTokenModal
          onClose={() => setShowCreateUserTokenModal(false)}
          apps={apps ?? []}
          allowDeployKeys={userTokensQuery.data?.deployKeys ?? false}
          onCreate={handleCreateUserToken}
        />
      ) : null}

      {revealedUserToken ? (
        <UserTokenRevealModal
          token={revealedUserToken}
          onClose={() => setRevealedUserToken(null)}
        />
      ) : null}

      {revokingUserToken ? (
        <ConfirmDialog
          title={`Revoke “${revokingUserToken.name}”?`}
          confirmLabel="Revoke token"
          destructive
          pending={revokeUserTokenMutation.isPending}
          onClose={() => setRevokingUserToken(null)}
          onConfirm={() =>
            revokeUserTokenMutation.mutate({
              data: { tokenId: revokingUserToken.id },
            })
          }
        >
          Anything using it stops working.
        </ConfirmDialog>
      ) : null}
    </SettingsTab>
  );
}
