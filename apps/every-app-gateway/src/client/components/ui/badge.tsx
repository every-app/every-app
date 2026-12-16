import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "cn";

/**
 * Optic's labels (`optic/workspace.css`): a quiet tag for a plain label, the
 * accent tag for one that should stand out a little, and a dot with a word
 * for a state (ok, warn, bad). The usual state needs no label at all.
 */
const badgeVariants = cva("", {
  variants: {
    variant: {
      default: "o-ws-tag o-ws-tag-accent",
      /** For labels such as "Paid plan" that should not shout. */
      soft: "o-ws-tag o-ws-tag-accent",
      secondary: "o-ws-tag",
      outline: "o-ws-tag",
      ghost: "o-ws-tag",
      destructive: "o-ws-status",
      success: "o-ws-status",
      warning: "o-ws-status",
      info: "o-ws-status",
      /** A state with no tone (Disabled, Off): the neutral dot and a word. */
      state: "o-ws-status",
      link: "o-ws-link",
    },
    size: {
      default: "",
      sm: "",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
});

const TONE = {
  destructive: "bad",
  success: "ok",
  warning: "warn",
  info: "info",
} as const;

function Badge({
  className,
  variant = "default",
  size = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant, size }), className),
        // The dot's colour on a state label.
        ...({
          "data-tone": variant ? TONE[variant as keyof typeof TONE] : undefined,
        } as object),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge, badgeVariants };
