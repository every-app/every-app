import type { ReactNode } from "react";
import { SidebarSimpleIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { BrandLink } from "@/client/components/BrandLink";
import { Sidebar } from "@/client/components/Sidebar";
import { btnClass } from "@/client/components/optic";
import {
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from "@/client/components/ui/sidebar";

/**
 * The signed-in app's frame, as OpenSEO's: the sidebar on the Optic ground
 * and a content area that scrolls on its own. On phones the sidebar is a
 * drawer behind a top bar.
 */
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider className="h-[100dvh] min-h-0 overflow-hidden">
      <Sidebar />
      <SidebarInset className="o-canvas min-h-0 overflow-hidden">
        <MobileTopBar />
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}

function MobileTopBar() {
  const { toggleSidebar } = useSidebar();
  return (
    // The installed app runs under the status bar, so the bar starts below it.
    <div className="flex shrink-0 items-center gap-1 border-b border-border bg-card px-2 pt-[calc(env(safe-area-inset-top)+--spacing(1.5))] pb-1.5 md:hidden">
      <button
        type="button"
        aria-label="Toggle sidebar"
        className={cn(btnClass("quiet", "sm"), "o-icon-btn")}
        onClick={toggleSidebar}
      >
        <SidebarSimpleIcon aria-hidden />
      </button>
      <BrandLink className="o-brand o-brand-sm ml-1" />
    </div>
  );
}
