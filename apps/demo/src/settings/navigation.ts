// Mirror Gateway settingsNavigation.ts at 7662865fe. This checkout predates
// that change. Paths are local hash destinations and never contact a Gateway.
import {
  ChartBarIcon,
  DevicesIcon,
  GearSixIcon,
  KeyIcon,
  LockKeyIcon,
  PlugsConnectedIcon,
  PulseIcon,
  RobotIcon,
  SlidersHorizontalIcon,
  SquaresFourIcon,
  UsersIcon,
  UsersThreeIcon,
} from "@phosphor-icons/react";

export const integrationTabs = [
  { label: "Providers", path: "admin/providers" },
  { label: "Member accounts", path: "admin/member-accounts" },
  { label: "Event subscriptions", path: "admin/events" },
] as const;

export const settingsGroups = [
  {
    label: "Personal",
    items: [
      {
        label: "Linked accounts",
        path: "connections/accounts",
        icon: PlugsConnectedIcon,
      },
      { label: "Agents", path: "connections/agents", icon: RobotIcon },
      { label: "Devices", path: "connections/devices", icon: DevicesIcon },
      { label: "Access tokens", path: "admin/tokens", icon: KeyIcon },
    ],
  },
  {
    label: "Workspace",
    items: [
      { label: "General", path: "admin/general", icon: GearSixIcon },
      { label: "Members", path: "admin/users", icon: UsersIcon },
      { label: "Groups", path: "admin/groups", icon: UsersThreeIcon },
      { label: "Sign-in", path: "admin/sign-in", icon: LockKeyIcon },
      { label: "Installed apps", path: "admin/apps", icon: SquaresFourIcon },
      {
        label: "Integrations",
        path: integrationTabs[0].path,
        icon: SlidersHorizontalIcon,
      },
      { label: "Usage & limits", path: "admin/usage", icon: ChartBarIcon },
      { label: "Activity log", path: "admin/activity", icon: PulseIcon },
    ],
  },
] as const;

export type SettingsPath =
  | (typeof settingsGroups)[number]["items"][number]["path"]
  | (typeof integrationTabs)[number]["path"];
// Preserve bookmarked links from the previous demo and the Gateway redirects.
const redirects = new Map<string, SettingsPath>([
  ["connections", "connections/accounts"],
  ["settings", "connections/accounts"],
  ["settings/connections", "connections/accounts"],
  ["settings/accounts", "connections/accounts"],
  ["admin", "admin/users"],
  ["admin/people", "admin/users"],
  ["admin/usage-reports", "admin/general"],
]);

export function settingsPage(raw: string) {
  const route = raw.replace(/\/+$/, "");
  const path = redirects.get(route) ?? route;
  const tab = integrationTabs.find((t) => t.path === path);
  const destination = tab ? integrationTabs[0].path : path;
  for (const group of settingsGroups) {
    const item = group.items.find((item) => item.path === destination);
    if (item)
      return { ...item, scope: group.label, tab, view: tab?.path ?? item.path };
  }
}
export type SettingsPage = NonNullable<ReturnType<typeof settingsPage>>;
