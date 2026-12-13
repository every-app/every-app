import { useMatches } from "@tanstack/react-router";
import type { LinkOptions } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { ComponentType } from "react";
import {
  ArrowUpRightIcon,
  CalendarBlankIcon,
  CompassIcon,
  GearSixIcon,
  PlugsConnectedIcon,
  SquaresFourIcon,
  UserIcon,
  XIcon,
} from "@phosphor-icons/react";
import { authClient } from "@/client/auth-client";
import { signOutAndForget } from "@/client/sign-out";
import { useSession } from "@/client/hooks/useSession";
import { useAppLibrary } from "@/client/hooks/useAppLibrary";
import { AppIcon } from "@/client/components/AppIcon";
import { preconnectTo } from "@/client/lib/appLaunchPrefetch";
import { appNeedsSetup, appStatus } from "@/client/lib/appStatus";
import {
  ACCESS_SIGN_OUT_PATH,
  connectErrorPath,
  connectableProviders,
  useSignInMethods,
} from "@/client/sign-in-methods";
import { BrandLink } from "@/client/components/BrandLink";
import { NavLink } from "@/client/components/NavLink";
import { BuildStamp } from "@/client/components/BuildStamp";
import { OrganizationSwitcher } from "@/client/components/OrganizationSwitcher";
import { ThemePreferenceRadio } from "@/client/components/ThemePreferenceMenuItems";
import { Button } from "@/client/components/ui/button";
import { SheetClose } from "@/client/components/ui/sheet";
import {
  Sidebar as UiSidebar,
  SidebarContent,
  SidebarFooter as UiSidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  useSidebar,
} from "@/client/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/client/components/ui/dropdown-menu";

const DOCS_URL = "https://everyapp.com/docs";
const DISCORD_URL = "https://discord.gg/c9uGs3cFXr";
const BEN_CALENDAR_URL = "https://calendar.app.google/HTtTFRqThU3biFvP8";

// Optic draws the rows (`optic.css`, Sidebar): 32px, the current page a flat
// fill with its icon in the accent; on a touch screen they are 40px tall
// (`optic/gateway.css`).
const navButtonClass = "relative";

function SidebarNavLink({
  icon: Icon,
  label,
  to,
  exact = false,
  count,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  to: LinkOptions["to"];
  /** Lit only on `to` itself, not on the pages under it. */
  exact?: boolean;
  count?: number;
}) {
  const { setOpenMobile } = useSidebar();
  // Lit for the page that is rendered, so it changes in the same render.
  const isActive = useMatches({
    select: (matches) =>
      exact
        ? matches.at(-1)?.fullPath === to
        : matches.some((match) => match.fullPath === to),
  });
  return (
    <SidebarMenuItem>
      <NavLink to={to} current={isActive} onClick={() => setOpenMobile(false)}>
        <SidebarMenuButton
          render={<span />}
          isActive={isActive}
          className={navButtonClass}
        >
          <Icon className="size-4" />
          <span className="truncate">{label}</span>
          {count !== undefined ? (
            <span className="o-gw-nav-count">{count}</span>
          ) : null}
        </SidebarMenuButton>
      </NavLink>
    </SidebarMenuItem>
  );
}

