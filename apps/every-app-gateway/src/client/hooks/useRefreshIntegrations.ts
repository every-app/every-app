import { useQueryClient } from "@tanstack/react-query";
import { CONNECTED_ACCOUNTS_KEY } from "@/client/hooks/useConnectedAccounts";

export const PROVIDERS_KEY = ["admin", "providers"] as const;
export const CONNECTIONS_KEY = ["admin", "providerConnections"] as const;

// Changing a provider or removing a grant can affect both account lists
// (including the reconnect badge), as well as which apps need setup.
export function useRefreshIntegrations() {
  const queryClient = useQueryClient();
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: CONNECTED_ACCOUNTS_KEY }),
      queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY }),
      queryClient.invalidateQueries({ queryKey: CONNECTIONS_KEY }),
      queryClient.invalidateQueries({ queryKey: ["user-apps"] }),
      queryClient.invalidateQueries({ queryKey: ["admin", "apps"] }),
    ]);
  };
}
