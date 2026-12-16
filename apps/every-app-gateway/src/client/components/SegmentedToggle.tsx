import type { ReactNode } from "react";
import { Seg } from "@/client/components/optic";

/**
 * `Compact` sits in a menu and `Filter` with a table's other filters, both
 * Optic's small (28px) segmented control; `Toolbar` matches the other 32px
 * controls on a row.
 */
export enum SegmentedToggleSize {
  Compact = "compact",
  Filter = "filter",
  Toolbar = "toolbar",
}

interface SegmentedToggleItem<T extends string> {
  value: T;
  /** Omit it for a text-only segment (with `showLabels`). */
  icon?: ReactNode;
  label: string;
}

/**
 * A single-choice segmented control: Optic's `Seg`, a recessed well with the
 * glass lozenge under the chosen item. The items are radios.
 */
export function SegmentedToggle<T extends string>({
  label,
  items,
  value,
  onChange,
  showLabels = false,
  fullWidth = false,
  size = SegmentedToggleSize.Compact,
}: {
  /** The accessible name of the group: "Theme". */
  label: string;
  items: SegmentedToggleItem<T>[];
  value: T;
  onChange: (value: T) => void;
  showLabels?: boolean;
  /** The track fills its container and the segments share it equally. */
  fullWidth?: boolean;
  size?: SegmentedToggleSize;
}) {
  return (
    <Seg
      label={label}
      value={value}
      onChange={onChange}
      size={size === SegmentedToggleSize.Toolbar ? "md" : "sm"}
      block={fullWidth}
      options={items.map((item) => ({
        value: item.value,
        label: (
          <span className="inline-flex items-center justify-center gap-1.5 [&_svg]:size-3.5">
            {item.icon}
            {showLabels ? (
              item.label
            ) : (
              <span className="sr-only">{item.label}</span>
            )}
          </span>
        ),
      }))}
    />
  );
}
