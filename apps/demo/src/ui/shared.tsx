import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { cn } from "cn";
import {
  CaretRightIcon,
  MagnifyingGlassIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  Btn,
  GlassDialog,
  Panel,
  SectionMessage,
  usePageShortcuts,
} from "@/client/components/optic";
import {
  DataGrid,
  type GridColumn,
  type GridSort,
} from "@/client/components/optic/DataGrid";
import { Kbd } from "@/client/components/ui/kbd";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/client/components/ui/sheet";
import { initials } from "../data/model";

export function IconButton({
  label,
  children,
  className,
  ...props
}: ComponentProps<typeof Btn> & { label: string }) {
  return (
    <Btn
      variant="quiet"
      title={label}
      aria-label={label}
      className={cn("o-icon-btn", className)}
      {...props}
    >
      {children}
    </Btn>
  );
}

export const shortcut =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘"
    : "Ctrl+";
export function Search({
  value,
  onChange,
  label,
  placeholder,
  keys = false,
  wide,
  autoFocus,
  onSubmit,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  placeholder?: string;
  keys?: boolean;
  wide?: boolean;
  autoFocus?: boolean;
  onSubmit?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  usePageShortcuts(keys ? { "/": () => input.current?.focus() } : {});
  return (
    <label
      className={cn("o-field o-gw-search demo-search", wide && "demo-wide")}
    >
      <MagnifyingGlassIcon aria-hidden />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder ?? label + "…"}
        autoFocus={autoFocus}
        data-shortcut={keys ? "search" : undefined}
        ref={input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onChange("");
            input.current?.blur();
          }
          if (e.key === "Enter" && onSubmit) {
            e.preventDefault();
            onSubmit();
          }
        }}
      />
      {keys && !value ? (
        <Kbd className="hidden md:inline-flex">{shortcut}K</Kbd>
      ) : null}
      {value ? (
        <button
          type="button"
          className="o-ws-clear"
          aria-label="Clear search"
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <XIcon aria-hidden />
        </button>
      ) : null}
    </label>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="demo-field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
export function Pick({
  label,
  value,
  items,
  onChange,
  className,
  disabled,
}: {
  label: string;
  value: string;
  items: readonly (string | { value: string; label: string })[];
  onChange: (value: string) => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <select
      className={cn("o-input demo-pick", className)}
      aria-label={label}
      value={value}
      disabled={disabled}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value)}
    >
      {items.map((item) =>
        typeof item === "string" ? (
          <option key={item} value={item}>
            {item}
          </option>
        ) : (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ),
      )}
    </select>
  );
}
export function FormDialog({
  title,
  description,
  children,
  onClose,
  onSave,
  save = "Save",
  disabled,
  wide,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  onSave: (data: FormData) => void;
  save?: string;
  disabled?: boolean;
  wide?: boolean;
}) {
  return (
    <GlassDialog
      title={title}
      description={description}
      onClose={onClose}
      size={wide ? "lg" : "md"}
    >
      <form
        className="demo-form"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(new FormData(e.currentTarget));
        }}
      >
        <div className="demo-fields">{children}</div>
        <div className="o-dialog-actions">
          <Btn variant="quiet" onClick={onClose}>
            Cancel
          </Btn>
          <Btn type="submit" variant="primary" disabled={disabled}>
            {save}
          </Btn>
        </div>
      </form>
    </GlassDialog>
  );
}
export const field = (data: FormData, key: string) =>
  String(data.get(key) ?? "").trim();

export function Detail({
  title,
  description,
  children,
  onClose,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  actions?: ReactNode;
}) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent className="demo-detail">
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          {description && <SheetDescription>{description}</SheetDescription>}
        </SheetHeader>
        {actions && (
          <div className="demo-actions demo-detail-actions">{actions}</div>
        )}
        <div className="demo-detail-body">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
export function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="demo-avatar"
      data-color={name.charCodeAt(0) % 5}
    >
      {initials(name)}
    </span>
  );
}
export function Name({
  name,
  sub,
  avatar = true,
}: {
  name: string;
  sub?: ReactNode;
  avatar?: boolean;
}) {
  return (
    <span className="demo-name">
      {avatar && <Avatar name={name} />}
      <span className="demo-name-text">
        <b title={name}>{name}</b>
        {sub && <span>{sub}</span>}
      </span>
    </span>
  );
}
export function Item({
  title,
  description,
  lead,
  meta,
  onClick,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  lead?: ReactNode;
  meta?: ReactNode;
  onClick?: () => void;
  children?: ReactNode;
}) {
  const body = (
    <>
      {lead && <span className="demo-item-lead">{lead}</span>}
      <span className="demo-item-text">
        <b>{title}</b>
        {description && <span>{description}</span>}
      </span>
      {meta && <span className="demo-item-meta">{meta}</span>}
      {onClick && <CaretRightIcon className="demo-chevron" aria-hidden />}
      {children}
    </>
  );
  return onClick ? (
    <button type="button" className="demo-item" onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="demo-item">{body}</div>
  );
}
export function Empty({
  title,
  body,
  reset,
  action = "Clear filters",
}: {
  title: string;
  body?: string;
  reset?: () => void;
  action?: string;
}) {
  return (
    <SectionMessage
      title={title}
      actions={reset ? <Btn onClick={reset}>{action}</Btn> : null}
    >
      {body}
    </SectionMessage>
  );
}
export function Stats({
  items,
}: {
  items: {
    label: string;
    value: ReactNode;
    note?: ReactNode;
    onClick?: () => void;
  }[];
}) {
  return (
    <Panel className="demo-stats">
      {items.map(({ label, value, note, onClick }) => {
        const content = (
          <>
            <span>{label}</span>
            <b>{value}</b>
            {note && <small>{note}</small>}
          </>
        );
        return onClick ? (
          <button key={label} onClick={onClick}>
            {content}
          </button>
        ) : (
          <div key={label}>{content}</div>
        );
      })}
    </Panel>
  );
}
export type Column<T> = GridColumn<T> & { by?: (row: T) => string | number };
export function Grid<T>({
  columns,
  rows,
  initial,
  ...props
}: Omit<ComponentProps<typeof DataGrid<T>>, "columns" | "sort" | "onSort"> & {
  columns: Column<T>[];
  initial?: GridSort;
}) {
  const [sort, setSort] = useState<GridSort | undefined>(initial);
  const by = columns.find((c) => c.id === sort?.field)?.by;
  const list =
    sort && by
      ? [...rows].sort((a, b) => {
          const x = by(a),
            y = by(b);
          const cmp =
            typeof x === "number" && typeof y === "number"
              ? x - y
              : String(x).localeCompare(String(y), undefined, {
                  numeric: true,
                  sensitivity: "base",
                });
          return sort.dir === "asc" ? cmp : -cmp;
        })
      : rows;
  return (
    <DataGrid<T>
      {...props}
      columns={columns.map((c) => ({ ...c, sortable: !!c.by }))}
      rows={list}
      sort={sort}
      onSort={(field) =>
        setSort({
          field,
          dir:
            sort?.field === field
              ? sort.dir === "asc"
                ? "desc"
                : "asc"
              : "asc",
        })
      }
    />
  );
}
