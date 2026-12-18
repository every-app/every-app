import {
  ArchiveIcon,
  ArrowUpRightIcon,
  BellIcon,
  BookmarkSimpleIcon,
  BriefcaseIcon,
  BuildingsIcon,
  ChartBarIcon,
  ChartLineIcon,
  CheckSquareIcon,
  ClipboardTextIcon,
  CompassIcon,
  CurrencyDollarIcon,
  EnvelopeSimpleIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  FunnelIcon,
  GearSixIcon,
  GlobeIcon,
  HouseIcon,
  LayoutIcon,
  ListBulletsIcon,
  MagnifyingGlassIcon,
  NotePencilIcon,
  NoteIcon,
  PaperPlaneTiltIcon,
  PlusIcon,
  SquaresFourIcon,
  StarIcon,
  TagIcon,
  TrashIcon,
  TrendUpIcon,
  LinkSimpleIcon,
  UsersIcon,
  WarningOctagonIcon,
  WaveformIcon,
  type Icon,
} from "@phosphor-icons/react";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/client/components/ui/sidebar";
import { apps, type AppId, day } from "../data/model";
import { useDemo } from "../store";
import { Badge } from "@/client/components/ui/badge";
import { reconnectCount } from "../settings/workspace";
import { settingsGroups, settingsPage } from "../settings/navigation";
import { linkTo, type Route } from "../nav";
import { AppIcon } from "./AppIcon";

type Entry = [
  path: string,
  label: string,
  icon: Icon | AppId,
  count?: number,
  active?: boolean,
];

export function ReconnectBadge() {
  const n = reconnectCount(useDemo().workspace);
  return n > 0 ? (
    <Badge className="ml-auto" variant="warning">
      {n}
      <span className="sr-only"> to reconnect</span>
    </Badge>
  ) : null;
}

