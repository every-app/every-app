import { createFileRoute, useNavigate, Link } from "@tanstack/react-router";
import { useSession } from "@/client/hooks/useSession";
import { useState, useEffect, useRef } from "react";
import { z } from "zod";
import {
  GearSixIcon,
  MagnifyingGlassIcon,
  RowsIcon,
  SquaresFourIcon,
  XIcon,
} from "@phosphor-icons/react";
import { cn } from "cn";
import { PWAInstallModal } from "@/client/components/PWAInstallModal";
import { AppGallery } from "@/client/components/onboarding/AppGallery";
import { BuildYourOwnDialog } from "@/client/components/onboarding/BuildYourOwnDialog";
import { FeaturedAppDialog } from "@/client/components/onboarding/FeaturedAppDialog";
import {
  APP_LIST_PHONE_SURFACE,
  AppListItem,
  AppListItemSkeleton,
} from "@/client/components/AppListItem";
import { AppConnectionsDialog } from "@/client/components/AppConnectionsDialog";
import { AppSetupDialog } from "@/client/components/AppSetupDialog";
import { EmptyState } from "@/client/components/EmptyState";
import { ErrorState } from "@/client/components/ErrorState";
import { Seg } from "@/client/components/optic";
import { Page } from "@/client/components/PageHeader";
import { Button } from "@/client/components/ui/button";
import { Kbd } from "@/client/components/ui/kbd";
import { AppLibraryLayout, useAppLibrary } from "@/client/hooks/useAppLibrary";
import { useSetupDialog } from "@/client/hooks/useSetupDialog";
import { useSetupParam } from "@/client/hooks/useSetupParam";
import { useShortcutLabel } from "@/client/hooks/useShortcutLabel";
import type { FeaturedApp } from "@/client/lib/featuredApps";
import { FIRST_SCREEN } from "@/client/lib/firstScreen";
import { authClient } from "@/client/auth-client";
import { userAppsCollection } from "@/client/tanstack-db";

const searchSchema = z.object({
  pwa: z
    .union([z.boolean(), z.literal("true"), z.literal("false")])
    .transform((val) => val === true || val === "true")
    .optional()
    .catch(undefined),
  // The app id of a setup dialog to open: where the perimeter sends someone
  // who tried to open an app that needs setup, and the sidebar's pinned
  // apps link.
  setup: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/_app/")({
  validateSearch: searchSchema,
  component: App,
});

/** The launcher's list, from the server (not the query cache). */
function refetchApps() {
  return userAppsCollection.utils.refetch();
}

