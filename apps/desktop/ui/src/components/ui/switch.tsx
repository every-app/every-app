import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";

/** Optic's switch: a recessed track with a small glass bead (`o-switch` in optic.css). */
function Switch({
  className,
  ...props
}: Omit<SwitchPrimitive.Root.Props, "className"> & { className?: string }) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn("o-switch", className)}
      {...props}
    >
      <SwitchPrimitive.Thumb data-slot="switch-thumb" className="o-switch-thumb" />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
