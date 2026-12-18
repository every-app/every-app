import type { ReactNode } from "react";
import { ConnectionApps } from "@/client/components/ConnectionApps";
import { useInDataTableCard } from "@/client/components/table/DataTable";

/** A row's name over its id and kind (a person's email over their account's name): one line on a phone. */
export function TitleCell({
  title,
  subtitle,
}: {
  title: string;
  subtitle?: ReactNode;
}) {
  const inCard = useInDataTableCard();
  return (
    <>
      <p className="truncate font-medium">{title}</p>
      {!inCard && subtitle ? (
        <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
      ) : null}
    </>
  );
}

/**
 * Both tables' Apps column: chips, each with its remove button when
 * `onRemove` is given. `lead`: on a phone's card the chips start on the
 * name's edge, past the provider's mark (Optic's lead: icon + gap).
 */
export function AppsCell<TApp extends { rowId: string; name: string }>({
  apps,
  onRemove,
  lead = false,
}: {
  apps: readonly TApp[];
  onRemove?: (app: TApp) => void;
  lead?: boolean;
}) {
  const inCard = useInDataTableCard();
  if (apps.length === 0) {
    return inCard ? null : <span className="text-muted-foreground">none</span>;
  }
  const chips = <ConnectionApps apps={apps} onRemove={onRemove} />;
  return lead && inCard ? (
    <div className="pl-[calc(var(--o-lead-ic)+var(--o-lead-gap))]">{chips}</div>
  ) : (
    chips
  );
}
