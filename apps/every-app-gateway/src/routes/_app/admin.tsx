import { createFileRoute, Link } from "@tanstack/react-router";
import { LockSimpleIcon } from "@phosphor-icons/react";
import { useSession } from "@/client/hooks/useSession";
import { authClient } from "@/client/auth-client";
import { SkeletonPage } from "@/client/components/SkeletonPresets";
import { ErrorState } from "@/client/components/ErrorState";
import { Panel, SectionMessage } from "@/client/components/optic";
import { Button } from "@/client/components/ui/button";
import { Page } from "@/client/components/PageHeader";
import { SettingsPage } from "@/client/components/SettingsPage";

export const Route = createFileRoute("/_app/admin")({
  component: AdminLayout,
});

function AdminLayout() {
  const { data: session, isPending } = useSession();
  const {
    data: activeMemberRole,
    isPending: isRolePending,
    error: roleError,
    refetch: refetchRole,
  } = authClient.useActiveMemberRole();
  // Show loading while checking session
  if (isPending || isRolePending) {
    return <SkeletonPage />;
  }

  const hasAdminAccess =
    activeMemberRole?.role === "owner" || activeMemberRole?.role === "admin";

  // A gate renders inside its page, under the page's title. A role that
  // couldn't be read is a failure to retry, not a refusal.
  if (session && roleError) {
    return (
      <Page title="Settings">
        <ErrorState
          message="Couldn't check your role in this workspace."
          onRetry={() => void refetchRole()}
        />
      </Page>
    );
  }
  if (!session || !hasAdminAccess) {
    return (
      <Page title="Settings">
        <Panel as="div">
          <SectionMessage
            size="page"
            icon={LockSimpleIcon}
            title="You don't have access to this page"
            actions={
              <Button nativeButton={false} render={<Link to="/" />}>
                Go home
              </Button>
            }
          >
            Only owners and admins can manage the workspace.
          </SectionMessage>
        </Panel>
      </Page>
    );
  }

  return <SettingsPage />;
}
