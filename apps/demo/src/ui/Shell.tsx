import { track } from "../usage";
import { Notices } from "./Onboarding";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowCounterClockwiseIcon,
  CaretDownIcon,
  CaretLeftIcon,
  CaretUpDownIcon,
  CheckIcon,
  GearSixIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  SidebarSimpleIcon,
  SquaresFourIcon,
  ArrowLeftIcon,
  WaveformIcon,
  XIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import {
  Btn,
  ConfirmAction,
  GlassDialog,
  Seg,
} from "@/client/components/optic";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
  SidebarProvider,
  useSidebar,
} from "@/client/components/ui/sidebar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/client/components/ui/dropdown-menu";
import { appInfo, apps, domain, owner, type AppId } from "../data/model";
import { change, isTemporary, reset, useDemo } from "../store";
import { go, type Route } from "../nav";
import { IconButton, shortcut } from "./shared";
import { Navigation } from "./navigation";
import { AccountMenu, AccountDialog, type AccountAction } from "./AccountMenu";
import { useScrollOverflow } from "@/client/hooks/useScrollOverflow";
import { settingsPage } from "../settings/navigation";
import { AppIcon } from "./AppIcon";
import wordmarkLight from "../seo/openseo-wordmark-black.png";
import wordmarkDark from "../seo/openseo-wordmark-white.png";

function Brand({ app }: { app: AppId | null }) {
  const s = useDemo();
  if (app === "seo")
    return (
      <span className="demo-wordmark">
        <img src={wordmarkLight} className="dark:hidden" alt="OpenSEO" />
        <img src={wordmarkDark} className="hidden dark:block" alt="OpenSEO" />
      </span>
    );
  return (
    <span className="o-brand o-brand-sm">
      <span className="o-gw-lockup">
        {app ? (
          <AppIcon id={app} />
        ) : (
          <img src="/android-chrome-192x192.png" alt="" />
        )}
        <span className="truncate">
          {app ? appInfo(s, app).name : "EveryApp"}
        </span>
      </span>
    </span>
  );
}

