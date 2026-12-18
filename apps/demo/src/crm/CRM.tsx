import { useState, type ReactNode } from "react";
import {
  ArchiveIcon,
  ArrowUUpLeftIcon,
  BuildingsIcon,
  CheckSquareIcon,
  ListPlusIcon,
  PlusIcon,
  UsersIcon,
} from "@phosphor-icons/react";
import { toast } from "sonner";
import { CRMSettings } from "./Settings";
import { displayMoney } from "../data/preferences";
import type { Column } from "../ui/shared";
import { Page } from "@/client/components/PageHeader";
import { Btn, Panel, Seg, SectionMessage } from "@/client/components/optic";
import { Section } from "@/client/components/optic/workspace";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/client/components/ui/dropdown-menu";
import {
  day,
  dueLabel,
  isOpen,
  matches,
  money,
  owner,
  shortDate,
  stages,
  team,
  when,
  type Contact,
  type Deal,
} from "../data/model";
import { go, type Route } from "../nav";
import { change, useDemo } from "../store";
import { Empty, Grid, Item, Name, Pick, Search, Stats } from "../ui/shared";
import { Customize, NextFollowUp } from "./Customize";
import { compose } from "../mail/compose";
import {
  CompanySheet,
  ContactSheet,
  DealSheet,
  StageField,
  TaskRow,
} from "./details";
import { EditorDialog, type Edit, type Editor } from "./forms";
import {
  activeDeals,
  companies,
  contactFor,
  currentContacts,
  dealStats,
  dealsByFollowUp,
  tasksFor,
} from "./records";

