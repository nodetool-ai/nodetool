/**
 * CodeAct system prompt bound to the host sandbox manifest and server
 * capability metadata table.
 *
 * Guest-safe callers import `./prompt-core.js` directly without loading
 * `js-sandbox.ts` or `capabilities/metadata.ts`.
 */

import {
  getSandboxManifest,
  type SandboxManifest
} from "../code-gen/sandbox-manifest.js";
import { capabilityModuleOf } from "../capabilities/metadata.js";
import {
  buildCodeActSystemPromptCore,
  buildCodeActTurnSectionCore,
  chatUnavailableBridges as chatUnavailableBridgesCore,
  type CodeActPromptOptions
} from "./prompt-core.js";
import type { ToolSignatureSource } from "./tool-api-core.js";

export {
  PACKAGE_DOCS_CALL,
  PACKAGE_LIST_CALL,
  TOOL_CATALOG_GUIDANCE,
  renderDeferredNames,
  stepUnavailableBridges,
  type CodeActPromptOptions
} from "./prompt-core.js";

export function chatUnavailableBridges(
  manifest: SandboxManifest = getSandboxManifest()
): string[] {
  return chatUnavailableBridgesCore(manifest);
}

export function buildCodeActSystemPrompt(
  options: CodeActPromptOptions
): string {
  return buildCodeActSystemPromptCore({
    ...options,
    manifest: options.manifest ?? getSandboxManifest(),
    resolveCapabilityModule:
      options.resolveCapabilityModule ?? capabilityModuleOf
  });
}

export function buildCodeActTurnSection(options: {
  tools: ToolSignatureSource[];
  graftedSpecifiers?: ReadonlyMap<string, string>;
  packageLines?: readonly string[];
  namespaceEntry?: string;
}): string {
  return buildCodeActTurnSectionCore({
    ...options,
    resolveCapabilityModule: capabilityModuleOf
  });
}
