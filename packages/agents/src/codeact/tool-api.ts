/**
 * CodeAct tool API bound to the server capability metadata table.
 *
 * Guest-safe callers (such as `@nodetool-ai/agents/guest`) import
 * `./tool-api-core.js` directly without loading capability spec tables.
 */

import { capabilityModuleOf } from "../capabilities/metadata.js";
import {
  buildToolBridge as buildToolBridgeCore,
  renderFocusedToolCatalog as renderFocusedToolCatalogCore,
  renderToolCatalog as renderToolCatalogCore,
  toolImportLine as toolImportLineCore,
  toolModuleMap as toolModuleMapCore,
  toolSearchHit as toolSearchHitCore,
  toolSpecifier as toolSpecifierCore,
  type ToolBridge,
  type ToolBridgeOptions,
  type ToolSearchDetail,
  type ToolSearchHit,
  type ToolSignatureSource
} from "./tool-api-core.js";

export {
  CODEACT_INJECTED_GLOBALS,
  CODEACT_PRELUDE,
  DEFAULT_MAX_TOOL_CALLS_PER_ACTION,
  RESERVED_ACTION_BINDINGS,
  RESERVED_BINDINGS_SENTENCE,
  buildCoreProviderTools,
  chatDirectToolNames,
  createSignatureDisclosure,
  extractErrorPayload,
  firstSentence,
  focusedToolSignature,
  isArgumentValidationFailure,
  renderToolSignature,
  splitCoreTools,
  toTransferable,
  toolPurpose,
  toolSearchDetail,
  toolSignature,
  type CapabilityModuleLookup,
  type SignatureDisclosure,
  type ToolBridge,
  type ToolBridgeOptions,
  type ToolCallRecord,
  type ToolResultRecord,
  type ToolSearchDetail,
  type ToolSearchHit,
  type ToolSignatureSource
} from "./tool-api-core.js";

export function toolModuleMap(
  tools: readonly { name: string }[]
): Record<string, string> {
  return toolModuleMapCore(tools, capabilityModuleOf);
}

export function buildToolBridge(options: ToolBridgeOptions): ToolBridge {
  return buildToolBridgeCore({
    ...options,
    resolveCapabilityModule: options.resolveCapabilityModule ?? capabilityModuleOf
  });
}

export function toolSpecifier(name: string): string | undefined {
  return toolSpecifierCore(name, capabilityModuleOf);
}

export function toolImportLine(name: string): string | undefined {
  return toolImportLineCore(name, capabilityModuleOf);
}

export function renderFocusedToolCatalog(
  tools: readonly ToolSignatureSource[],
  grafted: ReadonlyMap<string, string> = new Map()
): string {
  return renderFocusedToolCatalogCore(tools, grafted, capabilityModuleOf);
}

export function renderToolCatalog(
  tools: ToolSignatureSource[],
  grafted: ReadonlyMap<string, string> = new Map()
): string {
  return renderToolCatalogCore(tools, grafted, capabilityModuleOf);
}

export function toolSearchHit(
  tool: ToolSignatureSource,
  graftedModule?: string,
  detail: ToolSearchDetail = "full"
): ToolSearchHit {
  return toolSearchHitCore(tool, graftedModule, detail, capabilityModuleOf);
}
