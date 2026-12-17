import { CaretDownIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AppIcon } from "@/client/components/AppIcon";
import { useAppLibrary } from "@/client/hooks/useAppLibrary";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/client/components/ui/collapsible";
import { ErrorState } from "@/client/components/ErrorState";
import { Btn, ConfirmAction } from "@/client/components/optic";
import {
  SettingsList,
  SettingsListSkeleton,
  SettingsRow,
  SettingsSection,
} from "@/client/components/SettingsLayout";
import { Badge } from "@/client/components/ui/badge";
import { compareNames } from "@/client/lib/naturalOrder";
import { getRuleErrorMessage } from "@/client/errors";
import {
  listMyAppToolGrants,
  revokeAppTool,
} from "@/serverFunctions/appToolConsent";

type Grant = Awaited<ReturnType<typeof listMyAppToolGrants>>["grants"][number];
const grantsKey = ["app-tool-grants"] as const;

function groupByApp(grants: Grant[], field: "fromApp" | "toApp") {
  const groups = new Map<string, Grant[]>();
  for (const grant of grants) {
    const key = grant[field];
    const group = groups.get(key);
    if (group) group.push(grant);
    else groups.set(key, [grant]);
  }
  return [...groups.values()];
}

type PermissionProps = {
  grants: Grant[];
  onRemove: (item: Grant) => void;
};

function PermissionGroups({ grants, onRemove }: PermissionProps) {
  const { apps } = useAppLibrary();
  const targets = groupByApp(grants, "toApp").sort((a, b) =>
    compareNames(a[0].toName, b[0].toName),
  );

  function appLabel(slug: string, name: string) {
    const app = apps.find((entry) => entry.appId === slug);
    return (
      <span
        className="flex min-w-0 items-center gap-(--o-lead-gap)"
        title={slug}
      >
        {app ? (
          <AppIcon
            app={app}
            className="size-5 rounded-md bg-transparent text-xs"
          />
        ) : (
          <span
            aria-hidden
            className="grid size-5 shrink-0 place-items-center rounded-md bg-(--o-well) text-xs"
          >
            {Array.from(name)[0]}
          </span>
        )}
        <bdi className="wrap-anywhere">{name}</bdi>
      </span>
    );
  }
  return (
    <div className="divide-y divide-(--o-line)">
      {targets.map((target) => {
        const { toApp, toName } = target[0];
        const callers = groupByApp(target, "fromApp").sort((a, b) =>
          compareNames(a[0].fromName, b[0].fromName),
        );
        return (
          <section key={toApp} aria-label={toName}>
            <h3 className="flex min-h-14 items-center justify-between gap-3 px-(--o-pad) py-3 font-semibold">
              {appLabel(toApp, toName)}
              <span className="shrink-0 text-xs font-normal text-(--o-ink-2)">
                {callers.length} {callers.length === 1 ? "app" : "apps"} with
                access
              </span>
            </h3>
            <div className="divide-y divide-(--o-line) border-t border-(--o-line) ms-[calc(var(--o-lead-ic)+var(--o-lead-gap))]">
              {callers.map((group) => {
                const { fromName, fromApp } = group[0];
                return (
                  <Collapsible
                    key={fromApp}
                    defaultOpen={targets.length === 1 && callers.length === 1}
                  >
                    <h4>
                      <CollapsibleTrigger className="group flex min-h-12 w-full items-center gap-3 px-(--o-pad) py-3 text-left hover:bg-(--o-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--o-focus)">
                        <span className="min-w-0 flex-1 font-medium">
                          {appLabel(fromApp, fromName)}
                          <span className="sr-only">access to {toName}</span>
                        </span>
                        <span className="shrink-0 text-sm text-(--o-ink-2) max-sm:text-xs">
                          {group.length}{" "}
                          {group.length === 1 ? "permission" : "permissions"}
                        </span>
                        <CaretDownIcon
                          aria-hidden
                          className="size-4 shrink-0 text-(--o-ink-2) group-aria-expanded:rotate-180"
                        />
                      </CollapsibleTrigger>
                    </h4>
                    <CollapsibleContent className="border-t border-(--o-line) sm:ps-[calc(var(--o-lead-ic)+var(--o-lead-gap))]">
                      <PermissionList grants={group} onRemove={onRemove} />
                    </CollapsibleContent>
                  </Collapsible>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function PermissionList({ grants, onRemove }: PermissionProps) {
  const { fromName, toName } = grants[0];
  return (
    <SettingsList label={`${fromName} permissions in ${toName}`}>
      {grants.map((grant) => (
        <SettingsRow
          key={grant.id}
          name={
            <span className="flex flex-col items-start gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <bdi className="wrap-anywhere" title={grant.tool}>
                {grant.title}
              </bdi>
              <Badge variant="secondary">
                {grant.risk === "write" ? "Write" : "Read"}
              </Badge>
            </span>
          }
          action={
            <Btn
              variant="quiet"
              size="sm"
              aria-label={`Remove access to ${grant.title} for ${fromName} in ${toName}`}
              onClick={() => onRemove(grant)}
            >
              Remove
            </Btn>
          }
        />
      ))}
    </SettingsList>
  );
}

export function useAppToolGrants() {
  return useQuery({
    queryKey: grantsKey,
    queryFn: () => listMyAppToolGrants(),
    meta: { persist: false },
    gcTime: 0,
  });
}

export function AppToolGrants({
  grants,
}: {
  grants: ReturnType<typeof useAppToolGrants>;
}) {
  const client = useQueryClient();
  const [removing, setRemoving] = useState<Grant | null>(null);
  const revoke = useMutation({
    mutationFn: revokeAppTool,
    onSuccess: () => {
      setRemoving(null);
      toast.success("Access removed");
      void client.invalidateQueries({ queryKey: grantsKey });
    },
    onError: (error) =>
      toast.error(getRuleErrorMessage(error, "Couldn't remove access.")),
  });

  if (grants.data?.grants.length === 0 && !grants.isError) return null;
  return (
    <SettingsSection title="App permissions">
      {grants.isError ? (
        <ErrorState
          variant="inline"
          message="Couldn't load your app permissions."
          onRetry={() => void grants.refetch()}
          isRetrying={grants.isFetching}
        />
      ) : grants.data ? (
        <PermissionGroups grants={grants.data.grants} onRemove={setRemoving} />
      ) : (
        <SettingsListSkeleton rows={1} />
      )}
      {removing ? (
        <ConfirmAction
          title="Remove access?"
          confirmLabel="Remove access"
          onClose={() => setRemoving(null)}
          pending={revoke.isPending}
          onConfirm={() => revoke.mutate({ data: { id: removing.id } })}
        >
          <span className="wrap-anywhere">
            <bdi>{removing.fromName}</bdi> will lose permission to use “
            <bdi>{removing.title}</bdi>” in <bdi>{removing.toName}</bdi>.
            <span className="mt-2 block text-xs text-(--o-ink-2)">
              <bdi>{removing.fromApp}</bdi> → <bdi>{removing.toApp}</bdi> ·{" "}
              <bdi>{removing.tool}</bdi>
            </span>
          </span>
        </ConfirmAction>
      ) : null}
    </SettingsSection>
  );
}
