/**
 * The provider tools of an MCP mount with no database of its own: the model
 * discovery tools and the text tools, which need only a context, a provider
 * map and a gate.
 *
 * The provider sidecar of the native apps (`packages/sidecar`) serves these
 * over MCP, so a native app lists and calls the same `find_model` or
 * `generate_text` the server's MCP mount offers. Its bundle takes this file
 * through `@nodetool-ai/agents/provider-tools`, and the bundle guard refuses
 * any database or native addon this file would pull in. So this file imports
 * the capability files themselves, never the registry or the package index.
 */

import type { BaseProvider, ProcessingContext } from "@nodetool-ai/runtime";
import { headlessGate } from "@nodetool-ai/runtime";
import { invokeGated } from "./invoke-gate.js";
import { generateText, transcribeAudio } from "./media-text.js";
import { findModel, listModels, listProviders } from "./models.js";
import type { CapabilityExport, CapabilityRun } from "./types.js";

export { invokeGated } from "./invoke-gate.js";
export {
  isErrorResult,
  jsonSchemaToZodObject,
  jsonSchemaToZodShape,
  toToolErrorResponse,
  toToolResponse
} from "./mcp-shape.js";
export type { CapabilityExport, CapabilityRun } from "./types.js";

/** The tools, in the order a mount lists them. */
export const PROVIDER_MCP_TOOLS: readonly CapabilityExport[] = [
  findModel,
  listProviders,
  listModels,
  generateText,
  transcribeAudio
];

/** The MCP tool annotations a mount lists with a provider tool. */
export interface ProviderToolAnnotations {
  readonly readOnlyHint?: boolean;
  readonly openWorldHint?: boolean;
}

/**
 * The annotations of {@link PROVIDER_MCP_TOOLS}, by name, for every mount
 * that lists them. The model tools only read the configured providers. The
 * text tools send the prompt or the audio to a provider outside NodeTool.
 */
export const PROVIDER_TOOL_ANNOTATIONS: Readonly<Record<string, ProviderToolAnnotations>> = {
  find_model: { readOnlyHint: true },
  list_providers: { readOnlyHint: true },
  list_models: { readOnlyHint: true },
  generate_text: { openWorldHint: true },
  transcribe_audio: { openWorldHint: true }
};

export interface ProviderToolRunOptions {
  readonly context: ProcessingContext;
  /** The configured providers `find_model`, `list_providers` and `list_models` read. */
  readonly providers: Record<string, BaseProvider>;
  /** Stops the call: the client cancelled or dropped the request. */
  readonly signal?: AbortSignal;
  /** Names the host in a refusal of the headless gate. */
  readonly host: string;
}

/**
 * The run one call executes on. Its gate is the headless one of the server's
 * MCP mount: `auto`, with an approver that refuses, because the caller has
 * nobody to ask. `invoke` reaches only {@link PROVIDER_MCP_TOOLS}.
 */
export function providerToolRun(options: ProviderToolRunOptions): CapabilityRun {
  const byName = new Map(PROVIDER_MCP_TOOLS.map((entry) => [entry.spec.name, entry]));
  const run: CapabilityRun = {
    context: options.context,
    gate: headlessGate(options.host),
    providers: options.providers,
    ...(options.signal && { signal: options.signal }),
    invoke: async (name, args) => {
      const entry = byName.get(name);
      if (!entry) {
        return { error: `Unknown tool: ${name}` };
      }
      return invokeGated(run, entry, args);
    }
  };
  return run;
}
