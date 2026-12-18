import { useMemo, type ReactNode } from "react";
import { toast } from "sonner";
import {
  CardSlot,
  DataTable,
  useDataTable,
} from "@/client/components/table/DataTable";
import { SortableHeader } from "@/client/components/table/SortableHeader";
import { useTableSearch } from "@/client/components/table/useTableSearch";
import { RowActionsMenu } from "@/client/components/RowActionsMenu";
import { DropdownMenuItem } from "@/client/components/ui/dropdown-menu";
import { Button } from "@/client/components/ui/button";
import { PlusIcon } from "@phosphor-icons/react";
import { change } from "../store";
import { audit, type Workspace } from "./workspace";

export function edit(
  action: string,
  subject: string,
  update: (w: Workspace) => void,
  message = action,
) {
  change(({ workspace: w }) => {
    update(w);
    audit(w, action, subject);
  });
  toast.success(message);
}

export function Add({
  children,
  onClick,
  secondary = false,
}: {
  children: ReactNode;
  onClick: () => void;
  secondary?: boolean;
}) {
  return (
    <Button
      variant={secondary ? "outline" : "default"}
      aria-haspopup="dialog"
      onClick={onClick}
    >
      <PlusIcon data-icon="inline-start" />
      {children}
    </Button>
  );
}

type Action = {
  label: string;
  run: () => void;
  danger?: boolean;
  icon?: ReactNode;
};
export function Menu({ name, items }: { name: string; items: Action[] }) {
  return (
    <RowActionsMenu label={"Actions for " + name}>
      {items.map((item) => (
        <DropdownMenuItem
          key={item.label}
          variant={item.danger ? "destructive" : "default"}
          onClick={item.run}
        >
          {item.icon}
          {item.label}
        </DropdownMenuItem>
      ))}
    </RowActionsMenu>
  );
}

// For the pages whose columns live inside Gateway routes, keep the Gateway's
// table, card layout, search, sort, pagination and menu without its data hooks.
type Row = {
  id: string;
  cells: ReactNode[];
  values: (number | string)[];
  actions: ReactNode;
  open?: () => void;
};
type Columns = Parameters<typeof useDataTable<Row>>[0]["columns"];
const searchText = (row: Row) => row.values.map(String);
export function Records({
  headings,
  rows,
  noun,
  empty,
  action,
  clickable = false,
}: {
  headings: string[];
  rows: Row[];
  noun: string;
  empty?: string;
  action?: ReactNode;
  clickable?: boolean;
}) {
  const columns = useMemo<Columns>(
    () => [
      ...headings.map<Columns[number]>((name, i) => ({
        id: name,
        accessorFn: (row) => row.values[i],
        header: ({ column }) => <SortableHeader column={column} label={name} />,
        cell: ({ row }) => row.original.cells[i],
        meta: {
          label: name,
          card:
            name === "Apps"
              ? CardSlot.Footer
              : name === "Status"
                ? CardSlot.Trailing
                : undefined,
          cellClassName:
            name === "Last used"
              ? "whitespace-nowrap text-muted-foreground tabular-nums"
              : i === 0
                ? "font-medium"
                : "max-w-[360px] wrap-anywhere whitespace-normal",
        },
      })),
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        cell: ({ row }) => row.original.actions,
        meta: { cellClassName: "w-10 text-right" },
      },
    ],
    [headings],
  );
  const search = useTableSearch(rows, searchText, noun);
  const table = useDataTable({
    columns,
    data: search.rows,
    getRowId: (r) => r.id,
    withSorting: true,
  });
  return (
    <DataTable
      table={table}
      search={search.search}
      empty={{ title: empty ?? "No " + noun, action }}
      onRowClick={
        clickable
          ? (row, e) => {
              if (
                e.target instanceof Element &&
                !e.target.closest("a,button,[role=menuitem],[role=menu]")
              )
                row.original.open?.();
            }
          : undefined
      }
    />
  );
}

export function Choices({
  title,
  items,
  name = "selection",
}: {
  title: string;
  items: {
    id: string;
    label: string;
    checked: boolean;
    disabled?: boolean;
    note?: string;
  }[];
  name?: string;
}) {
  return (
    <fieldset className="demo-choices">
      <legend>{title}</legend>
      {items.map((item) => (
        <label key={item.id}>
          <input
            type="checkbox"
            name={name}
            value={item.id}
            defaultChecked={item.checked}
            disabled={item.disabled}
          />
          <span>
            {item.label}
            {item.note && <small>{item.note}</small>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
