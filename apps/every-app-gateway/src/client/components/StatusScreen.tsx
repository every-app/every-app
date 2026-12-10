import type { ReactNode } from "react";
import { cn } from "cn";
import { BrandMark } from "@/client/components/BrandLink";
import { Panel, Spinner } from "@/client/components/optic";

/**
 * A state that fills the page: a spinner while the app finalizes or
 * redirects, a failure, or a gate. OpenSEO's status card: a flat panel
 * with a title, a body and a bar of actions. Outside the app shell (`logo`)
 * it sits in the account pages' frame, under the Every App lockup; inside,
 * it centers in the page. It scrolls when it is taller than the page.
 */
export function StatusScreen({
  logo = false,
  title,
  description,
  pending = false,
  children,
  actions,
  footer,
  size = "md",
}: {
  /** Show the Every App lockup, for screens outside the app shell. */
  logo?: boolean;
  title?: ReactNode;
  description?: ReactNode;
  /** Show a spinner under the title. */
  pending?: boolean;
  /** Content under the description, such as a note or a form. It fills the width. */
  children?: ReactNode;
  /** The buttons, on the card's bottom bar. */
  actions?: ReactNode;
  /** Small print under the card. */
  footer?: ReactNode;
  /** `lg` for a wide card (setup steps). */
  size?: "sm" | "md" | "lg";
}) {
  const card = (
    <Panel
      as="div"
      className={cn("o-status", size === "lg" && "o-status-wide")}
    >
      {title ? <h1 className="o-status-title">{title}</h1> : null}
      {description || pending || children ? (
        <div className="o-status-body">
          {pending ? <Spinner /> : null}
          {description ? <p className="text-pretty">{description}</p> : null}
          {children}
        </div>
      ) : null}
      {actions ? <div className="o-status-actions">{actions}</div> : null}
    </Panel>
  );
  const after = footer ? (
    <div className="o-auth-after text-(length:--o-t-xs)">{footer}</div>
  ) : null;
  if (logo) {
    return (
      <div className="o-area-auth flex h-full min-h-[100dvh] w-full flex-col items-center overflow-y-auto p-4">
        <div className="o-auth-shell-in flex w-full flex-col items-center">
          <div className="o-auth-stack">
            <div className="o-brand">
              <BrandMark />
            </div>
            {card}
            {after}
          </div>
        </div>
      </div>
    );
  }
  return (
    // The auto-margin child centers when it fits and stays reachable when it
    // is taller than the page. Plain `justify-center` would clip the overflow.
    <div className="flex h-full w-full flex-col items-center overflow-y-auto p-4 md:p-6">
      <div className="m-auto flex w-full flex-col items-center gap-4">
        {card}
        {after}
      </div>
    </div>
  );
}
