/**
 * The coding agents installed on this machine: Claude Code, Codex and
 * Antigravity. Each one works with NodeTool two ways, and this hook reports
 * both:
 *
 * - As a chat provider inside NodeTool (`claude_agent_sdk`, `codex`,
 *   `antigravity`). `useAgentChatModels` lists the models the provider
 *   serves, which is empty until the provider is signed in.
 * - As an MCP client that drives NodeTool from its own terminal.
 *   `mcpConfig.status` reports whether the agent is present (its binary or
 *   data directory) and whether its config holds the NodeTool entry.
 *   `connect` writes that entry through the procedure Settings → MCP uses.
 *
 * The status procedure answers only on a server that runs on this machine. The
 * hook does not ask a cloud-profile server or one reached over the network,
 * the same gate as Settings → MCP. A server that refuses anyway reads as "no
 * local agents" rather than an error to show or retry.
 */

import { useMemo } from "react";
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient
} from "@tanstack/react-query";
import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import type { McpTarget } from "@nodetool-ai/protocol/api-schemas/mcp-config.js";
import { trpcClient } from "../../trpc/client";
import { isLocalhost } from "../../lib/env";
import { isCloudProfile } from "../../lib/runtimeConfig";
import { MODEL_STALE_TIME } from "../../hooks/useModelsByProvider";
import type { LanguageModel } from "../../stores/ApiTypes";

/** The agents the home card offers, in display order. */
export const LOCAL_AGENT_TARGETS = ["claude", "codex", "antigravity"] as const;
export type LocalAgentTarget = (typeof LOCAL_AGENT_TARGETS)[number];

/** The chat provider that runs each agent inside NodeTool. */
export const LOCAL_AGENT_PROVIDERS = {
  claude: PROVIDER_IDS.CLAUDE_AGENT_SDK,
  codex: PROVIDER_IDS.CODEX,
  antigravity: PROVIDER_IDS.ANTIGRAVITY
} as const satisfies Record<LocalAgentTarget, string>;

/**
 * Same key and shape as `useLanguageModelsByProvider`, so the card and the
 * model pickers share one fetch per provider.
 */
export const languageModelsQueryKey = (provider: string) =>
  ["language-models", provider] as const;

/** What an agent's provider serves in NodeTool chat. */
export interface AgentChatModels {
  models: LanguageModel[];
  /** True until the first answer arrives. */
  isLoading: boolean;
}

/**
 * The models each agent's provider serves in NodeTool chat, keyed by agent.
 * Empty while the provider is not signed in: Codex without a ChatGPT
 * sign-in, Antigravity when `agy` has no account.
 */
export const useAgentChatModels = (
  targets: readonly LocalAgentTarget[]
): Partial<Record<LocalAgentTarget, AgentChatModels>> =>
  useQueries({
    queries: targets.map((target) => {
      const provider = LOCAL_AGENT_PROVIDERS[target];
      return {
        queryKey: languageModelsQueryKey(provider),
        queryFn: async () => ({
          provider,
          models: ((await trpcClient.models.llmByProvider.query({
            provider
          })) ?? []) as LanguageModel[]
        }),
        staleTime: MODEL_STALE_TIME,
        refetchOnWindowFocus: false
      };
    }),
    combine: (results) =>
      Object.fromEntries(
        results.map((result, index) => [
          targets[index],
          { models: result.data?.models ?? [], isLoading: result.isLoading }
        ])
      ) as Partial<Record<LocalAgentTarget, AgentChatModels>>
  });

export interface LocalAgent {
  target: LocalAgentTarget;
  label: string;
  connected: boolean;
}

/** Shared with Settings → MCP, so a change on one surface refreshes the other. */
export const MCP_STATUS_QUERY_KEY = ["mcp-status"] as const;

const isLocalAgentTarget = (target: McpTarget): target is LocalAgentTarget =>
  (LOCAL_AGENT_TARGETS as readonly string[]).includes(target);

export interface UseLocalAgentsResult {
  /** Installed agents, connected or not. Empty until the status loads. */
  agents: LocalAgent[];
  /** True while the first localhost MCP status request is in flight. */
  isLoading: boolean;
  /** Write the NodeTool entry for these agents. Resolves with the ones written. */
  connect: (targets: LocalAgentTarget[]) => Promise<LocalAgent[]>;
  connecting: boolean;
}

export const useLocalAgents = (): UseLocalAgentsResult => {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: MCP_STATUS_QUERY_KEY,
    queryFn: () => trpcClient.mcpConfig.status.query(),
    enabled: isLocalhost && !isCloudProfile(),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false
  });

  const agents = useMemo<LocalAgent[]>(() => {
    const byTarget = new Map(
      (data?.targets ?? []).map((status) => [status.target, status])
    );
    return LOCAL_AGENT_TARGETS.flatMap((target) => {
      const status = byTarget.get(target);
      if (!status || !status.present || !isLocalAgentTarget(status.target)) {
        return [];
      }
      return [{ target, label: status.label, connected: status.installed }];
    });
  }, [data]);

  const mutation = useMutation({
    mutationFn: (targets: LocalAgentTarget[]) =>
      trpcClient.mcpConfig.install.mutate({ targets }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: MCP_STATUS_QUERY_KEY })
  });

  const { mutateAsync } = mutation;
  const connect = useMemo(
    () =>
      async (targets: LocalAgentTarget[]): Promise<LocalAgent[]> => {
        const { results } = await mutateAsync(targets);
        const failed = results.filter((result) => !result.success);
        if (failed.length > 0) {
          throw new Error(
            failed
              .map((result) =>
                result.success ? "" : `${result.label}: ${result.error}`
              )
              .join("\n")
          );
        }
        return results.flatMap((result) =>
          isLocalAgentTarget(result.target)
            ? [{ target: result.target, label: result.label, connected: true }]
            : []
        );
      },
    [mutateAsync]
  );

  return { agents, isLoading, connect, connecting: mutation.isPending };
};
