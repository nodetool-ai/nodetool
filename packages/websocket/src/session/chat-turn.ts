import { drainMergedStreamFrames } from "../lib/stream-frame-coalesce.js";
import { registerChatRunTrace, registerWorkflowRunTrace, withRegisteredRunTrace, settleRegisteredRunTrace } from "@nodetool-ai/execution";
import {
  APPROVAL_DECISIONS,
  getAttachedGenerationOutputs,
  getRunTraceScope,
  suppressRunTraceContent
} from "@nodetool-ai/runtime";
import {
  TRACE_RESTRICTED_CAPABILITY_MODULES,
  missingPackDetailsOf,
  type RunTraceParent
} from "@nodetool-ai/protocol";
import { trace, SpanStatusCode } from "@opentelemetry/api";
import { capabilityModuleOf, listCapabilitySpecs } from "@nodetool-ai/agents";
import { loadAlwaysAllowedTools, setToolRule } from "../tool-permission-rules.js";
import { createLogger } from "@nodetool-ai/config";
import { randomUUID } from "node:crypto";
import {
  SUPERSEDED_TOOL_RESULT,
  repairOrphanedToolCalls
} from "../chat-tool-call-repair.js";
import { attachChatPredictionForwarder } from "../chat-prediction-forwarder.js";
import { dispatchClientTool } from "./client-tool-gate.js";
import { admitSpend, type CreditGateResult } from "../credit-gate.js";
import {
  admitQuota,
  QUOTA_STORE_METHODS,
  type QuotaDecision,
  type QuotaNeed
} from "../quota-gate.js";
import { isGoogleWorkspaceEnabled } from "@nodetool-ai/config";
import {
  isFunctionValue,
  isNumber,
  isObjectLike,
  isRecord,
  isString
} from "../lib/wire-values.js";
import {
  compileMediaPresets,
  mediaPresetSettings,
  createGenerationRun,
  generateSpeechBytes,
  generateMusicBytes
} from "./media-generation.js";
import {
  ExecutionSession,
  isExecutionPreflightError,
  toRawGraphInput
} from "@nodetool-ai/execution";
import {
  attachRunCostLedger,
  generationStoreOf,
  linkGenerationAssets
} from "@nodetool-ai/generation-services";
import { WORKFLOW_DOCUMENT_TOOL_NAMES } from "@nodetool-ai/node-sdk";
import type {
  ProviderTool,
  Message as ProviderMessage,
  MessageContent,
  BaseProvider,
  ProcessingContext,
  ProviderSession,
  ToolCall as ProviderToolCall,
  ImageModel as ProviderImageModel,
  VideoModel as ProviderVideoModel,
  TextToImageParams,
  ImageToImageParams,
  ImageToVideoParams,
  NamedReferenceImage,
  ProcessingContextModelInterfaces,
  PromptAssetRef,
  Workspace
} from "@nodetool-ai/runtime";

type MemoryResource = NonNullable<
  Awaited<
    ReturnType<NonNullable<ProcessingContextModelInterfaces["listMemories"]>>
  >[number]["resources"]
>[number];
import {
  ACTIVE_MODEL_CONTEXT_KEY,
  RUN_BUDGET_CONTEXT_KEY,
  createRunBudget,
  detectImageMime,
  IMAGE_MIME_TO_EXT,
  expandEntitiesForGeneration,
  getProcessSandboxModuleCatalog,
  estimatePromptTokens,
  isToolCall,
  isProviderSessionUpdate,
  isProviderMessageEvent,
  isProviderStop,
  httpStatusFromError,
  groqRequestFailureMessage,
  mediaResolverFor,
  providerFailureDetail,
  resolveContextWindow,
  splitToolResultImages,
  type ActiveModelSelection,
  type ContextWindow,
  type RunBudget
} from "@nodetool-ai/runtime";
import {
  isModelSelection,
  isReasoningEffort,
  reasoningEffortLevels,
  PROVIDER_IDS,
  NO_MODEL_SELECTED_MESSAGE,
  noMediaModelSelectedMessage
} from "@nodetool-ai/protocol";
import type {
  HydratedGraphData,
  ProcessingMessage
} from "@nodetool-ai/protocol";
import type { UiContext } from "@nodetool-ai/protocol";
import {
  Tool,
  compactAssetUris,
  compactResourceIds,
  whenBackgroundGenerationsSettle
} from "@nodetool-ai/agents";
import {
  chatDirectToolNames,
  createChatCodeActSession,
  createSandboxClock,
  NODETOOL_FOCUS_NAMESPACES,
  sandboxPackagesForChat,
  surfaceServerTools,
  EXECUTE_CODE_TOOL_NAME,
  ContextEditor,
  EDIT_CONTEXT_INPUT_SCHEMA,
  EDIT_CONTEXT_TOOL_DESCRIPTION,
  EDIT_CONTEXT_TOOL_NAME,
  type ChatCodeActSession,
  type ChatCodeActToolCall
} from "@nodetool-ai/agents";
import {
  availableBuiltinToolNames,
  GOOGLE_WORKSPACE_TOOL_NAMES,
  APIFY_TOOL_NAMES,
  SERPAPI_TOOL_NAMES,
  capabilityAlwaysAsks,
  capabilityForName,
  capabilitySpec,
  capabilityProviderTool,
  type CapabilitySpec,
  getAllMcpCapabilitySpecs,
  toolFromCapability,
  capabilityFromTool,
  createCapabilityRun,
  contextSecretAvailability,
  BackgroundSubtaskRegistry,
  PERMISSION_GATE_CONTEXT_KEY,
  GAME_ASSET_NODE_RUNNER_CONTEXT_KEY,
  STAGED_DOCUMENT_EDITS_CONTEXT_KEY,
  blockWorkspaceMarkdownWrites,
  stageWorkspaceDocument,
  type GameAssetNodeRunner,
  type StagedDocumentEditHandler,
  extractInjectableImages,
  registerTemporaryImageHandle,
  type CapabilityRun,
  type PermissionGateOptions,
  type SubAgentRuntime,
  type PermissionMode,
  type ApprovalDecision,
  type ApprovalRequest,
  type SecretPromptRequest,
  type SecretPromptStatus
} from "@nodetool-ai/agents";
import { mcpToolHostDeps } from "../mcp-tool-deps.js";
import { externalMcpToolsFor } from "../external-mcp.js";
import {
  formatSkillCatalogForPrompt,
  formatUserSkillsForPrompt,
  mergeSystemSkills,
  formatMemoriesForPrompt
} from "@nodetool-ai/agents";
import { RunNodeTool } from "../agent/run-node-tool.js";
import { extractEmbeddedImage } from "./asset-autosave.js";
import {
  CHAT_AGENT_SYSTEM_PROMPT,
  buildUiContextSection,
  buildUiGuidanceSection,
  focusedUiToolNames,
  formatFocusedEntityContext,
  permissionModeSection,
  workflowGuidanceForTurn,
  normalizeToolCallName,
  RESIDENT_TOOL_NAMES,
  unroutableToolMessage
} from "./chat-prompt.js";
import {
  createRuntimeContext,
  resolveSessionModelInterfaces
} from "./model-interfaces.js";
import { getSetting } from "../settings-registry.js";
import {
  appendTurnContext,
  chatMessageRecordOf,
  COMPACTION_EVENT_TYPE,
  compactionMessageContent,
  compactionSummarizedThroughId,
  createWorkflowResponseContent,
  dbMessageToProviderMessage,
  extractTextContent,
  historySinceCompaction,
  invokedSkillsSection,
  isCompactionMessage,
  lastSentTurnContext,
  storableViewedImage,
  toolResultDisplayText,
  viewedImageMessage,
  turnContextDelta,
  turnContextText,
  type ChatMessageCreate,
  type ChatMessageRecord,
  type SkillEntry,
  type TurnContextCandidate,
  type TurnContextSection
} from "./chat-history.js";
import {
  chooseCompactionCut,
  compactionPromptTokens,
  compactionThreshold,
  COMPACTION_SUMMARY_MAX_TOKENS,
  holdsTranscriptServerSide,
  readCompactionSettings,
  summarizeForCompaction
} from "./chat-compaction.js";
import type { ClientSession } from "./client-session.js";
import {
  createRelayActivityWaiter,
  DEFAULT_RUN_JOB_EXECUTION_OPTIONS,
  type ActiveJob
} from "./job-execution.js";
import type {
  ToolBridge,
  WebSocketClientSessionOptions
} from "../websocket-client-session.js";
import { registerDslFlowBackend } from "../flow-backend.js";

function restrictedTraceToolNames(): string[] {
  const modules = new Set<string>(TRACE_RESTRICTED_CAPABILITY_MODULES);
  return listCapabilitySpecs().filter((spec) => modules.has(capabilityModuleOf(spec.name) ?? "")).map((spec) => spec.name);
}

function seedStoredToolProvenance(
  messages: readonly ChatMessageRecord[]
): void {
  for (const message of messages) {
    const names = message.name ? [message.name] : [];
    if (isCompactionMessage(message)) { names.push(...(message.tools ?? [])); }
    for (const call of message.tool_calls ?? []) {
      if (!isRecord(call)) { continue; }
      if (isString(call.name)) { names.push(call.name); }
      if (isRecord(call.function) && isString(call.function.name)) { names.push(call.function.name); }
    }
    for (const name of names) {
      const moduleName = capabilityModuleOf(name);
      if (moduleName === "email" || moduleName === "google" || moduleName === "browser") { suppressRunTraceContent(); }
    }
  }
}

const log = createLogger("nodetool.websocket.runner");

/**
 * The chat app tool whose call the client renders as the step's card. See the
 * direct tool set in `handlePersistedChatTurn`.
 */
const APP_RUN_SHOW_STEP_TOOL = "ui_app_run_show_step";

/**
 * The `nodetool.*` namespace of the focused document, whose full entry the
 * turn context carries. Undefined for a focus type with none.
 */
function focusNamespace(uiContext: UiContext | null | undefined): string | undefined {
  const type = uiContext?.focused?.type;
  return type !== undefined && Object.hasOwn(NODETOOL_FOCUS_NAMESPACES, type)
    ? NODETOOL_FOCUS_NAMESPACES[type]
    : undefined;
}

/** Providers whose credential is an account sign-in, not an API key. */
const SIGN_IN_PROVIDER_LABELS: Record<string, string> = {
  [PROVIDER_IDS.CODEX]: "Codex",
  [PROVIDER_IDS.CLAUDE_AGENT_SDK]: "Claude"
};

/**
 * Providers that issue separate keys for an international and a mainland
 * China host. A key sent to the other region's host is rejected as invalid.
 */
const REGION_SETTINGS: Record<string, string> = {
  [PROVIDER_IDS.ALIBABA]: "DASHSCOPE_REGION",
  [PROVIDER_IDS.MOONSHOT]: "KIMI_REGION",
  [PROVIDER_IDS.MINIMAX]: "MINIMAX_REGION",
  [PROVIDER_IDS.ZAI]: "ZAI_REGION",
  [PROVIDER_IDS.KLING]: "KLING_REGION"
};

const GENERIC_CHAT_ERROR =
  "Something went wrong while processing your request. Please try again.";

/**
 * Stands in for an assistant reply that carried no text and no tool call.
 * Free routed models (`openrouter/free`) sometimes end a completion without
 * any content; saved as is, the user's message looked unanswered.
 */
export const EMPTY_REPLY_NOTE =
  "The model sent back an empty reply. Send your message again, or pick another model.";

/**
 * How long a turn may go without producing anything, outside a running tool,
 * before it is stopped. `NODETOOL_CHAT_IDLE_TIMEOUT_MS` overrides it.
 */
const CHAT_TURN_IDLE_LIMIT_MS = 3 * 60 * 1000;

function chatTurnIdleLimitMs(): number {
  const raw = Number(process.env.NODETOOL_CHAT_IDLE_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : CHAT_TURN_IDLE_LIMIT_MS;
}

/** The note a turn stopped for silence leaves in the thread. */
export function idleStopNote(limitMs: number): string {
  const minutes = Math.round(limitMs / 60_000);
  const span =
    minutes >= 1
      ? `${minutes} minute${minutes === 1 ? "" : "s"}`
      : `${Math.max(1, Math.round(limitMs / 1000))} seconds`;
  return `Stopped: the model sent nothing for ${span}. Send your message again, or pick another model.`;
}

/** Whether an assistant message would render as nothing at all. */
export function isEmptyAssistantReply(message: ProviderMessage): boolean {
  if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
    return false;
  }
  const { content } = message;
  if (content === null || content === undefined) return true;
  if (isString(content)) return content.trim().length === 0;
  if (!Array.isArray(content)) return false;
  return content.every(
    (block) =>
      block.type === "text" && (!isString(block.text) || block.text.trim() === "")
  );
}

/**
 * Keep implementation details out of the client error envelope. Provider
 * messages remain useful when they are short and user-facing, but database
 * diagnostics and query arguments can contain schema details or secrets.
 */
function safeClientErrorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (
    text.length > 500 ||
    /\b(?:select|insert|update|delete)\b[\s\S]*\b(?:from|where|into|set)\b/i.test(
      text
    ) ||
    /(?:sqlite|sqlstate|drizzle|query\s+(?:failed|parameter)|bind\s+parameter|database\s+error|stack\s+trace|\bparams?\s*[:=]|\bparameters?\s*[:=]|\b(?:api[_ -]?key|authorization|bearer)\s*[:=]|https?:\/\/\S*\?\S*=)/i.test(
      text
    )
  ) {
    return GENERIC_CHAT_ERROR;
  }
  return text || GENERIC_CHAT_ERROR;
}

type GeminiFailureKind = "quota" | "model" | "tools";

interface GeminiFailureSummary {
  readonly status: number | null;
  readonly kind: GeminiFailureKind | null;
  readonly message: string | null;
}

function httpStatusOrNull(value: unknown): number | null {
  const isStatus =
    isNumber(value) && Number.isInteger(value) && value >= 100 && value <= 599;
  return isStatus ? value : null;
}

/**
 * Gemini wraps JSON failures in a plain Error (`Gemini API error 429: …`), so
 * the shared status helper cannot see the status when the wrapper says
 * `API error` instead of `HTTP`. Parse only that known wrapper and retain a
 * bounded, user-actionable classification rather than forwarding the JSON.
 */
function geminiFailureSummary(
  error: unknown,
  providerId: string
): GeminiFailureSummary | null {
  const id = providerId.toLowerCase();
  if (id !== "gemini" && id !== "gemini_vertex") {
    return null;
  }
  const text = error instanceof Error ? error.message : "";
  const wrapper = text.match(/^Gemini API error(?:\s+(\d{3}))?:\s*([\s\S]+)$/i);
  if (!wrapper) {
    return null;
  }

  let status = httpStatusOrNull(Number(wrapper[1]));
  let message = wrapper[2].trim();
  try {
    const parsed: unknown = JSON.parse(wrapper[2]);
    if (isObjectLike(parsed)) {
      const nested = isObjectLike(parsed.error) ? parsed.error : parsed;
      status ??= httpStatusOrNull(nested.code);
      if (isString(nested.message)) {
        message = nested.message;
      }
    }
  } catch {
    // The provider sometimes returns plain text after the same wrapper.
  }

  const lower = message.toLowerCase();
  let kind: GeminiFailureKind | null = null;
  if (
    /quota|resource_exhausted|rate limit|billing|credit|limit exceeded|daily limit/.test(
      lower
    )
  ) {
    kind = "quota";
  } else if (
    /no longer available|model[^.]{0,80}(?:not found|unavailable|unsupported|does not exist)|(?:not found|unavailable|unsupported)[^.]{0,80}model/.test(
      lower
    )
  ) {
    kind = "model";
  } else if (
    /tool|function call|function calling|function_declaration/.test(lower) &&
    /not support|unsupported|invalid|disable|not enabled/.test(lower)
  ) {
    kind = "tools";
  }

  const safeMessage = safeClientErrorText(message);
  return {
    status,
    kind,
    message: safeMessage === GENERIC_CHAT_ERROR ? null : safeMessage
  };
}

/** Provider wordings for an account whose prepaid balance is used up. */
const CREDITS_EXHAUSTED =
  /no credits remaining|insufficient[_ ]quota|exceeded your current quota|credit balance is too low/i;

function providerFailureMessage(
  error: unknown,
  providerId: string,
  model: string
): { errorType: string; message: string; statusCode: number | undefined } {
  const gemini = geminiFailureSummary(error, providerId);
  const groq = groqRequestFailureMessage(error);
  const status = httpStatusFromError(error) ?? gemini?.status ?? null;
  const statusCode = status ?? undefined;
  const statusErrorType = status === null ? "error" : "http_status_error";
  const rawMessage = groq ?? gemini?.message ?? safeClientErrorText(error);

  const body = isObjectLike(error) ? (error.body ?? error.response) : undefined;
  const bodyError =
    isObjectLike(body) && isObjectLike(body.error) ? body.error : body;
  const bodyText =
    isObjectLike(bodyError) && isString(bodyError.message)
      ? safeClientErrorText(bodyError.message)
      : null;
  const bodyMessage = bodyText === GENERIC_CHAT_ERROR ? null : bodyText;
  const detailText = bodyMessage ?? rawMessage;

  if (
    providerId.toLowerCase() === "openai" &&
    /\borganization must be verified\b/i.test(detailText)
  ) {
    return {
      errorType: statusErrorType,
      message: "This model requires a verified OpenAI organization. Verify your provider organization or choose a model your account can access.",
      statusCode
    };
  }
  // An empty provider balance arrives as a 429 next to real rate limits, so
  // the status alone advises waiting, which never helps. Name the account.
  const bodyCode =
    isObjectLike(bodyError) && isString(bodyError.code) ? bodyError.code : null;
  if (
    bodyCode === "insufficient_quota" ||
    CREDITS_EXHAUSTED.test(detailText)
  ) {
    return {
      errorType: statusErrorType,
      message: `The ${providerId} account behind this model has no credits left. Add credits to that ${providerId} account, or choose a model from another provider.`,
      statusCode
    };
  }
  const detail = providerFailureDetail(error);
  if (detail?.code === "context_exceeded") {
    const target = model ? `${providerId}/${model}` : providerId;
    return {
      errorType: "error",
      message: `The ${target} request is too large for the model context window. Shorten the conversation or remove some attachments and try again.`,
      statusCode
    };
  }
  if (detail?.code === "provider_auth") {
    const signIn = SIGN_IN_PROVIDER_LABELS[detail.provider];
    const remedy = signIn ? `Sign in to ${signIn} again` : "Check the API key";
    const region = REGION_SETTINGS[detail.provider];
    const regionHint = region
      ? ` A key from the mainland China console also needs ${region} set to china in Settings → Integrations → Other.`
      : "";
    return {
      errorType: "error",
      message: `Authentication failed: ${detail.provider} rejected the configured credentials. ${remedy} in Settings → Models & Providers.${regionHint}`,
      statusCode
    };
  }
  if (status === null) {
    return { errorType: "error", message: rawMessage, statusCode };
  }

  const modelName = model || "requested";
  // OpenRouter-backed routes (fal_ai, openrouter) answer a text-only model
  // sent an image with 404 "No endpoints found that support image input",
  // which the status class below would report as a missing model.
  if (/\bimage input\b/i.test(detailText)) {
    return {
      errorType: "http_status_error",
      message: `Model ${modelName} on ${providerId} does not accept images. Remove the image or choose a model that supports image input.`,
      statusCode
    };
  }
  let message: string;
  if (gemini?.kind === "quota") {
    message = `Account quota exhausted for ${providerId}/${model}. Check your ${providerId} quota or billing and try again later.`;
  } else if (gemini?.kind === "model") {
    message = `Model ${modelName} is unavailable on ${providerId}. Choose another model or check that your account has access to it.`;
  } else if (gemini?.kind === "tools") {
    message = `Model ${modelName} does not support the requested tools on ${providerId}. Choose a model with tool support or disable tools.`;
  } else if (status === 400) {
    message = `Bad request: ${groq ?? detailText}`;
  } else if (status === 401) {
    message = "Authentication failed: Invalid API key or token";
  } else if (status === 402) {
    message = `Account billing or credit limit reached for ${providerId}. Check your ${providerId} plan or billing.`;
  } else if (status === 403) {
    message =
      "Access forbidden: You don't have permission for this resource. Check the provider key's model and account access.";
  } else if (status === 404) {
    message = `Model ${modelName} was not found or is unavailable on ${providerId}. Choose another model or check account access.`;
  } else if (status === 413) {
    message =
      groq ??
      (detailText === GENERIC_CHAT_ERROR
        ? "Request is too large for the provider. Shorten the conversation or remove some attachments and try again."
        : `Request is too large for the provider (${detailText}). Shorten the conversation or remove some attachments and try again.`);
  } else if (status === 429) {
    message =
      groq ??
      "Rate limited: Too many requests or insufficient provider quota. Check your provider plan and try again later.";
  } else if (status >= 500) {
    message =
      groq ??
      bodyMessage ??
      `Server error (${status}): The service is temporarily unavailable`;
  } else {
    message = `HTTP error (${status}): ${rawMessage}`;
  }

  return { errorType: "http_status_error", message, statusCode };
}

/**
 * How many of a user's newest memories the turn reads to build its block. The
 * read doubles as the "how many live in other threads" count, so it is capped:
 * the number is a nudge toward `memory_search`, not an audit.
 */
const MEMORY_SCAN_LIMIT = 400;
/** How many of this thread's memories are pasted into the block. */
const MEMORY_BLOCK_LIMIT = 100;

/**
 * How many recent messages to scan when probing for a resumable session before
 * deciding whether the full thread needs loading. Large enough to clear the
 * occasional errored turn between sessioned assistant replies, tiny next to a
 * full thread load.
 */
const SESSION_PROBE_WINDOW = 50;

/** The most rows of a thread a turn loads as its history. */
const THREAD_HISTORY_LIMIT = 1000;

/**
 * The thread's newest rows, oldest first. An ascending page would return the
 * oldest rows instead, and a thread past the limit would then lose its latest
 * turns, the user message just sent among them.
 *
 * A window cut by the limit starts at its first user row, so it never opens on
 * a tool result whose call fell outside it.
 */
export async function loadRecentThreadRows(
  store: ProcessingContextModelInterfaces,
  userId: string,
  threadId: string,
  limit: number = THREAD_HISTORY_LIMIT
): Promise<ChatMessageRecord[]> {
  const rows = (await newestThreadRows(store, userId, threadId, limit)).reverse();
  if (rows.length < limit) return rows;
  const firstUser = rows.findIndex((row) => row.role === "user");
  return firstUser > 0 ? rows.slice(firstUser) : rows;
}

type JobUpdate = NonNullable<
  ProcessingContextModelInterfaces["updateJob"]
> extends (args: infer A) => unknown
  ? A extends { set: infer S }
    ? S
    : never
  : never;

/**
 * The job columns of a run that ended with `status`, as `Job.markCompleted`,
 * `markFailed` and `markCancelled` set them. A run still running sets none.
 */
function settledJobColumns(
  status: ActiveJob["status"],
  error: string | undefined
): JobUpdate {
  const now = new Date().toISOString();
  if (status === "completed") {
    return { status, completed_at: now, finished_at: now };
  }
  if (status === "failed") {
    const message = error ?? "Unknown error";
    return {
      status,
      error: message,
      error_message: message,
      failed_at: now,
      finished_at: now
    };
  }
  if (status === "cancelled") return { status, finished_at: now };
  return {};
}

/** One buffer as the byte stream that a store's asset import reads. */
async function* singleChunk(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  yield bytes;
}

/**
 * The newest `limit` rows of a thread the user owns, newest first. A store
 * that reads no messages answers none, and the turn runs without history.
 */
async function newestThreadRows(
  store: ProcessingContextModelInterfaces,
  userId: string,
  threadId: string,
  limit: number
): Promise<ChatMessageRecord[]> {
  if (!store.getMessages) {
    log.warn("The store reads no messages, so the turn has no history", {
      threadId
    });
    return [];
  }
  const { messages } = await store.getMessages({
    userId,
    threadId,
    limit,
    reverse: true
  });
  return messages.map(chatMessageRecordOf);
}

/**
 * Output-token worst case assumed when reserving a chat turn. The chat loop
 * sends no `maxTokens`, so nothing bounds the answer from this side; the
 * reservation charges the same ceiling the Agent node defaults to, which is
 * what makes the dollar cap hold instead of being noticed after the money is
 * spent.
 */
const CHAT_TURN_MAX_OUTPUT_TOKENS = 16_384;

/** Documented defaults for the five `NODETOOL_AGENT_*` budget settings. */
const AGENT_BUDGET_DEFAULTS = {
  costCapUsd: 5,
  deadlineMs: 1_800_000,
  maxConcurrency: 8,
  maxTurns: 200,
  unpricedTokenCeiling: 400_000
} as const;

