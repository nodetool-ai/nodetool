/**
 * `@nodetool-ai/execution/service` — workflow execution as a service.
 *
 * Everything the HTTP surface does *except* parse a Request and write a
 * Response: running a saved workflow (plain, debug, or interactive), the
 * in-memory escalation-session registry those interactive runs park in, the
 * kernel runner every app simulation shares, and the app-debug engine.
 *
 * The websocket package keeps the Fastify routes and calls this. So do the
 * agent tools — an agent runs a workflow in-process, never over HTTP.
 */

export {
  debugSessions,
  DebugSession,
  InteractiveEscalationHandle,
  TooManyDebugSessionsError,
  INTERACTIVE_DECISION_TIMEOUT_MS,
  SESSION_MAX_LIFETIME_MS,
  CANCEL_SETTLE_TIMEOUT_MS,
  MAX_LIVE_SESSIONS_PER_USER
} from "./debug-sessions.js";
export type {
  CreateDebugSessionOptions,
  DebugSessionEvent,
  ParkedEscalation
} from "./debug-sessions.js";

export {
  PROJECT_FOLDER_NOT_FOUND,
  nodetoolDirFromRow,
  resolveProjectWorkspace,
  workspaceFromRow,
  setWorkspaceCloudStorage,
  setWorkspaceChangeNotifier,
  usesCloudWorkspaces,
  buildWorkspaceExecutionContext
} from "./workflow-workspace.js";
export type {
  ProjectWorkspaceResolution,
  WorkspaceFileChange
} from "./workflow-workspace.js";

export {
  PROJECT_MANIFEST_FILE,
  PROJECT_MANIFEST_PATH,
  PROJECTS_DIR_SETTING,
  ProjectFolderError,
  checkProjectsDir,
  configuredProjectsDir,
  describeProjectFolder,
  ensurePersonalProject,
  ensureProjectFolder,
  isFolderMarkedCreated,
  isLocalDeployment,
  markFolderCreated,
  migrateProjectFolders,
  projectFolderName,
  projectManifest,
  readProjectManifest,
  removeProjectManifest,
  unmarkFolderCreated,
  writeProjectManifest
} from "./project-folder.js";
export type {
  FolderCreatedMark,
  ProjectFolderInfo,
  ProjectFolderMigrationReport,
  ProjectManifest
} from "./project-folder.js";

export { createAppServerRunner } from "./app-run-server.js";
export {
  cancelActiveRuns,
  isActiveRun,
  registerActiveRun
} from "./active-runs.js";
export type { AppServerRunnerOptions } from "./app-run-server.js";

export {
  runWorkflow,
  peekDebugSession,
  submitEscalationVerdict,
  cancelDebugSession,
  buildWorkflowRunPayload,
  debugSessionEventPayload,
  boundedRunOption,
  persistableOutputs,
  withoutInlineAssetBytes,
  modelSelectionErrors,
  graphNodeTitle,
  MAX_INTERACTIVE_DECISIONS,
  MAX_INTERACTIVE_RETRIES_PER_NODE,
  MAX_INTERACTIVE_DECISION_TIMEOUT_MS
} from "./workflow-run.js";
export type {
  PartialRunReport,
  RunGeneration,
  RunModelCatalogs,
  RunWorkflowOptions,
  RunWorkflowOutcome,
  WorkflowRunEnvironment
} from "./workflow-run.js";

export {
  runApplicationDebug,
  AppServiceError
} from "./app-debug-service.js";
export type { AppDebugDeps, AppDebugRequest } from "./app-debug-service.js";

export { executeAppOperation } from "./app-operation.js";
export type { ExecuteAppOperationOptions, AppOperationOutcome } from "./app-operation.js";

export {
  registerContextRunTrace, registerAppRunTrace, registerWorkflowRunTrace,
  registerChatRunTrace, withRegisteredRunTrace, settleRegisteredRunTrace,
  associateTraceMessage, openAppRunTrace
} from "./run-trace-lifecycle.js";
export type { RegisterTraceInput, RunTraceStore } from "./run-trace-lifecycle.js";
export { runTraceModelInterfaces } from "./run-trace-model-interfaces.js";
export type { RunTraceModelInterfaces } from "./run-trace-model-interfaces.js";
