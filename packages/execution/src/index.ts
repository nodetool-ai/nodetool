/**
 * @nodetool-ai/execution – Public API
 */
export { ExecutionSession } from "./session.js";
export { findMissingPacks } from "./missing-packs.js";
export type { MissingPackLookupOptions } from "./missing-packs.js";
export {
  DurableGenerationLifecycle,
  createDurableGenerationLifecycle,
  createFalGenerationLifecycleHooks,
  withGenerationAdmission
} from "./generation-lifecycle.js";
export {
  DurableGenerationRecoveryWorker,
  UNRESOLVED_ATTEMPT_DEADLINE_MS,
  UNRESOLVED_ATTEMPT_MAX_BACKOFF_MS
} from "./generation-recovery-worker.js";
export {
  decodeFalOutputs,
  deterministicFalStorageKey,
  type FalOutputDescriptor
} from "./fal-output-decoder.js";
export type {
  DurableGenerationRecoveryOptions,
  DurableRecoveryProvider,
  DurableRecoveryRunResult,
  DurableRecoverySubmission,
  RecoveryAttempt,
  RecoveryOutputInput
} from "./generation-recovery-worker.js";
export type {
  DurableGenerationAcceptance,
  GenerationAdmission,
  GenerationLeaseWindow,
  FalGenerationLifecycleHooksOptions
} from "./generation-lifecycle.js";
export {
  drizzleGenerationRecords,
  type DrizzleGenerationRecords
} from "./generation-store.js";
export { modelsWebhookInbox } from "./generation-webhook-inbox.js";
export {
  attachAppRunGenerationOutputs,
  attachLegacyAppRunGeneration,
  modelsAppRunHooks
} from "./app-run-generation.js";
export { normalizeGraph, toRawGraphInput } from "./normalize-graph.js";
export {
  assertPreflight,
  collectPreflightIssues,
  ExecutionPreflightError,
  formatPreflightDetail,
  isExecutionPreflightError,
  modelSelectionErrors,
  providerConfigurationChecker,
  unconfiguredProviderErrors,
  unsetModelErrors,
  withRunParams,
  RUNTIME_CATALOGS
} from "./preflight.js";
export type {
  CredentialResolver,
  ExecutionPreflightIssue,
  NodeModelValidator,
  PreflightIssueKind,
  PreflightOptions,
  ProviderConfigurationChecker,
  RunModelCatalogs
} from "./preflight.js";
export { DEFAULT_MESSAGE_BUFFER_LIMIT } from "./message-stream.js";
export {
  attachRunCostLedger,
  isUnitBilledCapability,
  nodeTypeLookup,
  priceGeneration,
  recordFromMessage,
  recordGenerationSpend,
  recordNodeProviderCost,
  videoMegapixels
} from "./cost-ledger.js";
export type {
  CostLedgerSource,
  RunCostLedgerHandle,
  GenerationSpend,
  NodeCostSpend,
  PricedGeneration,
  RunCostLedgerOptions
} from "./cost-ledger.js";
export {
  createTrackerState,
  drainReconcileQueue,
  generationsForNode,
  linkGenerationAssets,
  reconcileGeneration,
  reconcileRow,
  resetGenerationTrackerState,
  startGenerationReconcileWorker,
  sweepInterruptedGenerations,
  trackPredictionMessage
} from "./generation-tracker.js";
export type {
  GenerationTrackerState,
  ReconcileOutcome,
  ReconcileSecretResolver
} from "./generation-tracker.js";
export {
  INTERVENTION_MARK,
  formatInterventionLine,
  formatSupervisedSummary,
  summarizeInterventions
} from "./supervisor.js";
export type { SupervisedRunSummary } from "./supervisor.js";
export type {
  BridgeFactory,
  Edge,
  ExecutionLimits,
  ExecutionSessionOptions,
  JobPersistenceHook,
  NodeDescriptor,
  ProcessingMessage,
  RawGraphInput,
  RunResult,
  SupervisorHandle
} from "./types.js";
export type { NodeTypeResolver, ResolvedNodeType } from "@nodetool-ai/kernel";

// Debug surface: one execution-summary vocabulary + triage for every host that
// reports on a run (CLI harness, HTTP debug endpoint, agent tools).
export { collectExecutionSummary, previewValue } from "./debug/collector.js";
export {
  buildRunVerdict,
  collectInterventionWarnings,
  collectRunIssues,
  describeErrors
} from "./debug/verdict.js";
export type {
  DebugError,
  DebugGraph,
  DebugTargetInfo,
  DebugVerdict,
  EdgeDebug,
  ExecutionSummary,
  LlmCallDebug,
  LogEntry,
  NodeDebug,
  NodeOutput,
  RunVerdict,
  ServerRunReport,
  TraceSummary
} from "./debug/types.js";

// App-debug surface: one headless simulation of a mini app for every host that
// reports on one (CLI `app debug`, the agent build loop, the server).
export { simulateApp, defaultInteractions } from "./app-debug/index.js";
export type {
  AppServerRunInput,
  AppServerRunOutcome,
  AppSimulationDeps
} from "./app-debug/simulate.js";
export type * from "./app-debug/types.js";

export { ensureRunTraceTelemetry, subscribeRunTraceUpdates } from "./run-trace-store.js";
export type { RunTraceUpdateListener } from "./run-trace-store.js";
export {
  registerContextRunTrace, registerAppRunTrace, registerWorkflowRunTrace,
  registerChatRunTrace, withRegisteredRunTrace, settleRegisteredRunTrace,
  associateTraceMessage, openAppRunTrace
} from "./service/run-trace-lifecycle.js";
export type { RegisterTraceInput, RunTraceStore } from "./service/run-trace-lifecycle.js";
export { runTraceModelInterfaces } from "./service/run-trace-model-interfaces.js";
export type { RunTraceModelInterfaces } from "./service/run-trace-model-interfaces.js";
export { listRuns, getRun, getRunTrace, getRunLogs, awaitRun, readRunUpdates, findRunForSource, RunsError } from "./runs.js";
export { ingestBrowserRunSpans } from "./browser-run-spans.js";
export { startBrowserAppRun, getBrowserAppRunRoot, finishBrowserAppRunTrace } from "./browser-app-run.js";
