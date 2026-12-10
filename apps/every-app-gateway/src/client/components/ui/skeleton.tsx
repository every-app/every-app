import { cn } from "cn";

// Optic's ghost (`.o-ghost`): its colour and pulse, at the size the caller
// gives it.
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn(
        "animate-[o-pulse_1.4s_ease-in-out_infinite] rounded-(--o-r-xs) bg-(--o-ghost)",
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
