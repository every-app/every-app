import { useState } from "react";
import {
  CheckIcon,
  GearSixIcon,
  PlusIcon,
  PushPinIcon,
  PushPinSlashIcon,
  RowsIcon,
  SquaresFourIcon,
} from "@phosphor-icons/react";
import { cn } from "cn";
import { toast } from "sonner";
import { Page } from "@/client/components/PageHeader";
import { RowActionsMenu } from "@/client/components/RowActionsMenu";
import { Btn, Panel, SectionMessage, Seg } from "@/client/components/optic";
import { Row, Section } from "@/client/components/optic/workspace";
import { Card } from "@/client/components/ui/card";
import { DropdownMenuItem } from "@/client/components/ui/dropdown-menu";
import {
  appInfo,
  apps,
  matches,
  standardApps,
  toggle,
  type AppId,
} from "../data/model";
import { go, linkTo, type Route } from "../nav";
import { change, useDemo } from "../store";
import { Settings } from "../settings/Settings";
import { settingsPage } from "../settings/navigation";
import { appSettings, audit } from "../settings/workspace";
import { AppIcon } from "./AppIcon";
import { Empty, IconButton, Search } from "./shared";

function pin(id: AppId) {
  change((d) => {
    toggle(d.pinned, id);
  });
}

const brief: Record<AppId | "build", string> = {
  crm: "Manage deals and follow-ups.",
  scribe: "Take meeting notes on Mac.",
  analytics: "See where visitors come from.",
  seo: "Research and track keywords.",
  mail: "Read mail and draft replies.",
  outreach: "Track backlink outreach.",
  build: "Build a custom app with AI.",
};
function Tile({ id }: { id: AppId | "build" }) {
  const s = useDemo();
  const build = id === "build";
  const { name, description } = build
    ? {
        name: "Build your own",
        description:
          "Use AI to turn a task your team repeats into a custom app.",
      }
    : appInfo(s, id);
  const pinned = !build && s.pinned.includes(id);
  const label = (pinned ? "Unpin " : "Pin ") + name;
  const list = s.layout === "list";
  // The Gateway's ready app card, with a local link in place of a host and
  // with no hover preconnect or icon fallback to an application server.
  return (
    <li>
      <Card
        className={cn(
          "o-gw-app demo-tile group relative gap-0 py-0",
          build && "demo-builder-tile",
        )}
      >
        <div className="demo-tile-icon">
          {build ? (
            <PlusIcon aria-hidden weight="bold" />
          ) : (
            <AppIcon id={id} size={list ? 32 : 40} />
          )}
        </div>
        <div className="demo-tile-body">
          <div className="demo-tile-title">
            <h3 title={name}>{name}</h3>
            {pinned && (
              <PushPinIcon
                weight="fill"
                className="o-gw-pinned-mark size-3"
                aria-hidden
              />
            )}
          </div>
          <p title={description}>
            <span className="hidden md:inline">{description}</span>
            <span className="md:hidden">{brief[id]}</span>
          </p>
        </div>
        <a
          href={linkTo(id)}
          aria-label={build ? name : "Open " + name}
          className="absolute inset-0"
        />
        {!build && (
          <>
            <IconButton
              label={label}
              aria-pressed={pinned}
              onClick={() => pin(id)}
              className="o-gw-pin demo-tile-pin"
            >
              <PushPinIcon weight={pinned ? "fill" : "bold"} />
            </IconButton>
            <RowActionsMenu
              className="o-gw-app-menu demo-tile-pin"
              label={"Actions for " + name}
            >
              <DropdownMenuItem onClick={() => pin(id)}>
                {pinned ? <PushPinSlashIcon /> : <PushPinIcon />}
                {pinned ? "Unpin" : "Pin"}
              </DropdownMenuItem>
            </RowActionsMenu>
          </>
        )}
      </Card>
    </li>
  );
}

