import {
  createFileRoute,
  Outlet,
  Link,
  useChildMatches,
} from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { LockSimpleIcon, PencilSimpleIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { useSession } from "@/client/hooks/useSession";
import {
  ACTIVE_ORGANIZATION_QUERY_KEY,
  useActiveOrganization,
  type ActiveOrganization,
} from "@/client/hooks/useActiveOrganization";
import { authClient } from "@/client/auth-client";
import { UsageReportsNotice } from "@/client/components/admin/UsageReportsNotice";
import { RenameWorkspaceDialog } from "@/client/components/admin/RenameWorkspaceDialog";
import { SkeletonPage } from "@/client/components/SkeletonPresets";
import { ErrorState } from "@/client/components/ErrorState";
import { Panel, SectionMessage } from "@/client/components/optic";
import { Button } from "@/client/components/ui/button";
import { Page } from "@/client/components/PageHeader";
import { PageTabStrip } from "@/client/components/PageTabStrip";
import { renameOrganization } from "@/serverFunctions/organizations";

export const Route = createFileRoute("/_app/admin")({
  component: AdminLayout,
});

enum AdminTab {
  Users = "users",
  SignIn = "sign-in",
  Groups = "groups",
  Apps = "apps",
  Tokens = "tokens",
  Providers = "providers",
  Usage = "usage",
  Activity = "activity",
  Events = "events",
  UsageReports = "usage-reports",
}

const adminTabs = [
  { value: AdminTab.Users, label: "Users", to: "/admin/users" },
  {
    value: AdminTab.SignIn,
    label: "Sign-in",
    to: "/admin/sign-in",
  },
  {
    value: AdminTab.Groups,
    label: "Groups",
    to: "/admin/groups",
  },
  { value: AdminTab.Apps, label: "Apps", to: "/admin/apps" },
  {
    value: AdminTab.Tokens,
    label: "Tokens",
    to: "/admin/tokens",
  },
  {
    value: AdminTab.Providers,
    label: "Providers",
    to: "/admin/providers",
  },
  {
    value: AdminTab.Usage,
    label: "Usage",
    to: "/admin/usage",
  },
  {
    value: AdminTab.Activity,
    label: "Activity",
    to: "/admin/activity",
  },
  {
    value: AdminTab.Events,
    label: "Events",
    to: "/admin/events",
  },
  {
    value: AdminTab.UsageReports,
    label: "Usage reports",
    to: "/admin/usage-reports",
  },
] as const;

// One administration page; each tab has a URL and inherits the same access gate.
function AdminLayout() {
  // The page in the outlet below: its tab is the active one, so the tab and
  // the page change in the same render.
  const shownPath = useChildMatches({
    select: (matches) => matches[0]?.fullPath,
  });
  const queryClient = useQueryClient();
  const { data: session, isPending } = useSession();
  const {
    data: activeMemberRole,
    isPending: isRolePending,
    error: roleError,
    refetch: refetchRole,
  } = authClient.useActiveMemberRole();
  // The workspace's name for Rename; the same query the sidebar's switcher
  // reads, so a rename shows there at once.
  const { data: activeOrganization } = useActiveOrganization({
    enabled: Boolean(session?.user),
  });
  const [renaming, setRenaming] = useState(false);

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
      <Page title="Manage workspace">
        <ErrorState
          message="Couldn't check your role in this workspace."
          onRetry={() => void refetchRole()}
        />
      </Page>
    );
  }
  if (!session || !hasAdminAccess) {
    return (
      <Page title="Manage workspace">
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

  const activeTab =
    adminTabs.find((tab) => tab.to === shownPath)?.value ?? AdminTab.Users;

  return (
    <Page
      title="Manage workspace"
      actions={
        activeOrganization ? (
          <Button variant="outline" onClick={() => setRenaming(true)}>
            <PencilSimpleIcon aria-hidden />
            Rename
          </Button>
        ) : null
      }
      nav={
        <PageTabStrip
          label="Manage workspace"
          tabs={adminTabs}
          activeTab={activeTab}
        />
      }
    >
      {renaming && activeOrganization ? (
        <RenameWorkspaceDialog
          name={activeOrganization.name}
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            const renamed = await renameOrganization({ data: { name } });
            // The sidebar's switcher reads the gateway's query: seed it with
            // the name the server wrote, so it shows the instant the dialog
            // closes, then refetch to be sure.
            // The switcher's menu lists Better Auth's organizations,
            // refetched by notifying its $listOrg signal (what its own
            // /organization/update would do, were it open).
            queryClient.setQueryData<ActiveOrganization>(
              ACTIVE_ORGANIZATION_QUERY_KEY,
              (old) => (old ? { ...old, name: renamed.name } : old),
            );
            setRenaming(false);
            authClient.$store.notify("$listOrg");
            toast.success("Workspace renamed");
            await queryClient.invalidateQueries({
              queryKey: ACTIVE_ORGANIZATION_QUERY_KEY,
            });
          }}
        />
      ) : null}
      <UsageReportsNotice />
      <Outlet />
    </Page>
  );
}
