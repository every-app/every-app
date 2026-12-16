import { createFileRoute } from "@tanstack/react-router";
import { DeviceApps } from "@/client/components/DeviceApps";

export const Route = createFileRoute("/_app/connections/devices")({
  component: DeviceApps,
});
