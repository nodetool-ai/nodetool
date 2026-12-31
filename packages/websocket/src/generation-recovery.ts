/**
 * The full server's durable generation recovery worker: the shared worker and
 * adapters of `@nodetool-ai/generation-services` over the Drizzle store
 * port, routing `fal_ai` and MCP account-billed providers (`kling_mcp`,
 * `elevenlabs_mcp`) to their queue adapters with the stored webhook deliveries
 * and app-run bookkeeping.
 *
 * `overrides` exists for tests, which supply a scripted queue instead of live
 * providers.
 */
import { getMcpOAuthPreset } from "@nodetool-ai/protocol";
import { getSecret } from "@nodetool-ai/models";
import {
  externalMcpAccessFor,
  getProvider,
  getRegisteredProvider,
  matchServerForProfile,
  runWithBoundMcpServer,
  type McpGenerationProvider
} from "@nodetool-ai/runtime";
import {
  createFalRecoveryQueueProvider,
  createGenerationRecoveryWorker as createPortRecoveryWorker,
  createMcpRecoveryQueueProvider,
  createProviderExpiredUrlRefresher,
  createProviderRecoveryQueueRouter,
  createRecoveryOutputFinalizer,
  type DurableGenerationRecoveryWorker,
  type DurableRecoveryProvider,
  type GenerationRecoveryWorkerOptions,
  type RecoveryAdapterPort,
  type RecoveryQueueOperations
} from "@nodetool-ai/generation-services";
import { modelsAppRunHooks, modelsWebhookInbox } from "@nodetool-ai/execution";
import { serverModelInterfaces } from "./session/model-interfaces.js";

function createMcpConnectionRecoveryProvider(): DurableRecoveryProvider {
  return createMcpRecoveryQueueProvider({
    resolveAccount: async (attempt) => {
      const reg = getRegisteredProvider(attempt.provider);
      const connection = reg?.metadata.connection;
      if (!connection || connection.kind !== "mcp") return null;
      const preset = getMcpOAuthPreset(connection.service);
      if (!preset) return null;
      const access = externalMcpAccessFor({ userId: attempt.user_id });
      if (!access) return null;
      const servers = await access.servers();
      const matched = matchServerForProfile(servers, {
        resources: [preset.mcpUrl],
        legacyStdioServerIds:
          connection.service === "kling" ? ["kling_ai"] : []
      });
      if (!matched) return null;
      if (matched.authType === "oauth" && matched.connected !== true) {
        return null;
      }
      const accountRef =
        matched.accountRef ??
        (matched.connectionId
          ? matched.signInAt
            ? `mcp_conn:${matched.connectionId}:${matched.signInAt}`
            : `mcp_conn:${matched.connectionId}`
          : `user:${attempt.user_id}:provider:${attempt.provider}`);
      return {
        accountRef,
        reconnectRequired: matched.reconnectRequired === true
      };
    },
    createQueue: async (attempt): Promise<RecoveryQueueOperations> => {
      const reg = getRegisteredProvider(attempt.provider);
      const connection = reg?.metadata.connection;
      const preset =
        connection?.kind === "mcp"
          ? getMcpOAuthPreset(connection.service)
          : undefined;
      const access = externalMcpAccessFor({ userId: attempt.user_id });
      const servers = access ? await access.servers() : [];
      const matched =
        preset
          ? matchServerForProfile(servers, {
              resources: [preset.mcpUrl],
              legacyStdioServerIds:
                connection?.service === "kling" ? ["kling_ai"] : []
            })
          : null;
      const buildAdapter = async (): Promise<RecoveryQueueOperations> => {
        const provider = (await getProvider(
          attempt.provider,
          (key) => getSecret(key, attempt.user_id),
          attempt.user_id
        )) as unknown as McpGenerationProvider;
        const adapter = provider.createQueueAdapter();
        return matched
          ? {
              bind: (sub) => runWithBoundMcpServer(matched, () => adapter.bind(sub)),
              wait: (binding, opts) =>
                runWithBoundMcpServer(matched, () => adapter.wait(binding, opts)),
              cancel: (binding, opts) =>
                runWithBoundMcpServer(matched, () => adapter.cancel(binding, opts))
            }
          : adapter;
      };
      return matched
        ? runWithBoundMcpServer(matched, buildAdapter)
        : buildAdapter();
    }
  });
}

export function createGenerationRecoveryWorker(
  overrides: GenerationRecoveryWorkerOptions = {}
): DurableGenerationRecoveryWorker {
  const port = serverModelInterfaces();
  const mcpProvider = createMcpConnectionRecoveryProvider();
  const defaultProvider = createProviderRecoveryQueueRouter({
    fal_ai: createFalRecoveryQueueProvider(port),
    kling_mcp: mcpProvider,
    elevenlabs_mcp: mcpProvider
  });
  const provider = overrides.provider ?? defaultProvider;
  return createPortRecoveryWorker(port, {
    provider,
    inbox: modelsWebhookInbox,
    appRuns: modelsAppRunHooks,
    finalizeOutput: createRecoveryOutputFinalizer(
      port as unknown as RecoveryAdapterPort,
      {
        refreshExpiredUrl: createProviderExpiredUrlRefresher(provider)
      }
    ),
    ...overrides
  });
}
