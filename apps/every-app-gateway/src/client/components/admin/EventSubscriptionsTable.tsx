import { createContext, useContext, type ReactNode } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import {
  ArrowUpRightIcon as ArrowUpRight,
  EnvelopeIcon as Mail,
  ListIcon as List,
  PaperPlaneTiltIcon as Send,
  PauseIcon as Pause,
  PencilSimpleIcon as Pencil,
  PlayIcon as Play,
  TrashIcon as Trash2,
  WebhooksLogoIcon as Webhook,
} from "@phosphor-icons/react";
import { RowActionsMenu } from "@/client/components/RowActionsMenu";
import {
  CardSlot,
  DataTable,
  useDataTable,
} from "@/client/components/table/DataTable";
import { DateCell } from "@/client/components/table/DateCell";
import { useTableSearch } from "@/client/components/table/useTableSearch";
import { Badge } from "@/client/components/ui/badge";
import { Button } from "@/client/components/ui/button";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/client/components/ui/dropdown-menu";
import { Switch } from "@/client/components/ui/switch";
import {
  EVENTS_DOCS_URL,
  isEverything,
  subscriptionTarget,
} from "@/client/lib/events";
import type {
  EventLastDeliveryStatus,
  EventSubscription,
} from "@/types/events";
import { CountCell } from "./CountCell";

type SubscriptionActions = {
  onToggle: (subscription: EventSubscription, enabled: boolean) => void;
  onTest: (subscription: EventSubscription) => void;
  onDeliveries: (subscription: EventSubscription) => void;
  onEdit: (subscription: EventSubscription) => void;
  onRemove: (subscription: EventSubscription) => void;
  /** The subscription whose switch is being saved: it waits. */
  togglingId: string | null;
  /** The subscription a test is being sent to. */
  testingId: string | null;
};

interface EventSubscriptionsTableProps extends SubscriptionActions {
  subscriptions: EventSubscription[];
  isLoading: boolean;
  /** A load failure, shown above the rows (or in their place). */
  error?: ReactNode;
  /** The "Add subscription" button, for the empty state. */
  addAction?: ReactNode;
}

// The cells read the page's callbacks from context, so the columns stay one
// module-level array (see GroupsTable).
const SubscriptionRowContext = createContext<SubscriptionActions | null>(null);

function useSubscriptionActions() {
  const context = useContext(SubscriptionRowContext);
  if (!context) {
    throw new Error("EventSubscriptionsTable cells need their context");
  }
  return context;
}

/** How many event chips a row shows before "+N more". */
const CHIPS_SHOWN = 3;

/** The usual state is plain text; only an exception is a chip. */
const STATUS_BADGES: Record<
  Exclude<EventLastDeliveryStatus, "delivered">,
  { label: string; variant: "warning" | "destructive" }
> = {
  failed: { label: "Failed", variant: "warning" },
  dead: { label: "Dead", variant: "destructive" },
};

function subscriptionSearchText(subscription: EventSubscription) {
  return [
    subscription.name,
    subscription.description,
    subscriptionTarget(subscription),
    ...subscription.events,
  ];
}

function NameCell({ subscription }: { subscription: EventSubscription }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="truncate font-medium">{subscription.name}</span>
      {subscription.builtin ? (
        <Badge variant="outline" size="sm" className="shrink-0">
          Built-in
        </Badge>
      ) : null}
    </div>
  );
}

function TargetCell({ subscription }: { subscription: EventSubscription }) {
  const Icon = subscription.sink === "email" ? Mail : Webhook;
  const target = subscriptionTarget(subscription);
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate" title={target}>
        {target}
      </span>
    </span>
  );
}

function EventsCell({ subscription }: { subscription: EventSubscription }) {
  if (isEverything(subscription.events)) {
    return <Badge variant="soft">All events</Badge>;
  }
  const shown = subscription.events.slice(0, CHIPS_SHOWN);
  const more = subscription.events.length - shown.length;
  return (
    <span className="flex flex-wrap gap-1">
      {shown.map((pattern) => (
        <Badge key={pattern} variant="outline" className="font-mono">
          {pattern}
        </Badge>
      ))}
      {more > 0 ? (
        <Badge
          variant="secondary"
          title={subscription.events.slice(CHIPS_SHOWN).join(", ")}
        >
          +{more} more
        </Badge>
      ) : null}
    </span>
  );
}

