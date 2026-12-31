/**
 * Reviewed service profile contract for turning a user's OAuth-connected
 * remote MCP server into a NodeTool generation provider.
 *
 * Profiles are reviewed code shipped with NodeTool. They pin exact remote MCP
 * URLs, declare an explicit tool allowlist, validate live tool schemas for
 * drift before offering models, and separate pure request validation (`plan`)
 * from billable submission (`submit`).
 */

import type {
  ExternalMcpCallResult,
  ExternalMcpServerInfo,
  ExternalMcpToolInfo
} from "../external-mcp-access.js";
import type { ProviderCapability } from "./base-provider.js";
import { creditAccountKey } from "./provider-credits.js";
import type { ProviderQueueState } from "./provider-queue.js";
import type {
  ImageModel,
  Model3D,
  MusicModel,
  ProviderId,
  SoundModel,
  TTSModel,
  VideoModel
} from "./types.js";

export type McpServiceName = "kling" | "elevenlabs" | (string & {});

export type McpGenerationTask =
  | "text_to_image"
  | "image_to_image"
  | "text_to_video"
  | "image_to_video"
  | "reference_to_video"
  | "text_to_speech"
  | "text_to_music"
  | "text_to_sound";

export type McpMediaKind = "image" | "video" | "audio";

export interface McpToolRequirement {
  /** Required for the provider to operate; missing tool disables the provider. */
  readonly required?: boolean;
  /** True for tools that spend user credits or start billable jobs. */
  readonly spending?: boolean;
  /** Required arguments the profile sends and expects the live schema to accept. */
  readonly requiredArgs?: readonly string[];
  /** Argument names the profile sends and expects the live schema to accept. */
  readonly expectedArgs?: readonly string[];
  /** Argument names the profile knows how to satisfy (defaults to `expectedArgs`). */
  readonly knownArgs?: readonly string[];
  /** Optional per-tool timeout override in milliseconds. */
  readonly timeoutMs?: number;
}

export interface McpAccount {
  readonly accountRef: string | null;
  readonly accountLabel: string | null;
  /** Balance in the service's own unit (never converted to dollars). */
  readonly balance?: { readonly amount: number; readonly unit: string } | null;
}

export interface McpCatalog<TMeta = unknown> {
  readonly imageModels?: readonly ImageModel[];
  readonly videoModels?: readonly VideoModel[];
  readonly ttsModels?: readonly TTSModel[];
  readonly musicModels?: readonly MusicModel[];
  readonly soundModels?: readonly SoundModel[];
  readonly models3D?: readonly Model3D[];
  /** Profile-private parsed catalog data consumed by `plan()`. */
  readonly meta?: TMeta;
}

export interface McpMediaReference {
  readonly kind: McpMediaKind;
  readonly bytes: Uint8Array;
  readonly slot?: string;
}

export interface McpUploadedMedia {
  readonly kind: McpMediaKind;
  readonly slot?: string;
  readonly url: string;
  readonly mimeType: string;
}

export interface McpGenerationRequest {
  readonly task: McpGenerationTask;
  readonly modelId: string;
  readonly prompt?: string;
  readonly negativePrompt?: string;
  readonly aspectRatio?: string;
  readonly resolution?: string;
  readonly durationSeconds?: number;
  readonly voice?: string;
  readonly images?: readonly Uint8Array[];
  readonly videos?: readonly Uint8Array[];
  readonly audios?: readonly Uint8Array[];
  readonly timeoutSeconds?: number;
  readonly signal?: AbortSignal;
  readonly extra?: Readonly<Record<string, unknown>>;
}

export interface McpPlan<TSubmitPayload = Record<string, unknown>> {
  readonly tool: string;
  readonly modelId: string;
  readonly task: McpGenerationTask;
  readonly outputKind: McpMediaKind;
  readonly payload: TSubmitPayload;
  readonly uploads?: readonly McpMediaReference[];
  /** Estimate in service-native units, or null when the service does not say. */
  readonly estimate?: { readonly amount: number; readonly unit: string } | null;
  readonly timeoutMs?: number;
}

export interface McpOutput {
  /** Optional stable output identifier from the service for variation matching. */
  readonly id?: string;
  readonly kind: McpMediaKind;
  /** HTTPS download URL returned by the service. */
  readonly url?: string;
  /** Inline output bytes when a service returns media directly. */
  readonly bytes?: Uint8Array;
  readonly mimeType?: string;
}

export type McpSubmission =
  | {
      readonly kind: "complete";
      readonly outputs: readonly McpOutput[];
      readonly remoteId?: string;
    }
  | {
      readonly kind: "job";
      readonly remoteId: string;
      readonly statusLocator?: string;
      readonly cancelLocator?: string;
    };

export interface McpObservation {
  readonly state: ProviderQueueState;
  readonly outputs?: readonly McpOutput[];
  readonly error?: string;
  readonly raw?: unknown;
}

