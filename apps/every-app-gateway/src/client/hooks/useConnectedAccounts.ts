import { useQuery } from "@tanstack/react-query";
import { listMyConnections } from "@/serverFunctions/connections";

export const CONNECTED_ACCOUNTS_KEY = ["connections", "accounts"] as const;

/** Share the reconnect count in the sidebar with the linked accounts table. */
export function useConnectedAccounts(enabled = true) {
  return useQuery({
    enabled,
    queryKey: CONNECTED_ACCOUNTS_KEY,
    queryFn: () => listMyConnections(),
  });
}

export function useReconnectCount(enabled = true) {
  const { data } = useConnectedAccounts(enabled);
  return (
    data?.connections.filter((account) => account.needsReconnect).length ?? 0
  );
}