function LastDeliveryCell({
  subscription,
}: {
  subscription: EventSubscription;
}) {
  const { onDeliveries } = useSubscriptionActions();
  const status = subscription.lastDeliveryStatus;
  if (!subscription.lastDeliveryAt || !status) {
    return <span className="text-muted-foreground">Nothing sent yet</span>;
  }
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 md:flex-col md:items-start">
      <span className="flex items-center gap-2">
        {status === "delivered" ? (
          <span className="text-muted-foreground">Delivered</span>
        ) : (
          <Badge variant={STATUS_BADGES[status].variant}>
            {STATUS_BADGES[status].label}
          </Badge>
        )}
        {subscription.consecutiveFailures > 0 ? (
          // How many attempts in a row failed, in plain ink: the state's dot
          // is the one mark. The count opens the deliveries, where each one
          // says why.
          <span className="flex items-center gap-1 text-xs whitespace-nowrap text-(--o-ink-2)">
            <CountCell
              count={subscription.consecutiveFailures}
              noun="failure"
              aria-label={`Show the deliveries of ${subscription.name}`}
              onClick={() => onDeliveries(subscription)}
              className="text-xs text-inherit hover:text-inherit"
            />
            <span>in a row</span>
          </span>
        ) : null}
      </span>
      <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        <DateCell value={subscription.lastDeliveryAt} withTime />
      </span>
    </span>
  );
}

function EnabledCell({ subscription }: { subscription: EventSubscription }) {
  const { onToggle, togglingId } = useSubscriptionActions();
  return (
    // A flex box, so the switch centers on the row instead of its text baseline.
    <div className="flex">
      <Switch
        checked={subscription.enabled}
        disabled={togglingId === subscription.id}
        aria-label={`Send events to ${subscription.name}`}
        onCheckedChange={(checked) => onToggle(subscription, checked)}
      />
    </div>
  );
}

function ActionsCell({ subscription }: { subscription: EventSubscription }) {
  const actions = useSubscriptionActions();
  return (
    <RowActionsMenu label={`Actions for ${subscription.name}`}>
      <DropdownMenuItem
        disabled={actions.testingId === subscription.id}
        onClick={() => actions.onTest(subscription)}
      >
        <Send />
        Send test
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => actions.onDeliveries(subscription)}>
        <List />
        Deliveries
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => actions.onEdit(subscription)}>
        <Pencil />
        Edit
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={actions.togglingId === subscription.id}
        onClick={() => actions.onToggle(subscription, !subscription.enabled)}
      >
        {subscription.enabled ? <Pause /> : <Play />}
        {subscription.enabled ? "Disable" : "Enable"}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="destructive"
        onClick={() => actions.onRemove(subscription)}
      >
        <Trash2 />
        Remove
      </DropdownMenuItem>
    </RowActionsMenu>
  );
}

const columns: ColumnDef<EventSubscription>[] = [
  {
    id: "name",
    header: "Name",
    meta: { cellClassName: "max-w-[240px]" },
    cell: ({ row }) => <NameCell subscription={row.original} />,
  },
  {
    id: "target",
    header: "Target",
    meta: { cellClassName: "max-w-[240px]", card: CardSlot.BareDetail },
    cell: ({ row }) => <TargetCell subscription={row.original} />,
  },
  {
    id: "events",
    header: "Events",
    meta: { cellClassName: "max-w-[280px]", card: CardSlot.Hidden },
    cell: ({ row }) => <EventsCell subscription={row.original} />,
  },
  {
    id: "lastDelivery",
    header: "Last delivery",
    meta: { card: CardSlot.BareDetail },
    cell: ({ row }) => <LastDeliveryCell subscription={row.original} />,
  },
  {
    id: "enabled",
    header: "On",
    meta: { headerClassName: "w-14", card: CardSlot.Trailing },
    cell: ({ row }) => <EnabledCell subscription={row.original} />,
  },
  {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    meta: { headerClassName: "w-10" },
    cell: ({ row }) => <ActionsCell subscription={row.original} />,
  },
];

/** What an empty Events tab offers: Add, and the docs. */
function EventsEmptyActions({ addAction }: { addAction?: ReactNode }) {
  return (
    <>
      {addAction}
      <Button
        variant="ghost"
        nativeButton={false}
        render={<a href={EVENTS_DOCS_URL} target="_blank" rel="noreferrer" />}
      >
        How events work
        <ArrowUpRight data-icon="inline-end" />
      </Button>
    </>
  );
}

export function EventSubscriptionsTable({
  subscriptions,
  isLoading,
  error,
  addAction,
  ...actions
}: EventSubscriptionsTableProps) {
  const { rows, search } = useTableSearch(
    subscriptions,
    subscriptionSearchText,
    "subscriptions",
  );
  const table = useDataTable({
    data: rows,
    columns,
    getRowId: (subscription) => subscription.id,
  });

  return (
    <SubscriptionRowContext.Provider value={actions}>
      <DataTable
        table={table}
        isLoading={isLoading}
        error={error}
        search={search}
        empty={{
          icon: Webhook,
          title: "No event subscriptions yet",
          action: <EventsEmptyActions addAction={addAction} />,
        }}
      />
    </SubscriptionRowContext.Provider>
  );
}
