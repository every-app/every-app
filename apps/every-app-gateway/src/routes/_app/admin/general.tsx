import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PencilSimpleIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { authClient } from "@/client/auth-client";
import {
  ACTIVE_ORGANIZATION_QUERY_KEY,
  useActiveOrganization,
  type ActiveOrganization,
} from "@/client/hooks/useActiveOrganization";
import { RenameWorkspaceDialog } from "@/client/components/admin/RenameWorkspaceDialog";
import { renameOrganization } from "@/serverFunctions/organizations";
import { createFileRoute } from "@tanstack/react-router";
import { USAGE_REPORT_DOCS_URL } from "@every-app/sdk/internal";
import { CodeBlock } from "@/client/components/CodeBlock";
import { ErrorState } from "@/client/components/ErrorState";
import {
  SettingsSummary,
  SettingsSection,
  SettingsTab,
} from "@/client/components/SettingsLayout";
import { Badge } from "@/client/components/ui/badge";
import { Button } from "@/client/components/ui/button";
import { Skeleton } from "@/client/components/ui/skeleton";
import {
  useSetUsageReports,
  useUsageReports,
} from "@/client/hooks/useUsageReports";

export const Route = createFileRoute("/_app/admin/general")({
  component: GeneralPage,
});

type Status = NonNullable<ReturnType<typeof useUsageReports>["data"]>;

/** Where things stand, in one sentence. */
function usageReportsLine(status: Status): string {
  switch (status.reason) {
    case "unavailable":
      return "This Gateway doesn't send usage reports.";
    case "setting":
      return "Usage reports are disabled for this installation.";
    case "off":
      return "Nothing is sent.";
    case "unpublished":
      return "Sharing is enabled for published releases. This build sends nothing.";
    default:
      if (status.notice) return status.notice.headline;
      return status.lastReportedDay
        ? `The last report was for ${status.lastReportedDay}.`
        : "No report has been sent yet.";
  }
}

/**
 * Settings → General → Data sharing: whether this Gateway sends Every App
 * its daily report, the exact report that goes next, the last one sent,
 * and the switch. Owners and admins.
 */
function DataSharing() {
  const [showReports, setShowReports] = useState(false);
  const query = useUsageReports();
  const mutation = useSetUsageReports();
  const status = query.data;
  if (query.isError) {
    return (
      <ErrorState
        message="Couldn't load usage reports."
        onRetry={() => void query.refetch()}
      />
    );
  }
  const hint = (
    <>
      Share rounded daily usage counts with EveryApp. Reports exclude your
      domain, names, emails and app content.{" "}
      <a
        href={USAGE_REPORT_DOCS_URL}
        target="_blank"
        rel="noreferrer"
        className="underline"
      >
        What it sends
      </a>
    </>
  );
  // Counting the next report can take a moment: the section holds its
  // place meanwhile.
  if (!status) {
    return (
      <SettingsTab>
        <SettingsSection
          title="Data sharing"
          hint={hint}
          action={
            <Skeleton className="h-(--o-h-md) w-21 rounded-(--o-r-ctl)" />
          }
          padded
        >
          <Skeleton className="h-7 w-80 max-w-full" />
        </SettingsSection>
      </SettingsTab>
    );
  }
  const on = status.usageReports === "on";
  // On a build from source the switch still records the choice.
  const chosenOn = on || status.reason === "unpublished";

  return (
    <SettingsTab>
      <SettingsSection
        title={
          <span className="flex items-center gap-2">
            Data sharing
            {status.reason === "unpublished" ? (
              <span className="o-ws-status">Preview only</span>
            ) : on ? (
              <Badge variant="success">On</Badge>
            ) : (
              <span className="o-ws-status">Off</span>
            )}
          </span>
        }
        hint={hint}
        action={
          status.canChange ? (
            <Button
              variant="outline"
              pending={mutation.isPending}
              onClick={() => mutation.mutate(!chosenOn)}
            >
              {chosenOn ? "Turn off" : "Turn on"}
            </Button>
          ) : null
        }
        padded
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-(--o-ink-2)">{usageReportsLine(status)}</p>
          {(status.nextReport || status.lastReport) && (
            <Button
              variant="outline"
              size="sm"
              aria-expanded={showReports}
              onClick={() => setShowReports(!showReports)}
            >
              {showReports ? "Hide reports" : "View reports"}
            </Button>
          )}
        </div>
      </SettingsSection>

      {showReports && status.nextReport ? (
        <SettingsSection
          level={3}
          padded
          title={on ? "The next report" : "Report preview"}
          hint={`A report for ${new URL(status.endpoint).host} contains only these fields. Counts are rounded down, so 37 becomes 30.`}
        >
          <CodeBlock code={JSON.stringify(status.nextReport, null, 2)} />
        </SettingsSection>
      ) : null}

      {showReports && status.lastReport ? (
        <SettingsSection level={3} padded title="The last report sent">
          <CodeBlock code={JSON.stringify(status.lastReport, null, 2)} />
        </SettingsSection>
      ) : null}
    </SettingsTab>
  );
}

function GeneralPage() {
  const queryClient = useQueryClient();
  const {
    data: activeOrganization,
    isPending,
    isError,
    refetch,
  } = useActiveOrganization();
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      {isError ? (
        <ErrorState
          message="Couldn't load the workspace."
          onRetry={() => void refetch()}
        />
      ) : (
        <SettingsSummary
          label="Workspace name"
          value={
            isPending ? (
              <Skeleton className="h-5 w-36" />
            ) : (
              <span className="wrap-anywhere">{activeOrganization?.name}</span>
            )
          }
          action={
            <Button
              variant="outline"
              disabled={!activeOrganization}
              onClick={() => setRenaming(true)}
            >
              <PencilSimpleIcon aria-hidden />
              Rename
            </Button>
          }
        />
      )}
      {renaming && activeOrganization ? (
        <RenameWorkspaceDialog
          name={activeOrganization.name}
          onClose={() => setRenaming(false)}
          onSubmit={async (name) => {
            const renamed = await renameOrganization({ data: { name } });
            // The sidebar's switcher reads the gateway's query: seed it with
            // the name the server wrote, so it shows the instant the dialog
            // closes, then refetch to be sure.
            // The switcher's menu lists Better Auth's organizations,
            // refetched by notifying its $listOrg signal (what its own
            // /organization/update would do, were it open).
            queryClient.setQueryData<ActiveOrganization>(
              ACTIVE_ORGANIZATION_QUERY_KEY,
              (old) => (old ? { ...old, name: renamed.name } : old),
            );
            setRenaming(false);
            authClient.$store.notify("$listOrg");
            toast.success("Workspace renamed");
            await queryClient.invalidateQueries({
              queryKey: ACTIVE_ORGANIZATION_QUERY_KEY,
            });
          }}
        />
      ) : null}

      <DataSharing />
    </>
  );
}