/** Where a turn reads its operator settings. */
type SettingsStore = Pick<ProcessingContextModelInterfaces, "getSetting">;

/**
 * Read one budget setting from the turn's store, then the environment. The
 * store is best-effort — the same rule the rest of the runner follows for
 * settings: an unreachable database falls back to the documented default
 * rather than failing the turn.
 */
async function readBudgetSetting(
  store: SettingsStore,
  key: string
): Promise<string | null> {
  try {
    return await getSetting(key, store);
  } catch {
    // Settings store unavailable — the caller's default stands.
    return null;
  }
}

async function budgetSettingNumber(
  store: SettingsStore,
  key: string,
  fallback: number
): Promise<number> {
  const raw = await readBudgetSetting(store, key);
  if (raw === null) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * The run's USD ceiling, or `null` for no ceiling at all.
 *
 * `Number("")` is 0 and a cap of 0 refuses every turn rather than lifting the
 * ceiling, so a blank or non-positive value means *no cap* — which is what a
 * local-only install wants. An absent setting takes the documented $5 default;
 * `getSetting` cannot tell an empty stored value from an unset one (it falls
 * through both), so "no cap" is expressed by storing a non-positive number.
 */
async function budgetCostCapUsd(store: SettingsStore): Promise<number | null> {
  const raw = await readBudgetSetting(store, "NODETOOL_AGENT_TURN_COST_CAP_USD");
  // `getSetting` answers null for both an unset and an empty stored value, so
  // clearing the field restores the default rather than removing the cap.
  // Removing it is `0`, which is why a non-positive number means "no cap"
  // instead of a cap nothing could ever pass.
  if (raw === null) return AGENT_BUDGET_DEFAULTS.costCapUsd;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * The one budget a chat turn shares downward (invariant I-2): the capability
 * runs, the sub-agent runtime, the provider loop, and — through the context
 * key — an Agent node started by `run_node` and any JS script the turn runs.
 * Every one of them reserves against the same cap instead of opening its own.
 */
async function createChatTurnBudget(store: SettingsStore): Promise<RunBudget> {
  const [capUsd, deadlineMs, maxConcurrency, maxTurns, unpricedTokenCeiling] =
    await Promise.all([
      budgetCostCapUsd(store),
      budgetSettingNumber(
        store,
        "NODETOOL_AGENT_TURN_DEADLINE_MS",
        AGENT_BUDGET_DEFAULTS.deadlineMs
      ),
      budgetSettingNumber(
        store,
        "NODETOOL_AGENT_MAX_CONCURRENCY",
        AGENT_BUDGET_DEFAULTS.maxConcurrency
      ),
      budgetSettingNumber(
        store,
        "NODETOOL_AGENT_MAX_TURNS",
        AGENT_BUDGET_DEFAULTS.maxTurns
      ),
      budgetSettingNumber(
        store,
        "NODETOOL_AGENT_UNPRICED_TOKEN_CEILING",
        AGENT_BUDGET_DEFAULTS.unpricedTokenCeiling
      )
    ]);
  return createRunBudget({
    capUsd,
    maxOutputTokens: CHAT_TURN_MAX_OUTPUT_TOKENS,
    unpricedTokenCeiling,
    deadlineMs,
    maxConcurrency,
    maxTurns
  });
}

/**
 * Find the continuation token to resume this thread with: the `provider_session`
 * of the most recent assistant message, but only if it was produced by the same
 * `provider` and `model` as the incoming request (a session is bound to both).
 * Returns null when there is nothing to resume, so the provider starts fresh.
 */
function lastMatchingProviderSession(
  dbMessages: ChatMessageRecord[],
  providerId: string,
  model: string
): ProviderSession | null {
  for (let i = dbMessages.length - 1; i >= 0; i--) {
    const m = dbMessages[i];
    if (m.role !== "assistant") continue;
    const session = m.provider_session;
    if (!session) continue;
    return session.providerId === providerId && session.model === model
      ? session
      : null;
  }
  return null;
}

/**
 * What a chat turn needs from the connection's job bookkeeping. A chat message
 * bound to a workflow runs that workflow on the same concurrency accounting a
 * `run_job` does, so the run has to be registered and released there rather
 * than in a map of chat's own.
 *
 * Backed today by thin methods on the connection host; it is re-pointed at
 * `JobExecutionManager` when the job-execution extraction lands.
 */
export interface ChatJobAccess {
  /** Register a chat-driven run against the connection's concurrency slots. */
  registerJob(jobId: string, active: ActiveJob): void;
  /** Drop a run without draining the queue (the caller's finally does that). */
  dropJob(jobId: string): void;
  /** Drop a run and start whatever was queued behind it. */
  releaseJob(jobId: string): void;
  handleNodeProviderCost(
    active: ActiveJob,
    outbound: Record<string, unknown>
  ): void;
  runMeasuredCost(active: ActiveJob): number | null;
}

/**
 * Everything a chat turn needs that is not the connection itself.
 *
 * The two `ToolBridge` instances are created by the host, not here: client
 * frames land on the socket, and a dropped socket must be able to cancel every
 * pending waiter without asking the chat handler anything.
 */
export interface ChatTurnDeps {
  jobs: ChatJobAccess;
  toolBridge: ToolBridge;
  approvalBridge: ToolBridge;
  /** The tool manifest the client declared for this connection. */
  clientTools: () => Record<string, Record<string, unknown>>;
  /** The connection's bearer token, for tools that call back into the API. */
  authToken: () => string | null;
  beforeRunJob?: WebSocketClientSessionOptions["beforeRunJob"];
  defaults: { provider: string; model: string };
  hydrateGraph: (graph: {
    nodes: Array<Record<string, unknown>>;
    edges: Array<Record<string, unknown>>;
  }) => Promise<HydratedGraphData>;
  configuredProviders: (
    userId: string
  ) => Promise<Record<string, BaseProvider>>;
  entityRefResolver: (userId: string) => {
    getAssetInfo: (assetId: string) => Promise<{
      id: string;
      content_type: string;
      name: string;
      metadata: Record<string, unknown> | null;
    } | null>;
  };
  resolveEntityReferenceImages: (
    userId: string,
    refs: PromptAssetRef[]
  ) => Promise<Uint8Array[]>;
  resolveSourceImageBytes: (
    data: Record<string, unknown>,
    mediaGeneration: Record<string, unknown>,
    userId: string
  ) => Promise<Uint8Array | null>;
  /**
   * Every image and video the user attached, for the reference-to-video mode
   * — which takes a set of references rather than the one source image
   * {@link resolveSourceImageBytes} returns.
   */
  resolveReferenceMediaBytes: (
    data: Record<string, unknown>,
    mediaGeneration: Record<string, unknown>,
    userId: string
  ) => Promise<{ images: Uint8Array[]; videos: Uint8Array[] }>;
  /**
   * The storage the turns read and write. Unset, the full server's Drizzle
   * store. A method that the store leaves unset costs only the feature that
   * needs it (docs/plans/native-apps/sidecar.md, section 5).
   */
  store?: ProcessingContextModelInterfaces;
}

/**
 * One connection's chat turns: the turn counter and abort controller, the
 * per-thread permission state, the capability run, and the three message
 * shapes a `chat_message` frame can take — an agent turn, a workflow run, or
 * a media generation.
 *
 * It reaches the connection only through {@link ClientSession}. Everything
 * else another region owns arrives in {@link ChatTurnDeps}.
 */
const threadCompactionLocks = new Map<string, Promise<void>>();

async function withThreadCompactionLock<T>(
  threadId: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = threadCompactionLocks.get(threadId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  threadCompactionLocks.set(threadId, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (threadCompactionLocks.get(threadId) === tail) {
      threadCompactionLocks.delete(threadId);
    }
  }
}

export class ChatTurnHandler {
  private chatRequestSeq = 0;
  /**
   * Aborts the in-flight chat/inference turn. The seq counter above only filters
   * stale output at yield boundaries — it cannot interrupt a provider that is
   * blocked awaiting a response, nor tell one that owns a subprocess (the Claude
   * Agent provider) to stop working. This signal does, and is threaded into
   * every provider call the turn makes.
   */
  private chatAbort: AbortController | null = null;
  /**
   * Per-thread set of tool names the user approved for the rest of the chat
   * via "Allow for this chat". Persists across messages within a thread.
   */
  private chatSessionAllow = new Map<string, Set<string>>();
  /**
   * Live permission mode for an in-flight turn. `set_permission_mode` writes
   * here so switching to Auto mid-turn applies to the next gated call.
   */
  private chatTurnPermissionMode = new Map<string, { value: PermissionMode }>();
  /**
   * The capability run for the chat turn this connection is executing — the
   * gate, the context, and everything a capability needs that only exists per
   * turn. Built beside the toolbelt; the sandbox still calls the belt, and PR
   * 11 is what switches the guest onto `run.invoke`.
   */
  private chatCapabilityRun: CapabilityRun | null = null;
  /**
   * Input window per `provider/model`, resolved once per connection and again
   * whenever a turn selects a model this connection has not used.
   */
  private contextWindows = new Map<string, Promise<ContextWindow>>();
  /**
   * The provider-reported size of each thread's last call, keyed by thread,
   * with the `provider/model` it was measured on. The next turn's prompt is at
   * least this large, and this counts what the local estimate cannot see.
   */
  private measuredThreadTokens = new Map<
    string,
    { modelKey: string; tokens: number }
  >();

  /** Where every turn of this connection reads and writes its rows. */
  private readonly store: ProcessingContextModelInterfaces;
  /** The store methods found unset, each logged once per connection. */
  private readonly missingStoreMethods = new Set<string>();

  constructor(
    private readonly session: ClientSession,
    private readonly deps: ChatTurnDeps
  ) {
    this.store = deps.store ?? resolveSessionModelInterfaces(session.userId);
  }

  /** Log once per connection that the store lacks `method`, and what the turn loses. */
  private noteMissingStoreMethod(method: string, loss: string): void {
    if (this.missingStoreMethods.has(method)) return;
    this.missingStoreMethods.add(method);
    log.info(`The store has no ${method}: ${loss}`);
  }

  /** The store of the operator and user settings, noted once when it keeps none. */
  private settingsStore(): ProcessingContextModelInterfaces {
    if (!this.store.getSetting) {
      this.noteMissingStoreMethod(
        "getSetting",
        "the turn's budget and compaction settings come from the environment, and a turn has no external MCP servers"
      );
    }
    return this.store;
  }

  /**
   * Admit spend through the managed provider. A store that is not local and
   * keeps no credit balance refuses it.
   */
  private async admitManagedSpend(
    userId: string,
    model: string
  ): Promise<CreditGateResult> {
    if (!this.store.isLocal && !this.store.checkCredits) {
      this.noteMissingStoreMethod(
        "checkCredits",
        "spend through the managed provider is refused"
      );
    }
    return admitSpend(userId, 0, [model], this.store);
  }

  /**
   * Admit spend under the user's limits. A store that is not local and
   * cannot read the limits refuses it.
   */
  private async admitTurnQuota(
    userId: string,
    needs: QuotaNeed[]
  ): Promise<QuotaDecision> {
    if (!this.store.isLocal) {
      for (const method of QUOTA_STORE_METHODS) {
        if (!this.store[method]) {
          this.noteMissingStoreMethod(
            method,
            "every turn is refused, since the spend limits cannot be checked"
          );
        }
      }
    }
    return admitQuota(userId, needs, new Date(), this.store);
  }

  /** The external MCP tools of the user's servers, read through the store. */
  private async externalMcpTools(userId: string): Promise<Tool[]> {
    const store = this.settingsStore();
    if (!store.getStoredSecret) {
      this.noteMissingStoreMethod(
        "getStoredSecret",
        "external MCP servers get no stored credentials"
      );
    }
    if (!store.isLocal && !store.isAdmin) {
      this.noteMissingStoreMethod(
        "isAdmin",
        "external MCP servers run with no stdio server and no private host"
      );
    }
    return externalMcpToolsFor(userId, store);
  }

  /**
   * The id of the project whose agent thread this is. Undefined when there
   * is none, or when the store cannot tell.
   */
  private async threadProject(
    userId: string,
    threadId: string
  ): Promise<string | undefined> {
    if (!this.store.getThreadProject) {
      this.noteMissingStoreMethod(
        "getThreadProject",
        "a turn uses the project the thread row names"
      );
      return undefined;
    }
    return (await this.store.getThreadProject({ userId, threadId }))?.id;
  }

  /** Throw unless the user owns a live project with this id. */
  private async requireOwnedProject(
    userId: string,
    projectId: string
  ): Promise<void> {
    if (!this.store.ownsProject) {
      throw new Error("This store cannot check who owns a project");
    }
    if (!(await this.store.ownsProject({ userId, projectId }))) {
      throw new Error(`Project not found: ${projectId}`);
    }
  }

  /**
   * Whether the thread used a tool whose content a trace must not keep. A
   * store that cannot tell answers yes, so the trace keeps no content.
   */
  private async threadUsesRestrictedTools(
    userId: string,
    threadId: string,
    toolNames: readonly string[]
  ): Promise<boolean> {
    if (!this.store.threadUsesTools) {
      this.noteMissingStoreMethod(
        "threadUsesTools",
        "every chat trace keeps no content"
      );
      return true;
    }
    return this.store.threadUsesTools({ userId, threadId, toolNames });
  }

  /** Record the rows a run copied content from on the run's trace. */
  private async registerTraceParents(
    userId: string,
    runId: string,
    parents: readonly RunTraceParent[]
  ): Promise<void> {
    if (!this.store.registerRunTraceParents) {
      this.noteMissingStoreMethod(
        "registerRunTraceParents",
        "a run trace records no source rows"
      );
      return;
    }
    await this.store.registerRunTraceParents({ userId, runId, parents });
  }

  /** Record a failed run on its trace. */
  private async settleFailedTrace(
    userId: string,
    scope: NonNullable<ReturnType<typeof getRunTraceScope>>,
    error: string
  ): Promise<void> {
    if (!this.store.settleRunTrace) {
      this.noteMissingStoreMethod("settleRunTrace", "a run trace keeps no outcome");
      return;
    }
    const contentSuppressed = scope.policy.contentSuppressed;
    await this.store.settleRunTrace({
      userId,
      runId: scope.runId,
      outcome: {
        status: "failed",
        error: contentSuppressed ? "Execution failed" : error,
        secretValues: scope.secretValues,
        contentSuppressed
      }
    });
  }

  /**
   * Create the job row of a workflow run. False when the store keeps no
   * jobs: the run then has no history row, and no later write names it.
   */
  private async createJobRow(
    userId: string,
    job: Parameters<NonNullable<ProcessingContextModelInterfaces["createJob"]>>[0]["job"]
  ): Promise<boolean> {
    if (!this.store.createJob || !this.store.updateJob) {
      this.noteMissingStoreMethod(
        "createJob",
        "a workflow run from chat keeps no job row and no run trace"
      );
      return false;
    }
    await this.store.createJob({ userId, job });
    return true;
  }

  /**
   * Set columns on a workflow run's job row unless the row is cancelled. A
   * cancellation from elsewhere stays authoritative.
   */
  private async updateJobRow(
    userId: string,
    id: string,
    set: JobUpdate
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!this.store.updateJob) return { ok: false, error: "not_found" };
    return this.store.updateJob({
      userId,
      id,
      set,
      unlessStatus: ["cancelled"]
    });
  }

  /**
   * The generation store of the turn's cost ledger, or null when the store
   * keeps no generation records.
   */
  private ledgerStore(): ReturnType<typeof generationStoreOf> | null {
    try {
      return generationStoreOf(this.store);
    } catch (error) {
      this.noteMissingStoreMethod(
        "generation support",
        `a chat turn records no spend (${error instanceof Error ? error.message : String(error)})`
      );
      return null;
    }
  }

  /** The run built for the last chat turn — what PR 11 hands to the sandbox. */
  getCapabilityRun(): CapabilityRun | null {
    return this.chatCapabilityRun;
  }

  /**
   * Open a chat/inference turn: cancel whatever was running and hand back the
   * seq + signal the new turn runs under. A superseding message cancels the
   * previous turn exactly as an explicit Stop does.
   */
  beginTurn() {
    this.cancel();
    this.chatRequestSeq += 1;
    this.chatAbort = new AbortController();
    return {
      seq: this.chatRequestSeq,
      signal: this.chatAbort.signal,
      controller: this.chatAbort
    };
  }

  /** Bump the turn counter without opening a new turn — what `stop` does. */
  bumpRequestSeq(): void {
    this.chatRequestSeq += 1;
  }

  /** The turn a caller's `requestSeq` is compared against. */
  get currentRequestSeq(): number {
    return this.chatRequestSeq;
  }

  /** Abort the in-flight turn, if any. Idempotent. */
  cancel(): void {
    this.chatAbort?.abort();
    this.chatAbort = null;
  }

  /**
   * Retire a turn that finished on its own. Clears the controller only when it
   * is still the current one — a superseding turn has already installed its
   * own, and clearing that would make a later Stop a no-op.
   */
  endTurn(controller: AbortController | null): void {
    if (controller && this.chatAbort === controller) this.chatAbort = null;
  }

  /** Resolve a client tool call this turn is waiting on. */
  resolveToolResult(
    toolCallId: string,
    payload: Record<string, unknown>
  ): void {
    this.deps.toolBridge.resolveResult(toolCallId, payload);
  }

  /**
   * Apply a mid-turn permission-mode switch. Auto also releases every
   * approval already waiting on this thread — the user just said yes to all
   * of them.
   */
  setPermissionMode(threadId: string, mode: PermissionMode): void {
    const liveMode = this.chatTurnPermissionMode.get(threadId);
    if (liveMode) {
      liveMode.value = mode;
    }
    if (mode === "auto") {
      this.deps.approvalBridge.resolveScope(threadId, { decision: "allow" });
    }
  }

  /**
   * The project a turn in this thread works in: the thread's own project.
   *
   * `findByThread` answers null both for a loose thread and for one whose
   * project is gone. Only the first falls through to Personal: the thread's
   * own `project_id` is passed on, so a deleted project fails the turn rather
   * than sending its files somewhere else.
   */
  private async threadProjectId(
    userId: string,
    threadId: string,
    chatProjectId: string | undefined
  ): Promise<string | null> {
    if (chatProjectId) return chatProjectId;
    if (!threadId || !this.store.getThread) return null;
    return (
      (await this.store.getThread({ userId, id: threadId }))?.project_id ?? null
    );
  }

  /**
   * The folder a turn reads and writes in, resolved once when the turn
   * starts. Null workspace only when the host wired no resolver.
   */
  private async resolveTurnWorkspace(
    userId: string,
    projectId: string | null
  ): Promise<
    | { ok: true; workspace: Workspace | null; projectId: string | null }
    | { ok: false; reason: string }
  > {
    if (!this.session.workspaceResolver) {
      return { ok: true, workspace: null, projectId: null };
    }
    const folder = await this.session.workspaceResolver(projectId, userId);
    return folder.ok
      ? { ok: true, workspace: folder.workspace, projectId: folder.projectId }
      : { ok: false, reason: folder.reason };
  }

  private async ensureThreadExists(
    threadId?: string,
    workflowId?: string | null,
    projectId?: string
  ): Promise<string> {
    const userId = this.session.requireUserId();
    const { getThread, createThread } = this.store;
    if (!getThread || !createThread) {
      throw new Error("This store cannot read or create chat threads");
    }
    if (threadId) {
      const existing = await getThread({ userId, id: threadId });
      if (existing) return existing.id;
    }
    if (projectId && projectId !== "default") {
      await this.requireOwnedProject(userId, projectId);
    }
    // The store refuses an id that another user's thread holds, so this
    // caller never takes over that thread and its history. A store that
    // picks its own ids answers a new one, and the turn continues under it.
    const input: Parameters<typeof createThread>[0]["input"] = {
      workflow_id: workflowId ?? null,
      title: ""
    };
    if (threadId) input.id = threadId;
    const thread = await createThread({
      userId,
      projectId: projectId ?? "default",
      input
    });
    return thread.id;
  }

  /**
   * Save a message dict to the database.
   * Mirrors Python's _save_message_to_db_async: pops id, type, user_id before create.
   */
  private async saveMessageToDb(
    messageData: Record<string, unknown>,
    options: { keepClientId?: boolean } = {}
  ): Promise<ChatMessageRecord> {
    const data = { ...messageData };
    const clientId = data.id;
    delete data.id;
    delete data.type;
    const threadId = isString(data.thread_id) ? data.thread_id : "";
    delete data.thread_id;
    const userId = this.session.requireUserId();
    delete data.user_id;

    const createChatMessage = this.store.createChatMessage;
    if (!createChatMessage) {
      throw new Error("This store cannot save chat messages");
    }
    // The user's own turn keeps the id the client minted for it, so the client
    // can name that turn later (Regenerate, edit a sent message) without a
    // round-trip. The store replaces anything that is not a fresh 32-hex id.
    if (options.keepClientId && isString(clientId)) {
      data.id = clientId;
    }
    // The wire message names its columns as the store does. A column the
    // store does not keep is dropped there, not here.
    const columns = data as Omit<ChatMessageCreate, "thread_id" | "role">;
    const message = await createChatMessage({
      userId,
      message: {
        ...columns,
        thread_id: threadId,
        role: isString(data.role) ? data.role : "user"
      }
    });
    const scope = getRunTraceScope();
    if (scope) {
      await this.registerTraceParents(userId, scope.runId, [
        { kind: "message", id: message.id }
      ]);
    }
    return message;
  }

  /**
   * Persist raw image bytes carried on an assistant message (native providers
   * that run a server-side image tool emit them inline) as real assets, and
   * rewrite each such block to the wire shape `{ type: "image_url", image: {
   * type: "image", asset_id, mimeType } }`. Blocks that already reference an
   * asset (uri / asset_id, no raw data) and non-image blocks pass through
   * untouched. Raw base64 is never persisted or sent.
   */
  async materializeAssistantImageContent(
    content: MessageContent[],
    userId: string,
    workflowId: string | null,
    projectId = "default"
  ): Promise<Array<Record<string, unknown>>> {
    const out: Array<Record<string, unknown>> = [];
    for (const block of content) {
      if (block.type !== "image_url") {
        out.push({ ...block });
        continue;
      }
      const image = block.image;
      const rawData = image.data;
      let bytes: Uint8Array | null = null;
      if (rawData instanceof Uint8Array) {
        bytes = rawData;
      } else if (isString(rawData) && rawData) {
        bytes = new Uint8Array(Buffer.from(rawData, "base64"));
      }
      if (!bytes) {
        // Already an asset/uri reference (or empty) — leave as-is.
        out.push({ ...block });
        continue;
      }
      const mimeType = isString(image.mimeType) ? image.mimeType : "image/png";
      // Per-block isolation: a storage failure must not abort the whole turn —
      // the image is already generated (and billed), and the assistant text
      // plus any sibling images should still reach the user. Degrade the
      // failed block to a text notice; never fall back to raw base64.
      try {
        if (!this.store.createAssetFromStream) {
          throw new Error("This store cannot save assets");
        }
        // One file in `Generated/` of the chat's project, and its row.
        const asset = await this.store.createAssetFromStream({
          projectId,
          userId,
          name: `image_${Date.now()}`,
          contentType: mimeType,
          stream: singleChunk(bytes),
          workflowId: workflowId ?? null,
          // Home — see the chat media generation path.
          parentId: userId
        });
        // The DB / wire shape mirrors handleMediaGenerationMessage: an asset_id
        // reference (never raw bytes). resolveContentUrls / resolveContentForProvider
        // dereference asset_id on the way out and on the next turn.
        out.push({
          type: "image_url",
          image: { type: "image", asset_id: asset.id, mimeType }
        });
      } catch (err) {
        log.error("Failed to store generated image as asset", {
          error: err instanceof Error ? err.message : String(err)
        });
        out.push({
          type: "text",
          text: "[a generated image could not be saved]"
        });
      }
    }
    return out;
  }

  /**
   * Recursively process tool results, handling asset-like objects.
   * Mirrors Python's RegularChatProcessor._process_tool_result().
   *
   * - Asset-like objects (have type + uri/data): materialized via storage
   * - Date/datetime: converted to ISO string
   * - Arrays/objects: recursed into
   * - Primitives: returned as-is
   */
  // HOLDOUT (anti-slop/no-unknown-returns): a tool result is an arbitrary
  // value — the same open domain `ProcessingContext.normalizeOutputValue`
  // rewrites — and this walk answers in that domain.
  private async processToolResult(
    obj: unknown,
    ctx: ProcessingContext
  ): Promise<unknown> {
    if (obj === null || obj === undefined) return obj;

    // Asset-like objects: { type: "image"|"audio"|"video"|..., uri?: string, data?: ... }
    if (isRecord(obj)) {
      const record = obj as Record<string, unknown>;

      // Check if it's an asset-like object (has type + uri or data)
      if (
        "type" in record &&
        ("uri" in record || "data" in record || "asset_id" in record)
      ) {
        // Use ProcessingContext's normalizeOutputValue to handle asset materialization
        return ctx.normalizeOutputValue(record, "storage_url");
      }

      // Date objects
      if (obj instanceof Date) {
        return obj.toISOString();
      }

      // Regular objects — recurse into values
      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(record)) {
        result[key] = await this.processToolResult(value, ctx);
      }
      return result;
    }

    // Arrays — recurse into items
    if (Array.isArray(obj)) {
      return Promise.all(obj.map((item) => this.processToolResult(item, ctx)));
    }

    // Uint8Array/Buffer — store as asset
    if (obj instanceof Uint8Array) {
      if (!ctx.storage) return obj;
      const key = `assets/${randomUUID()}.bin`;
      const uri = await ctx.storage.store(key, obj);
      return { type: "asset", uri };
    }

    // Primitives
    return obj;
  }

  /**
   * Persist image bytes to temp storage and return a handle `view_image` can
   * resolve — a bare `<uuid>.<ext>` storage key. No DB asset row is created, so
   * these captures never clutter the user's asset library; the bytes live only
   * in the request's temp storage. Returns null if there is no storage adapter
   * or the write fails.
   */
  private async storeTempImageAsset(
    ctx: ProcessingContext,
    bytes: Uint8Array,
    mimeType: string
  ): Promise<string | null> {
    if (!ctx.storage) return null;
    const ext = IMAGE_MIME_TO_EXT[mimeType] ?? "png";
    const key = `temp/${randomUUID()}.${ext}`;
    try {
      await ctx.storage.store(key, bytes, mimeType);
      registerTemporaryImageHandle(ctx, key);
      return key;
    } catch (err) {
      log.error("Failed to store temp image asset", {
        error: err instanceof Error ? err.message : String(err)
      });
      return null;
    }
  }

  /**
   * Replace embedded image pixels in a tool result — timeline `frames[]` or an
   * `image_content` blob (e.g. `ui_3d_capture_view`) — with temp-asset handles.
   * The model receives a handle and an instruction to call `view_image`, which
   * is the single mechanism that pulls pixels into context. Keeps image bytes
   * out of the standing chat history. Non-image results pass through untouched.
   */
  // HOLDOUT (anti-slop/no-unknown-returns): same open tool-result domain as
  // `processToolResult`; non-image results pass through untouched.
  async materializeToolResultImages(
    toolResult: unknown,
    ctx: ProcessingContext
  ): Promise<unknown> {
    if (!isRecord(toolResult)) {
      return toolResult;
    }
    const record = toolResult as Record<string, unknown>;

    const handleFor = async (
      payload: { bytes: Uint8Array; mimeType: string } | { uri: string } | null
    ): Promise<string | null> => {
      if (!payload) return null;
      if ("uri" in payload) return payload.uri;
      return this.storeTempImageAsset(ctx, payload.bytes, payload.mimeType);
    };

    // Timeline frames → one image handle per frame.
    if (Array.isArray(record.frames)) {
      const handles: unknown[] = [];
      let stored = 0;
      for (const frame of record.frames) {
        if (!isObjectLike(frame)) {
          handles.push(frame);
          continue;
        }
        const f = { ...(frame as Record<string, unknown>) };
        const payload = extractEmbeddedImage({
          uri: f.dataUrl,
          mimeType: "image/jpeg"
        });
        delete f.dataUrl;
        const id = await handleFor(payload);
        if (id) {
          f.image_id = id;
          stored++;
        }
        handles.push(f);
      }
      const out: Record<string, unknown> = { ...record, frames: handles };
      if (stored > 0) {
        out.note = `Captured ${stored} timeline frame(s) as image assets. Call view_image({ image_id }) to inspect a frame.`;
      }
      return out;
    }

    // Single image_content blob → one image handle.
    if (isObjectLike(record.image_content)) {
      const payload = extractEmbeddedImage(
        record.image_content as Record<string, unknown>
      );
      const id = await handleFor(payload);
      const out: Record<string, unknown> = { ...record };
      delete out.image_content;
      if (id) {
        out.image_id = id;
        const base = isString(record.note) ? record.note : "Captured an image.";
        out.note = `${base} Saved as image asset "${id}". Call view_image({ image_id: "${id}" }) to inspect it.`;
      }
      return out;
    }

    return toolResult;
  }

  /**
   * Render the turn's memory block.
   *
   * Memory is user-scoped, but only **this thread's** memories are pasted in:
   * the store grows for the life of the account, and a block that grew with it
   * would eventually cost more than the turn. What the agent gets instead is
   * this thread's notes in full plus a count of the ones saved elsewhere, so
   * it knows to reach them with `memory_search` rather than assume the block
   * is everything.
   *
   * Resource refs are used as stored (asset refs already carry the `asset://`
   * uri captured at save time) — one indexed query, no per-asset lookups on
   * the hot path. Best-effort: a DB hiccup returns an empty block rather than
   * breaking the turn, and a store that keeps no memories sends none.
   */
  private async buildMemoryBlock(
    userId: string,
    threadId: string
  ): Promise<string> {
    const listMemories = this.store.listMemories;
    if (!listMemories) {
      this.noteMissingStoreMethod("listMemories", "the prompt has no memory block");
      return "";
    }
    try {
      // One read over the user's newest memories, split by thread here rather
      // than issuing a second count query.
      const recent = await listMemories({ userId, limit: MEMORY_SCAN_LIMIT });
      const mine = recent.filter((memory) => memory.thread_id === threadId);
      const elsewhere = recent.length - mine.length;
      if (mine.length === 0 && elsewhere === 0) return "";
      // Stored with full ids; shown with short ones, which every capability
      // accepts back. Free text is only rewritten where the scheme types the
      // id (`asset://…`), so a hash in a note stays intact.
      const rendered = mine.slice(0, MEMORY_BLOCK_LIMIT).map((memory) => ({
        kind: memory.kind,
        title: memory.title,
        content: compactAssetUris(memory.content),
        resources: compactResourceIds(
          Array.isArray(memory.resources) ? memory.resources : []
        ) as MemoryResource[]
      }));
      return formatMemoriesForPrompt(rendered, elsewhere);
    } catch (err) {
      log.warn("Failed to build memory block", {
        threadId,
        error: err instanceof Error ? err.message : String(err)
      });
      return "";
    }
  }

  private async buildGenerationBlock(
    userId: string,
    threadId: string
  ): Promise<string> {
    const listThreadGenerations = this.store.listThreadGenerations;
    if (!listThreadGenerations) {
      this.noteMissingStoreMethod(
        "listThreadGenerations",
        "the prompt lists no saved generations"
      );
      return "";
    }
    try {
      const { generations: rows, hasMore } = await listThreadGenerations({
        userId,
        threadId,
        limit: 50
      });
      if (rows.length === 0) return "";
      const generations = rows.map((row) => ({
        generation_id: row.id,
        status: row.status,
        model: row.model,
        capability: row.capability,
        tool_call_id: row.tool_call_id,
        asset_uris: (row.asset_ids ?? []).map((id) => `asset://${id}`)
      }));
      return [
        "Saved generations for this conversation (database snapshot):",
        JSON.stringify(generations),
        "Reuse completed assets. A missing tool response does not mean the generation failed. " +
          "Use get_generation or await_generation to check pending work before starting another paid render. " +
          "An interrupted record does not prove that the provider cancelled its request.",
        hasMore
          ? "Older records are available through list_generations with this thread_id."
          : ""
      ]
        .filter(Boolean)
        .join("\n");
    } catch (error) {
      log.warn("Failed to load conversation generations", {
        threadId,
        error: error instanceof Error ? error.message : String(error)
      });
      return "Generation history is temporarily unavailable. Check list_generations before retrying earlier renders.";
    }
  }

  private async buildFocusedEntityBlock(
    userId: string,
    uiContext?: UiContext | null
  ): Promise<string> {
    if (uiContext?.focused?.type !== "entity") return "";
    const entityId = uiContext.focused.id?.trim();
    if (!entityId) return "";
    const getEntity = this.store.getEntity;
    if (!getEntity) {
      this.noteMissingStoreMethod(
        "getEntity",
        "the prompt has no focused reference snapshot"
      );
      return "";
    }
    try {
      const entity = await getEntity({ userId, id: entityId });
      if (!entity) return "";
      return formatFocusedEntityContext(entity);
    } catch (err) {
      log.warn("Failed to load focused entity context", {
        entityId,
        error: err instanceof Error ? err.message : String(err)
      });
      return "";
    }
  }

  /**
   * The user's skills, read once per turn.
   *
   * Two halves with different lifetimes, which is why the caller splits them.
   * The catalog (name + description) changes only when the skills table does,
   * so it belongs in the system prompt where a provider's automatic prefix
   * cache can keep it. The body of a skill the message invoked with `/<name>`
   * changes per turn, so it rides at the tail with the other volatile context.
   *
   * Best-effort like the memory block: a DB hiccup costs the skills, not the
   * turn, and a store that keeps no skills lists the shipped ones only.
   */
  private async loadUserSkills(userId: string): Promise<SkillEntry[]> {
    let rows: Array<{ name: string; description: string; content: string }> = [];
    const listSkills = this.store.listSkills;
    if (!listSkills) {
      this.noteMissingStoreMethod(
        "listSkills",
        "the prompt lists the shipped skills only"
      );
    } else {
      try {
        rows = await listSkills({ userId });
      } catch (err) {
        log.warn("Failed to load user skills", {
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
    // The shipped skills ride in the same catalog. They come off disk rather
    // than the table, so a DB hiccup costs the user's own rows and not these.
    return mergeSystemSkills(
      rows.map((row) => ({
        name: row.name,
        description: row.description,
        content: row.content
      }))
    );
  }

  /**
   * The user's saved "Always allow" rules. A read failure is logged and
   * answered with no rules, so every tool asks rather than the turn failing.
   */
  private async loadToolRules(userId: string): Promise<Set<string>> {
    if (!this.store.listToolRules) {
      this.noteMissingStoreMethod(
        "listToolRules",
        "every tool asks, since no saved rule is read"
      );
      return new Set<string>();
    }
    try {
      return await loadAlwaysAllowedTools(userId, this.store);
    } catch (err) {
      log.warn("Saved tool rules unavailable for this turn", {
        error: err instanceof Error ? err.message : String(err)
      });
      return new Set<string>();
    }
  }

  /**
   * Save an "Always allow" answer. The call it answered runs either way: a
   * failed write costs the user a prompt next chat, not this action.
   */
  private async saveAlwaysAllow(userId: string, ruleKey: string): Promise<void> {
    if (!this.store.setToolRule) {
      this.noteMissingStoreMethod(
        "setToolRule",
        "an Always allow answer lasts for its turn only"
      );
      return;
    }
    try {
      await setToolRule(userId, ruleKey, "always_allow", this.store);
    } catch (err) {
      log.warn("Could not save an Always allow rule", {
        rule: ruleKey,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  /**
   * Round-trip a permission approval to the client and resolve with the
   * user's decision. Emits a `tool_approval_request`, then waits for the
   * matching `tool_approval_response` (resolved via {@link approvalBridge}).
   * A cancelled wait (stop) is treated as a denial.
   */
  private async requestToolApproval(
    threadId: string,
    request: ApprovalRequest,
    alwaysAsk: boolean
  ): Promise<ApprovalDecision> {
    const approvalId = `appr_${randomUUID()}`;
    await this.session.send({
      type: "tool_approval_request",
      thread_id: threadId,
      approval_id: approvalId,
      tool_name: request.toolName,
      category: request.category,
      message: request.message,
      description: request.description ?? "",
      args: request.args,
      // A card Auto would still ask: switching to Auto must not answer it.
      asks_in_auto: alwaysAsk || request.asksInAuto === true,
      // An Always allow answer is not saved for this call, so the card
      // should not offer it.
      always_ask: alwaysAsk,
      ...(request.spendNotice && { spend_notice: request.spendNotice })
    });
    try {
      // No timeout — the user may take a while; `stop` cancels this thread.
      const response = await this.deps.approvalBridge.createWaiter(
        approvalId,
        0,
        threadId
      );
      const decision = response.decision;
      return APPROVAL_DECISIONS.find((known) => known === decision) ?? "deny";
    } catch {
      // Cancelled (generation stopped) — treat as a denial.
      return "deny";
    }
  }

  /**
   * Open the bespoke secret dialog on the client and resolve with what the
   * user did — never with what they typed.
   *
   * The value does not travel over this socket in either direction. The
   * dialog writes it with the client's own `settings.secrets.upsert` call, so
   * the credential never enters the chat transcript, the run's message log, or
   * the model's context; this frame only asks, and the response only reports.
   *
   * A cancelled wait (the user pressed Stop) is a decline, which is the same
   * fail-closed reading the approval prompts take.
   */
  private async requestSecretEntry(
    threadId: string,
    request: SecretPromptRequest
  ): Promise<SecretPromptStatus> {
    const approvalId = `secret_${randomUUID()}`;
    await this.session.send({
      type: "secret_request",
      thread_id: threadId,
      approval_id: approvalId,
      key: request.key,
      description: request.description ?? null,
      reason: request.reason ?? null,
      help_url: request.helpUrl ?? null
    });
    try {
      // No timeout — finding an API key takes as long as it takes; `stop`
      // cancels this thread.
      const response = await this.deps.approvalBridge.createWaiter(
        approvalId,
        0,
        threadId
      );
      return response.status === "saved" ? "saved" : "declined";
    } catch {
      return "declined";
    }
  }

  /**
   * Execute a single node by type and return its output. Builds a one-node
   * graph and runs it through a fresh `ExecutionSession` (@nodetool-ai/execution),
   * then returns the
   * node's completed result. Backs the `run_node` chat tool.
   */
  // HOLDOUT (anti-slop/no-unknown-returns): answers with the node's own output
  // — an arbitrary workflow value — or an `{ error }` bag when the run failed.
  private async runSingleNode(
    nodeType: string,
    inputs: Record<string, unknown>,
    userId: string,
    projectId: string | null = null,
    /** The calling turn's gate, when a chat turn is what started this node. */
    gate: PermissionGateOptions | null = null,
    /** The calling turn's folder. A node never resolves one of its own. */
    workspace: Workspace | null = null
  ): Promise<unknown> {
    const jobId = randomUUID();
    const nodeId = "node_0";
    const rawGraph = {
      nodes: [{ id: nodeId, type: nodeType, data: inputs ?? {} }],
      edges: [] as Array<Record<string, unknown>>
    };

    let graph: HydratedGraphData;
    try {
      graph = await this.deps.hydrateGraph(rawGraph);
    } catch (err) {
      const missing = missingPackDetailsOf(err);
      if (missing) {
        return missing;
      }
      return {
        error: `Failed to prepare node '${nodeType}': ${
          err instanceof Error ? err.message : String(err)
        }`
      };
    }

    if (this.deps.beforeRunJob) {
      try {
        await this.deps.beforeRunJob(graph);
      } catch (err) {
        const missing = missingPackDetailsOf(err);
        if (missing) {
          return missing;
        }
        return {
          error: `Node prerequisites failed: ${
            err instanceof Error ? err.message : String(err)
          }`
        };
      }
    }

    const context = createRuntimeContext({
      jobId,
      workflowId: null,
      projectId,
      userId,
      workspace,
      assetOutputMode: this.session.mode === "text" ? "data_uri" : "temp_url",
      modelInterfaces: this.store
    });
    context.runTraceContext = getRunTraceScope() ?? null;
    // This context is built here rather than copied from the turn, so the
    // turn's gate has to be put on it by hand. The node's own loops read it
    // with `gateFromContext`; a node run outside a chat turn carries none and
    // gates headless.
    if (gate) context.set(PERMISSION_GATE_CONTEXT_KEY, gate);
    context.setResolveExecutor((node) => this.session.resolveExecutor(node));
    if (this.session.resolveNodeType) {
      const resolverObj = isFunctionValue(this.session.resolveNodeType)
        ? { resolveNodeType: this.session.resolveNodeType }
        : this.session.resolveNodeType;
      context.setResolveNodeType(
        (type) =>
          resolverObj.resolveNodeType(type) as Promise<{
            nodeType: string;
            propertyTypes?: Record<string, string>;
            outputs?: Record<string, string>;
            isDynamic?: boolean;
            descriptorDefaults?: Record<string, unknown>;
          } | null>
      );
    }

    // A node selecting a model this runtime cannot honour is refused before
    // the kernel starts; the tool answers with the reason, like every other
    // preparation failure here.
    let session: ExecutionSession;
    try {
      session = await ExecutionSession.create({
        graph: toRawGraphInput(graph),
        resolveExecutor: (node) =>
          this.session.resolveExecutor(
            node as { id: string; type: string; [key: string]: unknown }
          ),
        bridgeFactory: async () => null,
        jobLifecycleBridge: this.session.pythonBridge ?? null,
        jobId,
        context,
        params: {},
        // A node run from a project's agent thread is that project's spend;
        // the ledger this session attaches writes it. Null outside a project.
        projectId: projectId ?? null,
        validateNode: this.session.validateNode
      });
    } catch (err) {
      const missing = missingPackDetailsOf(err);
      if (missing) {
        return missing;
      }
      if (!isExecutionPreflightError(err)) throw err;
      return { error: err.message };
    }
    const result = await session.result;

    // Capture the node's completed result from the streamed updates.
    let nodeResult: unknown;
    while (context.hasMessages()) {
      const msg = context.popMessage() as Record<string, unknown> | undefined;
      if (
        msg &&
        msg.type === "node_update" &&
        msg.node_id === nodeId &&
        msg.status === "completed" &&
        msg.result != null
      ) {
        nodeResult = msg.result;
      }
    }

    if (result.status === "failed") {
      if (result.missingPack) {
        return result.missingPack;
      }
      return { error: result.error ?? `Node '${nodeType}' failed` };
    }
    if (nodeResult === undefined) {
      // Fall back to the runner's collected outputs (e.g. Output nodes).
      return result.outputs ?? { status: result.status };
    }
    return this.processToolResult(nodeResult, context);
  }

  /**
   * Handle an incoming chat message.
   *
   * Mirrors Python's full 3-layer flow:
   *   handle_chat_message → handle_message_impl → process_messages
   *     → _run_processor + RegularChatProcessor.process()
   *
   * The processor sends messages to a queue. _run_processor reads them:
   *   - type === "message" → persist to DB AND forward to client
   *   - anything else → forward to client only
   *
   * RegularChatProcessor.process():
   *   1. Prepend system prompt if first message isn't system role
   *   2. while True: messages_to_send = chat_history + unprocessed_messages
   *   3. Stream chunks (type: "chunk") — forwarded to client (not persisted)
   *   4. On tool call: build assistant Message + tool result Message (type: "message")
   *      → persisted to DB AND forwarded to client
   *   5. If unprocessed_messages empty, break
   *   6. Send done chunk + final assistant Message
   */
  async handleChatMessage(
    data: Record<string, unknown>,
    requestSeq?: number,
    signal?: AbortSignal
  ): Promise<void> {
    const messageWorkflowId = isString(data.workflow_id)
      ? data.workflow_id
      : null;
    const threadId = await this.ensureThreadExists(
      isString(data.thread_id) ? data.thread_id : undefined,
      messageWorkflowId,
      isString(data.project_id) ? data.project_id : undefined
    );
    data.thread_id = threadId;

    // Route this turn takes: a workflow chatbot and a media generation carry
    // their own model selection (checked in their handlers), a plain chat turn
    // is served by the language model the composer picked.
    const workflowTargetHint = isString(data.workflow_target)
      ? data.workflow_target
      : null;
    const mediaModeHint = isObjectLike(data.media_generation)
      ? (data.media_generation as Record<string, unknown>).mode
      : null;
    const isPlainChatTurn =
      workflowTargetHint !== "workflow" &&
      (!isString(mediaModeHint) || mediaModeHint === "chat");

    // A plain chat turn without a chosen model used to fall through to the
    // built-in default and die deep in provider resolution ("No provider
    // registered for \"empty\"") — after the user's message had been
    // persisted. Reject it up front and say what to do instead.
    if (isPlainChatTurn && !isModelSelection(data.provider, data.model)) {
      await this.session.send({
        type: "error",
        message: NO_MODEL_SELECTED_MESSAGE,
        thread_id: threadId
      });
      return;
    }

    // Apply defaults — matches Python's handle_chat_message
    if (!data.model) data.model = this.deps.defaults.model;
    if (!data.provider) data.provider = this.deps.defaults.provider;

    const providerId = data.provider as string;
    const model = data.model as string;
    const workflowId = messageWorkflowId;
    const userId = this.session.requireUserId();
    log.debug("Chat message", { threadId, model, provider: providerId });

    // `/compact` is a command, not a prompt: nothing is saved or answered.
    if (data.compact === true) {
      await this.compactOnRequest(threadId, providerId, model, requestSeq, signal);
      return;
    }

    // Save user message to DB — matches Python's _save_message_to_db_async(data)
    const turnMessage = await this.saveMessageToDb(data, { keepClientId: true });

    if (!this.store.getSecret) {
      this.noteMissingStoreMethod("getSecret", "a turn reads no stored provider key");
    }
    if (!this.store.registerRunTrace) {
      this.noteMissingStoreMethod("registerRunTrace", "a chat turn keeps no run trace");
    }
    const rootContext = createRuntimeContext({ jobId: turnMessage.id, threadId, workflowId, userId, workspace: null, modelInterfaces: this.store });
    await registerChatRunTrace(rootContext, { messageId: turnMessage.id, threadId, store: this.store });
    return withRegisteredRunTrace(rootContext, "chat.turn", async () => {
      try {
        if (await this.threadUsesRestrictedTools(userId, threadId, restrictedTraceToolNames())) { suppressRunTraceContent(); }
        await this.handlePersistedChatTurn(data, turnMessage, rootContext, requestSeq, signal);
        await settleRegisteredRunTrace(rootContext, signal?.aborted ? "cancelled" : "completed");
      } catch (error) {
        await settleRegisteredRunTrace(rootContext, signal?.aborted ? "cancelled" : "failed", error instanceof Error ? error.message : String(error));
        throw error;
      }
    });
  }

  /**
   * Which model writes a compaction summary: `NODETOOL_COMPACTION_MODEL` when
   * set, otherwise the one the turn runs on. The setting takes the
   * `provider/model` form the supervisor's does, and a bare id names a model
   * on the turn's provider.
   */
  private async resolveSummarizer(
    configured: string | null,
    turn: { providerId: string; provider: BaseProvider; model: string },
    userId: string
  ): Promise<{ provider: BaseProvider; model: string }> {
    const { providerId, provider, model } = turn;
    if (configured === null) return { provider, model };
    const slash = configured.indexOf("/");
    if (slash <= 0) return { provider, model: configured };
    const otherId = configured.slice(0, slash);
    const otherModel = configured.slice(slash + 1);
    if (otherId === providerId) return { provider, model: otherModel };
    const resolved = await this.session.resolveProvider?.(otherId, userId);
    if (!resolved) {
      throw new Error(`No provider registered for "${otherId}"`);
    }
    return { provider: resolved, model: otherModel };
  }

  /**
   * Compact a thread on request (`/compact`): summarize everything since the
   * newest compaction into one record and answer no prompt. Unlike the
   * automatic trigger, nothing is kept verbatim, so the next turn starts from
   * the summary alone. The turn ends with `generation_stopped` on success and
   * `error` otherwise, and the thread is left as it was on any failure.
   */
  private async compactOnRequest(
    threadId: string,
    providerId: string,
    model: string,
    requestSeq?: number,
    signal?: AbortSignal
  ): Promise<void> {
    const userId = this.session.requireUserId();
    const isSuperseded = (): boolean =>
      Boolean(signal?.aborted) ||
      (requestSeq !== undefined && requestSeq !== this.chatRequestSeq);
    const fail = (message: string) =>
      this.session.send({ type: "error", message, thread_id: threadId });
    const createCompactionRecord = this.store.createCompactionRecord;
    if (!createCompactionRecord) {
      await fail("This store cannot keep a summary, so the conversation cannot be compacted.");
      return;
    }
    const rows = historySinceCompaction(
      await loadRecentThreadRows(this.store, userId, threadId)
    );
    if (isSuperseded()) return;
    if (rows.every(isCompactionMessage)) {
      await fail("There is nothing to compact yet.");
      return;
    }
    const lastSummarized = rows[rows.length - 1];
    const lastSummarizedId = lastSummarized.id;
    const lastSummarizedCreatedAt = lastSummarized.created_at;
    if (!this.session.resolveProvider) {
      await fail("No provider resolver configured");
      return;
    }
    const settings = await readCompactionSettings(this.settingsStore());
    if (isSuperseded()) return;
    let summary: string | null;
    try {
      const provider = await this.session.resolveProvider(providerId, userId);
      const summarizer = await this.resolveSummarizer(
        settings.model,
        { providerId, provider, model },
        userId
      );
      if (isSuperseded()) return;
      // The managed provider spends NodeTool's keys against the user's
      // credits, so the summary call is admitted like any other turn.
      if (summarizer.provider.provider === "nodetool") {
        const decision = await this.admitManagedSpend(userId, summarizer.model);
        if (isSuperseded()) return;
        if (!decision.allowed) {
          await fail(decision.reason);
          return;
        }
      }
      summary = await summarizeForCompaction({
        provider: summarizer.provider,
        model: summarizer.model,
        messages: rows.flatMap((row) => {
          const message = dbMessageToProviderMessage(row, userId);
          return message ? [message] : [];
        }),
        signal
      });
    } catch (err) {
      if (isSuperseded()) return;
      const detail = err instanceof Error ? err.message : String(err);
      log.warn("Manual compaction failed", { threadId, error: detail });
      await fail(`Could not summarize this conversation (${detail}).`);
      return;
    }
    if (isSuperseded()) return;
    if (summary === null) {
      await fail("The summary of this conversation came back empty.");
      return;
    }
    const restricted = restrictedTraceToolNames();
    const usesRestricted = await this.threadUsesRestrictedTools(
      userId,
      threadId,
      restricted
    );
    if (isSuperseded()) return;

    // Validate the summarized boundary and persist the compaction record in one
    // serialized per-thread operation, stamping `summarizedThroughId` so any
    // message inserted concurrently from another session is still preserved by
    // `historySinceCompaction` independently of insertion timestamps.
    const commitResult = await withThreadCompactionLock(threadId, async () => {
      if (isSuperseded()) return { status: "superseded" as const };
      const latestRows = historySinceCompaction(
        await loadRecentThreadRows(this.store, userId, threadId)
      );
      if (isSuperseded()) return { status: "superseded" as const };
      const boundaryIndex = latestRows.findIndex(
        (row) => row.id === lastSummarizedId
      );
      if (boundaryIndex < 0) {
        return {
          status: "conflict" as const,
          message: "The conversation changed while compacting. Please try again."
        };
      }
      let createdAt: string | undefined;
      const firstAfter = latestRows[boundaryIndex + 1];
      if (firstAfter !== undefined) {
        const lastTs = Date.parse(lastSummarizedCreatedAt);
        const nextTs = Date.parse(firstAfter.created_at);
        if (
          firstAfter.role !== "user" ||
          !Number.isFinite(lastTs) ||
          !Number.isFinite(nextTs) ||
          nextTs <= lastTs
        ) {
          return {
            status: "conflict" as const,
            message: "The conversation changed while compacting. Please try again."
          };
        }
        createdAt = new Date(nextTs - 1).toISOString();
      }
      if (isSuperseded()) return { status: "superseded" as const };
      const record = await createCompactionRecord({
        userId,
        threadId,
        content: compactionMessageContent(summary),
        tools: usesRestricted ? restricted : null,
        summarizedThroughId: lastSummarizedId,
        ...(createdAt !== undefined && { createdAt })
      });
      return { status: "committed" as const, record };
    });
    if (commitResult.status === "superseded") return;
    if (commitResult.status === "conflict") {
      await fail(commitResult.message);
      return;
    }
    const { record } = commitResult;
    this.measuredThreadTokens.delete(threadId);
    await this.session.send({
      type: "message",
      role: "user",
      execution_event_type: COMPACTION_EVENT_TYPE,
      content: record.content,
      thread_id: threadId
    });
    log.info("Compacted chat history on request", {
      threadId,
      summarized: rows.length
    });
    await this.session.send({
      type: "generation_stopped",
      message: "Conversation compacted.",
      thread_id: threadId
    });
  }

  private async handlePersistedChatTurn(
    data: Record<string, unknown>,
    turnMessage: ChatMessageRecord,
    rootContext: ProcessingContext,
    requestSeq?: number,
    signal?: AbortSignal
  ): Promise<void> {
    const threadId = String(data.thread_id);
    const workflowId = isString(data.workflow_id) ? data.workflow_id : null;
    const userId = this.session.requireUserId();
    const providerId = String(data.provider);
    const model = String(data.model);
    if (requestSeq !== undefined && requestSeq !== this.chatRequestSeq) return;

    if (!this.session.resolveProvider) {
      await settleRegisteredRunTrace(rootContext, "failed", "No provider resolver configured");
      await this.session.send({
        type: "error",
        message: "No provider resolver configured",
        thread_id: threadId
      });
      return;
    }

    // Route to media generation when the client requests a text-to-image or
    // text-to-video turn. Resolve the media payload before spend admission so
    // a media override (`media_generation.provider` / `media_generation.model`)
    // is checked against the user's credits and model whitelist instead of the
    // top-level chat selection.
    const mediaGeneration = isObjectLike(data.media_generation)
      ? (data.media_generation as Record<string, unknown>)
      : null;
    const mediaTurn =
      mediaGeneration !== null &&
      isString(mediaGeneration.mode) &&
      mediaGeneration.mode !== "chat";

    // The managed provider spends NodeTool's own keys against the user's
    // credits. Every other managed entry point admits against the balance and
    // the operator's model whitelist first, and so does a chat or media turn.
    const effectiveProviderId =
      mediaTurn &&
      mediaGeneration &&
      isString(mediaGeneration.provider) &&
      mediaGeneration.provider.length > 0
        ? mediaGeneration.provider
        : providerId;
    const effectiveModel =
      mediaTurn &&
      mediaGeneration &&
      isString(mediaGeneration.model) &&
      mediaGeneration.model.length > 0
        ? mediaGeneration.model
        : model;
    if (effectiveProviderId === "nodetool") {
      const decision = await this.admitManagedSpend(userId, effectiveModel);
      if (!decision.allowed) {
        await settleRegisteredRunTrace(rootContext, "failed", decision.reason);
        await this.session.send({
          type: "error",
          message: decision.reason,
          thread_id: threadId
        });
        return;
      }
    }

    // Route to the workflow processor ONLY when the client explicitly opts in
    // via `workflow_target: "workflow"`. A bare `workflow_id` is context, not a
    // routing signal: the editor binds the open workflow so `ui_*` tools target
    // it, and that ambient id must not hijack the turn into running the
    // workflow as a chatbot. Genuine workflow-chatbot runs set `workflow_target`
    // (and carry `workflow_id`/`graph` for the processor to load/execute).
    const workflowTarget = isString(data.workflow_target)
      ? data.workflow_target
      : null;
    if (workflowTarget === "workflow") {
      await this.handleWorkflowMessage(data, turnMessage.id, requestSeq, signal);
      return;
    }

    // A self-hosted server's admin can cap each user's spend on the server's
    // keys. A turn on a provider key the user saved never counts.
    const quota = await this.admitTurnQuota(
      userId,
      mediaTurn && mediaGeneration
        ? [
            {
              kind: "media",
              provider: String(mediaGeneration.provider ?? providerId)
            }
          ]
        : [{ kind: "tokens", provider: providerId }]
    );
    if (!quota.allowed) {
      await settleRegisteredRunTrace(rootContext, "failed", quota.reason);
      await this.session.send({
        type: "error",
        message: quota.reason,
        thread_id: threadId
      });
      return;
    }

    if (mediaTurn && mediaGeneration) {
      await this.handleMediaGenerationMessage(
        data,
        mediaGeneration,
        requestSeq,
        signal
      );
      return;
    }

    const provider = await this.session.resolveProvider(providerId, userId);

    // Permission mode for this turn. Governs whether gated tool calls run,
    // ask for approval, or are blocked. Defaults to "default".
    const permissionMode: PermissionMode =
      data.permission_mode === "plan" ||
      data.permission_mode === "auto" ||
      data.permission_mode === "default"
        ? data.permission_mode
        : "default";

    // The composer's reasoning level. Only models that accept that level
    // receive it, so a stale pick from another model is dropped rather than
    // sent (an "xhigh" picked for Gemini 4 Hydrogen never reaches Claude).
    const reasoningEffort =
      isReasoningEffort(data.reasoning_effort) &&
      reasoningEffortLevels(providerId, model).includes(data.reasoning_effort)
        ? data.reasoning_effort
        : undefined;

    // A surface can send its own guidance (e.g. the App Builder's
    // build-an-app-UI guidance). It rides in the turn context, see below.
    const extraSystemPrompt = isString(data.system_prompt)
      ? data.system_prompt
      : null;

    // Which documents the user has open, and which one has focus. The `ui_*`
    // tools all require an explicit document id, so this is what makes them
    // usable — see `formatUiContext`.
    const uiContext = isObjectLike(data.ui_context)
      ? (data.ui_context as UiContext)
      : null;

    // History load. Session-based providers (e.g. claude_agent) keep the
    // conversation upstream, so when a resumable session exists for this
    // provider+model we do NOT reload the whole thread: we probe a bounded
    // recent window, send only the turns since the session, and hand the
    // provider a `loadFullHistory` thunk it calls only if it must prime context
    // (resume failed / system prompt changed). Otherwise we load the full
    // history and use the standard slice-based resume. The DB column is the
    // source of truth; the provider also keeps an in-process cache.
    // The action contract + tool catalog section, assigned once the codeact
    // session exists (before the system message is materialized). Read lazily
    // here because the resume `loadFullHistory` thunk and the prepend both run
    // after tool resolution.
    let codeactPromptSection = "";
    // The user's skills, read once. The shipped skills' catalog goes into the
    // system prompt: it changes only with the install. The user's own skills
    // change when a turn creates or edits one, so their list rides in the
    // turn context and is resent only when it changed. The body of an invoked
    // skill rides there too.
    const userSkills = await this.loadUserSkills(userId);
    const skillCatalogSection = formatSkillCatalogForPrompt(
      mergeSystemSkills([])
    );
    const userSkillCatalogSection = formatUserSkillsForPrompt(
      userSkills.filter((skill) => !("system" in skill && skill.system))
    );
    // The system message is the same for every surface, every turn and every
    // permission mode (I1): a surface's own guidance (`system_prompt`) and the
    // mode's rules are turn context as well.
    const buildSystemContent = (): string => {
      const sections = [CHAT_AGENT_SYSTEM_PROMPT];
      if (codeactPromptSection) sections.push(codeactPromptSection);
      if (skillCatalogSection) sections.push(skillCatalogSection);
      return sections.join("\n\n");
    };
    const systemChatMessage = (): ProviderMessage => ({
      role: "system",
      content: buildSystemContent(),
      toolCallId: null,
      toolCalls: null,
      threadId: null
    });
    const copiedMessageIds = new Set<string>();
    // The turn context each converted user message carries, appended after
    // media resolution (see `withTurnContext`). Keyed by the message object,
    // because resolution builds new ones in the same order.
    const turnContextOf = new WeakMap<ProviderMessage, string>();
    // The stored row each converted message came from.
    const rowIdOf = new WeakMap<ProviderMessage, string>();
    const convertDbMessages = (rows: ChatMessageRecord[]): ProviderMessage[] => {
      const out: ProviderMessage[] = [];
      // The provider loop sends a round's `view_image` pixels in user
      // messages after all of that round's tool results, so a stored image
      // message is replayed after the last tool row of its run.
      let viewed: ProviderMessage[] = [];
      for (const m of rows) {
        copiedMessageIds.add(m.id);
        seedStoredToolProvenance([m]);
        const pm = dbMessageToProviderMessage(m, this.session.userId);
        if (!pm) continue;
        if (pm.role !== "tool" && viewed.length > 0) {
          out.push(...viewed);
          viewed = [];
        }
        const image = viewedImageMessage(m);
        if (image) viewed.push(image);
        const stored =
          m.id === turnMessage.id
            ? currentTurnContext
            : turnContextText(m.turn_context);
        if (stored) turnContextOf.set(pm, stored);
        rowIdOf.set(pm, m.id);
        out.push(pm);
      }
      out.push(...viewed);
      // A thread that took an interleave before this was fixed still holds a
      // tool call with no result. Anthropic 400s on one, so loading such a
      // thread under a different provider or model would fail every turn from
      // here on. Patch the history we send; the stored rows are left alone.
      return repairOrphanedToolCalls(out);
    };
    /** Each message with the turn context it carries appended, unresolved. */
    const withStoredTurnContext = (
      messages: ProviderMessage[]
    ): ProviderMessage[] =>
      messages.map((m) => appendTurnContext(m, turnContextOf.get(m) ?? ""));

    let chatHistory: ProviderMessage[];
    // The rows `chatHistory` replays, for deciding which turn-context blocks
    // the thread already sent. On the resume path it is the probe window.
    let contextRows: ChatMessageRecord[] = [];
    // The text this turn appends to its own message; set once computed.
    let currentTurnContext = "";
    let priorSession: ProviderSession | null = null;
    // The provider calls this only on a priming fallback; null on the full path.
    let loadFullHistory: (() => Promise<ProviderMessage[]>) | null = null;
    // Absolute checkpoint to persist on the assistant message when the fast path
    // sent only a delta (so the stored value matches the full-load path); null
    // when the provider's own checkpoint is already absolute.
    let sessionCheckpointOverride: number | null = null;
    {
      const recent = await newestThreadRows(
        this.store,
        userId,
        threadId,
        SESSION_PROBE_WINDOW
      );
      seedStoredToolProvenance(recent);
      const probeHasWholeThread = recent.length < SESSION_PROBE_WINDOW;
      // `recent` is newest-first. Walk to the first boundary marker: an
      // assistant carrying a session token, or a compaction record. Both claim
      // to say where history starts, and whichever is newer wins — the walk
      // meets it first, so the loop decides by stopping.
      //
      // A compaction newer than the session must win: the upstream transcript
      // that session token resumes is the very history compaction just replaced,
      // so resuming it would send back everything the cut removed (and the cut
      // usually happened because that transcript no longer fits).
      let probeSession: ProviderSession | null = null;
      let probeCompaction: ChatMessageRecord | null = null;
      const sinceMarkerNewestFirst: ChatMessageRecord[] = [];
      for (const m of recent) {
        if (isCompactionMessage(m)) {
          probeCompaction = m;
          break;
        }
        if (m.role === "assistant" && m.provider_session) {
          const s = m.provider_session;
          if (s.providerId === providerId && s.model === model)
            probeSession = s;
          break;
        }
        sinceMarkerNewestFirst.push(m);
      }

      if (probeCompaction) {
        // COMPACTED path: rebuild from `historySinceCompaction` so any message
        // inserted concurrently after `summarizedThroughId` is preserved even
        // when its timestamp precedes the compaction record's created_at.
        const throughId = compactionSummarizedThroughId(probeCompaction);
        const chronological =
          throughId !== null &&
          !probeHasWholeThread &&
          !recent.some((row) => row.id === throughId)
            ? await loadRecentThreadRows(this.store, userId, threadId)
            : [...recent].reverse();
        contextRows = historySinceCompaction(chronological);
        chatHistory = convertDbMessages(contextRows);
      } else if (probeSession) {
        // RESUME fast path: the SDK already holds the prior turns, so send only
        // the messages since the session — no full-thread load.
        const newTurns = convertDbMessages(sinceMarkerNewestFirst.reverse());
        chatHistory = newTurns;
        contextRows = historySinceCompaction([...recent].reverse());
        // The single system message prepended below sits at index 0, so the new
        // turns begin at index 1 (the provider's relative resume checkpoint).
        priorSession = {
          providerId,
          model,
          token: probeSession.token,
          systemHash: probeSession.systemHash,
          checkpoint: 1
        };
        if (probeSession.traceContentSuppressed) { priorSession.traceContentSuppressed = true; }
        // Absolute position to persist: prior prefix + the prior assistant + the
        // new turns — identical to what the full-load path would store.
        sessionCheckpointOverride =
          probeSession.checkpoint + 1 + newTurns.length;
        loadFullHistory = async () => {
          const rows = await loadRecentThreadRows(this.store, userId, threadId);
          const full = withStoredTurnContext(
            convertDbMessages(historySinceCompaction(rows))
          );
          full.unshift(systemChatMessage());
          const scope = getRunTraceScope();
          if (scope) { await this.registerTraceParents(userId, scope.runId, [...copiedMessageIds].map((id) => ({ kind: "message" as const, id }))); }
          return full;
        };
      } else if (probeHasWholeThread) {
        // The whole thread fit in the probe window — reuse it, no second query.
        const rows = historySinceCompaction([...recent].reverse());
        contextRows = rows;
        chatHistory = convertDbMessages(rows);
        priorSession = lastMatchingProviderSession(rows, providerId, model);
      } else {
        // Long thread without a resumable session in the recent window: load it
        // all (a far-back session still resumes via the slice path). A session
        // older than the compaction cut is not one of them: searching only the
        // compacted slice is what keeps the newest marker winning here too.
        const rows = await loadRecentThreadRows(this.store, userId, threadId);
        const kept = historySinceCompaction(rows);
        contextRows = kept;
        chatHistory = convertDbMessages(kept);
        priorSession = lastMatchingProviderSession(kept, providerId, model);
      }
    }

    if (priorSession?.traceContentSuppressed) { suppressRunTraceContent(); }

    // Expose the read-only `run_search` fan-out primitive by default. A client
    // can opt out by sending `enable_read_only_search: false`.
    const enableReadOnlySearch = data.enable_read_only_search !== false;

    // Assemble the fixed, always-on toolbelt. There is no per-message tool
    // selection anymore — the agent reasons over the full toolbelt and the
    // permission gate (below) governs execution.
    // Google Workspace runs on the token from the user's Google sign-in, so it
    // only exists on deployments that have a login. Local mode never sees it.
    const googleWorkspace = isGoogleWorkspaceEnabled();
    const chatProviders = await this.deps.configuredProviders(userId);
    // The project this conversation belongs to, when it is a project's own
    // agent thread. Documents the turn creates land in it rather than in the
    // loose bucket, without the model having to pass `project_id` every time,
    // and everything the turn spends is billed to it.
    const chatProjectId = await this.threadProject(userId, threadId);
    // The thread's project folder, read once for the whole turn: a turn
    // started in one project keeps writing there even when the user switches
    // projects while it runs. An unreachable folder refuses the turn.
    const turnFolder = await this.resolveTurnWorkspace(
      userId,
      await this.threadProjectId(userId, threadId, chatProjectId)
    );
    if (!turnFolder.ok) {
      await settleRegisteredRunTrace(rootContext, "failed", turnFolder.reason);
      await this.session.send({
        type: "error",
        message: turnFolder.reason,
        thread_id: threadId
      });
      return;
    }
    const chatWorkspace = turnFolder.workspace;
    // The permission gate the belt is wrapped in below. Built before the belt
    // because the Apify tools carry it into their own run: in discovery mode
    // the actor policy asks this gate to approve an actor the install has not
    // allowlisted, so the user sees that question in the same place as every
    // other permission prompt. The session allow-set is shared per thread so
    // "Allow for this chat" sticks.
    const sessionAllow =
      this.chatSessionAllow.get(threadId) ?? new Set<string>();
    this.chatSessionAllow.set(threadId, sessionAllow);
    // A gated call inside a code action parks the guest program until the user
    // answers, and the gate stops the clock for exactly that long — the wait is
    // the user's, not the program's, and charged to the action's wall clock it
    // would kill the very program that asked.
    const codeactClock = createSandboxClock();
    const liveMode = { value: permissionMode };
    this.chatTurnPermissionMode.set(threadId, liveMode);
    // The user's saved "Always allow" rules, read once per turn so a change on
    // the Settings page reaches the next message. An "Always allow" answered
    // during this turn adds to the same set as well as saving the rule.
    const alwaysAllow = await this.loadToolRules(userId);
    const chatGate: PermissionGateOptions = {
      get mode() {
        return liveMode.value;
      },
      sessionAllow,
      alwaysAllow,
      requestApproval: async (
        request: ApprovalRequest
      ): Promise<ApprovalDecision> => {
        const spec = capabilitySpec(request.toolName);
        const alwaysAsk = spec !== undefined && capabilityAlwaysAsks(spec, request.args);
        const decision = await this.requestToolApproval(threadId, request, alwaysAsk);
        if (decision === "allow_always" && !alwaysAsk) {
          const ruleKey = request.ruleKey ?? request.toolName;
          alwaysAllow.add(ruleKey);
          await this.saveAlwaysAllow(userId, ruleKey);
        }
        return decision;
      },
      clock: codeactClock
    };
    // The single-node runner is a closure only this package can build, so
    // `run_node` reaches a capability run as a host-supplied capability rather
    // than out of the registry. It runs the node on a context of its own, so
    // the turn's gate is handed over explicitly — without it an agent loop
    // inside the node finds no gate and runs headless, and approving
    // `run_node` becomes approval for whatever the node then calls.
    const runNodeTool = new RunNodeTool((nodeType, inputs) =>
      this.runSingleNode(
        nodeType,
        inputs,
        userId,
        chatProjectId,
        chatGate,
        chatWorkspace
      )
    );
    // The bounds this turn runs under, created once and shared by everything
    // it starts (invariant I-2). A loop that made its own would hand every
    // nested agent a fresh allowance, which is no ceiling at all.
    const turnBudget = await createChatTurnBudget(this.settingsStore());
    // The user's external MCP servers (Blender, Hugging Face, …). Their tools
    // are plain belt tools named `mcp_<server>_<tool>`, so every loop reaches
    // them the same way; a server that does not answer is skipped, not fatal.
    let externalMcpTools: Tool[] = [];
    try {
      externalMcpTools = await this.externalMcpTools(userId);
    } catch (err) {
      log.warn("External MCP tools unavailable for this turn", {
        error: err instanceof Error ? err.message : String(err)
      });
    }
    const legacyCapabilities = [runNodeTool, ...externalMcpTools].map(capabilityFromTool);
    const nativeSpecs = [
      ...availableBuiltinToolNames().map((name) => capabilityForName(name).spec),
      ...(googleWorkspace ? GOOGLE_WORKSPACE_TOOL_NAMES : []).map((name) => capabilityForName(name).spec),
      ...[...APIFY_TOOL_NAMES, ...SERPAPI_TOOL_NAMES].map((name) => capabilityForName(name).spec),
      ...getAllMcpCapabilitySpecs({ registry: this.session.nodeRegistry, providers: chatProviders }),
      capabilityForName("list_collections").spec,
      capabilityForName("query_collection").spec
    ];
    const specsByName = new Map<string, CapabilitySpec>();
    for (const spec of [...nativeSpecs, ...legacyCapabilities.map((entry) => entry.spec)]) {
      if (!specsByName.has(spec.name)) {
        specsByName.set(spec.name, spec);
      }
    }
    // A surface that does its own editing and rendering (the native timeline
    // editor) limits the server tools, and the capability runs below refuse
    // the rest, so a sandbox import cannot reach them either.
    const surfaceTools = surfaceServerTools(uiContext?.source);
    const baseSpecs = [...specsByName.values()].filter(
      (spec) => !surfaceTools || surfaceTools.has(spec.name)
    );
    const legacyByName = new Map(legacyCapabilities.map((entry) => [entry.spec.name, entry]));
    // Delegated executors still consume Tool[]. Adapt only at that boundary.
    // Each child context owns a separate run so its memory and depth are local.
    const childRuns = new WeakMap<ProcessingContext, CapabilityRun>();
    const childRun = (context: ProcessingContext): CapabilityRun => {
      let run = childRuns.get(context);
      if (!run) {
        run = createCapabilityRun({
          context, gate: chatGate, nodeRegistry: this.session.nodeRegistry,
          providers: chatProviders, budget: turnBudget,
          store: this.store,
          availableSecrets: contextSecretAvailability(context),
          ...mcpToolHostDeps(), capabilities: legacyCapabilities,
          allowedNames: surfaceTools ?? undefined
        });
        childRuns.set(context, run);
      }
      return run;
    };
    const baseTools = baseSpecs.map((spec) => {
      const entry = legacyByName.get(spec.name)
        ?? capabilityForName(spec.name);
      return toolFromCapability(entry.spec, entry.impl, childRun);
    });

    // Inject the recursive-decomposition primitive (ungated — it spawns a
    // child loop whose own tools are the gated `baseTools`). Child events
    // stream back tagged with `parent_tool_call_id` so the UI can nest cards.
    const serverTools: CapabilitySpec[] = baseSpecs.slice();
    // The same runtime the delegation tools take, kept for the capability run
    // below: provider, model, the parent belt, and the event forwarder.
    let subAgentRuntime: SubAgentRuntime | undefined;
    {
      const subtaskThreadId = threadId;
      const subtaskWorkflowId = workflowId;
      const forwardSubtaskMessage = async (msg: ProcessingMessage) => {
        const enriched: Record<string, unknown> = { ...msg };
        if (enriched.thread_id == null) enriched.thread_id = subtaskThreadId;
        if (enriched.workflow_id == null)
          enriched.workflow_id = subtaskWorkflowId;
        try {
          await this.session.send(enriched);
          // Tool calls inside a subtask only arrive here as transient
          // tool_call_update events; the chat UI needs a persistent assistant
          // message with tool_calls to render a ToolCallCard. Emit a synthetic
          // one so child tool calls show up as cards nested below the parent
          // run_subtask card.
          await this.emitSyntheticToolCallCard(enriched);
        } catch (err) {
          log.warn("Failed to forward subtask event", {
            error: err instanceof Error ? err.message : String(err)
          });
        }
      };
      subAgentRuntime = {
        provider,
        model,
        parentTools: () => baseTools,
        forwardMessage: forwardSubtaskMessage,
        background: new BackgroundSubtaskRegistry(),
        // Every delegated loop reserves against this turn's cap rather than
        // opening one of its own.
        budget: turnBudget
      };
      // All four delegation tools reach the belt as capabilities over this
      // runtime. The class is still what runs — the `agents` module builds one
      // per call — so the depth gate, the child's inherited belt (with a
      // `run_subtask` of its own stitched in by `buildChildToolset`, since this
      // snapshot deliberately predates the unshift), and the
      // `parent_tool_call_id` / `subtask_depth` tagging are unchanged.
      // `start_subtask` / `wait_subtasks` share the per-turn registry above:
      // spawn returns immediately, and the parent collects on its own terms.
      serverTools.unshift(capabilityForName("run_subtask").spec);
      serverTools.unshift(
        capabilityForName("start_subtask").spec
      );
      serverTools.unshift(
        capabilityForName("wait_subtasks").spec
      );

      // Plan mode's own capability: `create_plan` runs the TaskPlanner over the
      // objective and streams the plan into the thread, executing nothing. It
      // is offered only here, because plan mode is the one place where a plan
      // *is* the deliverable — everywhere else the agent does the work instead
      // of describing it. The belt is a per-turn snapshot, so this reads the
      // mode the turn started in — `liveMode` covers a mid-turn switch for the
      // gate, not for which tools were offered.
      if (permissionMode === "plan") {
        serverTools.unshift(
          capabilityForName("create_plan").spec
        );
      }

      // The other half: `execute_plan` runs a plan the user has already seen,
      // on the same ParallelTaskExecutor `Agent` uses. It is on the belt in
      // every mode, gated — in plan mode the gate answers
      // `blocked_in_plan_mode`, which tells the model to have the user switch
      // out, where dropping it from the belt entirely would only say the tool
      // does not exist. It is *offered* everywhere but plan mode, below.
      serverTools.unshift(capabilityForName("execute_plan").spec);

      // Read-only fan-out search (opt-in). Reuses the same runtime — the
      // capability filters the parent belt to its read-only allowlist
      // internally, so passing the full snapshot is correct.
      if (enableReadOnlySearch) {
        serverTools.unshift(capabilityForName("run_search").spec);
      }
    }

    const serverToolMap = new Map(serverTools.map((t) => [t.name, t]));
    const workflowDocumentToolNames = new Set<string>(
      WORKFLOW_DOCUMENT_TOOL_NAMES
    );
    log.info("Resolved server tools", {
      permissionMode,
      resolved: serverTools.map((t) => t.name)
    });

    const serverSchemas: ProviderTool[] = serverTools.map((t) =>
      capabilityProviderTool(t)
    );
    // Every client tool the connected UI registered is exposed. They used to be
    // gated on an active workflow, which made the editor tools unreachable from
    // plain chat; they are deferred behind `nodetool.searchTools()` anyway, and each one now
    // takes an explicit document id, so the gate cost reach without buying
    // safety. Which ids are valid comes from `ui_context` in the system prompt.
    const clientToolNames = Object.keys(this.deps.clientTools());
    const clientSchemas: ProviderTool[] = [];
    for (const [name, manifest] of Object.entries(this.deps.clientTools())) {
      if (serverToolMap.has(name)) continue;
      // The frontend manifest carries the JSON schema under `parameters`
      // (FrontendToolRegistry.getManifest); accept `inputSchema` too for any
      // client that uses the provider-tool field name.
      const schema =
        typeof manifest.parameters === "object"
          ? (manifest.parameters as Record<string, unknown>)
          : typeof manifest.inputSchema === "object"
            ? (manifest.inputSchema as Record<string, unknown>)
            : undefined;
      clientSchemas.push({
        name,
        description: isString(manifest.description)
          ? manifest.description
          : undefined,
        inputSchema: schema
      });
    }
    const allSchemas: ProviderTool[] = [...serverSchemas, ...clientSchemas];

    // A chat turn with tools always runs in CodeAct: the model acts by writing
    // sandboxed JavaScript over the toolbelt (docs/codeact-design.md), and the
    // session's in-sandbox `nodetool.searchTools()` is the discovery path. The session
    // is created below, once the tool router and processing context exist.
    const useCodeAct = allSchemas.length > 0;

    // The tool list handed to the provider: `execute_code`, the direct tools
    // (`chatDirectToolNames`) and `view_image`, pushed once the session exists.
    const providerToolSchemas: ProviderTool[] = [];
    log.info("Provider tool schemas", {
      permissionMode,
      serverToolCount: serverTools.length,
      clientToolCount: clientToolNames.length,
      codeact: useCodeAct
    });

    // Create a processing context for tool execution, in the turn's folder.
    const turnJobId = randomUUID();
    let stagedHandler: StagedDocumentEditHandler | null = null;
    let effectiveWorkspace: Workspace | null = chatWorkspace;
    if (
      uiContext?.focused?.type === "document" &&
      uiContext.document_edit_mode !== "direct"
    ) {
      const focusedDocId = isString(uiContext.focused.id)
        ? uiContext.focused.id.trim()
        : "";
      let focusedAsset: Awaited<
        ReturnType<NonNullable<ProcessingContextModelInterfaces["getAsset"]>>
      > = null;
      let lookupFailed = false;
      if (focusedDocId.length > 0) {
        try {
          if (!this.store.getAsset) {
            throw new Error("This store cannot read assets");
          }
          focusedAsset = await this.store.getAsset({ userId, id: focusedDocId });
        } catch (err) {
          lookupFailed = true;
          log.warn("Failed to resolve focused document for staged approval", {
            userId,
            focusedDocId,
            error: err instanceof Error ? err.message : String(err)
          });
        }
      }
      if (!focusedAsset) {
        if (!lookupFailed) {
          log.warn(
            "Focused document unavailable for staged approval; blocking direct Markdown writes",
            { userId, focusedDocId }
          );
        }
        const refuseReason =
          "Focused document could not be loaded for staged approval; direct writes are blocked.";
        stagedHandler = {
          assetId: focusedDocId,
          workspacePath: null,
          projectId: chatProjectId ?? null,
          refuseReason,
          currentContent: null,
          baseContent: null,
          onProposal: () => {}
        };
        if (chatWorkspace) {
          effectiveWorkspace = blockWorkspaceMarkdownWrites(
            chatWorkspace,
            refuseReason
          );
        }
      } else {
        stagedHandler = {
          assetId: focusedAsset.id,
          workspacePath: focusedAsset.workspace_path ?? null,
          projectId: focusedAsset.project_id ?? chatProjectId ?? null,
          currentContent: null,
          baseContent: null,
          onProposal: (proposal) => {
            void this.session
              .send({
                type: "document_proposal",
                proposal_id: proposal.proposalId,
                asset_id: proposal.assetId,
                thread_id: threadId,
                turn_id: turnJobId,
                base_content: proposal.baseContent,
                proposed_content: proposal.proposedContent
              })
              .catch((err) => this.session.logError("document_proposal", err));
          }
        };
        const stagedSameProject =
          !stagedHandler.projectId ||
          !turnFolder.projectId ||
          stagedHandler.projectId === turnFolder.projectId;
        const stagedWorkspacePath =
          isString(stagedHandler.workspacePath) &&
          stagedHandler.workspacePath.trim().length > 0
            ? stagedHandler.workspacePath
            : null;
        const canStageWorkspace = Boolean(
          chatWorkspace && stagedWorkspacePath !== null && stagedSameProject
        );
        if (canStageWorkspace && chatWorkspace && stagedWorkspacePath !== null) {
          effectiveWorkspace = stageWorkspaceDocument(
            chatWorkspace,
            stagedWorkspacePath,
            stagedHandler
          );
        } else if (chatWorkspace) {
          log.warn(
            "Focused document workspace could not be mapped for staged approval; blocking direct Markdown writes",
            {
              userId,
              focusedDocId,
              assetProjectId: stagedHandler.projectId,
              turnProjectId: turnFolder.projectId,
              workspacePath: stagedHandler.workspacePath
            }
          );
          const workspaceRefuseReason =
            "Focused document path could not be mapped in this workspace while staged approval is active; direct Markdown writes are blocked.";
          stagedHandler.workspaceRefuseReason = workspaceRefuseReason;
          effectiveWorkspace = blockWorkspaceMarkdownWrites(
            chatWorkspace,
            workspaceRefuseReason
          );
        }
      }
    }

    const ctx = createRuntimeContext({
      jobId: turnJobId,
      workflowId,
      threadId: threadId || null,
      projectId: chatProjectId,
      userId,
      workspace: effectiveWorkspace,
      authToken: this.deps.authToken(),
      modelInterfaces: this.store
    });
    ctx.runTraceContext = rootContext.runTraceContext;
    ctx.set("chat_message_id", turnMessage.id);
    if (ctx.runTraceContext) { await this.registerTraceParents(userId, ctx.runTraceContext.runId, [...copiedMessageIds].map((id) => ({ kind: "message" as const, id }))); }
    const detachPredictions = attachChatPredictionForwarder(
      (listener) => ctx.addMessageListener(listener),
      (msg) => this.session.sendDetached(msg),
      { threadId: threadId || null, workflowId }
    );
    // A chat turn that generates an image or a video spends real money without
    // ever constructing an ExecutionSession, so the ledger is attached here
    // too — otherwise the turn is invisible to `nodetool costs`.
    const ledgerStore = this.ledgerStore();
    const detachCostLedger = ledgerStore
      ? attachRunCostLedger(ctx, {
          store: ledgerStore,
          userId,
          workflowId: workflowId ?? null,
          // A project's own thread attributes its spend to that project, so
          // `nodetool costs` can answer what a project cost.
          projectId: chatProjectId ?? null,
          resolveSecret: (key) => ctx.getSecret(key)
        })
      : null;
    // Stamp the turn's own selection so a tool that launches another harness
    // inherits this chat's provider/model when the call doesn't name one.
    ctx.set(ACTIVE_MODEL_CONTEXT_KEY, {
      provider: providerId,
      model
    } satisfies ActiveModelSelection);
    // The channel every nested loop already carries: an Agent node started
    // through `run_node`, a JS script, a sub-agent three levels down all read
    // the budget off the context instead of creating one (`budgetFromContext`).
    ctx.set(RUN_BUDGET_CONTEXT_KEY, turnBudget);
    // The same channel carries the turn's permission gate, so a loop this
    // package never constructs gates through the user's mode instead of
    // building an ungated run of its own (`gateFromContext`, invariant I-1).
    // The object is shared by reference: `chatGate.mode` reads `liveMode`, so
    // a mid-turn `set_permission_mode` reaches a node that started before it.
    ctx.set(PERMISSION_GATE_CONTEXT_KEY, chatGate);
    if (stagedHandler) {
      ctx.set(STAGED_DOCUMENT_EDITS_CONTEXT_KEY, stagedHandler);
    }

    // The capability run for this turn: the same gate the belt is wrapped in,
    // this context, and the singletons the tool constructors take today. Every
    // capability a host must supply itself goes in `capabilities` — `run_node`
    // carries a closure only this package can build. The codeact session below
    // mounts it, so an action can import
    // `@nodetool-ai/sandbox-nodetool/<namespace>` and land on `run.invoke`.
    this.chatCapabilityRun = createCapabilityRun({
      context: ctx,
      gate: chatGate,
      projectId: chatProjectId,
      store: this.store,
      availableSecrets: contextSecretAvailability(ctx),
      nodeRegistry: this.session.nodeRegistry,
      providers: chatProviders,
      subAgent: subAgentRuntime,
      budget: turnBudget,
      secretPrompt: (request) => this.requestSecretEntry(threadId, request),
      ...mcpToolHostDeps(),
      capabilities: legacyCapabilities,
      allowedNames: surfaceTools ?? undefined
    });
    const gameAssetRun = this.chatCapabilityRun;
    const gameAssetNodeRunner: GameAssetNodeRunner = (args) => gameAssetRun.invoke("run_node", args);
    ctx.set(GAME_ASSET_NODE_RUNNER_CONTEXT_KEY, gameAssetNodeRunner);

    // CodeAct session for this turn. Created here so its prompt section is in
    // place before the system message is materialized below. The tool router
    // (`executeTool`, defined further down) is late-bound through a ref; it is
    // assigned before the provider loop can run any action.
    let codeactExecuteToolRef:
      | ((toolCall: ProviderToolCall) => Promise<string | MessageContent[]>)
      | null = null;
    let codeactSession: ChatCodeActSession | null = null;
    if (useCodeAct) {
      // Besides `execute_code` and `view_image`, a chat turn offers only
      // `todo_write` and the plan tool as provider tools (`create_plan` in plan
      // mode, `execute_plan` in every other). Everything else, the file, web,
      // delegation and discovery tools included, is an import inside an
      // action: their schemas were most of every request, and models almost
      // never called them top level. The set depends on the mode alone, never
      // on the focus, so the tool list stays the same across a thread (I1).
      const directNames = new Set<string>(chatDirectToolNames(permissionMode));
      // The client renders a chat app's step as a card in place of a
      // top-level `ui_app_run_show_step` call, so that one tool stays direct.
      // It is direct on every turn the client registered it, whatever the
      // focus: a tool list that changed with the focus would invalidate the
      // provider's cached prefix (I1). The other `ui_app_run_*` tools are
      // imports, listed in the turn context while a chat app has focus.
      directNames.add(APP_RUN_SHOW_STEP_TOOL);
      const directSchemas = allSchemas.filter(
        (s) => s.name !== "view_image" && directNames.has(s.name)
      );
      registerDslFlowBackend();
      codeactSession = createChatCodeActSession({
        includeProductKnowledge: false,
        tools: allSchemas
          .filter((s) => s.name !== "view_image")
          .map((s) => ({
            name: s.name,
            description: s.description,
            inputSchema: s.inputSchema
          })),
        // The packages a surface or the focused document grants are the
        // turn's, documented in the turn context, so neither changes the
        // system prompt and invalidates the prompt cache.
        turnSandboxPackages: sandboxPackagesForChat({
          source: uiContext?.source,
          focusedType: uiContext?.focused?.type,
          catalog: getProcessSandboxModuleCatalog()
        }),
        directToolNames: directSchemas.map((s) => s.name),
        executeTool: async (call: ChatCodeActToolCall) => {
          if (!codeactExecuteToolRef) {
            throw new Error("Tool router not ready");
          }
          return codeactExecuteToolRef({
            id: call.id,
            name: call.name,
            args: call.args
          });
        },
        // Only the chat's own resident set. The step executor's
        // (`CODEACT_RESIDENT_TOOL_NAMES`) documents the workspace file tools
        // in full, which a chat turn rarely calls: they are listed by name.
        residentToolNames: RESIDENT_TOOL_NAMES,
        // Same reason: the focused document's tools and its `nodetool.*`
        // namespace are documented with the turn's message rather than in the
        // system prompt.
        turnToolNames: focusedUiToolNames(
          uiContext,
          allSchemas.map((schema) => schema.name)
        ),
        turnNamespace: focusNamespace(uiContext),
        contextEditing: true,
        context: ctx,
        signal,
        clock: codeactClock,
        capabilityRun: this.chatCapabilityRun ?? undefined
      });
      providerToolSchemas.push(codeactSession.providerTool);
      providerToolSchemas.push({
        name: EDIT_CONTEXT_TOOL_NAME,
        description: EDIT_CONTEXT_TOOL_DESCRIPTION,
        inputSchema: EDIT_CONTEXT_INPUT_SCHEMA
      });
      providerToolSchemas.push(...directSchemas);
      // `view_image` stays a direct provider tool: it is the one channel that
      // puts pixels into the model's context, and pixels cannot ride the
      // sandbox's JSON observation envelope.
      const viewImage = allSchemas.find((s) => s.name === "view_image");
      if (viewImage) providerToolSchemas.push(viewImage);
      codeactPromptSection = codeactSession.systemPromptSection;
      log.info("Chat turn running in codeact mode", {
        threadId,
        toolCount: allSchemas.length,
        directToolCount: directSchemas.length
      });
    }

    // Prepend system prompt if first message isn't system role — matches Python
    if (chatHistory.length === 0 || chatHistory[0].role !== "system") {
      chatHistory.unshift({
        role: "system",
        content: buildSystemContent(),
        toolCallId: null,
        toolCalls: null,
        threadId: null
      });
    }

    // The agent now discovers and queries collections itself via the
    // list_collections / query_collection tools, so there is no client-driven
    // RAG pre-query here.
    const userContent = extractTextContent(data.content);

    // Final assistant text. Updated as the provider emits assistant
    // messages; the last one wins.
    let content = "";
    // The session token to persist onto the assistant message. Seeds from the
    // prior turn's token (so a session-based provider resumes) and is refreshed
    // whenever the provider emits a new ProviderSessionUpdate this turn.
    let capturedSession: ProviderSession | null = priorSession;
    // What to persist onto the assistant message: the provider's token, but with
    // the absolute checkpoint when the fast path sent only a delta (the
    // provider's emitted checkpoint is relative to the trimmed view).
    const sessionForPersist = (): ProviderSession | null => {
      if (!capturedSession) { return null; }
      const contentSuppressed = getRunTraceScope()?.policy.contentSuppressed || priorSession?.traceContentSuppressed || capturedSession.traceContentSuppressed;
      const persisted = { ...capturedSession };
      if (sessionCheckpointOverride != null) { persisted.checkpoint = sessionCheckpointOverride; }
      if (contentSuppressed) { persisted.traceContentSuppressed = true; }
      return persisted;
    };

    // Cap on tool-calling rounds before the loop stops. Generous enough to
    // build a multi-component app UI or run a long edit session in one turn —
    // 10 was too low and cut off the app builder mid-build.
    const MAX_TOOL_ROUNDS = 50;
    // Items still read from a superseded turn, purely to catch tool results
    // already in flight. A provider that honors the abort ends well inside it.
    const MAX_SUPERSEDED_DRAIN_ITEMS = 200;
    const useTools = providerToolSchemas.length > 0;

    // The wire messages. The provider's generateLoop owns the tool-calling
    // rounds and message assembly from here.
    let messagesToSend = [...chatHistory];

    // Everything turn-scoped, gathered in one place: each kind of block this
    // turn would send. Only the blocks that changed since the thread last sent
    // them go out (I3), appended after media resolution to this turn's own
    // message, and they are stored on that message so every later turn
    // replays the same bytes (I2). See `appendTurnContext`.
    const turnCandidates: TurnContextCandidate[] = [];
    // A surface's own guidance (the App Builder's, a chat app's), which the
    // system message no longer carries.
    const surfaceGuidance = extraSystemPrompt?.trim() ?? "";
    // The permission mode's rules. A mode switch changes this block, not the
    // system message.
    turnCandidates.push({
      key: "permission",
      text: permissionModeSection(permissionMode)
    });
    turnCandidates.push({
      key: "surface",
      text: surfaceGuidance
        ? `## Instructions for this surface\n\n${surfaceGuidance}`
        : ""
    });
    // What the user is looking at (focus, open tabs, selection). It changes
    // with every selection, so the fixed guidance for the open surfaces is a
    // block of its own and is not resent with it.
    turnCandidates.push({
      key: "ui",
      text: buildUiContextSection(uiContext, workflowId),
      cleared: "## What the user is looking at\n\nNo document is open."
    });
    turnCandidates.push({
      key: "entity",
      text: await this.buildFocusedEntityBlock(userId, uiContext)
    });
    turnCandidates.push({
      key: "ui_guidance",
      text: buildUiGuidanceSection(
        uiContext,
        allSchemas.map((schema) => schema.name)
      )
    });
    // The focused document's tool signatures and packages.
    turnCandidates.push({
      key: "tools",
      text: codeactSession?.turnPromptSection ?? ""
    });
    // The workflow-building guide, only on turns that can build a workflow.
    turnCandidates.push({
      key: "guide",
      text: workflowGuidanceForTurn(uiContext) ?? ""
    });
    // The skills the user wrote. The shipped ones are in the system message.
    turnCandidates.push({ key: "skills", text: userSkillCatalogSection });
    // Durable memories (memory_* tools), so the agent starts each turn aware
    // of what it recorded — project facts, decisions, and the assets it
    // generated for reuse. This thread's in full, the rest as a count it can
    // search.
    if (threadId) {
      turnCandidates.push({
        key: "memory",
        text: await this.buildMemoryBlock(userId, threadId)
      });
      turnCandidates.push({
        key: "generations",
        text: await this.buildGenerationBlock(userId, threadId)
      });
    }
    // The bodies of any skills the message invoked with `/<name>`.
    turnCandidates.push({
      key: "invoked_skills",
      text: invokedSkillsSection(userSkills, userContent)
    });

    /**
     * Decide this turn's blocks against `rows`, the history the provider is
     * sent, and store them on this turn's message.
     */
    const recordTurnContext = async (
      rows: readonly ChatMessageRecord[]
    ): Promise<void> => {
      const sections: TurnContextSection[] = turnContextDelta(
        turnCandidates,
        lastSentTurnContext(rows.filter((row) => row.id !== turnMessage.id))
      );
      currentTurnContext = turnContextText(sections);
      // This turn's message is in the history it loaded. Should a load path
      // ever miss it, the context goes on the last user message, where it
      // always went. A history rebuilt by compaction converts the row again
      // and reads `currentTurnContext` there.
      const target =
        chatHistory.find((m) => rowIdOf.get(m) === turnMessage.id) ??
        [...chatHistory].reverse().find((m) => m.role === "user");
      if (target) turnContextOf.set(target, currentTurnContext);
      turnMessage.turn_context = sections.length > 0 ? sections : null;
      if (!this.store.setMessageTurnContext) {
        this.noteMissingStoreMethod(
          "setMessageTurnContext",
          "every turn sends its context blocks again"
        );
        return;
      }
      await this.store.setMessageTurnContext({
        userId,
        id: turnMessage.id,
        turnContext: turnMessage.turn_context
      });
    };
    await recordTurnContext(contextRows);

    // Expand any `asset://<id>.<ext>` references the composer or a prior turn
    // attached and dereference the URIs to data the provider can consume.
    // Image / audio mentions typed inline in a text part get split into proper
    // blocks first (mirroring what the workflow agent node does in
    // `buildUserMessage`), then every block with an `asset://` / storage URI is
    // resolved to a data URI. Text-document mentions are inlined as their
    // decoded contents. Without this step the provider would see literal
    // `asset://…` text and never look at the referenced media.
    //
    // Each user message's turn context is appended after resolution, so a
    // memory's `asset://` reference stays a reference instead of being
    // inlined as a data URI. Both steps are one closure because compaction
    // rebuilds the wire messages from a shortened history and must reproduce
    // them exactly. Resolution keeps the order and count of the messages.
    const withTurnContext = async (
      base: ProviderMessage[]
    ): Promise<ProviderMessage[]> => {
      const contexts = base.map((m) => turnContextOf.get(m) ?? "");
      const resolved = await ctx.resolveMessageMediaUris(base);
      return resolved.map((m, i) => appendTurnContext(m, contexts[i] ?? ""));
    };
    messagesToSend = await withTurnContext(messagesToSend);

    // Run one tool call and return the result to feed back to the model. Owns
    // server/client tool routing, side effects (client round-trips via the
    // ToolBridge), and asset materialization; the provider's loop orchestrates.
    // Image results (e.g. ui_3d_capture_view) return MessageContent blocks so
    // vision providers can see them; everything else returns result text.
    // `view_image` results by tool call id: the image message the loop sends
    // after that call's round, stored on the call's tool row.
    const viewedImages = new Map<string, MessageContent[]>();
    const executeTool = async (
      toolCall: ProviderToolCall
    ): Promise<string | MessageContent[]> => {
      let toolResult: unknown;
      const serverTool = serverToolMap.get(toolCall.name);
      const preferClientDocumentTool =
        workflowDocumentToolNames.has(toolCall.name) &&
        this.deps.clientTools()[toolCall.name] !== undefined;
      if (preferClientDocumentTool) {
        // The renderer owns live, potentially unsaved state. Use it when it is
        // present; the server implementation remains the headless fallback.
        await this.session.send({
          type: "tool_call",
          thread_id: threadId,
          tool_call_id: toolCall.id,
          name: toolCall.name,
          args: toolCall.args
        });
        const clientResult = await this.deps.toolBridge.createWaiter(
          toolCall.id,
          300_000,
          threadId
        );
        toolResult =
          clientResult.result ?? clientResult.content ?? clientResult;
      } else if (serverTool) {
        try {
          const args = { ...Tool.stripMessage(toolCall.args) };
          if (serverTool.needsToolCallId) {
            args["_tool_call_id"] = toolCall.id;
          }
          if (!this.chatCapabilityRun) {
            throw new Error("Chat capability run is unavailable");
          }
          toolResult = await this.chatCapabilityRun.invoke(serverTool.name, args);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          log.error("Tool execution failed", {
            tool: toolCall.name,
            error: errMsg
          });
          toolResult = { error: errMsg };
        }
      } else if (this.deps.clientTools()[toolCall.name]) {
        // Client-side tool — round-trip through the UI via the ToolBridge.
        // A tool that spends money passes the turn's permission gate first.
        toolResult = await dispatchClientTool(
          this.chatCapabilityRun,
          toolCall.name,
          toolCall.args ?? {},
          async () => {
            await this.session.send({
              type: "tool_call",
              thread_id: threadId,
              tool_call_id: toolCall.id,
              name: toolCall.name,
              args: toolCall.args
            });
            const clientResult = await this.deps.toolBridge.createWaiter(
              toolCall.id,
              300_000,
              threadId
            );
            return clientResult.result ?? clientResult.content ?? clientResult;
          }
        );
      } else {
        toolResult = { error: `Tool "${toolCall.name}" not available` };
      }

      // view_image is the ONE mechanism that puts pixels into the model's
      // context: its image_content rides the tool message so the model sees the
      // image this turn. (The chat loop builds tool messages inside
      // provider.generateLoop, so the tool return value is the only hook.)
      if (toolCall.name === "view_image") {
        const injected = extractInjectableImages(toolResult);
        if (injected) {
          const result: MessageContent[] = [
            { type: "text", text: injected.text },
            ...injected.images
          ];
          // The loop sends the pixels in a user message after the round's
          // tool results. Keep that message's content, so the tool row can
          // store it and a later turn replays the same request prefix (I2).
          const { imageMessage } = splitToolResultImages(result);
          if (imageMessage && Array.isArray(imageMessage.content)) {
            viewedImages.set(toolCall.id, imageMessage.content);
          }
          return result;
        }
      }

      // Every other tool that produced pixels (timeline frames, 3D capture, …)
      // gets them persisted as temp image assets; the model receives only a
      // handle and calls view_image when it wants to look.
      toolResult = await this.materializeToolResultImages(toolResult, ctx);

      const processed = compactResourceIds(
        await this.processToolResult(toolResult, ctx)
      );
      return isString(processed) ? processed : JSON.stringify(processed);
    };

    // Late-bind the codeact bridge to the router above, and route
    // `execute_code` calls into the sandbox session; everything else (only
    // `view_image` is offered in codeact mode) keeps the normal path.
    codeactExecuteToolRef = executeTool;
    const session = codeactSession;
    // The model's edits to its own context (`edit_context`), applied before
    // each request, and the meter line on every tool result.
    const contextEditor = session ? new ContextEditor({ provider }) : null;
    const beltToolNames = new Set(allSchemas.map((s) => s.name));
    const effectiveExecuteTool = async (
      rawCall: ProviderToolCall
    ): Promise<string | MessageContent[]> => {
      // A model that read the CodeAct prompt sometimes calls
      // `tools.<name>` at the top level. Recover the plain name first, so the
      // call reaches the tool instead of dying as "no such tool".
      const name = normalizeToolCallName(rawCall.name);
      const toolCall = name === rawCall.name ? rawCall : { ...rawCall, name };
      if (!session) return executeTool(toolCall);
      if (name === EXECUTE_CODE_TOOL_NAME) {
        return session.executeAction(toolCall.args);
      }
      if (contextEditor && name === EDIT_CONTEXT_TOOL_NAME) {
        return contextEditor.queue(toolCall.args);
      }
      // A belt tool named directly still runs: the router is the same gate the
      // sandbox bridge goes through, so answering the call is strictly better
      // than refusing it and spending a round on the correction.
      if (beltToolNames.has(name)) return executeTool(toolCall);
      // Answer, do not throw: the model can only correct course if the
      // recovery instructions arrive as this call's tool result.
      return JSON.stringify({ error: unroutableToolMessage(name) });
    };

    // Tool name by call id, so persisted tool messages keep their name (the
    // provider Message carries only the id).
    const toolNames = new Map<string, string>();
    // Calls announced by an assistant message that have not been answered by a
    // tool message yet. Whatever is still here when the turn tears down never
    // got its result row, and the `finally` below writes a stand-in so the
    // transcript stays well-formed.
    const openToolCalls = new Set<string>();
    // Set when a newer turn supersedes this one. The loop then stops feeding
    // the client and only rescues the results still coming.
    let superseded = false;
    let drainedItems = 0;
    let terminalDoneSent = false;
    const sendTerminalDone = async (): Promise<void> => {
      if (terminalDoneSent) return;
      terminalDoneSent = true;
      await this.session.send({
        type: "chunk",
        content: "",
        done: true,
        thread_id: threadId
      });
    };

    /**
     * Write one message this turn produced. `echo` is false for a superseded
     * turn: the row still belongs in the thread, but the client has moved on
     * and replaying it there would interleave a dead turn into a live one.
     */
    const persistTurnMessage = async (
      m: ProviderMessage,
      echo: boolean
    ): Promise<void> => {
      if (m.role === "assistant") {
        // Content may be a plain string or a MessageContent[] carrying
        // native-image blocks. Raw image bytes are turned into real assets
        // here so base64 never lands in the DB or on the wire.
        let persistedContent: unknown = m.content ?? null;
        if (isString(m.content)) {
          if (echo) content = m.content;
        } else if (Array.isArray(m.content)) {
          const materialized = await this.materializeAssistantImageContent(
            m.content,
            userId,
            workflowId,
            chatProjectId ?? "default"
          );
          persistedContent = materialized;
          if (echo) {
            content = materialized
              .filter((c) => c.type === "text" && isString(c.text))
              .map((c) => c.text as string)
              .join("");
          }
        }
        const toolCalls = Array.isArray(m.toolCalls)
          ? m.toolCalls.map((tc) => ({
              id: tc.id,
              name: tc.name,
              args: tc.args,
              result: null,
              // Gemini 3 rejects a history that replays a function call
              // without the signature it issued, so it rides into the DB.
              thought_signature: tc.thought_signature ?? null
            }))
          : null;
        for (const tc of toolCalls ?? []) {
          if (!isString(tc.id)) continue;
          openToolCalls.add(tc.id);
          toolNames.set(tc.id, tc.name);
        }
        const assistantMsgData: Record<string, unknown> = {
          type: "message",
          role: "assistant",
          content: persistedContent
        };
        if (toolCalls) {
          assistantMsgData.tool_calls = toolCalls;
        }
        assistantMsgData.thread_id = threadId;
        assistantMsgData.workflow_id = workflowId;
        assistantMsgData.provider = providerId;
        assistantMsgData.model = model;
        assistantMsgData.provider_session = sessionForPersist();
        await this.saveMessageToDb(assistantMsgData);
        if (echo) await this.session.send(assistantMsgData);
        return;
      }
      if (m.role !== "tool") return;
      // Image tool results carry MessageContent blocks; persist/echo only
      // their note text so chat history stays light (the base64 rode the
      // in-flight provider message, never the DB).
      const toolContent = Array.isArray(m.content)
        ? toolResultDisplayText(m.content)
        : isString(m.content)
          ? m.content
          : "";
      if (isString(m.toolCallId)) openToolCalls.delete(m.toolCallId);
      const toolMsgData = {
        type: "message",
        role: "tool",
        tool_call_id: m.toolCallId ?? null,
        name: m.toolCallId ? (toolNames.get(m.toolCallId) ?? null) : null,
        content: toolContent,
        thread_id: threadId,
        workflow_id: workflowId,
        provider: providerId,
        model
      } satisfies Record<string, unknown>;
      // A `view_image` row also stores the image message the provider was
      // sent after it, as uris, never bytes. A later turn replays it after
      // the row (`viewedImageMessage`), so the history it sends is the request
      // this turn sent. The client is not sent it.
      const viewed = isString(m.toolCallId)
        ? storableViewedImage(viewedImages.get(m.toolCallId))
        : null;
      await this.saveMessageToDb(
        viewed ? { ...toolMsgData, output_files: viewed } : toolMsgData
      );
      if (echo) await this.session.send(toolMsgData);
    };

    // The Claude Agent provider runs the SDK's own loop, which resolves skills
    // through its native `Skill` tool (progressive disclosure) rather than the
    // always-on catalog every other provider reads from the system prompt. Hand
    // it the user's DB skills so that loop can list and load them; it
    // materializes them into an isolated local plugin (no `settingSources`
    // leakage). Other providers get skills via the system-prompt catalog above
    // and ignore this field.
    const skillsForProvider =
      provider.provider === PROVIDER_IDS.CLAUDE_AGENT_SDK
        ? userSkills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            content: skill.content
          }))
        : undefined;

    // ── Compaction (D5) ──────────────────────────────────────────────────
    // A long thread eventually stops fitting, and from then on every turn dies
    // on a provider error the user cannot act on. Compaction replaces the
    // turns before the last few with one summary row and sends that instead.
    // The rows stay in the database for the UI and `nodetool.threads.*`; only
    // the provider's view is cut.
    const compaction = await readCompactionSettings(this.settingsStore());
    const modelKey = `${providerId}/${model}`;
    let contextWindow = this.contextWindows.get(modelKey);
    if (!contextWindow && compaction.thresholdTokens === null) {
      contextWindow = resolveContextWindow(provider, model);
      this.contextWindows.set(modelKey, contextWindow);
    }
    const compactionThresholdTokens = compactionThreshold(
      compaction,
      contextWindow ? (await contextWindow).tokens : 0
    );
    /** Spent by the reactive trigger below; bounds the turn to one retry. */
    let compactionRetryUsed = false;

    /** Tell the user what was compacted, or why it was not. */
    const compactionLog = async (
      content: string,
      severity: "info" | "warning"
    ): Promise<void> => {
      await this.session.send({
        type: "log_update",
        node_id: "",
        node_name: "compaction",
        content,
        severity,
        thread_id: threadId
      });
    };


    /**
     * Summarize this thread up to the cut, persist the record, and rebuild the
     * wire messages from what survives. Answers whether it compacted.
     *
     * Everything that can go wrong here leaves the turn running against the
     * history it already had: a thread too short to cut, a summarizer that
     * failed, a summarizer with nothing to say. This is the one place A4 does
     * not fail closed (I-4), because the alternative to a missing summary is a
     * turn that cannot run at all.
     */
    const compactThread = async (reason: string): Promise<boolean> => {
      const createCompactionRecord = this.store.createCompactionRecord;
      if (!createCompactionRecord) {
        this.noteMissingStoreMethod(
          "createCompactionRecord",
          "a long conversation is sent in full"
        );
        await compactionLog(
          "This store cannot keep a summary of the conversation. Sending it in full.",
          "warning"
        );
        return false;
      }
      const rows = await loadRecentThreadRows(this.store, userId, threadId);
      const cut = chooseCompactionCut(
        historySinceCompaction(rows),
        compaction.keepUserTurns,
        {
          // Leave room for the summary, turn context and subsequent replies.
          maxTokens:
            compactionThresholdTokens * 0.75 -
            COMPACTION_SUMMARY_MAX_TOKENS -
            estimatePromptTokens([systemChatMessage()]) -
            estimatePromptTokens([
              {
                role: "user",
                content: turnContextText(
                  turnContextDelta(turnCandidates, new Map())
                )
              }
            ]),
          countTokens: (row) =>
            estimatePromptTokens(withStoredTurnContext(convertDbMessages([row])))
        }
      );
      if (!cut) return false;
      let summary: string | null;
      try {
        const summarizer = await this.resolveSummarizer(
          compaction.model,
          { providerId, provider, model },
          userId
        );
        summary = await summarizeForCompaction({
          provider: summarizer.provider,
          model: summarizer.model,
          // The stored rows, not the wire messages: an `asset://` uri is still
          // a uri here rather than the data it resolves to, which is what lets
          // the summary carry the reference forward.
          messages: convertDbMessages(cut.summarize),
          signal
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log.warn("Compaction summary failed", { threadId, error: detail });
        await compactionLog(
          `Could not summarize this conversation (${detail}). Sending it in full.`,
          "warning"
        );
        return false;
      }
      if (summary === null) {
        await compactionLog(
          "The summary of this conversation came back empty. Sending it in full.",
          "warning"
        );
        return false;
      }
      // The record belongs at the cut, not at the end of the thread: history
      // assembly starts from the newest one, so a record written after the kept
      // turns would drop them from the next turn's view. Rows are ordered by
      // `created_at`, so it takes the millisecond before the first survivor.
      if (signal?.aborted) return false;
      const boundary = Date.parse(cut.keep[0].created_at);
      const lastSummarizedInCut = cut.summarize[cut.summarize.length - 1];
      const record = await createCompactionRecord({
        userId,
        threadId,
        content: compactionMessageContent(summary),
        tools: getRunTraceScope()?.policy.contentSuppressed ? restrictedTraceToolNames() : null,
        ...(lastSummarizedInCut && { summarizedThroughId: lastSummarizedInCut.id }),
        createdAt: Number.isFinite(boundary)
          ? new Date(boundary - 1).toISOString()
          : cut.keep[0].created_at
      });
      // The cut dropped the turns that sent the earlier blocks, so this turn
      // decides its blocks again against what survives (I4).
      await recordTurnContext([record, ...cut.keep]);
      messagesToSend = await withTurnContext([
        systemChatMessage(),
        ...convertDbMessages([record, ...cut.keep])
      ]);
      // The upstream transcript a session token resumes is the history the cut
      // just replaced, so nothing resumes across a compaction.
      capturedSession = null;
      this.measuredThreadTokens.delete(threadId);
      loadFullHistory = null;
      sessionCheckpointOverride = null;
      await this.session.send({
        type: "message",
        role: "user",
        execution_event_type: COMPACTION_EVENT_TYPE,
        content: record.content,
        thread_id: threadId,
        workflow_id: workflowId
      });
      log.info("Compacted chat history", {
        threadId,
        summarized: cut.summarize.length,
        kept: cut.keep.length
      });
      await compactionLog(
        `Summarized the earlier part of this conversation because ${reason}.`,
        "info"
      );
      return true;
    };

    // Trigger 1, proactive: the prompt reached the threshold, 90% of the
    // model's input window unless `NODETOOL_CHAT_COMPACTION_TOKENS` sets it.
    // The provider-reported size of this thread's last call counts the system
    // prompt and tool definitions. The messages added since are estimated,
    // with a safety margin (`compactionPromptTokens`).
    //
    // A provider holding the conversation upstream is sent only the turns since
    // its session token, so this number would describe a fraction of what it
    // actually has. Those get trigger 2 alone: the provider itself says when
    // the transcript stopped fitting.
    if (!holdsTranscriptServerSide(providerId, capturedSession !== null)) {
      const measured = this.measuredThreadTokens.get(threadId);
      const promptTokens = compactionPromptTokens(
        messagesToSend,
        measured?.modelKey === modelKey ? measured.tokens : null
      );
      if (promptTokens >= compactionThresholdTokens) {
        await compactThread(
          `it reached about ${promptTokens} tokens, at or over the ` +
            `${compactionThresholdTokens}-token limit`
        );
      }
    }

    // ── Idle watchdog (A13) ──────────────────────────────────────────────
    // A model that stops sending mid-turn left the user watching a spinner
    // until the run deadline, half an hour later. The turn runs on its own
    // signal, linked to the caller's, so silence can stop it with a reason.
    // A running tool is not silence: generation tools legitimately take
    // minutes, so the clock only runs while the model itself is answering.
    const idleLimitMs = chatTurnIdleLimitMs();
    const turnAbort = new AbortController();
    const forwardAbort = (): void => turnAbort.abort(signal?.reason);
    if (signal?.aborted) forwardAbort();
    else signal?.addEventListener("abort", forwardAbort, { once: true });
    const turnSignal = turnAbort.signal;
    let stoppedForSilence = false;
    let toolsRunning = 0;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const armIdleTimer = (): void => {
      clearTimeout(idleTimer);
      idleTimer = undefined;
      if (toolsRunning > 0 || turnSignal.aborted) return;
      idleTimer = setTimeout(() => {
        stoppedForSilence = true;
        log.warn("Chat turn stopped: no output", { threadId, idleLimitMs });
        turnAbort.abort("idle");
      }, idleLimitMs);
    };
    const watchedExecuteTool = async (
      call: ProviderToolCall
    ): Promise<string | MessageContent[]> => {
      toolsRunning++;
      clearTimeout(idleTimer);
      try {
        return await effectiveExecuteTool(call);
      } finally {
        toolsRunning--;
        armIdleTimer();
      }
    };
    const persistIdleStop = async (): Promise<void> => {
      await persistTurnMessage(
        { role: "assistant", content: idleStopNote(idleLimitMs) },
        true
      );
    };

    /**
     * One pass of the provider's tool-calling loop over the current
     * `messagesToSend`. A function rather than a statement so the reactive
     * compaction below can run it a second time against a shortened history.
     */
    const streamTurn = async (): Promise<void> => {
      armIdleTimer();
      for await (const item of provider.generateLoop({
        messages: messagesToSend,
        model,
        tools: useTools ? providerToolSchemas : undefined,
        threadId,
        providerSession: capturedSession,
        loadFullHistory: loadFullHistory ?? undefined,
        executeTool: useTools
          ? contextEditor
            ? async (call: ProviderToolCall) =>
                contextEditor.stamp(await watchedExecuteTool(call), call.id)
            : watchedExecuteTool
          : undefined,
        maxIterations: MAX_TOOL_ROUNDS,
        turnBudget,
        effort: reasoningEffort,
        sequentialTools: session ? true : undefined,
        workspaceDir: chatWorkspace?.localDir ?? undefined,
        skills: skillsForProvider,
        resolveMedia: mediaResolverFor(ctx),
        rewriteMessages: contextEditor
          ? (messages) => contextEditor.rewrite(messages)
          : undefined,
        signal: turnSignal
      })) {
        // A newer turn has taken over. Stop driving the client, but do NOT
        // drop what this turn already produced: the provider checks its abort
        // signal before dispatching a tool, never during one, so a call in
        // flight runs to completion and its result is arriving right now.
        // Discarding it left the model blind to a side effect it had already
        // caused, and it silently redid the work.
        armIdleTimer();
        if (
          !superseded &&
          requestSeq !== undefined &&
          requestSeq !== this.chatRequestSeq
        ) {
          superseded = true;
        }
        if (superseded) {
          if (isProviderMessageEvent(item)) {
            await persistTurnMessage(item.message, false);
          }
          // Nothing left outstanding: the rest of this turn is work the user
          // has already moved on from.
          if (openToolCalls.size === 0) break;
          // The turn's signal is already aborted, so a provider that honors it
          // ends within a few items. One that does not must never hold this
          // handler open — stop reading and let the `finally` stand in for
          // whatever is still missing.
          if (++drainedItems > MAX_SUPERSEDED_DRAIN_ITEMS) {
            log.warn("Superseded turn kept producing; stopped draining", {
              threadId,
              openToolCalls: openToolCalls.size
            });
            break;
          }
          continue;
        }

        if (isProviderStop(item)) {
          // A limit ended the turn, not the model finishing its answer. Said
          // nowhere, the two are indistinguishable to the user (invariant
          // I-3), so the reason is persisted as an ordinary assistant message:
          // it belongs in the transcript the next turn reads, and it is
          // per-turn text that must never reach the system prompt (I-7).
          //
          // `aborted` is the user pressing Stop or a newer message superseding
          // this one. They already know why it stopped, and a notice there
          // would scold them for using the control. The other three are limits
          // nobody asked for in the moment: the dollar cap, the wall clock,
          // and the tool-round ceiling all leave the turn unfinished mid-work.
          if (item.reason !== "aborted") {
            // The budget names the ceiling it hit ("turn budget of $5
            // reached"); the round cap is not a budget stop, and reading a
            // budget a sub-agent exhausted earlier would name the wrong limit.
            const detail =
              item.reason === "iterations"
                ? item.detail
                : (turnBudget.exhausted?.detail ?? item.detail);
            await persistTurnMessage(
              { role: "assistant", content: `Stopped: ${detail}` },
              true
            );
          } else if (stoppedForSilence) {
            await persistIdleStop();
          } else if (signal?.reason === "shutdown") {
            // …except a shutdown, which nobody asked for either. The reply
            // stops mid-sentence and, said nowhere, reads as the model
            // finishing; the note says the server went away, and is what the
            // next turn reads when the client retries on the machine that
            // stayed.
            await persistTurnMessage(
              { role: "assistant", content: "Stopped: server restarting" },
              true
            );
          }
          continue;
        }

        if (isProviderSessionUpdate(item)) {
          // Internal continuity token — capture for persistence, never wired.
          capturedSession = item.session;
          continue;
        }

        if (isProviderMessageEvent(item)) {
          // A Stop leaves the cut-short turn empty on purpose. Anything else
          // ending with nothing to show gets a note, so the message never
          // reads as unanswered.
          const message =
            item.message.role === "assistant" &&
            !turnSignal.aborted &&
            isEmptyAssistantReply(item.message)
              ? { ...item.message, content: EMPTY_REPLY_NOTE }
              : item.message;
          await persistTurnMessage(message, true);
          continue;
        }

        if (isToolCall(item)) {
          // Informational: the loop executes it through executeTool.
          toolNames.set(item.id, item.name);
          log.info("Tool call", { tool: item.name, args: item.args });
          continue;
        }

        // `isChunk` from the runtime additionally requires string content, so
        // it drops the native-`Float32Array` audio chunks the client decodes.
        // `type === "chunk"` is Chunk's alone in this union, so test that.
        if (item.type === "chunk") {
          // The provider loop emits a terminal chunk for its completion, and
          // this handler emits the turn terminal below. Keep one envelope
          // terminal even when a provider double emits its own `done` item.
          if (!item.thread_id) item.thread_id = threadId;
          await this.session.send(
            item.done === true ? { ...item, done: false } : { ...item }
          );
        }
      }
    };

    try {
      // At most two passes. The second happens only when the first ended with
      // the provider's own context-exceeded signal and compaction answered it
      // by shortening the history. A second such failure is surfaced: the
      // shortened transcript did not fit either, and compacting again would
      // buy another summarizer call to learn the same thing.
      //
      // A provider rejects an oversized request before it generates anything,
      // so the retry re-reads a turn that produced no messages of its own.
      for (;;) {
        try {
          await streamTurn();
          const lastCallTokens = provider.lastCallTokens;
          if (typeof lastCallTokens === "number") {
            this.measuredThreadTokens.set(threadId, {
              modelKey,
              tokens: lastCallTokens
            });
          }
          break;
        } catch (err) {
          if (
            compactionRetryUsed ||
            providerFailureDetail(err)?.code !== "context_exceeded"
          ) {
            throw err;
          }
          compactionRetryUsed = true;
          const compacted = await compactThread(
            "the provider refused the request: this conversation no longer fits its context window"
          );
          if (!compacted) throw err;
          log.info("Retrying the turn against the compacted history", {
            threadId
          });
        }
      }

      // A superseded turn is done once its outstanding results are saved. The
      // completion chunk and the memory pass belong to the turn the user is
      // actually watching, which has its own.
      if (superseded) return;

      // Log provider call for cost tracking — matches Python's _log_provider_call()
      await this._logProviderCall(
        userId,
        provider,
        providerId,
        model,
        workflowId,
        chatProjectId ?? null
      );

      // Signal completion — matches Python's done chunk.
      await sendTerminalDone();

      log.debug("Chat complete", {
        threadId,
        chars: content.length,
        // What the whole run — this loop plus every sub-agent and node it
        // started — reserved and committed against the shared budget.
        spentUsd: turnBudget.turns.spentUsd,
        stoppedBy: turnBudget.exhausted?.kind ?? null
      });
    } catch (err) {
      // The watchdog aborted a provider that throws on abort rather than
      // ending its stream. Its error is the abort, not the reason.
      if (stoppedForSilence && !superseded) {
        await persistIdleStop();
        await sendTerminalDone();
        return;
      }
      // Stop and supersede are expected control flow. Their provider errors
      // must not become durable assistant failures or a second terminal frame.
      if (
        signal?.aborted === true ||
        (requestSeq !== undefined && requestSeq !== this.chatRequestSeq)
      ) {
        return;
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      await settleRegisteredRunTrace(rootContext, "failed", errMsg);
      log.error("Chat processing error", { threadId, error: errMsg });

      let errorType = "error";
      let statusCode: number | undefined;
      let formattedMsg = safeClientErrorText(err);

      // Connection errors (ECONNREFUSED, ENOTFOUND, etc.)
      if (
        errMsg.includes("ECONNREFUSED") ||
        errMsg.includes("ENOTFOUND") ||
        errMsg.includes("fetch failed") ||
        errMsg.includes("nodename nor servname")
      ) {
        errorType = "connection_error";
        if (
          errMsg.includes("ENOTFOUND") ||
          errMsg.includes("nodename nor servname")
        ) {
          formattedMsg =
            "Connection error: Unable to resolve hostname. Please check your network connection and API endpoint configuration.";
        } else {
          formattedMsg = `Connection error: ${safeClientErrorText(err)}`;
        }
      } else {
        const providerFailure = providerFailureMessage(err, providerId, model);
        errorType = providerFailure.errorType;
        statusCode = providerFailure.statusCode;
        formattedMsg = providerFailure.message;
      }

      type ErrorMessageFields = {
        type: "error";
        message: string;
        error_type: string;
        status_code?: number;
        thread_id?: string | null;
        workflow_id?: string | null;
      };
      const errorMessage: ErrorMessageFields = {
        type: "error",
        message: formattedMsg,
        error_type: errorType
      };
      if (statusCode !== undefined) {
        errorMessage.status_code = statusCode;
      }
      errorMessage.thread_id = threadId;
      errorMessage.workflow_id = workflowId;
      await this.session.send(errorMessage);
      // Signal completion even on error — matches Python
      await sendTerminalDone();
      const errorMsgData = {
        type: "message",
        role: "assistant",
        content:
          errorType === "connection_error"
            ? `I encountered a connection error: ${formattedMsg}. Please check your network connection and try again.`
            : errorType === "http_status_error"
              ? `I encountered an API error (HTTP ${statusCode}): ${formattedMsg}`
              : `I encountered an error: ${formattedMsg}`,
        thread_id: threadId,
        workflow_id: workflowId,
        provider: providerId,
        model
      } satisfies Record<string, unknown>;
      await this.saveMessageToDb(errorMsgData);
      await this.session.send(errorMsgData);
    } finally {
      clearTimeout(idleTimer);
      signal?.removeEventListener("abort", forwardAbort);
      // A background generation outlives the turn that started it. Its
      // terminal message closes its row, so keep listening until it settles.
      void whenBackgroundGenerationsSettle(ctx).finally(() => {
        detachPredictions();
        detachCostLedger?.();
      });
      try {
        await chatWorkspace?.cleanupScratch?.();
      } catch (err) {
        log.warn("Chat workspace scratch cleanup failed", {
          threadId,
          error: err instanceof Error ? err.message : String(err)
        });
      }
      // Whatever is still outstanding never got a result row. Leaving the gap
      // makes the thread malformed — Anthropic rejects a `tool_use` with no
      // `tool_result` — and leaves the model unaware the call was abandoned,
      // which is what made it silently redo the work.
      for (const toolCallId of openToolCalls) {
        try {
          await this.saveMessageToDb({
            type: "message",
            role: "tool",
            tool_call_id: toolCallId,
            name: toolNames.get(toolCallId) ?? null,
            content: SUPERSEDED_TOOL_RESULT,
            thread_id: threadId,
            workflow_id: workflowId,
            provider: providerId,
            model
          });
        } catch (err) {
          // Best effort: a turn that already failed must not fail again here.
          this.session.logError("superseded tool result save failed", err);
        }
      }
      openToolCalls.clear();
    }
  }

  /**
   * Log a provider call for cost tracking — mirrors Python's _log_provider_call().
   * Best-effort: never throws, logs warnings on failure.
   */
  async _logProviderCall(
    userId: string,
    provider: BaseProvider,
    providerId: string,
    model: string,
    workflowId: string | null,
    projectId: string | null
  ): Promise<void> {
    if (!providerId || !model) {
      log.warn("Cannot log provider call: missing provider or model");
      return;
    }
    const createGenerationRecord = this.store.createGenerationRecord;
    if (!createGenerationRecord) {
      this.noteMissingStoreMethod(
        "createGenerationRecord",
        "a chat turn's token spend is not recorded"
      );
      return;
    }
    try {
      // A provider that could not price a call reports why. Its running total
      // is then missing that spend, so a zero is written as null — the row
      // reads unpriced in `nodetool costs` instead of summing as free, the
      // same posture the cost ledger takes.
      const unpricedReason = provider.unpricedReason;
      const cost = provider.cost;
      const unpriced = cost === 0 && unpricedReason != null;
      const written = await createGenerationRecord({
        userId,
        row: {
          provider: providerId,
          model,
          cost: unpriced ? null : cost,
          metadata: unpricedReason ? { unpriced_reason: unpricedReason } : null,
          workflow_id: workflowId,
          // Token spend from a project's agent thread is the project's; a turn
          // outside a project records a null rather than a bucket name.
          project_id: projectId,
          status: "completed",
          node_id: ""
        }
      });
      if (!written.ok) {
        log.warn("The store refused the provider call record", {
          error: written.error
        });
        return;
      }
      log.debug("Logged provider call", { provider: providerId, model, cost });
    } catch (err) {
      if (err instanceof TypeError || err instanceof ReferenceError) {
        log.warn("Failed to log provider call due to invalid data", {
          error: err instanceof Error ? err.message : String(err)
        });
      } else {
        log.error("Unexpected error logging provider call", {
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }

  /**
   * Detect message input node names from a workflow graph.
   * Mirrors Python's WorkflowMessageProcessor._detect_message_input_names().
   *
   * Scans graph nodes for types ending in .MessageInput / .MessageListInput
   * and returns their data.name values.
   */
  private detectMessageInputNames(graph: {
    nodes: Array<Record<string, unknown>>;
    edges: unknown[];
  }) {
    let messageName: string | null = null;
    let messagesName: string | null = null;

    for (const node of graph.nodes) {
      const nodeType = isString(node.type) ? node.type : "";
      const data = isObjectLike(node.data)
        ? (node.data as Record<string, unknown>)
        : {};
      const nodeName = isString(data.name) ? data.name.trim() : "";
      if (!nodeName) continue;

      if (
        messageName === null &&
        (nodeType === "nodetool.input.MessageInput" ||
          nodeType.endsWith(".MessageInput"))
      ) {
        messageName = nodeName;
      }
      if (
        messagesName === null &&
        (nodeType === "nodetool.input.MessageListInput" ||
          nodeType.endsWith(".MessageListInput"))
      ) {
        messagesName = nodeName;
      }
    }

    return { messageName, messagesName };
  }

  /**
   * Handle a chat_message with a `media_generation` payload by invoking the
   * selected provider's textToImage / textToVideo API, storing the resulting
   * asset(s), and returning them to the client as an assistant `Message`
   * whose `content` is an array of `MessageImageContent` / `MessageVideoContent`
   * blocks.
   *
   * The generated bytes are persisted via `ctx.storage.store()` so each
   * output receives a stable URI the client can resolve as a server asset.
   * The `media_generation` echo on the assistant message lets the UI render
   * the generation header (model, variation count, resolution, etc.) in the
   * conversation stream.
   */
  private async handleMediaGenerationMessage(
    data: Record<string, unknown>,
    mediaGeneration: Record<string, unknown>,
    requestSeq?: number,
    signal?: AbortSignal
  ): Promise<void> {
    const threadId = isString(data.thread_id) ? data.thread_id : "";
    const workflowId = isString(data.workflow_id) ? data.workflow_id : null;
    const userId = this.session.requireUserId();
    const mode = String(mediaGeneration.mode ?? "");
    // The media composer's own selection first; a client without a separate
    // media picker (mobile) sends only the message-level one. The built-in
    // chat default is not in the chain — a text model can never serve a
    // generation, so falling back to it only buys an obscure provider error.
    const providerId = String(mediaGeneration.provider ?? data.provider ?? "");
    const modelId = String(mediaGeneration.model ?? data.model ?? "");
    const prompt = extractTextContent(data.content);

    /**
     * Whether this turn has been cancelled. The media provider APIs take no
     * AbortSignal, so an in-flight generation runs to completion regardless —
     * but its result must not be stored as an asset or delivered to a user who
     * pressed Stop. Checked after every provider call, before any write.
     */
    const cancelled = (): boolean =>
      signal?.aborted === true ||
      (requestSeq !== undefined && requestSeq !== this.chatRequestSeq);
    let terminalDoneSent = false;
    const sendTerminalDone = async (): Promise<void> => {
      if (terminalDoneSent) return;
      terminalDoneSent = true;
      await this.session.send({
        type: "chunk",
        thread_id: threadId,
        content: "",
        done: true
      });
    };

    log.info("Media generation", {
      threadId,
      mode,
      provider: providerId,
      model: modelId,
      promptLen: prompt.length
    });

    if (!isModelSelection(providerId, modelId)) {
      await this.session.send({
        type: "error",
        message: noMediaModelSelectedMessage(mode),
        thread_id: threadId
      });
      return;
    }

    if (!prompt) {
      await this.session.send({
        type: "error",
        message: "Please enter a prompt",
        thread_id: threadId
      });
      return;
    }

    if (requestSeq !== undefined && requestSeq !== this.chatRequestSeq) return;

    let projectId: string | null = null;
    try {
      projectId = (await this.threadProject(userId, threadId)) ?? null;

      if (!this.session.resolveProvider) {
        throw new Error("No provider resolver configured");
      }

      // Entity expansion and provider resolution are part of the guarded
      // setup. A missing entity or provider must follow the same error path as
      // a provider call and leave a durable assistant failure row.
      const sourceVideoImage = mode === "video"
        ? await this.deps.resolveSourceImageBytes(data, mediaGeneration, userId) : null;
      const presetMode = mode === "video" && sourceVideoImage?.length ? "image_to_video" : mode === "retake" ? "video_edit" : mode;
      const presets = compileMediaPresets(mediaGeneration.preset_ids, providerId, modelId, presetMode, prompt);
      const settings = mediaPresetSettings(presets, presetMode);
      mediaGeneration = { ...mediaGeneration, ...settings,
        ...(typeof settings.duration_seconds === "number" && { duration: settings.duration_seconds }) };
      const {
        prompt: expandedPrompt,
        referenceImages,
        referenceNames
      } = await expandEntitiesForGeneration(
        presets.prompt,
        this.deps.entityRefResolver(userId)
      );
      const entityImageBytes = await this.deps.resolveEntityReferenceImages(
        userId,
        referenceImages
      );
      const entityVideoReferences: NamedReferenceImage[] = entityImageBytes.map(
        (image, index) => ({
          name: referenceNames[index] ?? "",
          image
        })
      );

      const provider = await this.session.resolveProvider(providerId, userId);
      provider.setMessageEmitter((msg) => {
        this.session.sendDetached(msg as Record<string, unknown>);
      });

      const {
        generate,
        seamAssetId,
        storeAsset: storeMediaAsset
      } = createGenerationRun({
        presets,
        userId,
        providerId,
        modelId,
        provider,
        origin: {
          surface: "chat",
          thread_id: threadId || null,
          ...(isString(data.request_id)
            ? { request_id: data.request_id }
            : requestSeq !== undefined
              ? { request_id: `chat:${threadId}:${requestSeq}` }
              : {})
        },
        threadId,
        workflowId: workflowId ?? null,
        projectId,
        assetNamePrefix: mode,
        signal,
        store: this.store,
        interactiveUserAction: true
      });

      if (mode === "image") {
        const rawVariations = Number(mediaGeneration.variations ?? 1);
        const variations = Number.isFinite(rawVariations)
          ? Math.max(1, Math.min(Math.trunc(rawVariations), 8))
          : 1;
        const width = isNumber(mediaGeneration.width)
          ? mediaGeneration.width
          : undefined;
        const height = isNumber(mediaGeneration.height)
          ? mediaGeneration.height
          : undefined;
        const imageModel: ProviderImageModel = {
          id: modelId,
          name: modelId,
          provider: providerId
        };
        const params: TextToImageParams = {
          model: imageModel,
          prompt: expandedPrompt,
          width,
          height,
          ...(typeof settings.seed === "number" && { seed: settings.seed }),
          ...(typeof settings.aspect_ratio === "string" && { aspectRatio: settings.aspect_ratio }),
          ...(typeof settings.resolution === "string" && { resolution: settings.resolution }),
          signal
        };

        // Surface a progress chunk so the UI can show the request flight
        await this.session.send({
          type: "chunk",
          thread_id: threadId,
          content: "",
          content_type: "text",
          content_metadata: { media_generation: mediaGeneration },
          done: false
        });

        if (requestSeq !== undefined && requestSeq !== this.chatRequestSeq)
          return;
        const attachedRefs = await this.deps.resolveReferenceMediaBytes(
          data,
          mediaGeneration,
          userId
        );
        const imageReferenceBytes = [
          ...attachedRefs.images.filter((bytes) => bytes.length > 0),
          ...entityImageBytes
        ];
        // Attached images or a mentioned entity's reference images route the
        // generation through imageToImages, mirroring the generate_media RPC.
        const editParams: ImageToImageParams = {
          model: imageModel,
          prompt: expandedPrompt,
          targetWidth: width ?? null,
          targetHeight: height ?? null,
          signal
        };
        if (typeof settings.seed === "number") {
          editParams.seed = settings.seed;
        }
        if (typeof settings.aspect_ratio === "string") {
          editParams.aspectRatio = settings.aspect_ratio;
        }
        if (typeof settings.resolution === "string") {
          editParams.resolution = settings.resolution;
        }
        const generated =
          imageReferenceBytes.length > 0
            ? await generate(
                "image_to_image",
                {
                  prompt: expandedPrompt,
                  target_width: width ?? null,
                  target_height: height ?? null,
                  num_images: variations,
                  images: imageReferenceBytes
                },
                {},
                (abort) =>
                  provider.imageToImages(
                    imageReferenceBytes,
                    { ...editParams, signal: abort },
                    variations
                  )
              )
            : await generate(
                "text_to_image",
                {
                  prompt: expandedPrompt,
                  width,
                  height,
                  num_images: variations
                },
                {},
                (abort) =>
                  provider.textToImages(
                    { ...params, signal: abort },
                    variations
                  )
              );
        if (cancelled()) return;
        const imageContents: Array<Record<string, unknown>> = [];
        const outputBuffers =
          getAttachedGenerationOutputs(generated.output)?.map(
            (entry) => entry.bytes
          ) ?? generated.output;
        for (const [index, bytes] of outputBuffers.entries()) {
          // Per-variation: a cancel partway through must not keep persisting.
          if (cancelled()) return;
          const mimeType = detectImageMime(bytes);
          const assetId =
            seamAssetId(generated, index) ??
            (await storeMediaAsset(
              bytes,
              mimeType,
              IMAGE_MIME_TO_EXT[mimeType] ?? "png"
            ));
          imageContents.push({
            type: "image_url",
            image: { type: "image", asset_id: assetId, mimeType }
          });
        }

        const assistantMsgData: Record<string, unknown> = {
          type: "message",
          role: "assistant",
          content: imageContents,
          thread_id: threadId,
          workflow_id: workflowId,
          provider: providerId,
          model: modelId,
          media_generation: mediaGeneration
        };
        // Re-check: cancellation may have landed while the asset was persisting.
        if (cancelled()) return;
        await this.saveMessageToDb(assistantMsgData);
        await this.session.send(assistantMsgData);
        await sendTerminalDone();
        return;
      }

      if (mode === "video") {
        const aspectRatio = isString(mediaGeneration.aspect_ratio)
          ? (mediaGeneration.aspect_ratio as string)
          : null;
        const resolution = isString(mediaGeneration.resolution)
          ? (mediaGeneration.resolution as string)
          : null;
        const duration = isNumber(mediaGeneration.duration)
          ? (mediaGeneration.duration as number)
          : null;
        const videoModel: ProviderVideoModel = {
          id: modelId,
          name: modelId,
          provider: providerId
        };

        await this.session.send({
          type: "chunk",
          thread_id: threadId,
          content: "",
          content_type: "text",
          content_metadata: { media_generation: mediaGeneration },
          done: false
        });

        // If the user referenced/attached an image, they want it animated:
        // route to image-to-video so the image actually reaches the provider.
        // Many "video" models (e.g. fal-ai/stable-video) in fact require an
        // image and reject a text-only request with an opaque 422.
        const sourceBytes = sourceVideoImage;
        const videoParams = {
          prompt: expandedPrompt,
          aspect_ratio: aspectRatio,
          resolution,
          duration_seconds: duration
        };
        const generated =
          sourceBytes && sourceBytes.length > 0
            ? await generate(
                "image_to_video",
                { ...videoParams, images: [sourceBytes] },
                { mime: "video/mp4" },
                (abort) =>
                  provider.imageToVideo(sourceBytes, {
                    model: videoModel,
                    prompt: expandedPrompt,
                    references:
                      entityVideoReferences.length > 0
                        ? entityVideoReferences
                        : undefined,
                    aspectRatio,
                    resolution,
                    durationSeconds: duration,
                    numInferenceSteps: isNumber(mediaGeneration.num_inference_steps) ? mediaGeneration.num_inference_steps : null,
                    signal: abort
                  })
              )
            : await generate(
                "text_to_video",
                videoParams,
                { mime: "video/mp4" },
                (abort) =>
                  provider.textToVideo({
                    model: videoModel,
                    prompt: expandedPrompt,
                    references:
                      entityVideoReferences.length > 0
                        ? entityVideoReferences
                        : undefined,
                    aspectRatio,
                    resolution,
                    durationSeconds: duration,
                    numInferenceSteps: isNumber(mediaGeneration.num_inference_steps) ? mediaGeneration.num_inference_steps : null,
                    signal: abort
                  })
              );
        if (cancelled()) return;
        const assetId =
          seamAssetId(generated) ??
          (await storeMediaAsset(generated.output, "video/mp4", "mp4"));

        const assistantMsgData: Record<string, unknown> = {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "video",
              video: {
                type: "video",
                asset_id: assetId,
                format: "mp4",
                duration: duration
              }
            }
          ],
          thread_id: threadId,
          workflow_id: workflowId,
          provider: providerId,
          model: modelId,
          media_generation: mediaGeneration
        };
        // Re-check: cancellation may have landed while the asset was persisting.
        if (cancelled()) return;
        await this.saveMessageToDb(assistantMsgData);
        await this.session.send(assistantMsgData);
        await sendTerminalDone();
        return;
      }

      if (mode === "reference_to_video") {
        // The whole set of attachments conditions one clip, so every image
        // and video on the message reaches the provider — plus the reference
        // images of any `@`-mentioned entity, which is the same kind of input
        // arriving by a different route.
        const references = await this.deps.resolveReferenceMediaBytes(
          data,
          mediaGeneration,
          userId
        );
        const referenceImages = [...references.images, ...entityImageBytes];
        const referenceVideos = references.videos;
        if (referenceImages.length === 0 && referenceVideos.length === 0) {
          await this.session.send({
            type: "error",
            message:
              "Reference to video needs at least one reference — attach an image or a video first",
            thread_id: threadId
          });
          return;
        }

        const aspectRatio = isString(mediaGeneration.aspect_ratio)
          ? (mediaGeneration.aspect_ratio as string)
          : null;
        const resolution = isString(mediaGeneration.resolution)
          ? (mediaGeneration.resolution as string)
          : null;
        const duration = isNumber(mediaGeneration.duration)
          ? (mediaGeneration.duration as number)
          : null;
        // Only some models take it, and a model that does not rejects the
        // request rather than silently dropping the audio, so the flag is
        // forwarded only when the composer set it.
        const useReferenceVideoAudio =
          typeof mediaGeneration.use_reference_video_audio === "boolean"
            ? (mediaGeneration.use_reference_video_audio as boolean)
            : undefined;
        const r2vModel: ProviderVideoModel = {
          id: modelId,
          name: modelId,
          provider: providerId
        };

        await this.session.send({
          type: "chunk",
          thread_id: threadId,
          content: "",
          content_type: "text",
          content_metadata: { media_generation: mediaGeneration },
          done: false
        });

        const generated = await generate(
          "reference_to_video",
          {
            prompt: expandedPrompt,
            aspect_ratio: aspectRatio,
            resolution,
            duration_seconds: duration,
            reference_images: referenceImages,
            reference_videos: referenceVideos,
            use_reference_video_audio: useReferenceVideoAudio
          },
          { mime: "video/mp4" },
          (abort) =>
            provider.referenceToVideo(
              { images: referenceImages, videos: referenceVideos },
              {
                model: r2vModel,
                prompt: expandedPrompt,
                aspectRatio,
                resolution,
                durationSeconds: duration,
                numInferenceSteps: isNumber(mediaGeneration.num_inference_steps) ? mediaGeneration.num_inference_steps : null,
                useReferenceVideoAudio,
                signal: abort
              }
            )
        );
        if (cancelled()) return;
        const assetId =
          seamAssetId(generated) ??
          (await storeMediaAsset(generated.output, "video/mp4", "mp4"));

        const assistantMsgData: Record<string, unknown> = {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "video",
              video: {
                type: "video",
                asset_id: assetId,
                format: "mp4",
                duration
              }
            }
          ],
          thread_id: threadId,
          workflow_id: workflowId,
          provider: providerId,
          model: modelId,
          media_generation: mediaGeneration
        };
        // Re-check: cancellation may have landed while the asset was persisting.
        if (cancelled()) return;
        await this.saveMessageToDb(assistantMsgData);
        await this.session.send(assistantMsgData);
        await sendTerminalDone();
        return;
      }

      if (mode === "audio" || mode === "music") {
        const voice = isString(mediaGeneration.voice)
          ? (mediaGeneration.voice as string)
          : undefined;
        const speed = isNumber(mediaGeneration.speed)
          ? (mediaGeneration.speed as number)
          : 1.0;
        const requestedFormatRaw = isString(mediaGeneration.audio_format)
          ? (mediaGeneration.audio_format as string).toLowerCase()
          : null;
        const supportedFormats = new Set([
          "mp3",
          "wav",
          "pcm",
          "opus",
          "flac",
          "aac"
        ]);
        const requestedFormat =
          requestedFormatRaw && supportedFormats.has(requestedFormatRaw)
            ? requestedFormatRaw
            : null;
        await this.session.send({
          type: "chunk",
          thread_id: threadId,
          content: "",
          content_type: "text",
          content_metadata: { media_generation: mediaGeneration },
          done: false
        });

        const durationSeconds = isNumber(mediaGeneration.duration)
          ? mediaGeneration.duration
          : undefined;
        const audioGenerationId = randomUUID();
        let assetId: string | undefined;
        let audioMimeType: string | undefined;
        await generate(
          mode === "music" ? "text_to_music" : "text_to_speech",
          mode === "music"
            ? { prompt: expandedPrompt, duration_seconds: durationSeconds }
            : {
                text: expandedPrompt,
                voice,
                speed,
                audio_format: requestedFormat
              },
          null,
          async () => {
            const speech =
              mode === "music"
                ? await generateMusicBytes(
                    provider,
                    {
                      model: {
                        id: modelId,
                        name: modelId,
                        provider: providerId
                      },
                      prompt: expandedPrompt,
                      durationSeconds
                    },
                    cancelled
                  )
                : await generateSpeechBytes(
                    provider,
                    {
                      text: expandedPrompt,
                      model: modelId,
                      voice,
                      speed,
                      audioFormat: requestedFormat
                    },
                    cancelled
                  );
            if (!speech) return null;
            assetId = await storeMediaAsset(
              speech.bytes,
              speech.mimeType,
              speech.ext
            );
            audioMimeType = speech.mimeType;
            return assetId;
          },
          audioGenerationId
        );
        if (cancelled()) return;
        if (!assetId || !audioMimeType) {
          throw new Error("Provider returned no audio data");
        }
        await linkGenerationAssets(
          generationStoreOf(this.store),
          userId,
          [audioGenerationId],
          [assetId]
        );

        const assistantMsgData: Record<string, unknown> = {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "audio",
              audio: {
                type: "audio",
                asset_id: assetId,
                mimeType: audioMimeType
              }
            }
          ],
          thread_id: threadId,
          workflow_id: workflowId,
          provider: providerId,
          model: modelId,
          media_generation: mediaGeneration
        };
        // Re-check: cancellation may have landed while the asset was persisting.
        if (cancelled()) return;
        await this.saveMessageToDb(assistantMsgData);
        await this.session.send(assistantMsgData);
        await sendTerminalDone();
        return;
      }

      if (mode === "image_edit" || mode === "image_to_video") {
        // Resolve every attached image for image_edit so multi-image models
        // receive 2nd+ references alongside the primary image; fall back to
        // resolveSourceImageBytes when a caller only provides a single source.
        let sourceImages: Uint8Array[] = [];
        if (mode === "image_edit") {
          const resolvedRefs = await this.deps.resolveReferenceMediaBytes(
            data,
            mediaGeneration,
            userId
          );
          sourceImages = resolvedRefs.images.filter((bytes) => bytes.length > 0);
        }
        if (sourceImages.length === 0) {
          const singleSource = await this.deps.resolveSourceImageBytes(
            data,
            mediaGeneration,
            userId
          );
          if (singleSource && singleSource.length > 0) {
            sourceImages = [singleSource];
          }
        }
        // A zero-length buffer (e.g. a storage read that resolved but came
        // back empty) is truthy — without the length check it sails past this
        // guard, then silently drops out of `attachAssets`'s image field
        // downstream, so fal gets a request with no image at all and rejects
        // it with an opaque 422 instead of the friendly error below.
        if (sourceImages.length === 0) {
          await this.session.send({
            type: "error",
            message:
              "A source image is required — drop or attach an image first",
            thread_id: threadId
          });
          return;
        }
        const sourceBytes = sourceImages[0];

        await this.session.send({
          type: "chunk",
          thread_id: threadId,
          content: "",
          content_type: "text",
          content_metadata: { media_generation: mediaGeneration },
          done: false
        });

        if (mode === "image_edit") {
          const rawVariations = Number(mediaGeneration.variations ?? 1);
          const variations = Number.isFinite(rawVariations)
            ? Math.max(1, Math.min(Math.trunc(rawVariations), 8))
            : 1;
          const targetWidth = isNumber(mediaGeneration.width)
            ? (mediaGeneration.width as number)
            : undefined;
          const targetHeight = isNumber(mediaGeneration.height)
            ? (mediaGeneration.height as number)
            : undefined;
          const strength = isNumber(mediaGeneration.strength)
            ? (mediaGeneration.strength as number)
            : undefined;
          const numInferenceSteps = isNumber(
            mediaGeneration.num_inference_steps
          )
            ? (mediaGeneration.num_inference_steps as number)
            : undefined;
          const editModel: ProviderImageModel = {
            id: modelId,
            name: modelId,
            provider: providerId
          };
          const params: ImageToImageParams = {
            model: editModel,
            prompt: expandedPrompt,
            targetWidth: targetWidth ?? null,
            targetHeight: targetHeight ?? null,
            strength: strength ?? null,
            numInferenceSteps: numInferenceSteps ?? null,
            signal
          };
          if (typeof settings.seed === "number") {
            params.seed = settings.seed;
          }
          if (typeof settings.aspect_ratio === "string") {
            params.aspectRatio = settings.aspect_ratio;
          }
          if (typeof settings.resolution === "string") {
            params.resolution = settings.resolution;
          }
          if (requestSeq !== undefined && requestSeq !== this.chatRequestSeq)
            return;
          const editImages = [...sourceImages, ...entityImageBytes];
          const generated = await generate(
            "image_to_image",
            {
              prompt: expandedPrompt,
              target_width: targetWidth ?? null,
              target_height: targetHeight ?? null,
              strength: strength ?? null,
              num_inference_steps: numInferenceSteps ?? null,
              num_images: variations,
              images: editImages
            },
            {},
            (abort) =>
              provider.imageToImages(
                editImages,
                { ...params, signal: abort },
                variations
              )
          );
          if (cancelled()) return;
          const imageContents: Array<Record<string, unknown>> = [];
          const outputBuffers =
            getAttachedGenerationOutputs(generated.output)?.map(
              (entry) => entry.bytes
            ) ?? generated.output;
          for (const [index, bytes] of outputBuffers.entries()) {
            // Per-variation: a cancel partway through must not keep persisting.
            if (cancelled()) return;
            const mimeType = detectImageMime(bytes);
            const assetId =
              seamAssetId(generated, index) ??
              (await storeMediaAsset(
                bytes,
                mimeType,
                IMAGE_MIME_TO_EXT[mimeType] ?? "png"
              ));
            imageContents.push({
              type: "image_url",
              image: {
                type: "image",
                asset_id: assetId,
                mimeType
              }
            });
          }
          const assistantMsgData: Record<string, unknown> = {
            type: "message",
            role: "assistant",
            content: imageContents,
            thread_id: threadId,
            workflow_id: workflowId,
            provider: providerId,
            model: modelId,
            media_generation: mediaGeneration
          };
          // Re-check: cancellation may have landed while the asset was persisting.
          if (cancelled()) return;
          await this.saveMessageToDb(assistantMsgData);
          await this.session.send(assistantMsgData);
          await sendTerminalDone();
          return;
        }

        // image_to_video
        const aspectRatio = isString(mediaGeneration.aspect_ratio)
          ? (mediaGeneration.aspect_ratio as string)
          : null;
        const resolution = isString(mediaGeneration.resolution)
          ? (mediaGeneration.resolution as string)
          : null;
        const duration = isNumber(mediaGeneration.duration)
          ? (mediaGeneration.duration as number)
          : null;
        const numInferenceSteps = isNumber(mediaGeneration.num_inference_steps)
          ? (mediaGeneration.num_inference_steps as number)
          : null;
        const i2vModel: ProviderVideoModel = {
          id: modelId,
          name: modelId,
          provider: providerId
        };
        const params: ImageToVideoParams = {
          model: i2vModel,
          prompt: expandedPrompt,
          references:
            entityVideoReferences.length > 0
              ? entityVideoReferences
              : undefined,
          aspectRatio,
          resolution,
          durationSeconds: duration,
          numInferenceSteps,
          signal
        };
        const generated = await generate(
          "image_to_video",
          {
            prompt: expandedPrompt,
            aspect_ratio: aspectRatio,
            resolution,
            duration_seconds: duration,
            num_inference_steps: numInferenceSteps,
            images: [sourceBytes]
          },
          { mime: "video/mp4" },
          (abort) =>
            provider.imageToVideo(sourceBytes, { ...params, signal: abort })
        );
        if (cancelled()) return;
        const assetId =
          seamAssetId(generated) ??
          (await storeMediaAsset(generated.output, "video/mp4", "mp4"));
        const assistantMsgData: Record<string, unknown> = {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "video",
              video: {
                type: "video",
                asset_id: assetId,
                format: "mp4",
                duration
              }
            }
          ],
          thread_id: threadId,
          workflow_id: workflowId,
          provider: providerId,
          model: modelId,
          media_generation: mediaGeneration
        };
        // Re-check: cancellation may have landed while the asset was persisting.
        if (cancelled()) return;
        await this.saveMessageToDb(assistantMsgData);
        await this.session.send(assistantMsgData);
        await sendTerminalDone();
        return;
      }

      if (mode === "retake" || mode === "extend") {
        // Both work on a clip the user attached: retake changes it as the
        // prompt asks, extend adds footage before or after it. The first
        // attached video is the source; for retake the attached images and
        // any `@`-mentioned entity's images steer the look.
        const attached = await this.deps.resolveReferenceMediaBytes(
          data,
          mediaGeneration,
          userId
        );
        const sourceVideo = attached.videos[0];
        if (!sourceVideo || sourceVideo.length === 0) {
          await this.session.send({
            type: "error",
            message:
              mode === "retake"
                ? "Retake needs a video — attach the clip to change first"
                : "Extend needs a video — attach the clip to extend first",
            thread_id: threadId
          });
          return;
        }
        const sourceModel: ProviderVideoModel = {
          id: modelId,
          name: modelId,
          provider: providerId
        };

        await this.session.send({
          type: "chunk",
          thread_id: threadId,
          content: "",
          content_type: "text",
          content_metadata: { media_generation: mediaGeneration },
          done: false
        });

        let generated;
        if (mode === "retake") {
          const referenceImages = [...attached.images, ...entityImageBytes];
          generated = await generate(
            "video_to_video",
            {
              prompt: expandedPrompt,
              video: sourceVideo,
              reference_images: referenceImages
            },
            { mime: "video/mp4" },
            (abort) =>
              provider.videoToVideo(sourceVideo, {
                model: sourceModel,
                prompt: expandedPrompt,
                referenceImages:
                  referenceImages.length > 0 ? referenceImages : undefined,
                signal: abort
              })
          );
        } else {
          const direction =
            mediaGeneration.extend_direction === "start" ? "start" : "end";
          const seconds =
            isNumber(mediaGeneration.duration) && mediaGeneration.duration > 0
              ? (mediaGeneration.duration as number)
              : 3;
          generated = await generate(
            "extend_video",
            {
              prompt: expandedPrompt,
              video: sourceVideo,
              mode: direction,
              duration_seconds: seconds
            },
            { mime: "video/mp4" },
            (abort) =>
              provider.extendVideo(sourceVideo, {
                model: sourceModel,
                prompt: expandedPrompt,
                mode: direction,
                durationSeconds: seconds,
                signal: abort
              })
          );
        }
        if (cancelled()) return;
        const assetId =
          seamAssetId(generated) ??
          (await storeMediaAsset(generated.output, "video/mp4", "mp4"));

        const assistantMsgData: Record<string, unknown> = {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "video",
              video: { type: "video", asset_id: assetId, format: "mp4" }
            }
          ],
          thread_id: threadId,
          workflow_id: workflowId,
          provider: providerId,
          model: modelId,
          media_generation: mediaGeneration
        };
        // Re-check: cancellation may have landed while the asset was persisting.
        if (cancelled()) return;
        await this.saveMessageToDb(assistantMsgData);
        await this.session.send(assistantMsgData);
        await sendTerminalDone();
        return;
      }

      // Modes not yet implemented on the backend — fall back to an informative
      // error so the client can render the unsupported state cleanly.
      await this.session.send({
        type: "error",
        message: `Media generation mode "${mode}" is not yet supported`,
        thread_id: threadId
      });
    } catch (err) {
      if (cancelled()) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      const scope = getRunTraceScope();
      if (scope) {
        trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR });
        await this.settleFailedTrace(userId, scope, errMsg);
      }
      log.error("Media generation error", { threadId, mode, error: errMsg });
      const failure = providerFailureMessage(err, providerId, modelId);
      const failureMessage = `Generation failed: ${failure.message}`;
      const assistantMsgData: Record<string, unknown> = {
        type: "message",
        role: "assistant",
        content: failureMessage,
        thread_id: threadId,
        workflow_id: workflowId,
        provider: providerId,
        model: modelId,
        media_generation: mediaGeneration
      };
      try {
        await this.saveMessageToDb(assistantMsgData);
      } catch (persistError) {
        this.session.logError("media failure message save failed", persistError);
      }
      await this.session.send({
        type: "error",
        message: failureMessage,
        thread_id: threadId
      });
      await this.session.send(assistantMsgData);
      await sendTerminalDone();
    }
  }

  /**
   * Handle a chat message that targets a workflow.
   *
   * Mirrors Python's process_messages_for_workflow → WorkflowMessageProcessor/
   * ChatWorkflowMessageProcessor flow:
   *   1. Load workflow from DB
   *   2. Detect message input node names from graph
   *   3. Prepare params (serialized message + history)
   *   4. Run workflow via ExecutionSession (@nodetool-ai/execution)
   *   5. Stream events (job_update, node_update, output_update)
   *   6. Collect output_update results
   *   7. Send response message with typed content, then the terminal chunk
   */
  private async handleWorkflowMessage(
    data: Record<string, unknown>,
    turnMessageId: string,
    requestSeq?: number,
    signal?: AbortSignal
  ): Promise<void> {
    const threadId = isString(data.thread_id) ? data.thread_id : "";
    const workflowId = isString(data.workflow_id) ? data.workflow_id : null;
    const providerId = isString(data.provider)
      ? data.provider
      : this.deps.defaults.provider;
    const model = isString(data.model) ? data.model : this.deps.defaults.model;
    const userId = this.session.requireUserId();
    const chatProjectId = await this.threadProject(userId, threadId);
    const jobId = randomUUID();

    log.info("Workflow message", { threadId, workflowId, jobId });

    // Assigned once the run's abort listener is registered; released in the
    // finally so a completed workflow's listener can't cancel() a runner that
    // already finished when a later Stop/disconnect fires the same signal.
    let releaseAbortListener: (() => void) | null = null;

    try {
      if (!workflowId) {
        throw new Error("workflow_id is required for workflow processing");
      }

      // Load workflow from DB
      if (!this.store.getRunnableWorkflow) {
        throw new Error("This store cannot load workflows");
      }
      const workflow = await this.store.getRunnableWorkflow({
        userId,
        id: workflowId
      });
      if (!workflow) {
        throw new Error(`Workflow ${workflowId} not found`);
      }
      // The thread's project folder, read once before the run starts.
      const turnFolder = await this.resolveTurnWorkspace(
        userId,
        await this.threadProjectId(userId, threadId, chatProjectId)
      );
      if (!turnFolder.ok) {
        throw new Error(turnFolder.reason);
      }

      const rawGraph = workflow.graph;

      // Detect message input names from raw graph (reads node.data) — matches Python
      const { messageName, messagesName } =
        this.detectMessageInputNames(rawGraph);
      const graph = await this.deps.hydrateGraph(rawGraph);

      if (this.deps.beforeRunJob) {
        await this.deps.beforeRunJob(graph);
      }
      const messageInputName =
        (isString(data.workflow_message_input_name)
          ? data.workflow_message_input_name
          : null) ??
        messageName ??
        "message";
      const messagesInputName =
        (isString(data.workflow_messages_input_name)
          ? data.workflow_messages_input_name
          : null) ??
        messagesName ??
        "messages";

      // Build chat history for params — matches Python
      const dbMessages = await loadRecentThreadRows(this.store, userId, threadId);
      const inheritedTrace = getRunTraceScope();
      seedStoredToolProvenance(dbMessages);
      if (inheritedTrace) { await this.registerTraceParents(userId, inheritedTrace.runId, dbMessages.map((m) => ({ kind: "message" as const, id: m.id }))); }
      const chatHistorySerialized = dbMessages.map((m) => ({
        role: m.role,
        content: m.content,
        created_at: m.created_at,
        thread_id: m.thread_id
      }));

      // Serialize current message
      const currentMessage = {
        role: isString(data.role) ? data.role : "user",
        content: data.content,
        thread_id: threadId,
        workflow_id: workflowId,
        provider: providerId,
        model
      };

      // Prepare params — matches Python's WorkflowMessageProcessor
      const params: Record<string, unknown> = {
        [messageInputName]: currentMessage,
        // The stored history already holds this turn's message; it is appended
        // once, as `currentMessage`.
        [messagesInputName]: [
          ...chatHistorySerialized.filter(
            (_, i) => dbMessages[i].id !== turnMessageId
          ),
          currentMessage
        ]
      };
      if (isObjectLike(data.params)) {
        Object.assign(params, data.params as Record<string, unknown>);
      }

      // If chat workflow, add legacy params — matches Python's ChatWorkflowMessageProcessor
      if (workflow.run_mode === "chat") {
        const legacyChatInput = chatHistorySerialized.map((m) => ({
          role: m.role,
          content: extractTextContent(m.content),
          created_at: m.created_at
        }));
        params["chat_input"] = legacyChatInput;
        if (messagesInputName !== "messages") {
          params["messages"] = legacyChatInput;
        }
      }

      // Create processing context
      const context = createRuntimeContext({
        jobId,
        workflowId,
        projectId: chatProjectId,
        userId,
        workspace: turnFolder.workspace,
        assetOutputMode: this.session.mode === "text" ? "data_uri" : "temp_url",
        modelInterfaces: this.store
      });

      context.runTraceContext = getRunTraceScope() ?? null;

      // Expose executor/node-type resolution for sub-workflow nodes
      context.setResolveExecutor((node) => this.session.resolveExecutor(node));
      if (this.session.resolveNodeType) {
        const resolverObj = isFunctionValue(this.session.resolveNodeType)
          ? { resolveNodeType: this.session.resolveNodeType }
          : this.session.resolveNodeType;
        context.setResolveNodeType(
          (nodeType) =>
            resolverObj.resolveNodeType(nodeType) as Promise<{
              nodeType: string;
              propertyTypes?: Record<string, string>;
              outputs?: Record<string, string>;
              supportsDynamicInputs?: boolean;
              descriptorDefaults?: Record<string, unknown>;
            } | null>
        );
      }

      // The run keeps no history row on a store without jobs.
      const keepsJobs = await this.createJobRow(userId, {
        id: jobId,
        workflow_id: workflowId,
        status: "running",
        params,
        graph
      });
      // A run trace names its job row, so a run without one keeps no trace.
      if (keepsJobs) await registerWorkflowRunTrace(context, { jobId, workflowId, store: this.store });

      // Create and run workflow (A5: via the ExecutionSession facade — see
      // the identical note in `startJobInner`).
      const session = await ExecutionSession.create({
        graph: toRawGraphInput(graph),
        resolveExecutor: (node) =>
          this.session.resolveExecutor(
            node as { id: string; type: string; [key: string]: unknown }
          ),
        bridgeFactory: async () => null,
        jobLifecycleBridge: this.session.pythonBridge ?? null,
        jobId,
        workflowId,
        context,
        params,
        validateNode: this.session.validateNode
      });

      const active: ActiveJob = {
        jobId,
        workflowId,
        context,
        session,
        graph,
        finished: false,
        status: "running",
        requireTerminalResult: false,
        executionOptions: { ...DEFAULT_RUN_JOB_EXECUTION_OPTIONS },
        timings: {
          acceptedAt: performance.now(),
          queueMs: 0,
          graphLoadedMs: 0,
          graphHydratedMs: 0,
          preRunMs: 0,
          persistenceMs: 0,
          kernelStartedAt: performance.now()
        }
      };
      this.deps.jobs.registerJob(jobId, active);

      // The run already started inside `ExecutionSession.create()` above.
      const executePromise = session.result;

      // Stream events, collect output_update results
      const result: Record<string, unknown> = {};
      await this.session.send({
        type: "job_update",
        status: "running",
        job_id: jobId,
        workflow_id: workflowId
      });

      let finalOutputs: Record<string, unknown[]> = {};
      const executionSettled = executePromise
        .then((r) => {
          active.status = r.status;
          active.error = r.error;
          finalOutputs = r.outputs ?? {};
        })
        .catch((err) => {
          active.status = "failed";
          active.error = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          active.finished = true;
        });
      const waitForActivity = createRelayActivityWaiter(
        active.context,
        executionSettled,
        signal
      );

      const nodeTypes = new Map<string, string>();
      const graphNodes = graph.nodes ?? [];
      for (const n of graphNodes) {
        if (n.id) {
          nodeTypes.set(String(n.id), isString(n.type) ? n.type : "");
        }
      }

      // A chat Stop / superseding message bumps chatRequestSeq. Unlike the
      // other chat handlers this one owns a workflow runner, so cancel it and
      // stop streaming when our turn is no longer current — otherwise the run
      // completes and delivers an assistant message after the user stopped.
      const superseded = (): boolean =>
        requestSeq !== undefined && requestSeq !== this.chatRequestSeq;

      // Cancel the moment Stop fires rather than waiting for the streaming loop
      // below to come back around — the run may be parked inside a long node.
      const onAbort = (): void => {
        try {
          active.session.cancel();
        } catch {
          // best-effort cancel
        }
      };
      if (signal?.aborted) {
        onAbort();
      } else if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
        releaseAbortListener = () =>
          signal.removeEventListener("abort", onAbort);
      }

      while (!active.finished || active.context.hasMessages()) {
        if (superseded()) {
          try {
            active.session.cancel();
          } catch {
            // best-effort cancel
          }
          active.status = "cancelled";
          try {
            if (keepsJobs) {
              await this.updateJobRow(userId, jobId, {
                status: "cancelled",
                finished_at: new Date().toISOString()
              });
            }
          } catch (err) {
            this.session.logError(
              "workflow chat cancellation persistence failed",
              err
            );
          }
          this.deps.jobs.dropJob(jobId);
          return;
        }
        while (active.context.hasMessages()) {
          const msg = active.context.popMessage();
          if (!msg) break;
          const outbound: Record<string, unknown> = drainMergedStreamFrames(
            { ...msg },
            active.context
          );
          outbound.job_id ??= jobId;
          outbound.workflow_id ??= workflowId;

          // Every message, not just node updates: a `prediction` is where
          // ledger-priced generation spend (Replicate, Gemini, OpenAI, …)
          // reports itself.
          this.deps.jobs.handleNodeProviderCost(active, outbound);

          if (
            outbound.type === "node_update" ||
            outbound.type === "output_update"
          ) {
            const nodeId = String(outbound.node_id ?? "");
            const nodeType = nodeTypes.get(nodeId) ?? "";

            // Capture output_update values for the response message
            if (outbound.type === "output_update") {
              if (nodeType.includes("Output")) {
                const nodeName = isString(outbound.node_name)
                  ? outbound.node_name
                  : nodeType;
                result[nodeName] = outbound.value;
              } else {
                continue; // Skip non-output node output_updates
              }
            }
          }

          await this.session.send(outbound);
        }
        if (!active.finished) {
          await waitForActivity();
        }
      }

      // Collect any outputs from the runner result — only Output-type nodes
      // The kernel considers all leaf nodes as "output nodes", but for the
      // response message we only want nodes whose type includes "Output"
      // (matching Python's WorkflowMessageProcessor behavior).
      for (const [nodeType, values] of Object.entries(finalOutputs)) {
        if (!nodeType.includes("Output")) continue;
        if (!result[nodeType] && Array.isArray(values) && values.length > 0) {
          result[nodeType] = values.length === 1 ? values[0] : values;
        }
      }

      // Send terminal job_update if not already sent
      await this.session.send({
        type: "job_update",
        status: active.status,
        job_id: jobId,
        workflow_id: workflowId,
        error: active.error,
        result: { outputs: finalOutputs }
      });

      // Persist final job status
      try {
        if (keepsJobs) {
          const cost = this.deps.jobs.runMeasuredCost(active);
          // Don't overwrite a cancelled row (DB-only tRPC cancel) when the
          // in-flight run finishes — keep the cancellation authoritative.
          const settled = await this.updateJobRow(userId, jobId, {
            ...settledJobColumns(active.status, active.error),
            cost
          });
          if (!settled.ok && settled.error === "conflict") {
            await this.store.updateJob?.({ userId, id: jobId, set: { cost } });
          }
        }
      } catch (error) {
        this.session.logError("workflow job persistence (final) failed", error);
      }

      // Create response message from workflow outputs — matches Python's _create_response_message
      const responseContent = createWorkflowResponseContent(result);
      const responseMsg = {
        type: "message",
        role: "assistant",
        content: responseContent,
        thread_id: threadId,
        workflow_id: workflowId,
        provider: providerId,
        model,
        job_id: jobId
      } satisfies Record<string, unknown>;
      await this.saveMessageToDb(responseMsg);
      await this.session.send(responseMsg);

      // Signal completion — done chunk with job_id + workflow_id
      await this.session.send({
        type: "chunk",
        content: "",
        done: true,
        job_id: jobId,
        workflow_id: workflowId,
        thread_id: threadId
      });

      log.debug("Workflow message complete", { threadId, workflowId, jobId });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const scope = getRunTraceScope();
      if (scope) {
        trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR });
        await this.settleFailedTrace(userId, scope, errMsg);
      }
      log.error("Workflow message error", {
        threadId,
        workflowId,
        error: errMsg
      });

      await this.session.send({
        type: "error",
        message: `Error processing workflow: ${errMsg}`,
        job_id: jobId,
        workflow_id: workflowId,
        thread_id: threadId
      });

      // Send done chunk even on error — matches Python
      await this.session.send({
        type: "chunk",
        content: "",
        done: true,
        job_id: jobId,
        workflow_id: workflowId,
        thread_id: threadId
      });
    } finally {
      releaseAbortListener?.();
      // Always release the concurrency slot and drain the queue, even if
      // streaming/persist/sendMessage threw above. Otherwise a mid-stream
      // socket-write failure would orphan the ActiveJob and permanently shrink
      // the MAX_CONCURRENT_JOBS cap (run_job then queues forever).
      this.deps.jobs.releaseJob(jobId);
    }
  }

  /**
   * If `event` is a tool_call_update, also emit a synthetic assistant message
   * whose `tool_calls` array contains this call. The chat UI renders a
   * persistent ToolCallCard from messages with tool_calls; tool_call_update
   * by itself only drives transient "now running" state. We skip events that
   * already carry `agent_execution_id` because those are routed to
   * ExecutionTree via the agent_execution path.
   */
  private async emitSyntheticToolCallCard(
    event: Record<string, unknown>
  ): Promise<void> {
    if (event["type"] !== "tool_call_update") return;
    const toolCallId = event["tool_call_id"];
    const name = event["name"];
    if (!isString(toolCallId) || !isString(name)) return;
    if (!toolCallId || !name) return;
    const args = isObjectLike(event["args"])
      ? (event["args"] as Record<string, unknown>)
      : {};
    const message = isString(event["message"]) ? event["message"] : null;
    await this.session.send({
      type: "message",
      role: "assistant",
      content: null,
      tool_calls: [
        {
          id: toolCallId,
          name,
          args,
          message,
          result: null
        }
      ],
      parent_tool_call_id: event["parent_tool_call_id"] ?? null,
      subtask_depth: event["subtask_depth"] ?? null,
      thread_id: event["thread_id"] ?? null,
      workflow_id: event["workflow_id"] ?? null
    });
  }
}
