import { Link, rootRouteId, useMatch, useRouter } from "@tanstack/react-router";
import type { ErrorComponentProps } from "@tanstack/react-router";
import { getErrorCode, getServerErrorMessage } from "@/client/errors";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { StatusScreen } from "@/client/components/StatusScreen";
import { Button } from "@/client/components/ui/button";

/** What a page shows when rendering it threw: the page-level error, with a retry. */
export function DefaultCatchBoundary({ error }: ErrorComponentProps) {
  const router = useRouter();
  const isRoot = useMatch({
    strict: false,
    select: (state) => state.id === rootRouteId,
  });

  console.error("DefaultCatchBoundary Error:", error);

  const code = getErrorCode(error);
  const message = getServerErrorMessage(error, "Please try again.");

  const back = isRoot ? (
    <Button nativeButton={false} render={<Link to="/" />} variant="outline">
      Go home
    </Button>
  ) : (
    <Button
      nativeButton={false}
      variant="outline"
      render={
        <Link
          to="/"
          onClick={(e) => {
            e.preventDefault();
            window.history.back();
          }}
        />
      }
    >
      Go back
    </Button>
  );

  return (
    <StatusScreen
      title={
        <>
          <WarningCircleIcon aria-hidden />
          Something went wrong
        </>
      }
      actions={
        <>
          <Button onClick={() => void router.invalidate()}>Try again</Button>
          {back}
        </>
      }
    >
      <div role="alert">
        <p>{message}</p>
        {code ? <p className="mt-2 font-mono text-xs">{code}</p> : null}
      </div>
    </StatusScreen>
  );
}
