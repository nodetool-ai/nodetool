import { useContext, useMemo } from "react";
import {
  QueryClient,
  QueryClientContext,
  useQuery
} from "@tanstack/react-query";
import {
  MCP_OAUTH_PRESETS,
  type AccountSpendNotice
} from "@nodetool-ai/protocol";
import type { ProviderCreditsOutput } from "@nodetool-ai/protocol/api-schemas/settings.js";
import {
  EXTERNAL_MCP_CONNECTIONS_QUERY_KEY,
  type McpConnectionSafe
} from "./useExternalMcpConnections";
import { providerCreditsQueryKey } from "../serverState/useProviderCredits";
import { trpcClient } from "../trpc/client";
import { accountBilledServiceName } from "../utils/providerDisplay";

export interface UseAccountSpendNoticeOptions {
  /** Number of generation requests or outputs in this batch (default 1). */
  requestCount?: number;
}

const FALLBACK_QUERY_CLIENT = new QueryClient({
  defaultOptions: { queries: { enabled: false, retry: false } }
});

/**
 * Builds the live {@link AccountSpendNotice} for an account-billed provider
 * (connected external account label, batch request count, and cached account
 * balance when reported by the provider). Returns `null` and stays completely
 * inert for non-account-billed providers, and degrades safely when rendered
 * outside a `QueryClientProvider`.
 */
export function useAccountSpendNotice(
  provider: string | null | undefined,
  options?: UseAccountSpendNoticeOptions
): AccountSpendNotice | null {
  const queryClient = useContext(QueryClientContext);
  const hasQueryClient = queryClient !== null;
  const activeClient = queryClient ?? FALLBACK_QUERY_CLIENT;

  const service = accountBilledServiceName(provider);
  const preset = useMemo(
    () =>
      provider
        ? MCP_OAUTH_PRESETS.find((item) => item.providerId === provider)
        : undefined,
    [provider]
  );

  const { data: connectionsData } = useQuery(
    {
      queryKey: EXTERNAL_MCP_CONNECTIONS_QUERY_KEY,
      queryFn: async (): Promise<{ connections: McpConnectionSafe[] }> => {
        const client = (
          trpcClient as unknown as {
            externalMcp?: {
              listConnections?: {
                query: () => Promise<{ connections: McpConnectionSafe[] }>;
              };
            };
          }
        ).externalMcp;
        if (!client?.listConnections) {
          return { connections: [] };
        }
        return client.listConnections.query();
      },
      enabled: hasQueryClient && Boolean(service && preset),
      refetchOnWindowFocus: false
    },
    activeClient
  );

  const { data: creditsData } = useQuery(
    {
      queryKey: providerCreditsQueryKey,
      queryFn: async (): Promise<ProviderCreditsOutput> => {
        const settingsClient = (
          trpcClient as unknown as {
            settings?: {
              providerCredits?: {
                query: () => Promise<ProviderCreditsOutput>;
              };
            };
          }
        ).settings;
        if (!settingsClient?.providerCredits) {
          return [];
        }
        return settingsClient.providerCredits.query();
      },
      enabled: hasQueryClient && Boolean(service && provider),
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false
    },
    activeClient
  );

  const rawRequestCount = options?.requestCount ?? 1;
  const requestCount =
    Number.isFinite(rawRequestCount) && rawRequestCount >= 1
      ? Math.floor(rawRequestCount)
      : 1;

  return useMemo(() => {
    if (!service) {
      return null;
    }
    const connection = preset
      ? connectionsData?.connections.find((item) => item.server_id === preset.id)
      : undefined;
    const accountLabel = connection?.account_label ?? null;

    const credit =
      creditsData?.find((row) => row.provider === provider)?.credit ?? null;
    let balance: AccountSpendNotice["balance"] = null;
    if (
      credit &&
      typeof credit.remaining === "number" &&
      Number.isFinite(credit.remaining) &&
      credit.remaining >= 0
    ) {
      const unit =
        credit.unit === "currency"
          ? (credit.currency ?? "USD")
          : (credit.unit ?? "credits");
      balance = { amount: credit.remaining, unit };
    }

    return {
      service,
      accountLabel,
      requestCount,
      estimate: null,
      balance
    };
  }, [service, preset, provider, connectionsData, creditsData, requestCount]);
}