type Props = { route: Route; edit: Edit };
const columns = (name: string, n: number) => (
  <>
    {name}
    <span className="o-gw-title-count">{n}</span>
  </>
);
const text = (value: string) => (
  <span className="truncate" title={value}>
    {value || "—"}
  </span>
);
function searchContact(c: Contact, q: string) {
  return matches(q, c.name, c.company, c.role, c.email, c.city, c.list);
}
function SearchPeople({ route, entity }: { route: Route; entity: string }) {
  return (
    <Search
      label={"Search " + entity}
      value={route.query.get("q") ?? ""}
      onChange={(q) => route.setQuery({ q })}
    />
  );
}
function openRecord(route: Route, id: string) {
  go(
    "crm/" +
      route.page +
      "/" +
      id +
      (route.query.size ? "?" + route.query : ""),
  );
}
function NoContacts({ edit }: { edit: Edit }) {
  return (
    <Panel>
      <SectionMessage
        icon={UsersIcon}
        title="Start with a contact"
        actions={
          <Btn onClick={() => edit({ type: "contact" })}>New contact</Btn>
        }
      >
        Add a contact or restore one from Archived contacts.
      </SectionMessage>
    </Panel>
  );
}
function Contacts({ route, edit }: Props) {
  const s = useDemo();
  const list = route.query.get("list") ?? "";
  const archived = route.query.has("archived");
  const [selected, setSelected] = useState(new Set<string>());
  const q = route.query.get("q") ?? "",
    owner = route.query.get("owner");
  const results = s.contacts.filter(
    (c) =>
      !!c.archived === archived &&
      (!list || c.list === list) &&
      (!owner || c.owner === owner) &&
      searchContact(c, q),
  );
  const chosen = results.filter((c) => selected.has(c.id));
  const update = (patch: Partial<Contact>, message: string) => {
    change((d) => {
      for (const c of chosen) Object.assign(contactFor(d, c.id), patch);
    });
    setSelected(new Set());
    toast(message, {
      action: {
        label: "Undo",
        onClick: () =>
          change((d) => {
            for (const c of chosen) {
              const existing = d.contacts.find((p) => p.id === c.id);
              if (existing) {
                if ("list" in patch) existing.list = c.list;
                if ("archived" in patch) existing.archived = c.archived;
              }
            }
          }),
      },
    });
  };
  return (
    <Page
      title={columns(list || "Contacts", results.length)}
      actions={
        <Btn
          variant="primary"
          icon={<PlusIcon />}
          onClick={() => edit({ type: "contact", list })}
        >
          New contact
        </Btn>
      }
    >
      <div className="demo-tools">
        <SearchPeople route={route} entity="contacts" />
        <div className="demo-actions">
          <Pick
            label="Contact owner"
            value={owner ?? ""}
            items={[
              { value: "", label: "All owners" },
              ...team.map((p) => p.name),
            ]}
            onChange={(owner) => route.setQuery({ owner })}
          />
          <Seg
            label="Contact status"
            value={archived ? "archived" : "active"}
            options={[
              { value: "active", label: "Active" },
              { value: "archived", label: "Archived" },
            ]}
            onChange={(v) =>
              route.setQuery({ archived: v === "archived" ? "yes" : undefined })
            }
          />
        </div>
      </div>
      {chosen.length > 0 && (
        <div className="demo-actions">
          <span>{chosen.length} selected</span>
          <DropdownMenu>
            <DropdownMenuTrigger className="o-btn o-btn-secondary">
              <ListPlusIcon />
              Move to list
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {["", ...s.lists].map((name) => (
                <DropdownMenuItem
                  key={name}
                  onClick={() => update({ list: name }, "List updated")}
                >
                  {name || "No list"}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Btn
            icon={archived ? <ArrowUUpLeftIcon /> : <ArchiveIcon />}
            onClick={() =>
              update(
                { archived: !archived },
                archived ? "Contacts restored" : "Contacts archived",
              )
            }
          >
            {archived ? "Restore" : "Archive"}
          </Btn>
          <Btn variant="quiet" onClick={() => setSelected(new Set())}>
            Clear
          </Btn>
        </div>
      )}
      <Panel className="crm-grid">
        {results.length ? (
          <Grid<Contact>
            label="Contacts"
            rows={results}
            getRowId={(c) => c.id}
            selection={{ selected, onChange: setSelected }}
            currentRowId={route.id}
            onRowOpen={(c) => openRecord(route, c.id)}
            columns={[
              {
                id: "name",
                header: "Name",
                cell: (c) => (
                  <Name
                    name={c.name}
                    sub={<span className="crm-on-small">{c.company}</span>}
                  />
                ),
                width: "minmax(0,1.35fr)",
                by: (c) => c.name,
              },
              {
                id: "title",
                header: "Title",
                cell: (c) => text(c.role),
                width: "minmax(0,1fr)",
                hideBelow: 700,
                by: (c) => c.role,
              },
              {
                id: "email",
                header: "Email",
                cell: (c) => (
                  <button
                    className="demo-soft truncate"
                    title={"Email " + c.email}
                    onClick={(e) => {
                      e.stopPropagation();
                      compose({ to: c.email });
                    }}
                  >
                    {c.email}
                  </button>
                ),
                width: "minmax(0,1.5fr)",
                hideBelow: 850,
                by: (c) => c.email,
              },
              {
                id: "company",
                header: "Company",
                cell: (c) => text(c.company),
                width: "minmax(0,1.1fr)",
                hideBelow: 490,
                by: (c) => c.company,
              },
              {
                id: "owner",
                header: "Owner",
                cell: (c) => text(c.owner),
                width: "112px",
                hideBelow: 615,
                by: (c) => c.owner,
              },
              {
                id: "last",
                header: "Last activity",
                cell: (c) => <span className="demo-faint">{when(c.last)}</span>,
                width: "112px",
                align: "end",
                hideBelow: 320,
                by: (c) => c.last,
              },
            ]}
          />
        ) : (
          <Empty
            title={
              archived
                ? "No archived contacts"
                : list && !q && !owner
                  ? "This list has no contacts"
                  : "No matching contacts"
            }
            body={
              list && !q && !owner && !archived
                ? "Select contacts in the main list and choose Move to list."
                : undefined
            }
            action="All contacts"
            reset={() => go("crm/contacts")}
          />
        )}
      </Panel>
    </Page>
  );
}

function Companies({ route, edit }: Props) {
  const s = useDemo();
  const list = companies(currentContacts(s))
    .map((c) => ({
      ...c,
      deals: s.deals.filter((a) => c.group.some((p) => p.id === a.contactId)),
    }))
    .filter((c) =>
      c.group.some((p) => searchContact(p, route.query.get("q") ?? "")),
    );
  return (
    <Page
      title={columns("Companies", list.length)}
      actions={
        <Btn
          variant="primary"
          icon={<PlusIcon />}
          onClick={() => edit({ type: "contact", newCompany: true })}
        >
          New company
        </Btn>
      }
    >
      <SearchPeople route={route} entity="companies" />
      <Panel className="crm-grid">
        {list.length ? (
          <Grid
            label="Companies"
            rows={list}
            getRowId={(c) => c.id}
            onRowOpen={(c) => openRecord(route, c.id)}
            columns={[
              {
                id: "company",
                header: "Company",
                cell: (c) => (
                  <Name
                    name={c.company}
                    sub={<span className="crm-on-small">{c.city}</span>}
                  />
                ),
                width: "minmax(0,1.3fr)",
                by: (c) => c.company,
              },
              {
                id: "city",
                header: "City",
                cell: (c) => text(c.city),
                width: "minmax(0,1fr)",
                hideBelow: 490,
                by: (c) => c.city,
              },
              {
                id: "people",
                header: "Contacts",
                cell: (c) => c.group.length,
                width: "96px",
                hideBelow: 640,
                align: "end",
                by: (c) => c.group.length,
              },
              ...(s.preferences.crm.deals
                ? ([
                    {
                      id: "deals",
                      header: "Deals",
                      cell: (c) => c.deals.length,
                      width: "80px",
                      align: "end",
                      hideBelow: 520,
                      by: (c) => c.deals.length,
                    },
                    {
                      id: "value",
                      header: "Pipeline",
                      cell: (c) =>
                        displayMoney(
                          dealStats(c.deals).pipeline,
                          s.preferences.crm.currency,
                        ),
                      width: "108px",
                      align: "end",
                      by: (c) => dealStats(c.deals).pipeline,
                    },
                  ] satisfies Column<(typeof list)[number]>[])
                : []),
              {
                id: "last",
                header: "Last activity",
                cell: (c) => when(c.last),
                width: "116px",
                hideBelow: 800,
                align: "end",
                by: (c) => c.last,
              },
            ]}
          />
        ) : (
          <Empty
            title="No matching companies"
            reset={() => route.setQuery({ q: undefined })}
          />
        )}
      </Panel>
    </Page>
  );
}
function Deals({ route, edit }: Props) {
  const s = useDemo();
  const q = route.query.get("q") ?? "";
  const filter = route.query.get("stage") ?? "All stages";
  const source =
    s.dealView === "due"
      ? [
          ...dealsByFollowUp(s),
          ...activeDeals(s).filter((d) => !isOpen(d.stage)),
        ]
      : activeDeals(s);
  const deals = source.filter((d) => {
    const c = contactFor(s, d.contactId);
    return (
      (filter === "All stages" ||
        (filter === "Open deals" && isOpen(d.stage)) ||
        filter === d.stage) &&
      matches(q, d.name, c.name, c.company, d.stage)
    );
  });
  const { live, booked, pipeline } = dealStats(deals);
  const person = (d: Deal) => contactFor(s, d.contactId);
  return (
    <Page
      title={columns("Deals", deals.length)}
      actions={
        currentContacts(s).length ? (
          <>
            <Btn onClick={() => route.setQuery({ customize: "tasks" })}>
              {s.dealView ? "Customize view" : "Customize with AI"}
            </Btn>
            <span role="status" className="sr-only">
              {s.dealView === "due"
                ? "Showing follow-ups, overdue first"
                : s.dealView
                  ? "Showing follow-ups under open deals"
                  : "Original deal view"}
            </span>
            <Btn
              variant="primary"
              icon={<PlusIcon />}
              onClick={() => edit({ type: "deal" })}
            >
              New deal
            </Btn>
          </>
        ) : undefined
      }
    >
      {route.query.has("customize") && (
        <Customize close={() => route.setQuery({ customize: undefined })} />
      )}
      <Stats
        items={[
          {
            label: "Pipeline",
            value: displayMoney(pipeline, s.preferences.crm.currency),
          },
          { label: "Open deals", value: live.length },
          {
            label: "Closed won",
            value: displayMoney(booked, s.preferences.crm.currency),
          },
          {
            label: "Due this week",
            value: live.filter((d) => d.close >= day() && d.close <= day(7))
              .length,
          },
        ]}
      />
      <div className="demo-tools">
        <SearchPeople route={route} entity="deals" />
        <Pick
          label="Deal stage"
          value={filter}
          onChange={(stage) => route.setQuery({ stage })}
          items={["All stages", "Open deals", ...stages]}
        />
      </div>
      {!currentContacts(s).length ? (
        <NoContacts edit={edit} />
      ) : (
        <Panel className="crm-grid crm-deals">
          {deals.length ? (
            <Grid<Deal>
              key={s.dealView ?? "default"}
              label="Deals"
              rows={deals}
              currentRowId={route.id}
              getRowId={(d) => d.id}
              onRowOpen={(d) => openRecord(route, d.id)}
              columns={[
                {
                  id: "deal",
                  header: "Deal",
                  cell: (d) => (
                    <div className="crm-deal-name">
                      <Name
                        name={d.name}
                        avatar={false}
                        sub={
                          <span className="crm-on-small">
                            {d.stage} · {person(d).company}
                          </span>
                        }
                      />
                      {s.dealView && isOpen(d.stage) && (
                        <NextFollowUp edit={edit} deal={d} />
                      )}
                    </div>
                  ),
                  width: s.dealView ? "minmax(0,2fr)" : "minmax(0,1.5fr)",
                  by: (d) => d.name,
                },
                {
                  id: "company",
                  header: "Company",
                  cell: (d) => text(person(d).company),
                  width: "minmax(0,1fr)",
                  hideBelow: 680,
                  by: (d) => person(d).company,
                },
                {
                  id: "stage",
                  header: "Stage",
                  cell: (d) => <StageField edit={edit} deal={d} />,
                  width: "180px",
                  hideBelow: 500,
                  by: (d) => stages.indexOf(d.stage),
                },
                {
                  id: "amount",
                  header: "Amount",
                  cell: (d) => money(d.value),
                  width: "108px",
                  align: "end",
                  by: (d) => d.value,
                },
                {
                  id: "owner",
                  header: "Owner",
                  cell: (d) => text(person(d).owner),
                  width: "110px",
                  hideBelow: 910,
                  by: (d) => person(d).owner,
                },
                {
                  id: "close",
                  header: "Close date",
                  cell: (d) => shortDate(d.close),
                  width: "106px",
                  align: "end",
                  hideBelow: 780,
                  by: (d) => d.close,
                },
              ]}
            />
          ) : (
            <Empty title="No deals match" reset={() => go("crm/deals")} />
          )}
        </Panel>
      )}
      {!s.custom && (
        <button className="demo-link self-start" onClick={() => go("build")}>
          Build a coffee sample tracker from these deals
        </button>
      )}
    </Page>
  );
}
function Tasks({ route, edit }: Props) {
  const s = useDemo();
  const filter = route.query.get("status") ?? "Open";
  const tasks = tasksFor(s).filter((t) => {
    const c = contactFor(s, t.contactId);
    return (
      matches(route.query.get("q") ?? "", t.title, c.name, c.company) &&
      (filter === "Completed"
        ? t.done
        : !t.done && (filter === "Open" || t.due <= day()))
    );
  });
  return (
    <Page
      title={columns("Follow-ups", tasks.length)}
      actions={
        currentContacts(s).length ? (
          <Btn
            variant="primary"
            icon={<PlusIcon />}
            onClick={() => edit({ type: "task" })}
          >
            New follow-up
          </Btn>
        ) : undefined
      }
    >
      <div className="demo-tools">
        <SearchPeople route={route} entity="follow-ups" />
        <Seg
          label="View follow-ups"
          value={filter}
          onChange={(status) => route.setQuery({ status })}
          options={["Open", "Due now", "Completed"].map((value) => ({
            value,
            label: value,
          }))}
        />
      </div>
      {!currentContacts(s).length ? (
        <NoContacts edit={edit} />
      ) : (
        <Panel className="demo-clip">
          {tasks.length ? (
            tasks.map((t) => <TaskRow edit={edit} task={t} key={t.id} />)
          ) : (
            <Empty
              title="No follow-ups here"
              reset={route.query.size ? () => go("crm/tasks") : undefined}
              body="Use New follow-up to schedule the next conversation."
            />
          )}
        </Panel>
      )}
    </Page>
  );
}
function Overview({ route, edit }: Props) {
  const s = useDemo();
  const scope = route.query.get("scope") ?? "All deals";
  const { live, won, booked, pipeline } = dealStats(
    activeDeals(s).filter(
      (d) =>
        scope === "All deals" ||
        contactFor(s, d.contactId).owner === owner.name,
    ),
  );
  const due = tasksFor(s).filter((t) => !t.done && t.due <= day());
  return (
    <Page
      title="Overview"
      actions={
        s.preferences.crm.deals && (
          <Pick
            label="Deal owner"
            value={scope}
            onChange={(scope) => route.setQuery({ scope })}
            items={["All deals", "My deals"]}
          />
        )
      }
    >
      {s.preferences.crm.deals && (
        <Stats
          items={[
            {
              label: "Pipeline",
              value: displayMoney(pipeline, s.preferences.crm.currency),
            },
            { label: "Open deals", value: live.length },
            {
              label: "Closed won",
              value: displayMoney(booked, s.preferences.crm.currency),
            },
            { label: "Deals won", value: won.length },
          ]}
        />
      )}
      <div className="demo-pair">
        <Section
          flush
          title="Due and overdue"
          count={due.length}
          actions={
            <Btn size="sm" onClick={() => go("crm/tasks")}>
              All follow-ups
            </Btn>
          }
        >
          {due.length ? (
            due.map((t) => <TaskRow task={t} edit={edit} key={t.id} />)
          ) : (
            <Empty title="You’re all caught up" />
          )}
        </Section>
        <Section flush title="Lists" count={s.lists.length}>
          {s.lists.map((list) => (
            <Item
              key={list}
              title={list}
              meta={
                currentContacts(s).filter((c) => c.list === list).length +
                " contacts"
              }
              onClick={() =>
                go("crm/contacts?list=" + encodeURIComponent(list))
              }
            />
          ))}
        </Section>
      </div>
      {s.preferences.crm.deals && (
        <Section
          flush
          title="Deals in progress"
          count={live.length}
          actions={
            <Btn size="sm" onClick={() => go("crm/deals")}>
              All deals
            </Btn>
          }
        >
          {live.length ? (
            live
              .sort((a, b) => a.close.localeCompare(b.close))
              .slice(0, 6)
              .map((d) => (
                <Item
                  key={d.id}
                  title={d.name}
                  description={
                    contactFor(s, d.contactId).company + " · " + d.stage
                  }
                  meta={money(d.value) + " · " + shortDate(d.close)}
                  onClick={() => go("crm/deals/" + d.id)}
                />
              ))
          ) : (
            <Empty title="No open deals" />
          )}
        </Section>
      )}
      <Section flush title="Recent activity">
        {currentContacts(s)
          .sort((a, b) => b.last - a.last)
          .slice(0, 5)
          .map((c) => (
            <Item
              key={c.id}
              title={c.name}
              description={c.company}
              meta={when(c.last)}
              onClick={() => go("crm/contacts/" + c.id)}
            />
          ))}
      </Section>
    </Page>
  );
}
function QuickSearch({ route }: { route: Route }) {
  const s = useDemo();
  const q = route.query.get("q") ?? "";
  const contacts = currentContacts(s).filter((c) => searchContact(c, q));
  const deals = (s.preferences.crm.deals ? activeDeals(s) : []).filter((d) =>
    matches(q, d.name, d.notes, contactFor(s, d.contactId).company),
  );
  const tasks = tasksFor(s).filter((t) =>
    matches(q, t.title, contactFor(s, t.contactId).name),
  );
  return (
    <Page title="Quick search">
      <Search
        label="Search contacts, deals and tasks"
        autoFocus
        wide
        value={q}
        onChange={(q) => route.setQuery({ q })}
      />
      {!contacts.length && !deals.length && !tasks.length && (
        <Panel>
          <Empty
            title="No records found"
            reset={() => route.setQuery({ q: undefined })}
          />
        </Panel>
      )}
      {!!contacts.length && (
        <Section flush title="Contacts" count={contacts.length}>
          {contacts.map((c) => (
            <Item
              key={c.id}
              title={c.name}
              description={c.company}
              lead={<UsersIcon />}
              onClick={() => go("crm/contacts/" + c.id)}
            />
          ))}
        </Section>
      )}
      {!!deals.length && (
        <Section flush title="Deals" count={deals.length}>
          {deals.map((d) => (
            <Item
              key={d.id}
              title={d.name}
              lead={<BuildingsIcon />}
              description={d.stage}
              meta={money(d.value)}
              onClick={() => go("crm/deals/" + d.id)}
            />
          ))}
        </Section>
      )}
      {!!tasks.length && (
        <Section flush title="Follow-ups" count={tasks.length}>
          {tasks.map((t) => (
            <Item
              key={t.id}
              title={t.title}
              lead={<CheckSquareIcon />}
              description={contactFor(s, t.contactId).name}
              meta={t.done ? "Completed" : dueLabel(t.due)}
              onClick={() => go("crm/contacts/" + t.contactId)}
            />
          ))}
        </Section>
      )}
    </Page>
  );
}

export function CRM({ route }: { route: Route }) {
  const s = useDemo();
  const [editor, edit] = useState<Editor | null>(null);
  const { page, id } = route;
  const dialog =
    route.query.get("new") === "list" ? { type: "list" as const } : editor;
  const closeDialog = () => {
    edit(null);
    if (route.query.has("new")) route.setQuery({ new: undefined });
  };
  const close = () =>
    go("crm/" + page + (route.query.size ? "?" + route.query : ""), true);
  const contact = s.contacts.find((c) => c.id === id);
  const deal = s.deals.find((c) => c.id === id);
  if (page === "deals" && !s.preferences.crm.deals)
    return (
      <Page title="Deals">
        <SectionMessage title="Deals are turned off">
          Your pipeline is saved.{" "}
          <button className="demo-link" onClick={() => go("crm/settings")}>
            Turn on deals in Settings
          </button>
        </SectionMessage>
      </Page>
    );
  const views: Record<string, ReactNode> = {
    companies: <Companies route={route} edit={edit} />,
    deals: <Deals route={route} edit={edit} />,
    tasks: <Tasks route={route} edit={edit} />,
    overview: <Overview route={route} edit={edit} />,
    search: <QuickSearch route={route} />,
    settings: <CRMSettings route={route} edit={edit} />,
  };
  return (
    <>
      {views[page] ?? (
        <Contacts key={route.query.get("list")} route={route} edit={edit} />
      )}
      {contact && page === "contacts" && (
        <ContactSheet contact={contact} edit={edit} close={close} />
      )}
      {contact && page === "companies" && (
        <CompanySheet contact={contact} edit={edit} close={close} />
      )}
      {deal && page === "deals" && (
        <DealSheet deal={deal} edit={edit} close={close} />
      )}
      {dialog && <EditorDialog edit={dialog} close={closeDialog} />}
    </>
  );
}
