import type { ComponentType, ReactNode } from "react";
import {
  MagnifyingGlassMinusIcon,
  TrayIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { Panel, SectionMessage } from "@/client/components/optic";
import { useInSection } from "@/client/components/sectionContext";

type EmptyStateKind = "no-data" | "filtered" | "error";

type EmptyIcon = ComponentType<{ "aria-hidden"?: boolean }>;

const KIND_ICONS: Record<EmptyStateKind, EmptyIcon> = {
  "no-data": TrayIcon,
  filtered: MagnifyingGlassMinusIcon,
  error: WarningCircleIcon,
};

/**
 * The one empty state, as Optic's `SectionMessage`: an inline icon, a title,
 * a sentence and an action, all on the panel's text edge. In a settings
 * section it is the section's compact message.
 *
 * `kind` picks the default icon. Say why the region is empty: "no-data" when
 * nothing exists yet, "filtered" when filters hide every row, "error" when the
 * data failed to load. Name only filters and buttons that exist on the page.
 */
export function EmptyState({
  kind = "no-data",
  icon: Icon = KIND_ICONS[kind],
  title,
  description,
  action,
  variant = "dashed",
  size,
}: {
  kind?: EmptyStateKind;
  /** Pass `null` for a text-only empty state. */
  icon?: EmptyIcon | null;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  /** `dashed` and `card` stand alone in a panel; `plain` sits inside a panel or table. */
  variant?: "dashed" | "card" | "plain";
  /** `lg` is the first-run message that is a page's main content. */
  size?: "sm" | "default" | "lg";
}) {
  // In a settings section the panel is the section's, and the message is
  // the compact one, as in Optic's sections.
  const inSection = useInSection() !== null;
  const message = (
    <SectionMessage
      icon={Icon ?? undefined}
      tone={kind === "error" ? "bad" : "neutral"}
      title={title}
      actions={action}
      compact={size === "sm" || (inSection && size !== "lg")}
      size={size === "lg" ? "page" : undefined}
    >
      {description}
    </SectionMessage>
  );
  return variant === "plain" || inSection ? (
    message
  ) : (
    <Panel as="div">{message}</Panel>
  );
}
