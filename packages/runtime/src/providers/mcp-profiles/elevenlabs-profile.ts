/**
 * Phase-0 scaffold for ElevenLabs hosted MCP (`https://api.elevenlabs.io/v1/mcp`).
 *
 * Per Issue #8414, no paid ElevenLabs MCP tool names or return contracts are
 * assumed before Phase 0 captures live `tools/list` schemas from an authorized
 * account. `contractVerified` stays `false` so this profile exposes no picker
 * models and refuses generation until Phase 0 completes.
 */

import { PROVIDER_IDS } from "@nodetool-ai/protocol";
import {
  McpGenerationProvider,
  type McpGenerationProviderOptions
} from "../mcp-generation-provider.js";
import type {
  McpCatalog,
  McpGenerationRequest,
  McpObservation,
  McpPlan,
  McpProfileApi,
  McpServiceProfile,
  McpSubmission
} from "../mcp-service-profile.js";

export const ELEVENLABS_MCP_URL = "https://api.elevenlabs.io/v1/mcp";

const PHASE_ZERO_UNVERIFIED_MESSAGE =
  "ElevenLabs account generation is not enabled yet. Capture live Phase 0 MCP tool schemas before mapping paid tools.";

export const ELEVENLABS_SERVICE_PROFILE: McpServiceProfile = {
  service: "elevenlabs",
  providerId: PROVIDER_IDS.ELEVENLABS_MCP,
  displayName: "ElevenLabs (your account)",
  resources: [ELEVENLABS_MCP_URL],
  contractVerified: false,
  capabilities: ["text_to_speech"],
  tools: {},
  supportsCancel: false,

  async catalog(_api: McpProfileApi): Promise<McpCatalog> {
    return { ttsModels: [] };
  },

  plan(_request: McpGenerationRequest): McpPlan {
    throw new Error(PHASE_ZERO_UNVERIFIED_MESSAGE);
  },

  async submit(): Promise<McpSubmission> {
    throw new Error(PHASE_ZERO_UNVERIFIED_MESSAGE);
  },

  async poll(): Promise<McpObservation> {
    throw new Error(PHASE_ZERO_UNVERIFIED_MESSAGE);
  }
};

export class ElevenLabsMcpProvider extends McpGenerationProvider {
  constructor(options: McpGenerationProviderOptions | Record<string, unknown>) {
    super(ELEVENLABS_SERVICE_PROFILE, options);
  }
}