function Library() {
  const s = useDemo();
  const [q, setQ] = useState("");
  const list = apps(s);
  const shown = list.filter((a) => matches(q, a.name, a.description));
  const build =
    !s.custom && matches(q, "Build your own custom app AI outreach tracker");
  return (
    <Page
      title="All apps"
      actions={
        <Btn
          className="demo-manage"
          icon={<GearSixIcon />}
          onClick={() => go("admin/apps")}
        >
          Manage apps
        </Btn>
      }
    >
      <div className="demo-tools">
        <Search label="Search your apps" value={q} onChange={setQ} keys />
        <div className="hidden md:block">
          <Seg
            label="Layout"
            value={s.layout}
            onChange={(layout) =>
              change((d) => {
                d.layout = layout;
              })
            }
            options={[
              {
                value: "grid",
                label: (
                  <>
                    <SquaresFourIcon />
                    <span className="sr-only">Grid view</span>
                  </>
                ),
              },
              {
                value: "list",
                label: (
                  <>
                    <RowsIcon />
                    <span className="sr-only">List view</span>
                  </>
                ),
              },
            ]}
          />
        </div>
      </div>
      <section aria-label={q ? "Search results" : "All apps"}>
        {shown.length || build ? (
          <ul
            className={cn(
              "o-gw-apps o-panel o-thick o-cast grid gap-4",
              s.layout === "grid"
                ? "md:grid-cols-2 xl:grid-cols-3"
                : "o-gw-list",
            )}
          >
            {shown.map((a) => (
              <Tile id={a.id} key={a.id} />
            ))}
            {build && <Tile id="build" />}
          </ul>
        ) : (
          <Panel>
            <Empty
              title="No apps found"
              action="Clear search"
              reset={() => setQ("")}
            />
          </Panel>
        )}
      </section>
      <p className="demo-disclosure">
        This demo uses fictional data. Your edits stay in this browser. We count
        visits and actions on demo.everyapp.com.
      </p>
    </Page>
  );
}

function install(id: AppId) {
  change((s) => {
    appSettings(s.workspace, id).removed = false;
    audit(s.workspace, "Installed app", appInfo(s, id).name);
  });
  toast.success("App installed in this demo");
  go(id);
}
export function RemovedApp({ id }: { id: AppId }) {
  const s = useDemo();
  return (
    <Page title={appInfo(s, id).name}>
      <Panel>
        <SectionMessage
          icon={SquaresFourIcon}
          title="This app was removed"
          actions={
            <>
              <Btn onClick={() => go("directory")}>App directory</Btn>
              <Btn variant="primary" onClick={() => install(id)}>
                Install app
              </Btn>
            </>
          }
        >
          Install it again to reopen its saved demo data.
        </SectionMessage>
      </Panel>
    </Page>
  );
}
function Directory() {
  const s = useDemo();
  const [q, setQ] = useState("");
  const list = standardApps
    .map((a) => appInfo(s, a))
    .filter((a) => matches(q, a.name, a.description));
  return (
    <Page
      title="App directory"
      description={
        standardApps.some((id) => s.workspace.apps[id]?.removed)
          ? "Choose a starter app to add it to your workspace."
          : "The five starter apps are already in this workspace."
      }
    >
      <Search keys label="Search the directory" value={q} onChange={setQ} />
      {list.length ? (
        <Section title="By EveryApp" count={list.length}>
          {list.map((a) => (
            <Row
              key={a.id}
              label={
                <span className="demo-actions">
                  <AppIcon id={a.id} />
                  {a.name}
                </span>
              }
              description={a.description}
            >
              {s.workspace.apps[a.id]?.removed ? (
                <Btn onClick={() => install(a.id)} icon={<PlusIcon />}>
                  Install
                </Btn>
              ) : (
                <Btn onClick={() => go(a.id)} icon={<CheckIcon />}>
                  Open
                </Btn>
              )}
            </Row>
          ))}
        </Section>
      ) : (
        <Panel>
          <Empty
            title="No apps found"
            reset={() => setQ("")}
            action="Clear search"
          />
        </Panel>
      )}
      <Panel>
        <SectionMessage
          icon={PlusIcon}
          title="Build your own"
          actions={
            <Btn onClick={() => go(s.custom ? "outreach" : "build")}>
              {s.custom ? "Open " + s.custom.name : "Try the outreach tracker"}
            </Btn>
          }
        >
          Start with a job your team does by hand. Ask AI to build a tool using
          the records you already have.
        </SectionMessage>
      </Panel>
    </Page>
  );
}
export function Gateway({ route }: { route: Route }) {
  const setting = settingsPage(route.path);
  if (setting) return <Settings page={setting} />;
  return route.page === "directory" ? <Directory /> : <Library />;
}
