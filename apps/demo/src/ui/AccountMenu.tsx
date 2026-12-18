import { ArrowUpRightIcon, GearSixIcon, UserIcon } from "@phosphor-icons/react";
import { Btn, GlassDialog } from "@/client/components/optic";
import { SegmentedToggle } from "@/client/components/SegmentedToggle";
import {
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  useSidebar,
} from "@/client/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuGroup,
  DropdownMenuSeparator,
} from "@/client/components/ui/dropdown-menu";
import { owner } from "../data/model";
import { change, useDemo } from "../store";
import { go, linkTo, type Route } from "../nav";
import { ReconnectBadge } from "./navigation";
import { settingsPage } from "../settings/navigation";

export type AccountAction = "Documentation" | "Discord" | "Sign out";
export function AccountMenu({
  route,
  onAction,
}: {
  route: Route;
  onAction: (action: AccountAction) => void;
}) {
  const s = useDemo();
  const { setOpenMobile } = useSidebar();
  const { app } = route;
  const settings =
    app === "analytics" || app === "outreach" || settingsPage(route.path)
      ? null
      : app
        ? app === "seo"
          ? "seo/settings/account"
          : app + "/settings"
        : "connections/accounts";
  const active =
    !!settings &&
    (route.path === settings || route.path.startsWith(settings + "/"));
  return (
    <SidebarMenu>
      {settings && (
        <SidebarMenuItem>
          <SidebarMenuButton
            render={
              <a href={linkTo(settings)} onClick={() => setOpenMobile(false)} />
            }
            isActive={active}
            aria-current={active ? "page" : undefined}
          >
            <GearSixIcon className="size-4" aria-hidden />
            <span>Settings</span>
            {!app && <ReconnectBadge />}
          </SidebarMenuButton>
        </SidebarMenuItem>
      )}
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            data-slot="sidebar-menu-button"
            render={
              <SidebarMenuButton
                className="relative"
                aria-label="Open account menu"
              />
            }
          >
            <UserIcon className="size-4" aria-hidden />
            <span className="truncate">{owner.name}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="top"
            className="w-60 max-md:w-(--anchor-width)"
          >
            <DropdownMenuGroup>
              <DropdownMenuLabel className="truncate">
                {owner.email}
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {app && (
              <DropdownMenuItem
                onClick={() => {
                  setOpenMobile(false);
                  go("connections/accounts");
                }}
              >
                Gateway settings
              </DropdownMenuItem>
            )}
            {(["Documentation", "Discord"] as const).map((action) => (
              <DropdownMenuItem key={action} onClick={() => onAction(action)}>
                {action}
                <ArrowUpRightIcon className="ml-auto size-3.5" aria-hidden />
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Theme</DropdownMenuLabel>
              <div className="px-1 pb-1">
                <SegmentedToggle
                  label="Theme"
                  value={s.theme}
                  fullWidth
                  showLabels
                  items={[
                    { value: "system", label: "System" },
                    { value: "light", label: "Light" },
                    { value: "dark", label: "Dark" },
                  ]}
                  onChange={(theme) =>
                    change((d) => {
                      d.theme = theme;
                    })
                  }
                />
              </div>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onAction("Sign out")}>
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function AccountDialog({
  action,
  close,
}: {
  action: AccountAction;
  close: () => void;
}) {
  if (action === "Sign out")
    return (
      <GlassDialog
        title="Signed out of the demo"
        description="Your changes are saved in this browser. You can return as Ellis without a password."
        onClose={close}
        actions={
          <Btn
            variant="primary"
            onClick={() => {
              go("");
              close();
            }}
          >
            Return to demo
          </Btn>
        }
      />
    );
  return (
    <GlassDialog
      title={action}
      onClose={close}
      size="md"
      closeButton
      actions={<Btn onClick={close}>Done</Btn>}
    >
      {action === "Documentation" ? (
        <div className="demo-stack">
          <p>
            Start in All apps. Pin the apps you use most, then switch between
            them from the top of each sidebar.
          </p>
          <p>
            In Settings, Personal controls the connections other apps can use on
            your behalf. Workspace controls access for your whole team.
          </p>
          <p>
            To try building an app, open the outreach tracker and describe how
            you follow up with editors.
          </p>
          <Btn
            onClick={() => {
              go("build");
              close();
            }}
          >
            Try the outreach tracker
          </Btn>
        </div>
      ) : (
        <p>
          In a live workspace, this opens the EveryApp community on Discord. The
          demo stays in this browser.
        </p>
      )}
    </GlassDialog>
  );
}
