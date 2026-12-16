import { createFileRoute, Link } from "@tanstack/react-router";
import { byName } from "@/client/lib/naturalOrder";
import { useLiveQuery } from "@tanstack/react-db";
import { useMemo, useState } from "react";
import {
  DownloadSimpleIcon as Download,
  PlusIcon as Plus,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import {
  adminAppsCollection,
  refetchAppLists,
  useQueryFailed,
} from "@/client/tanstack-db";
import { AppSetupDialog } from "@/client/components/AppSetupDialog";
import { ErrorState } from "@/client/components/ErrorState";
import { McpAppDialog } from "@/client/components/McpAppDialog";
import {
  SettingsSection,
  SettingsTab,
} from "@/client/components/SettingsLayout";
import { AppsTable, McpAppsTable } from "@/client/components/admin/AppsTable";
import { EditAppModal } from "@/client/components/admin/EditAppModal";
import { DeleteAppModal } from "@/client/components/admin/DeleteAppModal";
import { ManageAppAccessModal } from "@/client/components/admin/ManageAppAccessModal";
import { McpAppEditDialog } from "@/client/components/admin/McpAppEditDialog";
import { AddAppDialog } from "@/client/components/onboarding/AddAppDialog";
import { AddMcpServerDialog } from "@/client/components/onboarding/AddMcpServer";
import { Button } from "@/client/components/ui/button";
import { useAppInstallAvailable } from "@/client/app-install";
import { getRuleErrorMessage } from "@/client/errors";
import { useSetupDialog } from "@/client/hooks/useSetupDialog";
import { isMcpApp, isRemoteMcpApp } from "@/client/lib/appStatus";
import { FIRST_SCREEN } from "@/client/lib/firstScreen";
import { MCP_APP_COPY } from "@/client/lib/mcpAppCopy";
import { removeMcpApp, setMcpAppStatus } from "@/serverFunctions/mcpApps";
import type { AppWithAccessCount } from "@/types/app";
import { authClient } from "@/client/auth-client";

export const Route = createFileRoute("/_app/admin/apps")({
  component: AppsPage,
});

/** Turn an MCP app off when it is on, on when it is off (the row menu). */
async function toggleMcpStatus(app: AppWithAccessCount) {
  const on = app.status === "active";
  try {
    await setMcpAppStatus({
      data: { id: app.id, status: on ? "disabled" : "active" },
    });
    await refetchAppLists();
    toast.success(
      on
        ? MCP_APP_COPY.menu.turnedOff(app.name)
        : MCP_APP_COPY.menu.turnedOn(app.name),
    );
  } catch (error) {
    toast.error(getRuleErrorMessage(error, MCP_APP_COPY.menu.statusFailed));
  }
}

function AppsPage() {
  const { data: activeMemberRole } = authClient.useActiveMemberRole();
  const isAdmin =
    activeMemberRole?.role === "owner" || activeMemberRole?.role === "admin";
  // Hosted deployer or a self-hosted Gateway with app installs on.
  const { data: canInstall } = useAppInstallAvailable(isAdmin);
  // Each dialog renders only while its app is set. The setters are stable, so
  // the table's columns are too.
  const [editingApp, setEditingApp] = useState<AppWithAccessCount | null>(null);
  const [deletingApp, setDeletingApp] = useState<AppWithAccessCount | null>(
    null,
  );
  const [accessApp, setAccessApp] = useState<AppWithAccessCount | null>(null);
  // The four apps and Build your own, once the home no longer shows them.
  const [addingApp, setAddingApp] = useState(false);
  const [addingMcpServer, setAddingMcpServer] = useState(false);
  const [mcpApp, setMcpApp] = useState<AppWithAccessCount | null>(null);

  const {
    data: apps,
    isError: isCollectionError,
    isLoading,
  } = useLiveQuery((q) => q.from({ app: adminAppsCollection }));
  // A failed fetch leaves the collection "ready" and empty: ask the query.
  const isError = isCollectionError || useQueryFailed(["admin", "apps"]);
  // In name order, numbers by value ("Tool 2" before "Tool 10").
  const pageApps = useMemo(
    () => byName(apps.filter((app) => !isMcpApp(app))),
    [apps],
  );
  const mcpApps = useMemo(
    () => byName(apps.filter((app) => isMcpApp(app))),
    [apps],
  );
  // The setup dialog's app, read from the live list: it closes by itself
  // once the app is ready. `openSetup` is stable, like the setters.
  const {
    app: setupApp,
    open: openSetup,
    close: closeSetup,
  } = useSetupDialog(apps, refetchAppLists);

  // The dialog waits for the removal and the lists that follow it. An MCP
  // app runs its own server function (the tombstone, with the snapshot and
  // what its server listed).
  const [removing, setRemoving] = useState(false);
  const confirmDelete = (app: AppWithAccessCount) => {
    if (!isMcpApp(app)) {
      setRemoving(true);
      void (async () => {
        try {
          await adminAppsCollection.delete(app.id).isPersisted.promise;
          setDeletingApp(null);
        } catch (error) {
          toast.error(getRuleErrorMessage(error, "Failed to delete the app"));
        } finally {
          setRemoving(false);
        }
      })();
      return;
    }
    setRemoving(true);
    void removeMcpApp({ data: { id: app.id } })
      .then(
        async ({ cleanup }) => {
          await refetchAppLists();
          toast.success(
            MCP_APP_COPY.menu.removed(app.name),
            cleanup?.state === "operator"
              ? {
                  description: MCP_APP_COPY.remove.operator(cleanup.provider),
                  duration: 15000,
                  closeButton: true,
                }
              : undefined,
          );
          setDeletingApp(null);
        },
        (error: unknown) =>
          toast.error(
            getRuleErrorMessage(error, MCP_APP_COPY.menu.removeFailed),
          ),
      )
      .finally(() => setRemoving(false));
  };

  // An error replaces the empty state, so the head keeps the button then.
  const hasApps = isLoading || isError || pageApps.length > 0;
  // One primary action on the page: this one, unless Install is.
  const addAppButton = (
    <Button
      variant={canInstall ? "outline" : "default"}
      aria-haspopup="dialog"
      onClick={() => setAddingApp(true)}
    >
      <Plus data-icon="inline-start" />
      {FIRST_SCREEN.addApp.button}
    </Button>
  );

  return (
    <SettingsTab>
      <SettingsSection
        title="Apps"
        action={
          <>
            {canInstall ? (
              <Button nativeButton={false} render={<Link to="/install" />}>
                <Download data-icon="inline-start" />
                Install app
              </Button>
            ) : null}
            {/* With no apps yet the empty state carries it instead. */}
            {hasApps ? addAppButton : null}
          </>
        }
      >
        <AppsTable
          apps={pageApps}
          isLoading={isLoading}
          error={
            isError ? (
              <ErrorState
                message="Couldn't load apps."
                onRetry={() => void adminAppsCollection.utils.refetch()}
              />
            ) : undefined
          }
          onSetup={openSetup}
          onManageAccess={setAccessApp}
          onEdit={setEditingApp}
          onDelete={setDeletingApp}
          addAction={addAppButton}
          isAdmin={isAdmin}
        />
      </SettingsSection>

      {/* The apps' load failure above stands for both tables. */}
      {isError ? null : (
        <SettingsSection
          title={MCP_APP_COPY.section.title}
          hint={MCP_APP_COPY.section.hint}
          action={
            <Button
              variant="outline"
              aria-haspopup="dialog"
              onClick={() => setAddingMcpServer(true)}
            >
              <Plus data-icon="inline-start" />
              {MCP_APP_COPY.section.add}
            </Button>
          }
        >
          <McpAppsTable
            apps={mcpApps}
            isLoading={isLoading}
            onSetup={openSetup}
            onUseMcp={setMcpApp}
            onManageAccess={setAccessApp}
            onEdit={setEditingApp}
            onDelete={setDeletingApp}
            onToggleMcpStatus={toggleMcpStatus}
            isAdmin={isAdmin}
          />
        </SettingsSection>
      )}

      {addingApp ? (
        <AddAppDialog canRun={isAdmin} onClose={() => setAddingApp(false)} />
      ) : null}

      {addingMcpServer ? (
        <AddMcpServerDialog
          onClose={() => setAddingMcpServer(false)}
          onAdded={refetchAppLists}
        />
      ) : null}

      {setupApp?.setup ? (
        <AppSetupDialog
          name={setupApp.name}
          hostname={setupApp.hostname}
          setup={setupApp.setup}
          // Another organization's shared app is listed, never set up here:
          // the dialog says who does, and leaves out what else could be set.
          canRun={!setupApp.readOnly}
          onClose={closeSetup}
        />
      ) : null}

      {mcpApp ? (
        <McpAppDialog
          name={mcpApp.name}
          appId={mcpApp.appId}
          role={activeMemberRole?.role}
          onClose={() => setMcpApp(null)}
        />
      ) : null}

      {editingApp ? (
        // A remote MCP server has its own dialog (its credential, status,
        // tools); every other app, a built-in MCP app included, the modal.
        isRemoteMcpApp(editingApp) ? (
          <McpAppEditDialog
            app={editingApp}
            onClose={() => setEditingApp(null)}
            onChanged={refetchAppLists}
          />
        ) : (
          <EditAppModal app={editingApp} onClose={() => setEditingApp(null)} />
        )
      ) : null}

      {isAdmin && deletingApp ? (
        <DeleteAppModal
          app={deletingApp}
          pending={removing}
          onClose={() => setDeletingApp(null)}
          onConfirm={() => confirmDelete(deletingApp)}
        />
      ) : null}

      {accessApp ? (
        <ManageAppAccessModal
          app={accessApp}
          onClose={() => setAccessApp(null)}
        />
      ) : null}
    </SettingsTab>
  );
}