export function Sidebar() {
  const { data: session } = useSession();
  const { isMobile, setOpenMobile } = useSidebar();
  const signedIn = Boolean(session?.user);
  const { apps, pinnedApps, isLoading, isError } = useAppLibrary();
  // Same check as the admin layout's gate.
  const { data: activeMemberRole } = authClient.useActiveMemberRole();
  const canManageOrganizationApps =
    activeMemberRole?.role === "owner" || activeMemberRole?.role === "admin";
  return (
    <UiSidebar variant="inset" collapsible="offcanvas" className="md:!p-0">
      {/* As OpenSEO's: the brand, then the workspace switcher. The top inset
        keeps the header clear of the status bar in the installed app, where
        the page runs under it. */}
      <SidebarHeader className="gap-0 px-2 pb-1 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)]">
        {isMobile ? (
          <div className="flex items-center justify-between pb-3 pt-0.5">
            <BrandLink
              onClick={() => setOpenMobile(false)}
              className="o-brand o-brand-sm px-2"
            />
            <SheetClose
              render={
                <Button variant="ghost" size="icon-sm" className="-my-3" />
              }
            >
              <XIcon />
              <span className="sr-only">Close</span>
            </SheetClose>
          </div>
        ) : (
          <BrandLink
            onClick={() => setOpenMobile(false)}
            className="o-brand o-brand-sm px-2 pb-3 pt-0.5"
          />
        )}
        <OrganizationSwitcher
          signedIn={signedIn}
          canManage={canManageOrganizationApps}
          onCloseDrawer={() => setOpenMobile(false)}
        />
      </SidebarHeader>

      <SidebarContent>
        <nav aria-label="Main navigation">
          <SidebarGroup className="py-1">
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarNavLink
                  icon={SquaresFourIcon}
                  label="All apps"
                  count={!isLoading && !isError ? apps.length : undefined}
                  to="/"
                  exact
                />
                <SidebarNavLink
                  icon={CompassIcon}
                  label="App directory"
                  to="/directory"
                />
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
          {/* The pinned apps: one click from any page. Pinning also puts
            them first in the library. */}
          {pinnedApps.length > 0 ? (
            <SidebarGroup className="py-1">
              <SidebarGroupLabel>Pinned</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {pinnedApps.map((app) => {
                    const status = appStatus(app);
                    // An app that needs setup leads to its setup dialog on
                    // the home page, where the launcher opens it.
                    const needsSetup = appNeedsSetup(app);
                    // Open the connection to the app on hover, focus or
                    // touch (lib/appLaunchPrefetch).
                    const { hostname } = app;
                    const warm = hostname
                      ? () => preconnectTo(hostname)
                      : undefined;
                    return (
                      <SidebarMenuItem key={app.id}>
                        <SidebarMenuButton
                          className={navButtonClass}
                          disabled={!status.opens && !needsSetup}
                          render={
                            status.opens ? (
                              <a
                                href={`//${app.hostname}`}
                                onClick={() => setOpenMobile(false)}
                                onPointerEnter={warm}
                                onFocus={warm}
                                onTouchStart={warm}
                              />
                            ) : needsSetup ? (
                              <NavLink
                                to="/"
                                search={{ setup: app.appId }}
                                onClick={() => setOpenMobile(false)}
                              />
                            ) : undefined
                          }
                        >
                          <AppIcon
                            app={app}
                            className="size-5 rounded-[5px] text-[11px]"
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {app.name}
                          </span>
                          {status.opens ? (
                            <ArrowUpRightIcon
                              className="size-3.5"
                              aria-hidden
                            />
                          ) : null}
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ) : null}
        </nav>
      </SidebarContent>
      <AccountFooter canManageApps={canManageOrganizationApps} />
    </UiSidebar>
  );
}

/**
 * Everyone can talk with Ben and manage their connections. Owners and
 * admins also get Manage workspace above the account menu and build stamp.
 */
function AccountFooter({ canManageApps }: { canManageApps: boolean }) {
  const { data: session } = useSession();
  const { setOpenMobile } = useSidebar();
  const email = session?.user.email;
  const { data: methods } = useSignInMethods();
  // Which providers this account can already sign in with (Cloudflare
  // Access, Google…): the others offered get a Connect item.
  const { data: linkedProviderIds } = useQuery({
    queryKey: ["auth", "linked-providers"],
    enabled: Boolean(email && methods?.providers.length),
    queryFn: async () => {
      const { data } = await authClient.listAccounts();
      return (data ?? []).map((account) => account.providerId);
    },
  });
  const connectable = connectableProviders(methods, linkedProviderIds);

  const handleSignOut = async () => {
    await signOutAndForget();
    // Behind the outer ring, sign out of Access too: signing out of the
    // gateway alone would be undone by the next page load.
    window.location.href = methods?.accessEmail
      ? ACCESS_SIGN_OUT_PATH
      : "/sign-in";
  };

  // Connect a provider while signed in (Better Auth's /link-social, which
  // refuses an identity of another email or an unverified one); a refusal
  // lands on the sign-in page, which names the provider from `provider=`.
  const connect = async (providerId: string) => {
    await authClient.linkSocial({
      provider: providerId,
      callbackURL: window.location.pathname,
      errorCallbackURL: connectErrorPath(providerId),
    });
  };

  return (
    <UiSidebarFooter className="gap-0 border-t border-sidebar-border pb-safe">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            className={navButtonClass}
            tooltip={{
              id: "talk-with-ben-tooltip",
              role: "tooltip",
              hidden: false,
              children: "we'd love to hear from you!",
            }}
            render={
              <a
                href={BEN_CALENDAR_URL}
                aria-describedby="talk-with-ben-tooltip"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpenMobile(false)}
              />
            }
          >
            <CalendarBlankIcon className="size-4" />
            <span className="min-w-0 flex-1 truncate">
              Talk with Ben
              <span className="sr-only"> (opens in a new tab)</span>
            </span>
            <ArrowUpRightIcon className="size-3.5" aria-hidden />
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarNavLink
          icon={PlugsConnectedIcon}
          label="Your connections"
          to="/connections"
        />
        {canManageApps ? (
          <SidebarNavLink
            icon={GearSixIcon}
            label="Manage workspace"
            to="/admin"
          />
        ) : null}
        {email ? (
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger
                data-slot="sidebar-menu-button"
                render={
                  <SidebarMenuButton
                    className={navButtonClass}
                    aria-label="Open account menu"
                  />
                }
              >
                <UserIcon className="size-4" />
                <span className="truncate">{session?.user.name || email}</span>
              </DropdownMenuTrigger>
              {/* As wide as the account row in a phone's drawer. */}
              <DropdownMenuContent
                side="top"
                className="w-60 max-md:w-(--anchor-width)"
              >
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="truncate">
                    {email}
                  </DropdownMenuLabel>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                {connectable.map((provider) => (
                  <DropdownMenuItem
                    key={provider.id}
                    onClick={() => void connect(provider.id)}
                  >
                    Connect {provider.label}
                  </DropdownMenuItem>
                ))}
                {connectable.length > 0 ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  render={
                    <a
                      href={DOCS_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpenMobile(false)}
                    />
                  }
                >
                  Documentation
                  <span className="sr-only"> (opens in a new tab)</span>
                  <ArrowUpRightIcon className="ml-auto size-3.5" aria-hidden />
                </DropdownMenuItem>
                <DropdownMenuItem
                  render={
                    <a
                      href={DISCORD_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpenMobile(false)}
                    />
                  }
                >
                  Discord
                  <span className="sr-only"> (opens in a new tab)</span>
                  <ArrowUpRightIcon className="ml-auto size-3.5" aria-hidden />
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Theme</DropdownMenuLabel>
                  <div className="px-1 pb-1">
                    <ThemePreferenceRadio />
                  </div>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                {/* Routine, not destructive: nothing is lost. */}
                <DropdownMenuItem onClick={() => void handleSignOut()}>
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        ) : (
          // The account row's slot while the session loads.
          <SidebarMenuItem>
            <SidebarMenuSkeleton showIcon />
          </SidebarMenuItem>
        )}
      </SidebarMenu>
      <BuildStamp className="o-gw-build px-2" />
    </UiSidebarFooter>
  );
}
