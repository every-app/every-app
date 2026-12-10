import type { ReactNode } from "react";
import { DotsThreeIcon as MoreHorizontal } from "@phosphor-icons/react";
import { cn } from "cn";
import { Button } from "@/client/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/client/components/ui/dropdown-menu";

/** The kebab menu at the end of a table row. Children are `DropdownMenuItem`s. */
export function RowActionsMenu({
  label,
  children,
  className,
}: {
  /** Accessible name of the trigger, for example "Actions for Monthly check-in". */
  label: string;
  children: ReactNode;
  /** The trigger's class, for a menu placed outside a table row. */
  className?: string;
}) {
  return (
    <DropdownMenu>
      {/* Pulled out by its inset, so the dots sit on the row's right edge. */}
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("-mr-1.5", className)}
            aria-label={label}
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