export interface McpProfileApi {
  readonly server: ExternalMcpServerInfo;
  /** Tool names advertised by the live server during schema verification. */
  readonly availableTools: ReadonlySet<string>;
  call(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<ExternalMcpCallResult>;
  /**
   * Call an allowlisted tool and parse its JSON/structured payload, throwing
   * {@link McpProfileRejectionError} when the service explicitly rejects the
   * request (`isError: true` or payload `error` / `success: false`).
   */
  callJson(
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<Record<string, unknown>>;
}

export interface McpPollContext {
  readonly outputKind?: McpMediaKind;
  readonly statusLocator?: string;
}

export interface McpServiceProfile<
  TCatalogMeta = unknown,
  TSubmitPayload = Record<string, unknown>
> {
  readonly service: McpServiceName;
  readonly providerId: ProviderId;
  readonly displayName: string;
  /** Exact MCP URLs this profile accepts. */
  readonly resources: readonly string[];
  /**
   * Legacy stdio bridge server IDs accepted only when `stdioArgs` also contain
   * an exact normalized match for one of {@link resources}.
   */
  readonly legacyStdioServerIds?: readonly string[];
  /** False for Phase-0 scaffolds until live tool schemas are verified. */
  readonly contractVerified: boolean;
  /** Capabilities exposed when `contractVerified` is true. */
  readonly capabilities: readonly ProviderCapability[];
  /** Allowlisted tools this profile may invoke and their schema requirements. */
  readonly tools: Readonly<Record<string, McpToolRequirement>>;
  readonly defaultPollIntervalMs?: number;
  readonly defaultTimeoutSeconds?: number;
  readonly supportsCancel?: boolean;

  account?(api: McpProfileApi, signal?: AbortSignal): Promise<McpAccount>;
  catalog(
    api: McpProfileApi,
    signal?: AbortSignal
  ): Promise<McpCatalog<TCatalogMeta>>;
  /** Pure. Validates inputs and throws before any upload or submission. */
  plan(
    request: McpGenerationRequest,
    catalog: McpCatalog<TCatalogMeta>
  ): McpPlan<TSubmitPayload>;
  /** Optional profile-specific upload step before submission. */
  upload?(
    api: McpProfileApi,
    ref: McpMediaReference,
    signal?: AbortSignal
  ): Promise<McpUploadedMedia>;
  /** Submit once. Never retried automatically. */
  submit(
    api: McpProfileApi,
    plan: McpPlan<TSubmitPayload>,
    uploads: readonly McpUploadedMedia[],
    signal?: AbortSignal
  ): Promise<McpSubmission>;
  /** Read-only status poll for async jobs. */
  poll(
    api: McpProfileApi,
    remoteId: string,
    context?: McpPollContext,
    signal?: AbortSignal
  ): Promise<McpObservation>;
  /** Optional cancellation hook when the service confirms cancel. */
  cancel?(
    api: McpProfileApi,
    remoteId: string,
    signal?: AbortSignal
  ): Promise<void>;
}

/**
 * Thrown when the live server's tool list does not match the reviewed profile
 * contract (missing required tool, removed expected argument, or newly added
 * unknown required argument).
 */
export class McpSchemaDriftError extends Error {
  readonly schemaDrift = true as const;
  readonly authoritativeProviderTerminal = true as const;
  readonly authoritativeTerminal = true as const;

  constructor(
    readonly service: string,
    readonly reasons: readonly string[],
    message = "This service changed. Update NodeTool."
  ) {
    super(message);
    this.name = "McpSchemaDriftError";
  }
}

/**
 * Thrown when a profile attempts to invoke a tool not declared in its
 * allowlist.
 */
export class McpToolNotAllowedError extends Error {
  readonly authoritativeProviderTerminal = true as const;
  readonly authoritativeTerminal = true as const;

  constructor(
    readonly service: string,
    readonly toolName: string
  ) {
    super(
      `Tool "${toolName}" is not in the reviewed allowlist for ${service}.`
    );
    this.name = "McpToolNotAllowedError";
  }
}

/**
 * Thrown when the remote service explicitly rejected an MCP tool call
 * (`isError: true` or explicit error envelope). For a submission tool this
 * proves the job was not started, distinct from a lost reply.
 */
export class McpProfileRejectionError extends Error {
  readonly serviceRejected = true as const;
  readonly authoritativeProviderTerminal = true as const;
  readonly authoritativeTerminal = true as const;

  constructor(
    readonly service: string,
    readonly toolName: string,
    message: string
  ) {
    super(message);
    this.name = "McpProfileRejectionError";
  }
}

/**
 * Thrown when the reply to a billable submission tool was lost (transport
 * failure or timeout). Because the remote job may already have started and
 * spent credits, callers must never retry automatically.
 */
export class McpSubmissionUnknownError extends Error {
  readonly submissionUnknown = true as const;

  constructor(
    readonly provider: string,
    readonly toolName: string,
    cause?: unknown
  ) {
    const detail = cause instanceof Error ? cause.message : undefined;
    super(
      `${provider} submission reply was lost (${toolName})${
        detail ? `: ${detail}` : ""
      }. Check the service before trying again.`
    );
    this.name = "McpSubmissionUnknownError";
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

/**
 * Normalize an MCP endpoint URL for exact comparison: lowercase scheme and
 * host, strip default port and fragment, trim trailing slash on non-root path.
 */
export function normalizeMcpResourceUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  parsed.hash = "";
  let pathname = parsed.pathname;
  if (pathname.length > 1 && pathname.endsWith("/")) {
    pathname = pathname.replace(/\/+$/, "");
  }
  return `${parsed.origin}${pathname}${parsed.search}`;
}

/**
 * Match a user's enabled external MCP server to a reviewed service profile by
 * exact normalized URL. A server is never trusted by its `id` alone.
 */
export function matchServerForProfile(
  servers: readonly ExternalMcpServerInfo[],
  profile: Pick<McpServiceProfile, "resources" | "legacyStdioServerIds">
): ExternalMcpServerInfo | null {
  const allowedResources = new Set<string>();
  for (const res of profile.resources) {
    const normalized = normalizeMcpResourceUrl(res);
    if (normalized) allowedResources.add(normalized);
  }
  if (allowedResources.size === 0) return null;

  for (const server of servers) {
    if (server.transport === "stdio") continue;
    if (server.authType === "oauth" && server.connected !== true) continue;
    if (typeof server.url !== "string" || !server.url.trim()) continue;
    const normalized = normalizeMcpResourceUrl(server.url);
    if (normalized && allowedResources.has(normalized)) {
      return server;
    }
  }

  const legacyIds = new Set(profile.legacyStdioServerIds ?? []);
  for (const server of servers) {
    const isStdio =
      server.transport === "stdio" ||
      (!server.url && Array.isArray(server.stdioArgs) && server.stdioArgs.length > 0);
    if (!isStdio) continue;
    if (legacyIds.size > 0 && !legacyIds.has(server.id)) continue;
    if (!Array.isArray(server.stdioArgs) || server.stdioArgs.length === 0) continue;
    const matchesResource = server.stdioArgs.some((arg) => {
      const normalized = normalizeMcpResourceUrl(arg);
      return normalized !== null && allowedResources.has(normalized);
    });
    if (matchesResource) {
      return server;
    }
  }

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type ProfileSchemaDriftResult =
  | { readonly ok: true; readonly fingerprint: string }
  | { readonly ok: false; readonly reasons: readonly string[] };

/**
 * Compare a live server's `tools/list` response against the reviewed profile's
 * tool requirements.
 *
 * Detects:
 * 1. Missing required tools.
 * 2. Expected arguments removed from a tool's `inputSchema.properties`.
 * 3. Newly added `inputSchema.required` arguments the profile does not know.
 */
export function checkProfileSchemaDrift(
  liveTools: readonly ExternalMcpToolInfo[],
  requirements: Readonly<Record<string, McpToolRequirement>>
): ProfileSchemaDriftResult {
  const byName = new Map<string, ExternalMcpToolInfo>();
  for (const tool of liveTools) {
    if (typeof tool.name === "string" && tool.name.trim()) {
      byName.set(tool.name.trim(), tool);
    }
  }

  const reasons: string[] = [];
  const fingerprintParts: string[] = [];
  const sortedNames = Object.keys(requirements).sort();

  for (const name of sortedNames) {
    const req = requirements[name];
    const live = byName.get(name);
    if (!live) {
      if (req.required) {
        reasons.push(`Missing required tool "${name}"`);
      }
      continue;
    }

    const schema = isRecord(live.inputSchema) ? live.inputSchema : null;
    const props = schema && isRecord(schema.properties) ? schema.properties : null;
    const propNames = props ? Object.keys(props).sort() : [];
    const requiredList =
      schema && Array.isArray(schema.required)
        ? schema.required
            .filter((item): item is string => typeof item === "string" && item.length > 0)
            .sort()
        : [];
    const allowsAdditional = schema?.additionalProperties === true;

    const expectedList = [
      ...(req.expectedArgs ?? []),
      ...(req.requiredArgs ?? [])
    ];
    if (expectedList.length > 0 && props !== null) {
      for (const expectedArg of expectedList) {
        if (!Object.prototype.hasOwnProperty.call(props, expectedArg) && !allowsAdditional) {
          reasons.push(`Tool "${name}" removed expected argument "${expectedArg}"`);
        }
      }
    }

    // Always validate live `inputSchema.required` against the profile's known
    // arguments — even for zero-argument tools where knownArgs/expectedArgs are
    // empty or omitted (F78).
    if (requiredList.length > 0) {
      const knownSet = new Set<string>([
        ...(req.knownArgs ?? []),
        ...(req.expectedArgs ?? []),
        ...(req.requiredArgs ?? [])
      ]);
      for (const requiredArg of requiredList) {
        if (!knownSet.has(requiredArg)) {
          reasons.push(
            `Tool "${name}" added unknown required argument "${requiredArg}"`
          );
        }
      }
    }

    fingerprintParts.push(
      `${name}:p=${propNames.join(",")}:r=${requiredList.join(",")}`
    );
  }

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }

  return {
    ok: true,
    fingerprint: creditAccountKey("mcp_schema", fingerprintParts.join("|"))
  };
}
