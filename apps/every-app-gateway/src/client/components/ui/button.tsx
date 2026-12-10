import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";
import { Spinner } from "@/client/components/optic/controls";

/**
 * The shadcn button, drawn as an Optic button (`optic.css`): `default` is the
 * one primary of a view, `outline` and `secondary` the raised glass button,
 * `ghost` the quiet one, `danger` (red text) opens a destructive
 * confirmation and `destructive` (solid red) confirms it. Optic gives every
 * button a 44px hit area on a touch screen without changing its size.
 */
const buttonVariants = cva(
  "[&_svg]:pointer-events-none aria-invalid:outline-2 aria-invalid:outline-(--o-bad)",
  {
    variants: {
      variant: {
        default: "o-btn o-btn-primary",
        outline: "o-btn o-btn-secondary",
        secondary: "o-btn o-btn-secondary",
        ghost: "o-btn o-btn-quiet",
        danger: "o-btn o-btn-secondary o-btn-danger",
        destructive: "o-btn o-btn-destroy",
        // An inline text link that is a button.
        link: "o-ws-link",
      },
      size: {
        default: "",
        xs: "o-sm",
        sm: "o-sm",
        lg: "o-lg",
        icon: "o-icon-btn",
        "icon-xs": "o-sm o-icon-btn",
        "icon-sm": "o-sm o-icon-btn",
        "icon-lg": "o-icon-btn",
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
      {pending ? <Spinner size="xs" /> : null}
      {children}
    </ButtonPrimitive>
  );
}

export { Button, buttonVariants };
