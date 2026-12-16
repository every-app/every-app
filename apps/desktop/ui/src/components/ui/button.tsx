import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cn } from "cn";
import { btnClass, type BtnVariant } from "../optic/Button";
import { Spinner } from "../optic/controls";

/**
 * shadcn's button names, drawn as Optic's buttons (components/optic/README.md): `default` is the
 * one primary of a view, `outline` and `secondary` the raised secondary, `ghost` the quiet one,
 * `destructive` the red-text button that opens a confirmation and `destroy` the red one that
 * confirms it.
 */
const VARIANT: Record<ButtonVariant, BtnVariant> = {
  default: "primary",
  outline: "secondary",
  secondary: "secondary",
  ghost: "quiet",
  destructive: "danger",
  destroy: "destroy",
};

type ButtonVariant =
  | "default"
  | "outline"
  | "secondary"
  | "ghost"
  | "destructive"
  | "destroy";
type ButtonSize =
  | "default"
  | "xs"
  | "sm"
  | "lg"
  | "icon"
  | "icon-xs"
  | "icon-sm"
  | "icon-lg";

/** Optic's classes for a button with shadcn's names (for a link drawn as a button). */
function buttonVariants({
  variant = "default",
  size = "default",
  className,
}: {
  variant?: ButtonVariant | null;
  size?: ButtonSize | null;
  className?: string;
} = {}) {
  const small = size === "xs" || size === "sm" || size === "icon-xs" || size === "icon-sm";
  const large = size === "lg" || size === "icon-lg";
  return cn(
    btnClass(VARIANT[variant ?? "default"], small ? "sm" : large ? "lg" : undefined),
    size?.startsWith("icon") && "o-icon-btn",
    className,
  );
}

function Button({
  className,
  variant = "default",
  size = "default",
  pending = false,
  disabled,
  children,
  ...props
}: Omit<ButtonPrimitive.Props, "className"> & {
  className?: string;
  variant?: ButtonVariant | null;
  size?: ButtonSize | null;
  /** Disables the button and shows a spinner before the label while a mutation runs. */
  pending?: boolean;
}) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={buttonVariants({ variant, size, className })}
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
