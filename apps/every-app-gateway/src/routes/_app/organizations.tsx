import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BuildingsIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { authClient } from "@/client/auth-client";
import { useActiveOrganization } from "@/client/hooks/useActiveOrganization";
import { useSession } from "@/client/hooks/useSession";
import { useSetActiveOrganization } from "@/client/hooks/useSetActiveOrganization";
import { EmptyState } from "@/client/components/EmptyState";
import { ErrorState } from "@/client/components/ErrorState";
import { Page } from "@/client/components/PageHeader";
import {
  SettingsList,
  SettingsListSkeleton,
  SettingsRow,
} from "@/client/components/SettingsLayout";
import { SkeletonPage } from "@/client/components/SkeletonPresets";
import { Alert, AlertDescription } from "@/client/components/ui/alert";
import { Button } from "@/client/components/ui/button";

export const Route = createFileRoute("/_app/organizations")({
  component: OrganizationsPage,
});

function OrganizationsPage() {
  const navigate = useNavigate();
  const session = useSession();
  const {
    data: organizations,
    isPending: isListPending,
    error: listError,
    refetch: refetchList,
  } = authClient.useListOrganizations();
  const { data: activeOrganization } = useActiveOrganization({
    enabled: Boolean(session.data?.user),
  });
  const setActiveOrganization = useSetActiveOrganization();

  const [error, setError] = useState<string | null>(null);
  // The organization being switched to, for its button's spinner.
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const hasOrganizations = (organizations?.length ?? 0) > 0;

  useEffect(() => {
    if (!session.isPending && !session.data?.user) {
      void navigate({ to: "/sign-in" });
    }
  }, [navigate, session.data?.user, session.isPending]);

  const handleSetActiveOrganization = async (organizationId: string) => {
    setError(null);
    setSwitchingId(organizationId);
    const switchError = await setActiveOrganization(organizationId);
    setSwitchingId(null);
    if (switchError) setError(switchError);
  };

  if (session.isPending) {
    return <SkeletonPage />;
  }

  if (!session.data?.user) {
    return null;
  }

  return (
    <Page title="Organizations">
      {error ? (
        <Alert variant="destructive">
          <WarningCircleIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {isListPending && !organizations ? (
        <SettingsListSkeleton rows={2} />
      ) : listError ? (
        <ErrorState
          message="Couldn't load your organizations."
          onRetry={() => void refetchList()}
          isRetrying={isListPending}
        />
      ) : !hasOrganizations ? (
        <EmptyState
          icon={BuildingsIcon}
          title="No organizations yet"
          description="Ask an admin to invite you."
        />
      ) : (
        <SettingsList label="Your organizations">
          {organizations?.map((organization) => {
            const isActive = activeOrganization?.id === organization.id;
            return (
              <SettingsRow
                key={organization.id}
                name={organization.name}
                // The usual state is plain text; the chips are for exceptions.
                action={
                  isActive ? (
                    <span className="text-(--o-ink-2)">Current</span>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`Switch to ${organization.name}`}
                      pending={switchingId === organization.id}
                      disabled={switchingId !== null}
                      onClick={() =>
                        void handleSetActiveOrganization(organization.id)
                      }
                    >
                      Switch
                    </Button>
                  )
                }
              />
            );
          })}
        </SettingsList>
      )}
    </Page>
  );
}
