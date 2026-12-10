"use client";

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { cn } from "cn";

/**
 * Optic's switch (`o-switch`): a recessed track that fills with the accent
 * when on, and a white thumb. The invisible box around it makes the tap
 * target 40px tall on a phone.
 */
function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "o-switch peer after:absolute after:-inset-x-3 after:-inset-y-2 max-md:after:-inset-y-3",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="o-switch-thumb"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
