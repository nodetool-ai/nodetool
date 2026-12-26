import { Command } from "commander";
import { registerMcpClientCommands } from "./commands/mcp.js";
export {
  NATIVE_RELAY_TARGETS,
  RelaySidecarNodeError,
  findRelay,
  mcpRelayBinary,
  mcpRelayPlatformPackageName,
  relayCandidates,
  relayLaunch,
  relayProcessEnv,
  resolveRelayLaunchEnv,
  type McpRelayBinaryOptions,
  type NativeRelayTarget,
  type NativeRelayTargetId,
  type RelayLaunchOptions,
  type RelaySearchOptions
} from "./commands/timeline-relay.js";

const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM"] as const;

interface ClosableTransport {
  onclose?: (() => void) | undefined;
  close?: () => Promise<void>;
}

interface ServeCleanupHandle {
  cleanup: () => Promise<void>;
  isClosing: () => boolean;
}

function attachMcpServeCleanup(
  transport: ClosableTransport,
  onClose?: () => Promise<void>
): ServeCleanupHandle {
  let cleanupPromise: Promise<void> | null = null;
  let signalsAttached = false;

  const removeSignalHandlers = (): void => {
    if (!signalsAttached) {
      return;
    }
    signalsAttached = false;
    for (const signal of SHUTDOWN_SIGNALS) {
      process.off(signal, onSignal);
    }
  };

  const cleanup = (): Promise<void> => {
    if (cleanupPromise) {
      return cleanupPromise;
    }
    removeSignalHandlers();
    cleanupPromise = (async () => {
      try {
        await transport.close?.();
      } catch (error) {
        process.stderr.write(
          `Failed to close MCP transport: ${error instanceof Error ? error.message : String(error)}\n`
        );
        process.exitCode = 1;
      }
      if (onClose) {
        try {
          await onClose();
        } catch (error) {
          process.stderr.write(
            `Failed to close local database: ${error instanceof Error ? error.message : String(error)}\n`
          );
          process.exitCode = 1;
        }
      }
    })();
    return cleanupPromise;
  };

  const onSignal = (): void => {
    void cleanup();
  };

  const previousOnClose = transport.onclose;
  transport.onclose = (): void => {
    previousOnClose?.();
    void cleanup();
  };

  signalsAttached = true;
  for (const signal of SHUTDOWN_SIGNALS) {
    process.once(signal, onSignal);
  }

  return {
    cleanup,
    isClosing: (): boolean => cleanupPromise !== null
  };
}

/** Register MCP client configuration and the actual stdio MCP server. */
export function createProgram(): Command {
  const program = new Command("nodetool");
  const mcp = program.command("mcp").description("Configure MCP clients or serve NodeTool tools over stdio");
  registerMcpClientCommands(mcp);
  mcp.command("serve").description("Run the NodeTool MCP server over stdio").action(async () => {
    const { refusePackInstallsInProcess } = await import("@nodetool-ai/pack-manager/packs/install-process");
    refusePackInstallsInProcess("mcp serve");
    const { createMcpServer, createMcpStdioTransport, forwardMcpStdioToLocalServer } = await import("@nodetool-ai/websocket");
    const transport = createMcpStdioTransport();
    let transportClosed = false;
    const initialClose = transport.close?.bind(transport);
    if (initialClose) {
      transport.close = async (): Promise<void> => {
        transportClosed = true;
        await initialClose();
      };
    }
    let forwarded: boolean;
    try {
      forwarded = await forwardMcpStdioToLocalServer(undefined, transport);
    } catch (error) {
      await transport.close?.().catch(() => undefined);
      throw error;
    }
    if (forwarded) {
      const handle = attachMcpServeCleanup(transport);
      if (transportClosed || handle.isClosing()) {
        await handle.cleanup();
        return;
      }
      process.stderr.write("NodeTool MCP forwarding to the local API server.\n");
      return;
    }
    const { setupCliDb, closeLocalDb } = await import("@nodetool-ai/cli-local/local-db");
    let dbSetupStarted = false;
    let shutdownRequested = false;
    let startupCleanup: Promise<void> | null = null;
    let runtimeCleanup: ServeCleanupHandle | null = null;
    const closeDbBestEffort = async (): Promise<void> => {
      if (!dbSetupStarted) {
        return;
      }
      await closeLocalDb().catch(() => undefined);
    };
    const removeStartupSignals = (): void => {
      for (const signal of SHUTDOWN_SIGNALS) {
        process.off(signal, onStartupSignal);
      }
    };
    const onStartupSignal = (): void => {
      shutdownRequested = true;
      removeStartupSignals();
      startupCleanup ??= closeDbBestEffort();
    };
    for (const signal of SHUTDOWN_SIGNALS) {
      process.once(signal, onStartupSignal);
    }
    try {
      dbSetupStarted = true;
      await setupCliDb();
      if (shutdownRequested) {
        await (startupCleanup ?? closeDbBestEffort());
        return;
      }
      const { installLocalModelInterfaces } = await import("@nodetool-ai/cli-execution/local-model-interfaces");
      await installLocalModelInterfaces();
      const { NodeRegistry } = await import("@nodetool-ai/node-sdk");
      const { registerCliPacks, configureCliPackHost } = await import("@nodetool-ai/cli-execution/packs/host");
      const { CLI_LOCAL_BUILTIN_PACK_POLICY } = await import("@nodetool-ai/cli-execution/node-registry");
      configureCliPackHost(import.meta.url);
      const registry = new NodeRegistry();
      await registerCliPacks(registry, CLI_LOCAL_BUILTIN_PACK_POLICY);
      const { createCatalogPackSource } = await import("@nodetool-ai/websocket/pack-source");
      await createCatalogPackSource().registerProviders(CLI_LOCAL_BUILTIN_PACK_POLICY);
      const { installSandboxCatalog } = await import("@nodetool-ai/cli-execution/sandbox-catalog");
      installSandboxCatalog();
      if (shutdownRequested) {
        await (startupCleanup ?? closeDbBestEffort());
        return;
      }
      const server = createMcpServer({ registry, agentToolsScope: { userId: "1", source: "stdio-local" } });
      removeStartupSignals();
      runtimeCleanup = attachMcpServeCleanup(transport, closeLocalDb);
      await server.connect(transport);
      if (transportClosed || runtimeCleanup.isClosing()) {
        await runtimeCleanup.cleanup();
        return;
      }
      process.stderr.write("NodeTool MCP server ready on stdio.\n");
    } catch (error) {
      removeStartupSignals();
      if (runtimeCleanup) {
        await runtimeCleanup.cleanup();
      } else {
        await (startupCleanup ?? closeDbBestEffort());
      }
      throw error;
    }
  });
  return program;
}
export async function run(argv: readonly string[] = process.argv.slice(2)): Promise<void> {
  const { initializeCliRuntime } = await import("@nodetool-ai/cli-common/runtime-env");
  initializeCliRuntime(import.meta.url);
  await createProgram().parseAsync([...argv], { from: "user" });
}
export const feature = { descriptor: { id: "cli-mcp", apiVersion: 1, requires: ["core", "text"], capabilities: ["cli:mcp"] }, run };
