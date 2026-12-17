import { Link, Outlet, useChildMatches } from "@tanstack/react-router";
import { ArrowRightIcon } from "@phosphor-icons/react";
import { Page } from "@/client/components/PageHeader";
import { PageTabStrip } from "@/client/components/PageTabStrip";
import {
  integrationTabs,
  settingsPage,
} from "@/client/components/settingsNavigation";
import { UsageReportsNotice } from "@/client/components/admin/UsageReportsNotice";

export function SettingsPage() {
  const path = useChildMatches({ select: (matches) => matches[0]?.fullPath });
  const page = settingsPage(path);
  return (
    <Page
      title={page?.label ?? "Settings"}
      scope={page?.scope}
      nav={
        page?.tab && (
          <PageTabStrip
            label={page.label}
            tabs={integrationTabs}
            activeTab={page.tab.value}
          />
        )
      }
    >
      {page?.scope === "Workspace" && path !== "/admin/general" && (
        <UsageReportsNotice />
      )}
      <Outlet />
      {path === "/admin/member-accounts" && (
        <Link to="/connections/accounts" className="o-gw-related-link">
          Your linked accounts <ArrowRightIcon className="size-4" aria-hidden />
        </Link>
      )}
    </Page>
  );
}
