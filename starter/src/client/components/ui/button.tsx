import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Spinner } from "@/client/components/ui/spinner";

/**
 * `default` is the one primary action of a view; `outline` is every other
 * button, `ghost` a quiet one, `destructive` one that deletes. On a touch
 * screen the area that takes a tap reaches 44px without moving anything.
 */
const buttonVariants = cva(
  "group/button relative inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap outline-ring transition-[color,background-color,filter,scale] duration-100 select-none focus-visible:outline-2 focus-visible:outline-offset-2 active:not-aria-[haspopup]:scale-97 disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-destructive pointer-coarse:after:absolute pointer-coarse:after:inset-[min(0px,calc((100%-44px)/2))] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary bg-linear-to-b from-white/15 via-transparent to-black/12 bg-origin-border text-primary-foreground shadow-solid hover:brightness-107",
        outline:
          "border-input bg-card text-foreground shadow-xs hover:bg-[color-mix(in_srgb,var(--card),var(--foreground)_4%)] aria-expanded:bg-[color-mix(in_srgb,var(--card),var(--foreground)_4%)] dark:bg-foreground/6 dark:hover:bg-foreground/10 dark:aria-expanded:bg-foreground/10 [&_svg:not([class*='text-'])]:text-muted-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-foreground/10 aria-expanded:bg-foreground/10",
        ghost:
          "text-muted-foreground hover:bg-accent hover:text-accent-foreground aria-expanded:bg-accent aria-expanded:text-accent-foreground",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/18 focus-visible:outline-destructive",
        link: "text-info underline-offset-4 hover:underline",
      },
      size: {
        default: "h-8 gap-2 px-3",
        xs: "h-6 gap-1 rounded-md px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1.5 rounded-md px-2.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 gap-2 px-5",
        icon: "size-8",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 rounded-md",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  pending = false,
  disabled,
  children,
  ...props
}: ButtonPrimitive.Props &
  VariantProps<typeof buttonVariants> & {
    /** Disables the button and shows a spinner before the label while a mutation runs. */
    pending?: boolean;
  }) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      {...props}
    >
      {pending ? <Spinner data-icon="inline-start" /> : null}
      {children}
    </ButtonPrimitive>
  );
}

export { Button, buttonVariants };
