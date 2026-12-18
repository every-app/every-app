import type { LinkOptions } from "@tanstack/react-router";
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

type Destination = { label: string; to: NonNullable<LinkOptions["to"]> };

export const integrationTabs = [
  { value: "providers", label: "Providers", to: "/admin/providers" },
  { value: "accounts", label: "Member accounts", to: "/admin/member-accounts" },
  { value: "events", label: "Event subscriptions", to: "/admin/events" },
] as const satisfies readonly (Destination & { value: string })[];

type SettingsLink = Destination & { icon: typeof GearSixIcon };

const personal = [
  {
    label: "Linked accounts",
    to: "/connections/accounts",
    icon: PlugsConnectedIcon,
  },
  { label: "Agents", to: "/connections/agents", icon: RobotIcon },
  { label: "Devices", to: "/connections/devices", icon: DevicesIcon },
] as const satisfies readonly SettingsLink[];

// Tokens are personal but the existing admin route still gates access.
const privilegedPersonal = [
  ...personal,
  { label: "Access tokens", to: "/admin/tokens", icon: KeyIcon },
] as const satisfies readonly SettingsLink[];
const workspace = [
  { label: "General", to: "/admin/general", icon: GearSixIcon },
  { label: "Members", to: "/admin/users", icon: UsersIcon },
  { label: "Groups", to: "/admin/groups", icon: UsersThreeIcon },
  { label: "Sign-in", to: "/admin/sign-in", icon: LockKeyIcon },
  { label: "Installed apps", to: "/admin/apps", icon: SquaresFourIcon },
  {
    label: "Integrations",
    to: integrationTabs[0].to,
    icon: SlidersHorizontalIcon,
  },
  { label: "Usage & limits", to: "/admin/usage", icon: ChartBarIcon },
  { label: "Activity log", to: "/admin/activity", icon: PulseIcon },
] as const satisfies readonly SettingsLink[];

const memberGroups = [{ label: "Personal", items: personal }] as const;
const adminGroups = [
  { label: "Personal", items: privilegedPersonal },
  { label: "Workspace", items: workspace },
] as const;

export function settingsGroups(canManage: boolean) {
  return canManage ? adminGroups : memberGroups;
}

/** Resolve the title and selected sidebar link together, including nested tabs. */
export function settingsPage(path: string | undefined) {
  const tab = integrationTabs.find((item) => item.to === path);
  const to = tab ? integrationTabs[0].to : path;
  for (const group of adminGroups) {
    const item = group.items.find((item) => item.to === to);
    if (item) return { ...item, scope: group.label, tab };
  }
}
