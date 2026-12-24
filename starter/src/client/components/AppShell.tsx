import { Link, useLoaderData, useRouterState } from "@tanstack/react-router";
import { ChevronLeftIcon, HouseIcon, PanelLeftIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "cn";
import { ThemePreferenceRadio } from "@/client/components/ThemePreferenceMenuItems";
import { Button, buttonVariants } from "@/client/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/client/components/ui/sidebar";

/** The sidebar's rows. A new page is a route in src/routes/ and a row here. */
const PAGES = [{ to: "/", label: "Home", icon: HouseIcon }] as const;

/**
 * The frame around every page (src/routes/__root.tsx puts it there): the
 * sidebar, and the page beside it, which scrolls on its own (src/router.tsx
 * takes a new page to its top by the id). On a phone the sidebar is a drawer
 * behind a top bar.
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider className="h-dvh min-h-0 flex-col overflow-hidden md:flex-row">
      <AppSidebar />
      <PhoneBar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <div
          id="page"
          className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
        >
          <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-4 pt-5 pb-6 md:px-6 md:pt-8">
            {children}
          </div>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}

function AppSidebar() {
  const { setOpenMobile } = useSidebar();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const close = () => setOpenMobile(false);
  return (
    <Sidebar variant="inset" className="md:p-0">
      <SidebarHeader className="gap-1 pt-3">
        <AllAppsLink className="self-start px-1" />
        <AppName onClick={close} className="px-2 py-1" />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label="Pages">
              <SidebarMenu>
                {PAGES.map(({ to, label, icon: Icon }) => (
                  <SidebarMenuItem key={to}>
                    <SidebarMenuButton
                      isActive={pathname === to}
                      render={<Link to={to} onClick={close} />}
                    >
                      <Icon />
                      <span>{label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="p-3">
        <ThemePreferenceRadio />
      </SidebarFooter>
    </Sidebar>
  );
}

function PhoneBar() {
  const { toggleSidebar } = useSidebar();
  return (
    <header className="flex h-12 shrink-0 items-center gap-1 border-b bg-card px-2 md:hidden">
      <Button
        variant="ghost"
        size="icon"
        aria-label="Open the menu"
        onClick={toggleSidebar}
      >
        <PanelLeftIcon />
      </Button>
      <AppName className="min-w-0 flex-1" />
      <AllAppsLink />
    </header>
  );
}

/**
 * The way back to EveryApp, which every app must show, whatever its look. The
 * address comes from the root route's loader (src/serverFunctions/gateway.ts).
 */
function AllAppsLink({ className }: { className?: string }) {
  const { gatewayUrl } = useLoaderData({ from: "__root__" });
  if (!gatewayUrl) return null;
  return (
    <a
      href={gatewayUrl}
      className={cn(
        buttonVariants({ variant: "ghost", size: "sm" }),
        className,
      )}
    >
      <ChevronLeftIcon />
      All apps
    </a>
  );
}

/** The app's icon and name, linking to its first page. */
function AppName({
  className,
  onClick,
}: {
  className?: string;
  onClick?: () => void;
}) {
  const { name } = useLoaderData({ from: "__root__" });
  return (
    <Link
      to="/"
      onClick={onClick}
      className={cn(
        "flex items-center gap-2 rounded-lg text-md font-semibold tracking-[-0.01em] text-foreground",
        className,
      )}
    >
      <img src="/apple-touch-icon.png" alt="" className="size-5 shrink-0" />
      <span className="truncate">{name}</span>
    </Link>
  );
}
