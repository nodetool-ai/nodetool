/**
 * Kling AI generation provider over the user's connected Kling MCP server
 * (`https://kling.ai/mcp`). Backed by {@link McpGenerationProvider} and the
 * reviewed {@link KLING_SERVICE_PROFILE}.
 */

import {
  McpGenerationProvider,
  type McpGenerationProviderOptions
} from "./mcp-generation-provider.js";
import {
  KLING_MAX_IMAGE_BYTES,
  KLING_MAX_VIDEO_BYTES,
  KLING_MCP_URL,
  KLING_SERVICE_PROFILE,
  klingResult,
  type KlingCatalogMeta,
  type KlingSubmitPayload
} from "./mcp-profiles/kling-profile.js";

export {
  KLING_MAX_IMAGE_BYTES,
  KLING_MAX_VIDEO_BYTES,
  KLING_MCP_URL,
  KLING_SERVICE_PROFILE,
  klingResult
};

export class KlingMcpProvider extends McpGenerationProvider<
  KlingCatalogMeta,
  KlingSubmitPayload
> {
  constructor(options: McpGenerationProviderOptions | Record<string, unknown>) {
    super(KLING_SERVICE_PROFILE, options);
  }
}
