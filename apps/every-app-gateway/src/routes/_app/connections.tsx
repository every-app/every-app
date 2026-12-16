import { createFileRoute } from "@tanstack/react-router";
import { SettingsPage } from "@/client/components/SettingsPage";

export const Route = createFileRoute("/_app/connections")({
  component: SettingsPage,
});
