import { cn } from "cn";

type CountCellProps = {
  count: number;
  /** Singular; an "s" is added unless the count is 1. */
  noun: string;
  onClick: () => void;
  /** What opens, appended after the count: "3 users. Manage access to Notes". */
  "aria-label": string;
  className?: string;
};

/**
 * "3 users": a count that opens the list it counts. Muted text with a hover
 * underline rather than a ghost button, so a column of counts (or of zeros)
 * does not read as a column of labels; no verb at any count, since the
 * dialog it opens says what can be done. For the Apps and Groups tables.
 *
 * The text takes the size of what holds it: a table cell's, or the
 * smaller line under a name on a phone's row.
 *
 * The accessible name is the visible text first, then what opens, so a
 * screen reader hears the column's value and voice control can say what it
 * sees (WCAG 2.5.3): an `aria-label` alone would replace the count.
 *
 * On a phone the line of text takes a tap 40px tall (an unseen `::after`).
 */
export function CountCell({
  count,
  noun,
  onClick,
  "aria-label": ariaLabel,
  className,
}: CountCellProps) {
  const text = `${count} ${noun}${count === 1 ? "" : "s"}`;
  return (
    <button
      type="button"
      aria-label={`${text}. ${ariaLabel}`}
      aria-haspopup="dialog"
      onClick={onClick}
      className={cn(
        "relative -mx-1 rounded-sm px-1 text-muted-foreground tabular-nums underline-offset-4 outline-none transition-colors hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-(--o-focus) max-md:after:absolute max-md:after:inset-x-0 max-md:after:-inset-y-3",
        className,
      )}
    >
      {text}
    </button>
  );
}
