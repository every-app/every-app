import * as React from "react";
import { cn } from "cn";
import { useInSection } from "@/client/components/sectionContext";

// Drawn as an Optic table (`.o-tbl`): 12px headers in the third ink, hairline
// rows, the hover and selection tints, and the first and last cells' text on
// the panel's pad. Cells wrap, because tables hold long URLs and titles.

/** The panel around a table and its toolbar or footer. The table runs edge to edge. */
/** A table's panel; inside a settings section, the section's panel is it. */
function TableCard({ className, ...props }: React.ComponentProps<"div">) {
  const inSection = useInSection();
  return (
    <div
      data-slot="table-card"
      className={cn(
        !inSection && "o-panel o-thick o-cast overflow-clip",
        className,
      )}
      {...props}
    />
  );
}

function Table({
  className,
  containerClassName,
  ...props
}: React.ComponentProps<"table"> & { containerClassName?: string }) {
  return (
    <div
      data-slot="table-container"
      className={cn("relative w-full overflow-x-auto", containerClassName)}
    >
      <table
        data-slot="table"
        className={cn(
          "w-full caption-bottom text-(length:--o-t-sm) leading-5",
          className,
        )}
        {...props}
      />
    </div>
  );
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn(
        "[&_tr]:border-b [&_tr]:border-(--o-line) [&_tr]:hover:bg-transparent",
        className,
      )}
      {...props}
    />
  );
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  );
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t border-(--o-line) font-medium [&>tr]:last:border-b-0",
        className,
      )}
      {...props}
    />
  );
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b border-(--o-line) transition-colors hover:bg-(--o-hover) has-aria-expanded:bg-(--o-hover) data-[state=selected]:bg-(--o-checked)",
        className,
      )}
      {...props}
    />
  );
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-9 px-3 text-left align-middle text-(length:--o-t-xs) font-medium whitespace-nowrap text-(--o-ink-3) first:pl-(--o-pad) last:pr-(--o-pad) [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "px-3 py-2 align-middle first:pl-(--o-pad) last:pr-(--o-pad) [&:has([role=checkbox])]:pr-0",
        className,
      )}
      {...props}
    />
  );
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-(--o-ink-2)", className)}
      {...props}
    />
  );
}

export {
  Table,
  TableCard,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
};
