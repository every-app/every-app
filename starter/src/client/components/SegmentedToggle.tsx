import type { ReactNode } from "react";
import { cn } from "cn";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@/client/components/ui/toggle-group";

/** A choice of one, as a row of segments. Each is a toggle with `aria-pressed`. */
export function SegmentedToggle<T extends string>({
  label,
  items,
  value,
  onChange,
  className,
}: {
  /** What is being chosen, for screen readers. */
  label: string;
  items: { value: T; label: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <ToggleGroup
      aria-label={label}
      spacing={0.5}
      value={[value]}
      onValueChange={(next) => {
        // A press on the active item empties the group. Keep one item on.
        const picked = items.find((item) => item.value === next[0]);
        if (picked) onChange(picked.value);
      }}
      className={cn(
        "h-8 rounded-lg bg-foreground/5 p-[3px] inset-shadow-xs dark:bg-black/25",
        className,
      )}
    >
      {items.map((item) => (
        <ToggleGroupItem
          key={item.value}
          value={item.value}
          className="h-full min-w-0 flex-1 rounded-md text-xs text-muted-foreground hover:bg-transparent aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs dark:aria-pressed:bg-foreground/10"
        >
          {item.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
