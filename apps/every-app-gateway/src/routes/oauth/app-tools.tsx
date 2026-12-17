import { createFileRoute } from "@tanstack/react-router";
import { AuthPageShell } from "@/client/components/auth/AuthPageShell";
import { AppToolForm } from "@/client/components/oauth/AppToolForm";
import {
  ConsentPageError,
  useConsentPage,
} from "@/client/components/oauth/consentPage";
import { PageLoading } from "@/client/components/Spinner";
import { previewAppToolConsent } from "@/serverFunctions/appToolConsent";

export const Route = createFileRoute("/oauth/app-tools")({
  component: AppToolPage,
});

function AppToolPage() {
  const { context, switchAccount, reload, query } = useConsentPage(
    "/oauth/app-tools",
    (query) => {
      const params = new URLSearchParams(query);
      return previewAppToolConsent({
        data: {
          fromApp: params.get("fromApp") ?? "",
          toApp: params.get("toApp") ?? "",
          tool: params.get("tool") ?? undefined,
        },
      });
    },
  );
  if ("status" in context)
    return context.status === "loading" ? (
      <PageLoading />
    ) : (
      <ConsentPageError
        title="Can't connect these apps"
        message="This permission request is unavailable."
      />
    );
  return (
    <AuthPageShell>
      <main className="flex w-full justify-center">
        <AppToolForm
          key={context.revision}
          context={context}
          requested={new URLSearchParams(query).get("tool") ?? undefined}
          onSwitchAccount={switchAccount}
          onReload={() => void reload()}
        />
      </main>
    </AuthPageShell>
  );
}
