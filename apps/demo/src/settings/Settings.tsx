import { type ComponentType } from "react";
import { ArrowRightIcon, CaretRightIcon } from "@phosphor-icons/react";
import { PageFrame, PageHead } from "@/client/components/optic/PageFrame";
import { Tabs } from "../ui/Tabs";
import { linkTo } from "../nav";
import {
  integrationTabs,
  type SettingsPage,
  type SettingsPath,
} from "./navigation";
import { Accounts, Agents, Devices, Tokens } from "./Personal";
import { General, Members, Groups, SignIn } from "./Organization";
import { Installed } from "./Installed";
import { Providers, Events } from "./Integrations";
import { Usage, Activity } from "./Reports";

const views = {
  "connections/accounts": Accounts,
  "connections/agents": Agents,
  "connections/devices": Devices,
  "admin/tokens": Tokens,
  "admin/general": General,
  "admin/users": Members,
  "admin/groups": Groups,
  "admin/sign-in": SignIn,
  "admin/apps": Installed,
  "admin/providers": Providers,
  "admin/member-accounts": () => <Accounts members />,
  "admin/events": Events,
  "admin/usage": Usage,
  "admin/activity": Activity,
} satisfies Record<SettingsPath, ComponentType>;

export function Settings({ page }: { page: SettingsPage }) {
  const View = views[page.view];
  const link =
    page.view === "connections/accounts"
      ? { path: "admin/member-accounts", label: "Review member accounts" }
      : page.view === "admin/member-accounts"
        ? { path: "connections/accounts", label: "Your linked accounts" }
        : undefined;
  return (
    <div className="o-area-workspace o-ws-wide demo-settings-page">
      <PageFrame
        key={page.path}
        head={
          <div className="o-ws-top">
            <p className="o-gw-scope">
              Settings <CaretRightIcon aria-hidden className="size-3" />{" "}
              {page.scope}
            </p>
            <PageHead title={page.label} />
            {page.tab && (
              <Tabs
                active={page.tab.path}
                tabs={integrationTabs}
                label="Integrations"
              />
            )}
          </div>
        }
      >
        <View key={page.view} />
        {link && (
          <a className="o-gw-related-link" href={linkTo(link.path)}>
            {link.label}
            <ArrowRightIcon className="size-4" aria-hidden />
          </a>
        )}
      </PageFrame>
    </div>
  );
}
