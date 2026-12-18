import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { PlugsConnectedIcon as Unplug } from "@phosphor-icons/react";
import {
  TitleCell,
  AppsCell,
} from "@/client/components/admin/IntegrationCells";
import { ErrorState } from "@/client/components/ErrorState";
import { RowActionsMenu } from "@/client/components/RowActionsMenu";
import { SettingsSection } from "@/client/components/SettingsLayout";
import {
  CardSlot,
  DataTable,
  useDataTable,
} from "@/client/components/table/DataTable";
import { SortableHeader } from "@/client/components/table/SortableHeader";
import { useTableSearch } from "@/client/components/table/useTableSearch";
import { Button } from "@/client/components/ui/button";
import { DropdownMenuItem } from "@/client/components/ui/dropdown-menu";
import { ConnectionVia } from "@every-app/sdk/internal";
import {
  useConnectionRemoval,
  type AppAccess,
} from "@/client/components/ConnectionRemoval";
import { ConnectionStatusBadge } from "@/client/components/ConnectionStatusBadge";
import {
  DATE_CELL,
  DateCell,
  dateSortValue,
} from "@/client/components/table/DateCell";
import { scopesText } from "@/client/lib/oauthProviders";
import { listAllConnections } from "@/serverFunctions/connections";
import {
  CONNECTIONS_KEY,
  useRefreshIntegrations,
} from "@/client/hooks/useRefreshIntegrations";

export const Route = createFileRoute("/_app/admin/member-accounts")({
  component: MemberAccountsPage,
});

type Connection = Awaited<
  ReturnType<typeof listAllConnections>
>["connections"][number];

/** Whose connection it is: their email, or their id when no email is known. */
function personOf(connection: Connection): string {
  return connection.userEmail ?? connection.userId;
}

function connectionSearchText(connection: Connection) {
  return [
    personOf(connection),
    connection.label,
    connection.providerName,
    ...connection.apps.map((app) => app.name),
  ];
}

/** The first scope and how many more, until opened. */
function ScopesCell({ scopes }: { scopes: readonly string[] }) {
  const [open, setOpen] = useState(false);
  if (scopes.length <= 1) return <>{scopesText(scopes)}</>;
  const toggle = (
    <Button
      variant="link"
      size="xs"
      className="h-auto px-0 font-sans text-xs text-muted-foreground hover:text-foreground"
      aria-expanded={open}
      onClick={() => setOpen(!open)}
    >
      {open ? "Show less" : `+${scopes.length - 1} more`}
    </Button>
  );
  return open ? (
    <div className="flex flex-col items-start gap-0.5 whitespace-normal">
      <span className="wrap-anywhere">{scopesText(scopes)}</span>
      {toggle}
    </div>
  ) : (
    <div className="flex items-center gap-1.5">
      <span className="truncate">{scopes[0]}</span>
      {toggle}
    </div>
  );
}

function connectionColumns({
  onDisconnect,
  onRemoveApp,
}: {
  onDisconnect: (connection: Connection) => void;
  onRemoveApp: (access: AppAccess<Connection>) => void;
}): ColumnDef<Connection>[] {
  return [
    {
      id: "who",
      accessorFn: personOf,
      header: ({ column }) => <SortableHeader column={column} label="Who" />,
      meta: { label: "Who", cellClassName: "max-w-[240px]" },
      cell: ({ row: { original: connection } }) => (
        <TitleCell
          title={personOf(connection)}
          subtitle={
            connection.label !== personOf(connection) ? connection.label : null
          }
        />
      ),
    },
    {
      accessorKey: "providerName",
      header: ({ column }) => (
        <SortableHeader column={column} label="Provider" />
      ),
      meta: {
        label: "Provider",
        cellClassName: "whitespace-nowrap",
        card: CardSlot.BareDetail,
      },
    },
    {
      id: "apps",
      header: "Apps",
      enableSorting: false,
      meta: { cellClassName: "max-w-[280px]", card: CardSlot.Footer },
      cell: ({ row: { original: connection } }) => (
        <AppsCell
          apps={connection.apps}
          onRemove={(app) => onRemoveApp({ connection, app })}
        />
      ),
    },
    {
      id: "scopes",
      header: "Scopes",
      enableSorting: false,
      meta: {
        cellClassName: "max-w-[240px] font-mono text-xs text-muted-foreground",
        card: CardSlot.Hidden,
      },
      // A connection through Composio holds services, not scopes.
      cell: ({ row: { original: connection } }) =>
        connection.via === ConnectionVia.Composio ? (
          <span className="block truncate font-sans">
            Composio:{" "}
            {connection.services.map((service) => service.name).join(", ")}
          </span>
        ) : (
          <ScopesCell scopes={connection.scopes} />
        ),
    },
    {
      accessorKey: "status",
      header: "Status",
      enableSorting: false,
      meta: { card: CardSlot.BareDetail },
      cell: ({ row: { original: connection } }) => (
        <ConnectionStatusBadge connection={connection} />
      ),
    },
    {
      id: "lastUsedAt",
      accessorFn: (connection) => dateSortValue(connection.lastUsedAt, 0),
      header: ({ column }) => (
        <SortableHeader column={column} label="Last used" />
      ),
      meta: {
        label: "Last used",
        cellClassName: DATE_CELL,
        card: CardSlot.Hidden,
      },
      cell: ({ row: { original: connection } }) => (
        <DateCell value={connection.lastUsedAt} />
      ),
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      meta: { headerClassName: "w-10" },
      cell: ({ row: { original: connection } }) => (
        <RowActionsMenu
          label={`Actions for ${personOf(connection)}'s ${connection.providerName} connection`}
        >
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onDisconnect(connection)}
          >
            <Unplug />
            Disconnect
          </DropdownMenuItem>
        </RowActionsMenu>
      ),
    },
  ];
}

function MemberAccountsPage() {
  const refresh = useRefreshIntegrations();
  const connectionsQuery = useQuery({
    queryKey: CONNECTIONS_KEY,
    queryFn: () => listAllConnections(),
  });
  const removal = useConnectionRemoval<Connection>({
    person: personOf,
    onChanged: refresh,
  });

  const connectionCols = useMemo(
    () =>
      connectionColumns({
        onDisconnect: removal.askDisconnect,
        onRemoveApp: removal.askRemoveApp,
      }),
    [removal.askDisconnect, removal.askRemoveApp],
  );
  const connectionSearch = useTableSearch(
    connectionsQuery.data?.connections ?? [],
    connectionSearchText,
    "connections",
  );
  const connectionsTable = useDataTable({
    data: connectionSearch.rows,
    columns: connectionCols,
    getRowId: (connection) => connection.id,
    withSorting: true,
  });

  return (
    <>
      <SettingsSection
        title="Member accounts"
        hint="Review accounts linked by everyone in this workspace. Only the person who linked an account can reconnect it."
      >
        <DataTable
          isLoading={connectionsQuery.isLoading}
          table={connectionsTable}
          error={
            connectionsQuery.isError ? (
              <ErrorState
                message="Couldn't load the connections."
                onRetry={() => void connectionsQuery.refetch()}
                isRetrying={connectionsQuery.isFetching}
              />
            ) : undefined
          }
          search={connectionSearch.search}
          startsEmpty
          empty={{
            icon: null,
            title: "No linked accounts yet",
            description: "Members link accounts from inside an app.",
          }}
        />
      </SettingsSection>

      {removal.dialogs}
    </>
  );
}