function App() {
  const session = useSession();
  const { pwa: pwaParam, setup: setupParam } = Route.useSearch();
  const [showPWAInstallModal, setShowPWAInstallModal] = useState(false);
  // The gallery's dialogs: one of the four apps, or Build your own.
  const [pickedApp, setPickedApp] = useState<FeaturedApp | null>(null);
  const [buildOpen, setBuildOpen] = useState(false);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const searchShortcut = useShortcutLabel("K");
  const navigate = useNavigate();
  const hasStrippedPwaParam = useRef(false);
  const { data: activeMemberRole, isPending: isMemberRolePending } =
    authClient.useActiveMemberRole();
  const userCanManageApps =
    activeMemberRole?.role === "owner" || activeMemberRole?.role === "admin";
  const { apps, isLoading, isError, pinnedIds, layout, togglePin, setLayout } =
    useAppLibrary();
  // The setup dialog's app, read from the live list: it closes by itself
  // once the app is ready.
  const {
    app: setupApp,
    open: openSetup,
    close: closeSetup,
  } = useSetupDialog(apps, refetchApps);

  useEffect(() => {
    if (
      !session.isPending &&
      session.data?.user &&
      !session.data.session.activeOrganizationId
    ) {
      void navigate({ to: "/organizations" });
    }
  }, [
    navigate,
    session.data?.session.activeOrganizationId,
    session.data?.user,
    session.isPending,
  ]);

  // One-shot params are stripped, so the launcher's home is "/".
  useEffect(() => {
    if (pwaParam && !hasStrippedPwaParam.current) {
      setShowPWAInstallModal(true);
      hasStrippedPwaParam.current = true;
      void navigate({ to: "/", search: {}, replace: true });
    }
  }, [pwaParam, navigate]);

  // `?setup=<appId>`: once the list is in, open that app's setup dialog if
  // it still needs setup, and strip the param either way.
  useSetupParam({
    setupParam,
    apps,
    loaded: !isLoading && !isError,
    open: openSetup,
    strip: () => void navigate({ to: "/", search: {}, replace: true }),
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  if (
    !session.isPending &&
    session.data?.user &&
    !session.data.session.activeOrganizationId
  )
    return null;

  const query = search.trim().toLocaleLowerCase();
  // Already pinned first, then by name.
  const visibleApps = apps.filter((app) =>
    `${app.name} ${app.description}`.toLocaleLowerCase().includes(query),
  );
  const gridClassName = cn(
    "grid gap-4",
    APP_LIST_PHONE_SURFACE,
    layout === AppLibraryLayout.Grid
      ? "md:grid-cols-2 xl:grid-cols-3"
      : "o-gw-list",
  );
  const manageAppsButton = (
    <Button
      variant="outline"
      nativeButton={false}
      render={<Link to="/admin/apps" />}
    >
      <GearSixIcon aria-hidden />
      Manage apps
    </Button>
  );

  return (
    <Page
      title={
        <>
          All apps
          {!isLoading && !isError && apps.length > 0 ? (
            // Everything this person can open, the sidebar's number too;
            // a search narrows the grid, not the count.
            <span className="o-gw-title-count">
              {apps.length}
              <span className="sr-only"> apps</span>
            </span>
          ) : null}
        </>
      }
      actions={
        userCanManageApps ? (
          <div className="hidden md:block">{manageAppsButton}</div>
        ) : null
      }
    >
      {isError ? <ErrorState message="Couldn't load apps." /> : null}

      {apps.length > 0 || (isLoading && !isError) ? (
        <>
          <div className="flex items-center gap-3">
            <label className="o-field o-gw-search">
              <MagnifyingGlassIcon aria-hidden />
              <input
                ref={searchRef}
                type="search"
                aria-label="Search your apps"
                placeholder="Search your apps…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setSearch("");
                    searchRef.current?.blur();
                  }
                }}
              />
              {!search && searchShortcut ? (
                <Kbd className="hidden md:inline-flex">{searchShortcut}</Kbd>
              ) : null}
              {search ? (
                <button
                  type="button"
                  className="o-ws-clear"
                  aria-label="Clear search"
                  onClick={() => {
                    setSearch("");
                    searchRef.current?.focus();
                  }}
                >
                  <XIcon aria-hidden />
                </button>
              ) : null}
            </label>
            <div className="ml-auto hidden md:block">
              <Seg
                label="Layout"
                value={layout}
                onChange={setLayout}
                options={[
                  {
                    value: AppLibraryLayout.Grid,
                    label: (
                      <>
                        <SquaresFourIcon aria-hidden />
                        <span className="sr-only">Grid view</span>
                      </>
                    ),
                  },
                  {
                    value: AppLibraryLayout.List,
                    label: (
                      <>
                        <RowsIcon aria-hidden />
                        <span className="sr-only">List view</span>
                      </>
                    ),
                  },
                ]}
              />
            </div>
          </div>
          {/* The count a screen reader hears as a search narrows the grid. */}
          <p role="status" className="sr-only">
            {query
              ? `${visibleApps.length} ${visibleApps.length === 1 ? "app" : "apps"} found`
              : ""}
          </p>
          <section
            aria-label={query ? "Search results" : "All apps"}
            aria-busy={isLoading}
          >
            {isLoading ? (
              <ul className={gridClassName} aria-label="Loading apps">
                {Array.from({ length: 3 }, (_, index) => (
                  <AppListItemSkeleton key={index} layout={layout} />
                ))}
              </ul>
            ) : visibleApps.length > 0 ? (
              <ul className={gridClassName}>
                {visibleApps.map((app) => (
                  <AppListItem
                    key={app.id}
                    app={app}
                    pinned={pinnedIds.has(app.id)}
                    onTogglePin={() => togglePin(app.id)}
                    onOpenSetup={() => openSetup(app)}
                    layout={layout}
                  />
                ))}
              </ul>
            ) : (
              <EmptyState
                kind="filtered"
                title="No apps found"
                action={
                  <Button variant="outline" onClick={() => setSearch("")}>
                    Clear search
                  </Button>
                }
              />
            )}
          </section>
        </>
      ) : null}

      {!isLoading && !isError && !isMemberRolePending && apps.length === 0 ? (
        // An owner or admin can install an app: the four apps and Build
        // your own. A member waits for one of them.
        userCanManageApps ? (
          <AppGallery
            onPickApp={setPickedApp}
            onBuild={() => setBuildOpen(true)}
          />
        ) : (
          <EmptyState
            icon={SquaresFourIcon}
            title={FIRST_SCREEN.empty.memberTitle}
            description={FIRST_SCREEN.empty.memberDescription}
          />
        )
      ) : null}
      <PWAInstallModal
        open={showPWAInstallModal}
        onClose={() => setShowPWAInstallModal(false)}
      />
      {pickedApp ? (
        <FeaturedAppDialog
          app={pickedApp}
          canRun={userCanManageApps}
          onClose={() => setPickedApp(null)}
        />
      ) : null}
      {buildOpen ? (
        <BuildYourOwnDialog onClose={() => setBuildOpen(false)} />
      ) : null}
      {/* The settings first: an account can't be connected until the
          provider's client is set. Then the viewer's own accounts. */}
      {setupApp?.setup && !setupApp.setup.ready ? (
        <AppSetupDialog
          name={setupApp.name}
          hostname={setupApp.hostname}
          setup={setupApp.setup}
          // An owner or admin runs the command for their own organization's
          // app; a shared app of another organization is the platform's to
          // set, optional settings included.
          canRun={
            userCanManageApps &&
            setupApp.organizationId ===
              session.data?.session.activeOrganizationId
          }
          onClose={closeSetup}
        />
      ) : setupApp ? (
        <AppConnectionsDialog
          name={setupApp.name}
          hostname={setupApp.hostname}
          connections={setupApp.connections}
          onClose={closeSetup}
        />
      ) : null}
    </Page>
  );
}