export function NavGroup({
  title,
  entries,
  route,
}: {
  title?: string;
  entries: Entry[];
  route: Route;
}) {
  const { setOpenMobile } = useSidebar();
  return (
    <SidebarGroup className="py-1">
      {title && <SidebarGroupLabel>{title}</SidebarGroupLabel>}
      <SidebarGroupContent>
        <SidebarMenu>
          {entries.map(([path, label, Icon, count, active]) => {
            const selected =
              active ??
              (route.app
                ? path === route.app + "/" + route.page
                : path === (route.page === "home" ? "" : route.page));
            return (
              <SidebarMenuItem key={path}>
                <SidebarMenuButton
                  render={
                    <a
                      href={linkTo(path)}
                      onClick={() => setOpenMobile(false)}
                    />
                  }
                  className="relative"
                  isActive={selected}
                  aria-current={selected ? "page" : undefined}
                >
                  {typeof Icon === "string" ? (
                    <AppIcon id={Icon} />
                  ) : (
                    <Icon className="size-4" aria-hidden />
                  )}
                  <span className="truncate">{label}</span>
                  {path === "connections/accounts" && <ReconnectBadge />}
                  {count !== undefined && (
                    <span className="o-gw-nav-count">{count}</span>
                  )}
                  {typeof Icon === "string" && (
                    <ArrowUpRightIcon
                      className="ml-auto size-3.5"
                      aria-hidden
                    />
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

export function Navigation({ route }: { route: Route }) {
  const s = useDemo();
  const { app, page, id, query } = route;
  const setting = settingsPage(route.path);
  if (setting)
    return settingsGroups.map((group) => (
      <NavGroup
        key={group.label}
        title={group.label}
        entries={group.items.map((item) => [
          item.path,
          item.label,
          item.icon,
          undefined,
          setting.path === item.path,
        ])}
        route={route}
      />
    ));
  const list = apps(s);
  const pinned = list.filter((a) => s.pinned.includes(a.id));
  const group = (entries: Entry[], title?: string) => (
    <NavGroup entries={entries} title={title} route={route} />
  );
  const unread = (folder: string) =>
    s.threads.filter((t) => t.folder === folder && t.unread).length ||
    undefined;
  const taskCount = s.tasks.filter(
    (t) =>
      !t.done &&
      t.due <= day() &&
      !s.contacts.find((c) => c.id === t.contactId)?.archived,
  ).length;
  switch (app) {
    case "crm":
      return (
        <>
          {group([
            [
              "crm/contacts",
              "Contacts",
              UsersIcon,
              undefined,
              page === "contacts" && !query.has("list"),
            ],
            ["crm/companies", "Companies", BuildingsIcon],
            ["crm/overview", "Overview", SquaresFourIcon],
            ...(s.preferences.crm.deals
              ? [["crm/deals", "Deals", CurrencyDollarIcon] as Entry]
              : []),
            [
              "crm/tasks",
              "Follow-ups",
              CheckSquareIcon,
              taskCount || undefined,
            ],
          ])}
          {group(
            [
              ...s.lists.map(
                (name): Entry => [
                  "crm/contacts?list=" + encodeURIComponent(name),
                  name,
                  ListBulletsIcon,
                  s.contacts.filter((c) => c.list === name && !c.archived)
                    .length,
                  page === "contacts" && query.get("list") === name,
                ],
              ),
              ["crm/contacts?new=list", "New list", PlusIcon],
            ],
            "Lists",
          )}
          {s.custom &&
            group([["outreach", s.custom.name, "outreach"]], "Custom tools")}
        </>
      );
    case "mail":
      if (s.preferences.mail.archived) return null;
      return (
        <>
          {group([
            ["mail/inbox", "Inbox", EnvelopeSimpleIcon, unread("inbox")],
            ["mail/starred", "Starred", StarIcon],
            ["mail/sent", "Sent", PaperPlaneTiltIcon],
            ["mail/drafts", "Drafts", FileIcon, s.drafts.length || undefined],
            ["mail/archive", "Archive", ArchiveIcon],
            ["mail/spam", "Spam", WarningOctagonIcon, unread("spam")],
            ["mail/trash", "Trash", TrashIcon],
          ])}
          {group(
            [
              ...s.labels.map(
                (name): Entry => [
                  "mail/label?label=" + encodeURIComponent(name),
                  name,
                  TagIcon,
                  undefined,
                  page === "label" && query.get("label") === name,
                ],
              ),
              ["mail/inbox?new=label", "New label", PlusIcon],
            ],
            "Labels",
          )}
        </>
      );
    case "scribe":
      return (
        <>
          {group([
            ["scribe/home", "Home", HouseIcon],
            ["scribe/shared", "Shared with me", UsersIcon],
            ["scribe/templates", "Templates", LayoutIcon],
          ])}
          {(["private", "team"] as const).map((space) => {
            const folders = s.folders.filter((f) => f.space === space);
            return folders.length ? (
              <NavGroup
                key={space}
                title={space === "private" ? "Private" : s.workspace.name}
                entries={folders.map((f) => [
                  "scribe/folder/" + f.id,
                  f.name,
                  FolderIcon,
                  undefined,
                  page === "folder" && id === f.id,
                ])}
                route={route}
              />
            ) : null;
          })}
          {group([["scribe/home?new=folder", "New folder", PlusIcon]])}
        </>
      );
    case "analytics":
      return (
        <>
          {group([
            [
              "analytics/inbox",
              "Inbox",
              BellIcon,
              Math.max(0, 3 - s.seenAlerts.length) || undefined,
            ],
          ])}
          {group([
            ["analytics/overview", "Overview", SquaresFourIcon],
            ["analytics/realtime", "Real-time", WaveformIcon],
            ["analytics/funnels", "Funnels", FunnelIcon],
            ["analytics/reports", "Reports", FileTextIcon],
            ["analytics/settings", "Site settings", GearSixIcon],
          ])}
        </>
      );
    case "seo":
      return (
        <>
          {group([["seo/dashboard", "Dashboard", SquaresFourIcon]], "Overview")}
          {group(
            [
              ["seo/keywords", "Keyword Research", MagnifyingGlassIcon],
              ["seo/domain", "Domain Overview", GlobeIcon],
            ],
            "Research",
          )}
          {group(
            [
              ["seo/insights", "GSC Insights", ChartLineIcon],
              ["seo/rank-tracking", "Rank Tracking", TrendUpIcon],
              ["seo/saved", "Saved Keywords", BookmarkSimpleIcon],
              ["seo/audit", "Site Audit", ClipboardTextIcon],
            ],
            "My Site",
          )}
          {group(
            [
              ["seo/opportunities", "Opportunities", ChartBarIcon],
              ["seo/briefs", "Content briefs", NotePencilIcon],
            ],
            "Planning",
          )}
        </>
      );
    case "outreach":
      return (
        <>
          {group([
            ["outreach/queue", "Ready to pitch", NoteIcon],
            ["outreach/prepared", "Prepared pitches", LinkSimpleIcon],
            ["outreach/settings", "Customize", GearSixIcon],
          ])}
          {group(
            [
              ...(s.preferences.crm.deals
                ? [["crm/deals", "Deals", BriefcaseIcon] as Entry]
                : []),
              ["mail/drafts", "Drafts", FileIcon],
            ],
            "Related apps",
          )}
        </>
      );
    default:
      return (
        <>
          {group([
            ["", "All apps", SquaresFourIcon, list.length],
            ["directory", "App directory", CompassIcon],
          ])}
          {pinned.length > 0 &&
            group(
              pinned.map((a) => [a.id, a.name, a.id]),
              "Pinned",
            )}
        </>
      );
  }
}
