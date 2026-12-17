import { CheckIcon } from "@phosphor-icons/react";
import { useMutation } from "@tanstack/react-query";
import { AppIcon } from "@/client/components/AppIcon";
import { Button } from "@/client/components/ui/button";
import { getErrorCode, getRuleErrorMessage } from "@/client/errors";
import {
  allowAppTools,
  type previewAppToolConsent,
} from "@/serverFunctions/appToolConsent";
import {
  ConsentBrand,
  ConsentCard,
  ConsentHeader,
  DecisionButtons,
  SignedInRow,
} from "./consentParts";
import { useDeliberateAllow } from "./useDeliberateAllow";

type Preview = Exclude<
  Awaited<ReturnType<typeof previewAppToolConsent>>,
  { signedOut: true }
>;

export function AppToolForm({
  context,
  requested,
  onSwitchAccount,
  onReload,
}: {
  context: Preview;
  requested?: string;
  onSwitchAccount?: () => void;
  onReload: () => void;
}) {
  const { fromApp, toApp, fromName, toName, callerUrl, tools, revision } =
    context;
  const deliberate = useDeliberateAllow();
  const complete = tools.every((t) => t.granted);
  const leave = () => window.location.replace(callerUrl);
  const approval = useMutation({ mutationFn: allowAppTools, onSuccess: leave });
  const stale = getErrorCode(approval.error) === "INVALID_INPUT";
  return (
    <form
      className="w-full max-w-md"
      method="post"
      aria-busy={approval.isPending}
      onSubmit={(event) => {
        event.preventDefault();
        if (approval.isPending) return;
        const { submitter } = event.nativeEvent as SubmitEvent;
        if (submitter?.getAttribute("value") === "deny") {
          leave();
          return;
        }
        if (
          submitter?.getAttribute("value") !== "approve" ||
          !deliberate ||
          complete ||
          stale
        )
          return;
        approval.mutate({
          data: {
            fromApp,
            toApp,
            revision,
            ...(requested && { tool: requested }),
          },
        });
      }}
    >
      <ConsentCard>
        <ConsentBrand />
        <ConsentHeader
          from={
            <AppIcon
              app={{
                name: fromName,
                hostname: new URL(callerUrl).hostname,
                status: "active",
                icon: context.fromIcon,
              }}
            />
          }
          to={
            <AppIcon
              app={{
                name: toName,
                hostname: context.toHost,
                status: "active",
                icon: context.toIcon,
              }}
            />
          }
          title={
            complete
              ? `${fromName} already has access to ${toName}`
              : `Allow ${fromName} to access ${toName}?`
          }
        >
          <p className="mt-2 text-sm text-pretty wrap-anywhere text-muted-foreground">
            {context.why}
          </p>
        </ConsentHeader>
        <div className="space-y-4">
          <SignedInRow
            email={context.userEmail}
            onSwitchAccount={approval.isPending ? undefined : onSwitchAccount}
          />
          <ul
            aria-label="Permissions"
            className="divide-y divide-border rounded-lg border border-border bg-muted/50"
          >
            {tools.map((t) => (
              <li
                key={t.tool}
                className="flex items-center gap-3 px-3 py-3 text-sm sm:px-4"
              >
                <CheckIcon
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 grow font-medium wrap-anywhere">
                  <bdi>{t.title}</bdi>
                </span>
                <span className="shrink-0 text-right text-xs text-muted-foreground">
                  {t.risk === "read" ? "Read" : "Write"}
                  {t.granted && !complete && (
                    <span className="block">Allowed</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          {approval.isError ? (
            <div role="alert" className="text-sm text-destructive">
              {stale
                ? "The request changed. Review it again before allowing access."
                : getRuleErrorMessage(approval.error, "Couldn't grant access.")}
              <Button type="button" variant="link" onClick={onReload}>
                Reload request
              </Button>
            </div>
          ) : null}
          {complete ? (
            <Button type="button" className="w-full" onClick={leave}>
              Return to {fromName}
            </Button>
          ) : (
            <DecisionButtons
              sentDecision={approval.isPending ? "approve" : null}
              canAllow={deliberate && !stale}
              allowLabel={tools.length > 1 ? "Allow all" : "Allow"}
              denyLabel="Don't allow"
            />
          )}
        </div>
      </ConsentCard>
    </form>
  );
}
