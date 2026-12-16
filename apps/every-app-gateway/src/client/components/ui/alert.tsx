import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

const alertVariants = cva(
  // Optic's note (`.o-ws-note`): a tinted strip, a 16px icon on the first
  // line, the text in the interface's 13px.
  "group/alert relative grid w-full gap-0.5 rounded-(--o-r-ctl) py-[9px] pr-2.5 pl-3 text-left text-(length:--o-t-sm) leading-5 text-(--o-ink) has-data-[slot=alert-action]:relative has-data-[slot=alert-action]:pr-18 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2.5 *:[svg]:row-span-2 *:[svg]:mt-0.5 *:[svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-(--o-fill) *:[svg]:text-(--o-ink-3)",
        info: "bg-(--o-info-tint) *:[svg]:text-(--o-info)",
        success:
          "bg-[light-dark(rgba(46,154,94,0.09),rgba(76,196,137,0.11))] *:[svg]:text-(--o-good)",
        warning: "bg-(--o-warn-tint) *:[svg]:text-(--o-warn)",
        destructive: "bg-(--o-bad-tint) *:[svg]:text-(--o-bad)",
      },
      /** A full-width strip with no side borders, for notices above the page content. */
      banner: {
        true: "rounded-none px-4 py-3 md:px-6",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Alert({
  className,
  variant,
  banner,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(alertVariants({ variant, banner }), className)}
      {...props}
    />
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "font-medium group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:decoration-(--o-line-2) [&_a]:underline-offset-3",
        className,
      )}
      {...props}
    />
  );
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "text-(--o-ink-2) text-pretty [&_a]:font-medium [&_a]:text-(--o-ink) [&_a]:underline [&_a]:decoration-(--o-line-2) [&_a]:underline-offset-3 [&_p:not(:last-child)]:mb-2",
        className,
      )}
      {...props}
    />
  );
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-action"
      className={cn("absolute top-2 right-2", className)}
      {...props}
    />
  );
}

export { Alert, AlertTitle, AlertDescription, AlertAction };
