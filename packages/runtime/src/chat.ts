/**
 * Guest-safe chat and agent-loop runtime surface (`@nodetool-ai/runtime/chat`).
 *
 * Exposes the runtime helpers used by chat turns and CodeAct without pulling
 * in the full provider registry, `ProcessingContext`, Python bridges, or
 * Node-only executors.
 */

export {
  ACTIVE_MODEL_CONTEXT_KEY,
  mediaResolverFor,
  type ActiveModelSelection
} from "./active-model.js";
export {
  BaseProvider,
  estimatePromptTokens,
  splitToolResultImages
} from "./providers/base-provider.js";
export type { ProviderCapability } from "./providers/base-provider.js";
export { DIRECT_TOOL_NAMES } from "./providers/core-tools.js";
export * from "./providers/types.js";
export { isChunk } from "@nodetool-ai/protocol";
export {
  CostCappedTurnBudget,
  CompositeTurnBudget,
  createRunBudget,
  createDeadline,
  createSemaphore,
  createCounter,
  isRunBudget,
  budgetFromContext,
  RUN_BUDGET_CONTEXT_KEY,
  BUDGET_EXHAUSTION_KINDS,
  TURN_REFUSALS,
  type TurnBudget,
  type TurnReservation,
  type TurnReservationHandle,
  type CostCappedTurnBudgetOptions,
  type CompositeTurnBudgetOptions,
  type CreateRunBudgetOptions,
  type RunBudget,
  type RunTurnBudget,
  type BudgetExhaustion,
  type BudgetExhaustionKind,
  type TurnRefusal,
  type Deadline,
  type Semaphore,
  type Release,
  type Counter
} from "./turn-budget.js";
export {
  generationRegistry,
  generationDeliveryOf,
  type GenerationOutcome,
  type GenerationDelivery,
  type CompletedGeneration
} from "./generation-registry.js";
export {
  getProcessSandboxModuleCatalog,
  refuseSandboxDelivery,
  setProcessSandboxModuleCatalog,
  type SandboxModuleCatalog
} from "./sandbox-module-catalog.js";
export {
  getRunTraceScope,
  markTraceContentTruncated,
  suppressRunTraceContent,
  type RunTraceScope
} from "./run-trace-scope.js";
export { stringifyTraceContent } from "./run-trace-serialization.js";
export { getTracer } from "./telemetry.js";
export {
  withAgentSpan,
  withAgentSpanGen,
  withSpan,
  withSpanGen,
  withTaskSpan,
  setLastUsage,
  consumeLastUsage,
  peekLastUsage,
  createUsageSlot,
  type AgentSpanKind,
  type LlmUsage,
  type TaskKind
} from "./tracing-helpers.js";
export {
  RecoverableNodeError,
  isRecoverableNodeError
} from "./recoverable-node-error.js";
export {
  AgentMemory,
  memoryKeys,
  type MemoryEntry,
  type MemoryFilter,
  type MemoryKind,
  type MemoryListener
} from "./agent-memory.js";
export { packContext, type PackedContext } from "./context-packer.js";
export {
  countTokens,
  truncateToTokens,
  estimateMessageTokens,
  withEstimateMargin,
  ESTIMATE_SAFETY_MARGIN
} from "./token-counter.js";
export {
  APPROVAL_DECISIONS,
  PERMISSION_GATE_CONTEXT_KEY,
  decidePermission,
  grantsStandingApproval,
  headlessDenialReason,
  headlessGate,
  isApprovingDecision,
  isPreapproved,
  type ApprovalDecision,
  type ApprovalRequest,
  type PermissionCategory,
  type PermissionDecision,
  type PermissionGateAction,
  type PermissionGateClock,
  type PermissionGateOptions,
  type PermissionGateVerdict,
  type PermissionMode,
  type RequestApproval
} from "./permission-gate.js";
export {
  ensureRunFile,
  runWorkspaceIsProjectFolder,
  saveRunFileAsset,
  type RunFileAssetContext,
  type SavedRunFile
} from "./run-file-asset.js";
export {
  loadMediaRefBytes,
  type MediaRefValue,
  type MediaRefContext,
  type MediaRefByteOptions
} from "./media-ref-bytes.js";
export { mapPromptAssetsToInputs } from "./prompt-asset-refs.js";
export { encodeRawRgbaToPng } from "./image-codec.js";
export { loadCanvas } from "./canvas-codec.js";
export { assertLocalPathIsOwn } from "./workspace.js";
export {
  parseWithTypeCoercion,
  zodToJsonSchema
} from "@nodetool-ai/protocol/zod-schema";
