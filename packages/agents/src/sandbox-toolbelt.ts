/**
 * The toolbelt a Code node and a JS script share.
 *
 * Same assembly as an agent loop's server half: `getBuiltinTools()` plus the
 * Apify and SerpAPI capabilities, plus the in-process MCP tools that only need
 * the process node registry. The example catalog and DSL exporter live above
 * this package, so those tools stay dark and `nodetool.capabilities()` reports
 * the difference. JS scripts use `assembleJsScriptToolbelt` to add the current
 * user's configured provider catalogs for model discovery.
 *
 * Apify and SerpAPI are here because a body can already reach both by import
 * (`@nodetool-ai/sandbox-nodetool/apify`). Leaving them off the belt meant the
 * two paths disagreed: a chat that ran `tools.run_apify_actor` and then wrote
 * the same call into a Code node got `TypeError: not a function` at run time,
 * with nothing naming the tool. Each call runs through the invoking context's
 * permission gate — the same door the import path opens, not a wider one.
 *
 * Chat CodeAct can also carry client `ui_*` tools. Those need a browser, so
 * they are not on this belt.
 */
import { NodeRegistry } from "@nodetool-ai/node-sdk";
import {
  listRegisteredProviderIds,
  type BaseProvider,
  type ProcessingContext
} from "@nodetool-ai/runtime";
import type { Tool } from "./tools/base-tool.js";
import { getBuiltinTools } from "./tools/builtin-tools.js";
import {
  getApifyTools,
  getSerpApiTools
} from "./tools/external-capability-tools.js";
import { getAllMcpTools } from "./tools/mcp-tools.js";
import type { PermissionGateOptions } from "./tools/tool-permissions.js";
import { buildToolBridge } from "./codeact/tool-api.js";
import { gateFromContext } from "./capabilities/gate-from-context.js";
import { capabilityRunForTools } from "./capabilities/legacy-tools.js";

export function assembleSandboxToolbelt(
  options: Parameters<typeof getAllMcpTools>[0] = {}
): Tool[] {
  const byName = new Map<string, Tool>();
  for (const tool of [
    ...getBuiltinTools(),
    ...getApifyTools(),
    ...getSerpApiTools(),
    ...getAllMcpTools({ registry: NodeRegistry.global, ...options })
  ]) {
    byName.set(tool.name, tool);
  }
  return [...byName.values()];
}

/**
 * Add the current user's configured provider catalogs to a script toolbelt.
 * Provider instances stay owned by the processing context, so credentials,
 * custom endpoints, tracing, and cancellation follow the script run.
 */
export async function assembleJsScriptToolbelt(
  context: ProcessingContext
): Promise<Tool[]> {
  const providers: Record<string, BaseProvider> = {};
  await Promise.all(
    listRegisteredProviderIds().map(async (providerId) => {
      try {
        if (await context.isProviderConfigured(providerId)) {
          providers[providerId] = await context.getProvider(providerId);
        }
      } catch {
        // A broken provider must not prevent scripts from using another one.
      }
    })
  );
  return assembleSandboxToolbelt({ providers });
}

export function sandboxToolBridgeGlobals(
  context: ProcessingContext,
  tools: Tool[] = assembleSandboxToolbelt(),
  options: { signal?: AbortSignal; gate?: PermissionGateOptions } = {}
): Record<string, unknown> {
  const { gate, ...rest } = options;
  const run = capabilityRunForTools(tools, context, {
    gate: gate ?? gateFromContext(context, "JS script"),
    ...rest
  });
  return buildToolBridge({ tools, invoke: run.invoke }).globals;
}
