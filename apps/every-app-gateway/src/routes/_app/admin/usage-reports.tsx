import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_app/admin/usage-reports")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/general", replace: true });
  },
});
