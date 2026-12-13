import { createFileRoute, redirect } from "@tanstack/react-router";

// The legacy connections link opens Linked accounts.
export const Route = createFileRoute("/_app/connections/")({
  beforeLoad: () => {
    throw redirect({ to: "/connections/accounts", replace: true });
  },
});