function AppSwitcher({ app }: { app: AppId | null }) {
  const s = useDemo();
  const { setOpenMobile } = useSidebar();
  function open(path: string) {
    setOpenMobile(false);
    go(path);
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Switch apps" className="demo-brand">
        <Brand app={app} />
        <CaretDownIcon aria-hidden size={13} />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60 demo-app-picker">
        <DropdownMenuItem onClick={() => open("")}>
          <SquaresFourIcon /> All apps
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {apps(s).map((a) => (
          <DropdownMenuItem key={a.id} onClick={() => open(a.id)}>
            <AppIcon id={a.id} />
            <span className="truncate">{a.name}</span>
            {a.id === app && <CheckIcon className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function Workspace({ app, route }: { app: AppId | null; route: Route }) {
  const s = useDemo();
  const { setOpenMobile } = useSidebar();
  const site = app === "analytics" || app === "seo";
  const label = site ? s.siteName : s.workspace.name;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={site ? "Site menu" : "Switch organization"}
        className="o-switcher"
        data-selected={
          app === "seo" && route.page === "settings" && route.id !== "account"
            ? ""
            : undefined
        }
      >
        <span className="o-switcher-mark" aria-hidden>
          {label[0]}
        </span>
        <span className="o-switcher-text">
          <span className="o-switcher-name">{label}</span>
          {site && <span className="o-switcher-domain">{domain}</span>}
        </span>
        <CaretUpDownIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-(--anchor-width)">
        <DropdownMenuItem>
          <span className="truncate">{label}</span>
          <CheckIcon className="ml-auto" />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => {
            setOpenMobile(false);
            go(site ? app + "/settings" : "admin/general");
          }}
        >
          <GearSixIcon />
          {app === "seo"
            ? "Project settings"
            : site
              ? "Site settings"
              : "Workspace settings"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function SideActions({ app, route }: { app: AppId | null; route: Route }) {
  const s = useDemo();
  const { setOpenMobile } = useSidebar();
  function open(path: string) {
    setOpenMobile(false);
    go(path);
  }
  if (app === "mail" && s.preferences.mail.archived) return null;
  if (app === "mail")
    return (
      <Btn
        className="demo-compose-button"
        variant={
          route.id || route.page === "settings" ? "secondary" : "primary"
        }
        icon={<NotePencilIcon />}
        onClick={() => {
          setOpenMobile(false);
          route.setQuery({ compose: "new" });
        }}
      >
        Compose
      </Btn>
    );
  if (app === "crm" || app === "scribe")
    return (
      <>
        <button className="o-mac-search" onClick={() => open(app + "/search")}>
          <MagnifyingGlassIcon aria-hidden />
          <span className="flex-1 truncate">
            {app === "crm" ? "Quick search" : "Search"}
          </span>
          <kbd className="o-kbd">{shortcut}K</kbd>
        </button>
        {app === "scribe" && (
          <Btn icon={<NotePencilIcon />} onClick={() => open("scribe/new")}>
            New note
          </Btn>
        )}
      </>
    );
  if (app === "outreach") return null;
  return <Workspace app={app} route={route} />;
}

function SidebarNavigation({ route }: { route: Route }) {
  const ref = useRef<HTMLDivElement>(null);
  const selected = settingsPage(route.path)?.path;
  const { canScrollDown } = useScrollOverflow(ref, [selected]);
  useLayoutEffect(() => {
    if (selected)
      ref.current
        ?.querySelector('[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <SidebarContent
      ref={ref}
      style={canScrollDown ? undefined : { maskImage: "none" }}
    >
      <nav
        aria-label={selected ? "Settings" : "Main navigation"}
        className={selected ? "o-gw-settings-nav" : undefined}
      >
        <Navigation route={route} />
      </nav>
    </SidebarContent>
  );
}

export function Shell({
  route,
  children,
}: {
  route: Route;
  children: ReactNode;
}) {
  return (
    <SidebarProvider className="h-[100dvh] min-h-0 overflow-hidden">
      <Frame route={route}>{children}</Frame>
    </SidebarProvider>
  );
}
function Frame({ route, children }: { route: Route; children: ReactNode }) {
  const s = useDemo();
  const { app, page } = route;
  const setting = settingsPage(route.path);
  const [account, setAccount] = useState<AccountAction | null>(null);
  const { isMobile, open, setOpenMobile, toggleSidebar } = useSidebar();
  const [dialog, setDialog] = useState<"reset" | "info" | null>(null);
  const live = s.meetings.find((m) => m.status === "recording");
  const recording =
    live &&
    route.id !== live.id &&
    (s.preferences.scribe.floating || app === "scribe");
  const title = app ? appInfo(s, app).name : (setting?.label ?? "EveryApp");
  useEffect(() => {
    document.title =
      title === "EveryApp" ? "Demo · EveryApp" : title + " · EveryApp Demo";
  }, [title]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "k")
        return;
      e.preventDefault();
      if (document.querySelector("[role=dialog]")) return;
      if (app === "crm" || app === "scribe") go(app + "/search");
      else {
        const search = document.querySelector<HTMLInputElement>(
          'input[data-shortcut="search"]',
        );
        if (search) {
          search.focus();
          search.select();
        } else
          document
            .querySelector<HTMLButtonElement>(
              'button[aria-label="Switch apps"]',
            )
            ?.click();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [app, page]);
  const close = () => setDialog(null);
  const info = () => {
    setOpenMobile(false);
    setDialog("info");
  };
  const askReset = () => {
    setOpenMobile(false);
    setDialog("reset");
  };
  const badge = (
    <button
      className="demo-badge"
      title="About this demo"
      aria-label="About this demo"
      onClick={info}
    >
      Demo
    </button>
  );
  const resetButton = (
    <button className="demo-reset" onClick={askReset}>
      <ArrowCounterClockwiseIcon size={14} aria-hidden />
      Reset<span className="hidden md:inline"> demo</span>
    </button>
  );
  return (
    <>
      <Sidebar variant="inset" collapsible="offcanvas" className="md:!p-0">
        <SidebarHeader className="demo-side-header">
          {app && (
            <button
              className="demo-back"
              onClick={() => {
                setOpenMobile(false);
                go("");
              }}
            >
              <CaretLeftIcon aria-hidden size={14} />
              EveryApp
            </button>
          )}
          <div className="demo-brand-line">
            {setting ? (
              <a
                href="#/"
                className="demo-back-apps"
                onClick={() => setOpenMobile(false)}
              >
                <ArrowLeftIcon aria-hidden className="size-4" />
                Back to apps
              </a>
            ) : app ? (
              <AppSwitcher app={app} />
            ) : (
              <a
                className="demo-brand"
                href="#/"
                onClick={() => setOpenMobile(false)}
              >
                <Brand app={null} />
              </a>
            )}
            {badge}
            {isMobile && (
              <IconButton label="Close" onClick={() => setOpenMobile(false)}>
                <XIcon />
              </IconButton>
            )}
          </div>
          <SideActions app={app} route={route} />
        </SidebarHeader>
        <SidebarNavigation route={route} />
        <SidebarFooter className="gap-0 border-t border-sidebar-border">
          <AccountMenu
            route={route}
            onAction={(action) => {
              setOpenMobile(false);
              setAccount(action);
            }}
          />
          {!isMobile && resetButton}
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="o-canvas min-h-0 overflow-hidden">
        <div className="demo-mobile" data-expanded={open}>
          <IconButton label="Toggle sidebar" onClick={toggleSidebar}>
            <SidebarSimpleIcon />
          </IconButton>
          <AppSwitcher app={app} />
          {badge}
          {resetButton}
        </div>
        {recording && (
          <button
            className="demo-recording"
            onClick={() => go("scribe/meeting/" + live.id)}
          >
            <WaveformIcon size={16} /> Simulated recording ·{" "}
            <span className="truncate">{live.title}</span> <b>Return</b>
          </button>
        )}
        <div
          key={app ?? "gateway"}
          className="demo-body"
          data-app={app ?? "gateway"}
        >
          {children}
        </div>
      </SidebarInset>
      {account && (
        <AccountDialog action={account} close={() => setAccount(null)} />
      )}
      {dialog === "reset" && (
        <ConfirmAction
          title="Reset the demo?"
          confirmLabel="Reset demo"
          onConfirm={() => {
            close();
            go("", true);
            toast.dismiss();
            reset();
            track("demo_reset");
            toast.success("Demo reset");
          }}
          onClose={close}
        >
          This restores the original apps and fictional data in this browser.
          Your edits, drafts and custom tool will be removed.
        </ConfirmAction>
      )}
      {dialog === "info" && (
        <GlassDialog
          title="EveryApp demo"
          size="md"
          closeButton
          onClose={close}
          description={
            "You’re exploring " +
            s.workspace.name +
            " as " +
            owner.name +
            ". All people and records are fictional."
          }
          actions={
            <>
              <Btn variant="quiet" onClick={askReset}>
                Reset demo
              </Btn>
              <Btn
                onClick={() => {
                  close();
                  go("intro");
                }}
              >
                Replay intro
              </Btn>
            </>
          }
        >
          <div className="demo-stack">
            <p>
              {isTemporary()
                ? "Your browser can’t save changes. They last until you reload."
                : "Changes stay in this browser until you reset the demo."}{" "}
              Emails, recordings, AI and integrations are simulated. Please use
              made-up details.
            </p>
            <p>
              On demo.everyapp.com, we use OpenAnalytics to count visits, intro
              steps, apps opened and selected actions. We don’t collect what you
              type. Do Not Track and Global Privacy Control turn off these
              counts.
            </p>
            <div className="demo-account">
              <b>{owner.name}</b>
              <span>{owner.email}</span>
            </div>
            <div className="demo-tools">
              <span>Appearance</span>
              <Seg
                label="Appearance"
                value={s.theme}
                options={[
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
            <div className="demo-tools">
              <span>Apps in this workspace</span>
              <Seg
                label="Apps in this workspace"
                value={String(s.appCount)}
                options={[
                  { value: "12", label: "12" },
                  { value: "24", label: "24" },
                ]}
                onChange={(value) =>
                  change((d) => {
                    d.appCount = value === "24" ? 24 : 12;
                  })
                }
              />
            </div>
            <Notices />
          </div>
        </GlassDialog>
      )}
    </>
  );
}
