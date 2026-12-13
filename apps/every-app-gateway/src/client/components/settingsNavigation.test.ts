import { describe, it, expect } from "vitest";
import {
  settingsGroups,
  settingsPage,
  integrationTabs,
} from "./settingsNavigation";

describe("Settings navigation", () => {
  it("gives members their own accounts, agents and devices", () => {
    const groups = settingsGroups(false);
    expect(groups.map((g) => g.label)).toEqual(["Personal"]);
    expect(groups[0].items.map((i) => i.to)).toEqual([
      "/connections/accounts",
      "/connections/agents",
      "/connections/devices",
    ]);
  });
  it("keeps personal tokens behind the admin gate", () => {
    expect(settingsGroups(true)[0].items).toContainEqual(
      expect.objectContaining({ label: "Access tokens", to: "/admin/tokens" }),
    );
    expect(settingsPage("/admin/tokens")?.scope).toBe("Personal");
  });
  it("resolves every sidebar destination and keeps the launcher separate", () => {
    for (const group of settingsGroups(true))
      for (const item of group.items) {
        expect(settingsPage(item.to)).toMatchObject({
          label: item.label,
          scope: group.label,
          to: item.to,
        });
      }
    expect(settingsPage("/")).toBeUndefined();
    expect(settingsPage("/directory")).toBeUndefined();
  });
  it.each(integrationTabs)("selects Integrations for $label", (tab) => {
    expect(settingsPage(tab.to)).toMatchObject({
      scope: "Workspace",
      label: "Integrations",
      to: "/admin/providers",
      tab,
    });
  });
});
