/**
 * @nodetool-ai/models – Database models and query utilities.
 *
 * Public API surface for the models package. Re-exports everything
 * consumers need to define, query and persist data models.
 */

// ── Database Connection ─────────────────────────────────────────────
export {
  initDb,
  initDaemonDb,
  callDaemon,
  consumeCommittedDaemonTxEvent,
  enqueueDaemonTxEvent,
  initReadOnlyDb,
  initWritableDb,
  isDaemonDb,
  isHeldNotificationCommittedOnDaemon,
  isSqliteBusyError,
  isSqliteUniqueError,
  modelChangeToDaemonWriteEvent,
  initPostgresDb,
  initTestDb,
  migrateSqliteDb,
  initMigratedDb,
  executeRaw,
  executeRawQuery,
  executeRawWrite,
  getPortableDb,
  inTransaction,
  withHeldEffects,
  withSavepoint,
  withTransaction,
  type HeldNotification,
  type TransactionOptions,
  getDb,
  getDatabase,
  getDbType,
  getPostgresClient,
  getRawDb,
  openSqliteFile,
  pingDb,
  closeDb,
  setTestDatabaseConnection
} from "./db.js";
export type {
  DbDialect,
  DatabaseConnection,
  DaemonCloseableSqlClient,
  DaemonSqlClient,
  DaemonSqlDatabase,
  DaemonSqlSavepointAction,
  DaemonSqlValue,
  DaemonSqliteDatabase,
  DaemonWriteEvent,
  DaemonWriteEventRevision,
  InitDaemonDbOptions,
  RawWriteResult
} from "./db.js";

// ── Drizzle Schema (SQLite — default) ──────────────────────────────
export {
  workflows,
  jobs,
  messages,
  threads,
  memories,
  assets,
  secrets,
  workspaces,
  workflowVersions,
  oauthCredentials,
  mcpConnections,
  predictions,
  generationAttempts,
  generationWebhookDeliveries,
  generationOutputs,
  generationAttachments,
  projects,
  runEvents,
  teamTasks,
  appSettings,
  timelineSequences,
  timelineSequenceVersions,
  imageDocuments,
  imageDocumentVersions,
  workerProfiles,
  workerInstances,
  triggerInputs,
  runInboxMessages,
  triggerRegistrations,
  externalIdentities,
  userEvents,
  analyticsEvents,
  analyticsDaily,
  applications,
  games,
  scripts,
  jsScripts,
  documentMutations,
  documentUndoEntries,
  documentRevisionDeltas,
  searchItems,
  searchChunks,
  searchLeases
} from "./schema/index.js";

// ── Drizzle Schema (PostgreSQL) ─────────────────────────────────────
export * as pgSchema from "./schema-pg/index.js";

// ── Base Model ───────────────────────────────────────────────────────
export {
  DBModel,
  ModelObserver,
  ModelChangeEvent,
  createStableUuid,
  createTimeOrderedUuid,
  computeEtag,
  nextUpdatedAtAfter
} from "./base-model.js";
export { AmbiguousResourceIdError } from "@nodetool-ai/models-core";
export type {
  ModelObserverCallback,
  ModelChangeMeta,
  DrizzleTable
} from "./base-model.js";

// ── Domain Models ────────────────────────────────────────────────────
export { Job } from "./job.js";
export type { JobStatus } from "./job.js";
export {
  GenerationAttempt,
  GenerationWebhookDelivery,
  GenerationOutput,
  GenerationAttachment
} from "./durable-generation.js";
export { deriveGenerationStatus } from "./durable-generation.js";
export type {
  DurablePublicGenerationStatus,
  DurableSubmissionStatus,
  DurableProviderStatus,
  DurableOutputStatus,
  DurableAttachmentStatus,
  DurableGenerationTransition,
  GenerationAttemptObservation,
  GenerationOutputSaveState,
  GenerationAttachmentTransition,
  GenerationAttemptLeaseFence
} from "./durable-generation.js";
export { DurableGenerationIdempotencyConflictError } from "./prediction.js";
export type {
  DurableGenerationInput,
  DurableAcceptance
} from "./prediction.js";

export {
  DEFAULT_STORAGE_RETENTION_POLICY,
  getStorageStatus,
  cleanupStorage,
  compactStorage
} from "./storage-maintenance.js";
export type {
  StorageRetentionPolicy,
  StorageCleanupPreview,
  StorageStatus,
  StorageCleanupResult
} from "./storage-maintenance.js";

// ── Personal data: Art. 17 erasure and Art. 20 portability ───────────
export {
  PERSONAL_DATA_REGISTRY,
  WITHHELD_VALUE,
  isActionable
} from "./personal-data-registry.js";
export type {
  PersonalDataDisposition,
  PersonalDataEntry,
  PersonalDataReach
} from "./personal-data-registry.js";
export {
  ERASURE_HANDLED_TABLES,
  ERASURE_STEPS,
  EXPORT_HANDLERS,
  erasePersonalData,
  exportPersonalData
} from "./personal-data.js";
export type {
  ErasureObjectStore,
  ErasureOptions,
  ErasureReport,
  PersonalDataExport,
  PersonalDataExportOptions,
  PersonalDataExportTable,
  TableErasureReport
} from "./personal-data.js";

export { Workflow, setWorkflowFileSync, workflowFileLeftBy } from "./workflow.js";
export {
  DocumentFileMoveError,
  getFolderLockOps,
  setDefaultFolderLockOps,
  withFolderLockOps
} from "./document-file-sync.js";
export type {
  DocumentFileLocation,
  DocumentFileRow,
  DocumentFileSync,
  FolderLockHandle,
  FolderLockOps
} from "./document-file-sync.js";
export type {
  AccessLevel,
  WorkflowGraph,
  WorkflowSummary,
  WorkflowUpdateFields
} from "./workflow.js";

export { WorkflowVersion } from "./workflow-version.js";
export type { KeepRevision } from "./kept-revision.js";
export {
  WorkflowCollaborator,
  isCollaboratorRole,
  type CollaboratorRole
} from "./workflow-collaborator.js";
export {
  WorkflowShare,
  applyShareOptions,
  type ShareRole,
  type ShareOptions
} from "./workflow-share.js";
export {
  DocumentCollaborator,
  DocumentShare,
  SHARED_DOCUMENT_TYPES,
  isSharedDocumentType,
  removeDocumentSharing,
  type SharedDocumentType
} from "./document-sharing.js";
export { ShareRoleLimit } from "./share-role-limit.js";
export {
  DocumentRefs,
  type DocumentRefScopeValue,
  type DocumentRefSetFiles,
  type DocumentRefSetRow
} from "./document-refs.js";
export {
  DocumentMutations,
  DOCUMENT_MUTATION_LIMIT,
  LIVE_DOCUMENT_MUTATION_LIMIT,
  DOCUMENT_MUTATION_MAX_AGE_MS,
  canonicalLiveDocumentKind,
  removeDocumentLiveHistory,
  removeDocumentLiveState,
  removeAssetLiveHistory,
  recordLegacySaveInTx,
  setLiveHistoryRemovedListener,
  addLiveHistoryRemovedListener,
  notifyLiveHistoryRemoved,
  type DocumentMutationResult,
  type LiveHistoryRemovedListener
} from "./document-mutations.js";
export {
  lockAssetReferencesForDelete,
  lockAssetReferencesShared,
  lockAssetRowForUpdate,
  lockDocumentRow,
  syncCommittedDocumentFile
} from "./committed-document.js";
export {
  getUserSharing,
  listPublicWorkflows,
  type UserSharing
} from "./sharing-admin.js";

export {
  Asset,
  moveTargetOf,
  saveAssetInProject,
  setAssetFileMover
} from "./asset.js";
export type {
  AssetRow,
  AssetInsert,
  AssetBatchUpdate,
  AssetBatchMutation,
  AssetBatchMutationResult,
  AssetFileMove,
  AssetFileMover,
  AssetFilePlacement
} from "./asset.js";
export { entityFromAsset } from "./entity.js";

export {
  Message,
  COMPACTION_EVENT_TYPE,
  compactionMessageContent,
  isCompactionMessage,
  turnContextText,
  type MessageFork,
  type TurnContextSection
} from "./message.js";

export { Thread, type ThreadKind } from "./thread.js";

export { Memory, memorySearchTerms } from "./memory.js";
export type {
  MemoryKind,
  MemoryResource,
  MemoryListOptions
} from "./memory.js";

export { Secret } from "./secret.js";
export {
  getSecret,
  getSecretWithSource,
  getSecrets,
  getSecretRequired,
  hasSecret,
  getSecretSync,
  clearSecretCache,
  clearAllSecretCache,
  credentialSource
} from "./secret-helper.js";
export type {
  CredentialSource,
  ResolvedSecretWithSource
} from "./secret-helper.js";
export {
  userSettingCatalog,
  refusedHostSettingKeys,
  isOperatorOnlySetting,
  hostSettingsRefusalMessage
} from "./host-settings.js";
export {
  isOnePasswordReference,
  parseOnePasswordReference,
  resolveOnePasswordReference,
  resolveUserSecretValue,
  userReferencesAllowed,
  clearOnePasswordCache,
  onePasswordAccount,
  onePasswordBackend,
  onePasswordBrowser,
  buildOnePasswordReference,
  ONEPASSWORD_ACCOUNT_KEY
} from "./onepassword.js";
export type {
  OnePasswordReference,
  OnePasswordBackendName,
  OnePasswordFieldOption
} from "./onepassword.js";

export { Setting } from "./setting.js";

export {
  createWorkerProfile,
  getWorkerProfile,
  listWorkerProfiles,
  updateWorkerProfile,
  deleteWorkerProfile
} from "./worker-profiles.js";
export type {
  WorkerProfile,
  WorkerTarget,
  TokenPolicy,
  CreateWorkerProfileInput,
  WorkerProfilePatch
} from "./worker-profiles.js";

export {
  createWorkerInstance,
  getWorkerInstance,
  listWorkerInstances,
  updateWorkerInstance,
  touchWorkerInstance,
  deleteWorkerInstance
} from "./worker-instances.js";
export type {
  WorkerInstance,
  WorkerStatus,
  CreateWorkerInstanceInput,
  WorkerInstancePatch,
  ListWorkerInstancesOptions
} from "./worker-instances.js";

export {
  TimelineSequence,
  TimelineSequenceConflictError,
  setTimelineFileSync,
  timelineDocumentDurationMs
} from "./timeline-sequence.js";
export type {
  TimelineDocument,
  TimelineSequenceMutationResult,
  TimelineSequenceSummary
} from "./timeline-sequence.js";

export { TimelineSequenceVersion } from "./timeline-sequence-version.js";
export type { TimelineSequenceSaveType } from "./timeline-sequence-version.js";

export {
  ImageDocument,
  ImageDocumentConflictError,
  setImageDocumentFileSync
} from "./image-document.js";
export { ImageDocumentVersion } from "./image-document-version.js";
export type { ImageDocumentSaveType } from "./image-document-version.js";
export {
  Storyboard,
  StoryboardConflictError,
  emptyStoryboardDocument,
  setStoryboardFileSync
} from "./storyboard.js";
export type {
  StoryboardDocument,
  StoryboardResponse,
  StoryboardSummary
} from "./storyboard.js";
export {
  Application,
  ApplicationConflictError,
  ApplicationIdInUseError,
  InvalidApplicationIdError,
  normalizeApplicationId,
  isApplicationId,
  deriveCapabilities,
  publishApplication,
  listApplicationVersions,
  releasedApplicationVersion,
  releasedApplicationRelease,
  applicationReleaseVersion,
  releaseApplicationVersion,
  setApplicationFileSync
} from "./application.js";
export type {
  ApplicationCapabilities,
  ApplicationReleaseResponse,
  ApplicationResponse,
  ApplicationVersionResponse,
  PinnedWorkflow
} from "./application.js";
export {
  applicationUsage,
  checkApplicationBudget,
  getApplicationBudget,
  hasFiniteBudgetLimit,
  invocationBelongsToApplication,
  invocationIdInUse,
  listInvocations,
  periodStart,
  recordInvocation,
  reserveInvocation,
  setApplicationBudget,
  settleInvocation
} from "./application-budget.js";
export type {
  ApplicationBudget,
  ApplicationUsage,
  BudgetDecision,
  BudgetPeriod,
  InvocationRecord,
  Reservation,
  ReserveInput
} from "./application-budget.js";
export { ApplicationDeployment } from "./application-deployment.js";
export {
  Project,
  LOOSE_PROJECT_ID,
  PERSONAL_PROJECT_KIND,
  PERSONAL_PROJECT_NAME,
  setPersonalFolderProvider
} from "./project.js";
export type { PersonalMigrationReport, ProjectResponse } from "./project.js";
export {
  answeredProjectId,
  isLooseProjectId,
  personalProjectId,
  projectScopeCondition
} from "./project-scope.js";
export {
  listProjectDocuments,
  listProjectEntities,
  scriptStatus,
  spendCategory,
  storyboardStatus,
  storyboardThumbnails,
  summarizeProject,
  summarizeProjectDocumentPage,
  summarizeProjectList,
  summarizeSpend,
  timelineStatus
} from "./project-summary.js";
export type {
  CategorySpend,
  ProjectDocumentListEntry,
  ProjectDocumentPage,
  ProjectDocumentRef,
  ProjectEntitySummary,
  ProjectDocumentStatus,
  ProjectDocumentSummary,
  ProjectDocumentType,
  ProjectSummaryDocumentType,
  ProjectSpend,
  ProjectSummary,
  ProjectThumbnail,
  ScriptStatus,
  SpendCategory,
  SpendRow,
  StoryboardStatus,
  TimelineStatus
} from "./project-summary.js";
export { listDocumentIndex } from "./document-index.js";
export {
  DOCUMENT_FILE_MISSING,
  documentFileOf,
  findDocumentByFile,
  listDocumentFiles
} from "./document-file-state.js";
export type {
  DocumentOfFile,
  FileDocumentType,
  ProjectDocumentFile
} from "./document-file-state.js";
export type {
  DocumentIndex,
  DocumentIndexEntry,
  DocumentIndexType,
  ProjectDocumentKind
} from "./document-index.js";
export {
  moveDocumentToProject,
  hasProjectDocumentDependents,
  reassignProjectDocuments
} from "./project-membership.js";
export type { ProjectMemberType } from "./project-membership.js";
export {
  PROJECT_ARCHIVE_TABLE_NAMES,
  PROJECT_ARCHIVE_TABLES,
  persistProjectArchive,
  projectArchiveColumns,
  projectArchivePrimaryKey,
  readProjectArchiveRecords,
  type ProjectArchiveRecords,
  type ProjectArchiveRow,
  type ProjectArchiveTableName
} from "./project-archive.js";
export {
  persistProjectCopy,
  type ProjectCopyAsset,
  type ProjectCopyDocument
} from "./project-copy.js";
export {
  Script,
  ScriptConflictError,
  emptyScriptDocument,
  countScriptLines,
  setScriptFileSync
} from "./script.js";
export {
  JsScript,
  JsScriptConflictError,
  setJsScriptFileSync
} from "./js-script.js";
export type { JsScriptResponse } from "./js-script.js";
export { Skill, SkillConflictError } from "./skill.js";
export type { SkillResponse, SkillListItem } from "./skill.js";
export { JsScriptVersion } from "./js-script-version.js";
export {
  TextDocumentVersion,
  TEXT_DOCUMENT_SAVE_TYPES,
  textDocumentContentHash,
  type TextDocumentSaveType
} from "./text-document-version.js";
export {
  documentAssetIdOf,
  documentReferencesInGraph,
  workflowsReferencingDocument
} from "./document-index.js";
export type {
  DocumentReference,
  DocumentReferencingWorkflow
} from "./document-index.js";
export type { JsScriptSaveType } from "./js-script-version.js";
export { createJsScriptResolver } from "./js-script-resolver.js";
export type {
  ScriptDocument,
  ScriptSetup,
  ScriptResponse,
  ScriptSection,
  ScriptLine,
  ScriptTake,
  ScriptSpeaker,
  VoiceBinding as ScriptVoiceBinding,
  ScriptCaptionWord
} from "./script.js";
export type {
  ImageDocumentData,
  ImageDocumentMutationResult,
  ImageDocumentResponse
} from "./image-document.js";

export { OAuthCredential } from "./oauth-credential.js";
export { resolveCodexAccessToken } from "./codex-token.js";
export {
  resolveMcpOAuthAccessToken,
  resetMcpOAuthTokenState
} from "./mcp-oauth-token.js";
export {
  GOOGLE_ACCESS_TOKEN_KEY,
  GOOGLE_CREDENTIAL_PROVIDER,
  resolveGoogleAccessToken,
  getGoogleGrantedScopes,
  storeGoogleCredential,
  deleteGoogleCredentials
} from "./google-token.js";

export {
  Prediction,
  MAX_RECONCILE_ATTEMPTS,
  TERMINAL_GENERATION_STATUSES
} from "./prediction.js";
export type {
  GenerationListFilter,
  AggregateResult,
  ProviderAggregateResult,
  ProjectSpendGroup,
  ModelAggregateResult,
  PredictionReconciliationPatch
} from "./prediction.js";

export { toGenerationRecord } from "./generation-record.js";
export { Workspace } from "./workspace.js";
export type { WorkspaceOrigin } from "./workspace.js";
export {
  Game,
  AmbiguousGameIdError,
  InvalidGameDocumentError,
  MissingGameDraftSourceError,
  gameDraftVersionPath,
  newGameDraftVersionId,
  parseGameDraftVersionInfo
} from "./game.js";

export { RunEvent } from "./run-event.js";
export type { EventType } from "./run-event.js";
export { TriggerInput } from "./trigger-input.js";
export { RunInboxMessage } from "./run-inbox-message.js";
export { TriggerRegistration } from "./trigger-registration.js";
export {
  AccessToken,
  isAccessToken,
  parseAccessToken,
  ACCESS_TOKEN_PREFIX
} from "./access-token.js";
export type {
  MintedAccessToken,
  CreateAccessTokenParams
} from "./access-token.js";
export { ExternalIdentity } from "./external-identity.js";
export type { ExternalIdentityRow, ExternalIdentityInsert } from "./external-identity.js";
export type { LinkExternalIdentityParams } from "./external-identity.js";
export {
  DEFAULT_USER_EVENT_RETENTION_DAYS,
  MAX_USER_EVENT_STRING_LENGTH,
  NEVER_PRUNED_USER_EVENT_TYPES,
  USER_EVENT_METADATA_ALLOWLIST,
  UserEventType,
  deleteUserEventsForUser,
  isNeverPrunedUserEventType,
  isUserEventType,
  listUserEvents,
  pruneUserEvents,
  recordUserEvent,
  sanitizeUserEventMetadata
} from "./user-event.js";
export {
  DEFAULT_ANALYTICS_RETENTION_DAYS,
  pruneAnalyticsEvents,
  recordAnalyticsDailyCount,
  recordAnalyticsEvents
} from "./analytics-event.js";
export type {
  AnalyticsDailyCountInput,
  AnalyticsEventInput
} from "./analytics-event.js";
export { createBugReport } from "./bug-report.js";
export type { BugReportRow, CreateBugReportInput } from "./bug-report.js";
export {
  DEFAULT_ERROR_TRACE_RETENTION_DAYS,
  MAX_ERROR_TRACE_INGEST_BATCH,
  formatErrorReport,
  getErrorTrace,
  ingestErrorTraces,
  listErrorTraces,
  listUnsyncedErrorTraces,
  markErrorTracesSynced,
  pruneErrorTraces,
  recordErrorTrace,
  summarizeErrorTraces
} from "./error-trace.js";
export type {
  ErrorTraceGroup,
  ErrorTraceOrigin,
  ErrorTraceRow,
  GetErrorTraceResult,
  ListErrorTracesOptions,
  RecordErrorTraceInput
} from "./error-trace.js";
export {
  ERROR_TRACE_CONTEXT_KEYS,
  ERROR_TRACE_SEVERITIES,
  ERROR_TRACE_SOURCES,
  collectSecretValues,
  describeThrown,
  errorTraceFingerprint,
  isErrorTraceSeverity,
  isErrorTraceSource,
  redactErrorText,
  redactErrorTrace,
  sanitizeErrorTraceContext
} from "./error-trace-redaction.js";
export type {
  ErrorTraceContext,
  ErrorTraceInput,
  ErrorTraceSeverity,
  ErrorTraceSource,
  RedactedErrorTrace
} from "./error-trace-redaction.js";
export type {
  ListUserEventsOptions,
  RecordUserEventInput,
  UserEventMetadata,
  UserEventMetadataValue,
  UserEventRow
} from "./user-event.js";
export {
  McpOauthClient,
  McpOauthGrant,
  McpOauthToken,
  MCP_OAUTH_ACCESS_TTL_MS,
  MCP_OAUTH_REFRESH_TTL_MS,
  MCP_OAUTH_REFRESH_REUSE_GRACE_MS,
  MCP_OAUTH_CLIENT_ID_PREFIX,
  MCP_OAUTH_ACCESS_TOKEN_PREFIX,
  MCP_OAUTH_REFRESH_TOKEN_PREFIX
} from "./mcp-oauth.js";
export type {
  McpOauthClientRow,
  McpOauthGrantRow,
  RefreshRotation,
  RevocationHandleOutcome
} from "./mcp-oauth.js";
export {
  NATIVE_ACCESS_TOKEN_PREFIX,
  NATIVE_ACCESS_TTL_MS,
  NATIVE_CLIENT_ID,
  NATIVE_CLIENT_NAME,
  NATIVE_REFRESH_IDLE_TTL_MS,
  NATIVE_REVOCATION_HANDLE_PREFIX,
  NATIVE_SCOPE,
  type OauthGrantKind
} from "./native-session-constants.js";
export {
  OauthPending,
  OAUTH_PENDING_TTL_MS,
  type OauthPendingCode,
  type OauthPendingPayload
} from "./oauth-pending.js";
export {
  McpAccountUnverifiedError,
  McpConnection,
  type McpConnectionSafe,
  type McpConnectionState,
  type RefreshLeaseResult
} from "./mcp-connection.js";

// ── Seeds ────────────────────────────────────────────────────────────
export { runSeeds, seedCostData, COST_SEED_USER_ID } from "./seeds/index.js";

// ── API Graph ───────────────────────────────────────────────────────
export {
  toApiNode,
  toApiEdge,
  toApiGraph,
  removeConnectedSlots
} from "./api-graph.js";
export type { ApiNode, ApiEdge, ApiGraph } from "./api-graph.js";

// ── Migrations (transition period — will be removed) ────────────────
export {
  MigrationError,
  LockError,
  ChecksumError,
  BaselineError,
  MigrationDiscoveryError,
  RollbackError,
  DatabaseState,
  APPLICATION_TABLES,
  MIGRATION_TRACKING_TABLE,
  MIGRATION_LOCK_TABLE,
  detectDatabaseState,
  SQLiteMigrationAdapter,
  AbortableSQLiteMigrationAdapter,
  runGuardedSqliteMigration,
  PostgresMigrationAdapter,
  PostgresJsMigrationAdapter,
  migrations,
  MigrationRunner
} from "./migrations/index.js";
export type {
  MigrationDBAdapter,
  SqlParams,
  MigrationDef,
  Migration,
  AppliedMigration,
  MigrationStatus,
  AbortableSQLiteMigrationAdapterOptions,
  CloseableSqliteHandle,
  GuardedMigrationLockHandle,
  GuardedSqliteMigrationOptions
} from "./migrations/index.js";

export {
  CREDIT_PLANS,
  DEFAULT_PLAN_ID,
  USD_PER_CREDIT,
  checkCredits,
  releaseCreditReservation,
  reservedSpendUsd,
  creditStatus,
  ensureMonthlyGrant,
  ensureSignupGrant,
  getSubscription,
  grantCredits,
  periodKeyFor,
  planById,
  setSubscriptionPlan,
  spendableModelIds
} from "./credits.js";
export type {
  CreditDecision,
  CreditPlan,
  CreditRefusal,
  CreditStatus,
  UserSubscription
} from "./credits.js";

export { commitFinishedStoryboard, findFinishResourceIds } from "./finish-storyboard.js";

export { storyboards } from "./schema/storyboards.js";
export { assertStoryboardClipGenerationAllowed } from "./storyboard-generation-policy.js";

export {
  USER_ROLES,
  USER_STATUSES,
  GUEST_AUTH_SOURCE,
  getUserAccount,
  getUserAccounts,
  isUserRole,
  isUserStatus,
  listUserAccounts,
  recordSignIn,
  touchUserLastSeen,
  updateUserAccount
} from "./user-account.js";
export type {
  SignInRecord,
  UserAccount,
  UserAccountChanges,
  UserAccountListOptions,
  UserAccountPage,
  UserRole,
  UserStatus
} from "./user-account.js";
export { userAccounts } from "./schema/user-accounts.js";
export { oauthPendingEntries } from "./schema/mcp-oauth.js";

export {
  DEFAULT_QUOTA_SUBJECT,
  QUOTA_PERIODS,
  clearQuota,
  getEffectiveQuota,
  getProviderCredentialKeyResolver,
  getQuota,
  isQuotaPeriod,
  providerKeySource,
  quotaUsage,
  setProviderCredentialKeyResolver,
  setQuota
} from "./user-quota.js";
export type {
  EffectiveQuota,
  ProviderCredentialKey,
  QuotaChange,
  QuotaPeriod,
  QuotaUsage,
  UserQuota
} from "./user-quota.js";
export { userQuotas } from "./schema/user-quotas.js";
export {
  DEFAULT_PERMISSION_SUBJECT,
  PERMISSION_FLAGS,
  getEffectivePermissions,
  getPermissionOverrides,
  isPermissionFlag,
  resolvePermissions,
  setPermissionOverrides
} from "./user-permissions.js";
export type {
  EffectivePermissions,
  PermissionFlag,
  PermissionOverrides,
  Permissions
} from "./user-permissions.js";
export { userPermissions } from "./schema/user-permissions.js";

export * from "./app-instance.js";

export { listRunTraceOwners, registerRunTrace, getRunTrace, getRegisteredRunTrace, getRegisteredTrace, setRunTraceRoot, settleRunTrace, registerRunTraceParent, registerRunTraceParents, writeRunTraceUpdate, listRunTraceRecords, markRunTraceIncomplete, eraseRunTraceParentContent, deleteRunTrace, pruneRunTraces, sanitizeRunTraceRecord, RunTraceError } from "./run-trace.js";
export type { RegisterRunTraceInput, RunTraceSanitizationOptions } from "./run-trace.js";
export { resolveRunReader, findRunReaderSource, queryRunReaders, queryRunReaderSpans, queryRunReaderGenerationIds, queryRunReaderDocumentIds, queryRunReaderDocuments, queryRunReaderAppMetadata, queryRunReaderAppContent, queryRunReaderAppContentPresent, queryRunReaderGenerationCosts, encodeRunListCursor } from "./run-readers.js";
export type { RunReaderSpan } from "./run-readers.js";
export { threadHasTraceContentTools } from "./trace-provenance.js";

export { listAppInstanceMetadata } from "./app-instance-list.js";

export { openResourceChangeChannel, openResourceChangeChannelWithFallback, resolveResourceChangeListenerUrl, NOTIFY_PAYLOAD_LIMIT, MAX_PENDING_NOTIFICATIONS, RESYNC_MESSAGE, packResourceChangeMessages, encodeResourceChangeGroup } from "./resource-change-channel.js";

export { NativeGameStore } from "./native-game.js";
export { CloudLocalStore } from "./cloud-local-store.js";
export type {
  AcceptOutcome,
  CloudBase,
  CloudDocumentRef,
  CloudDraftRow,
  CloudLocalScope,
  CloudOpenStateRow
} from "./cloud-local-store.js";
export type { CloudDocumentOptions } from "./schema/cloud-local.js";
export {
  setDocumentRetentionDays,
  documentRetentionDays,
  listDeletedDocuments,
  endDeletedDocumentRestorePeriod,
  purgeDeletedDocuments,
  deletedDocumentExists,
  retainDeletedProject,
  projectMembers,
  leaveDeletedProject,
  interruptedProjectRestores,
  registerDeletedDocumentKind,
  type TransactionStep,
  type RetainedRows,
  type DeletedDocumentEntry,
  type DeletedDocumentMember,
  type DeletedDocumentKind,
  type DeletedDocumentPayload,
  type DeletedDocumentRow,
  type RestoreDeletedOutcome
} from "./deleted-document.js";
export { restoreDeletedDocument } from "./deleted-document-restore.js";
export {
  BLOB_HASH_PATTERN,
  BLOB_LOCK_TIMEOUT_MS,
  STAGED_BLOB_LIFETIME_MS,
  commitProjectBlobs,
  committedHashesOfOwner,
  committedSizeOfOwner,
  deleteExpiredStagedBlobs,
  deleteStagedBlobsOfTransfer,
  isBlobHashNamed,
  deleteUnnamedBlob,
  readableProjectBlob,
  stageProjectBlob,
  withBlobLock,
  type ProjectBlobRow
} from "./project-blob.js";
export {
  assetIdsWithContentHash,
  deleteProjectBlobRows,
  deleteStagedErasedBlobs,
  deletedDocumentsOfProject,
  erasedFilesOf,
  getErasedFile,
  deleteProjectWorkspaceHashes,
  listErasedFiles,
  listMissingFiles,
  listProjectWorkspaceHashes,
  projectFilesWithContentHash,
  recordErasedFile,
  recordMissingFiles,
  removeErasedFile,
  removeMissingFiles,
  setProjectWorkspaceHash,
  type MissingFileReason,
  type ProjectErasedFileRow,
  type ProjectMissingFileRow,
  type ProjectWorkspaceHashRow
} from "./project-file-lists.js";
export {
  STORAGE_WARNING_FRACTION,
  exceedsStorageAllowance,
  parseStorageAllowance,
  stageExceedsStorageAllowance,
  transferAddedBytes,
  setStorageAllowanceBytes,
  storageAllowanceBytes,
  storageFiles,
  deletedDocumentRefFiles,
  storageAllowanceStatus,
  storageUse,
  type StorageFile,
  type StorageHolder,
  type StorageAllowanceStatus,
  type StorageUse
} from "./storage-accounting.js";
export {
  bumpAccessEpochs,
  changingAccess,
  lockAccessEpochs,
  projectAccessKey,
  type AccessKey
} from "./access-epoch.js";
export {
  declaredTransferFiles,
  findCloudTransferAttempt,
  getCloudTransfer,
  listCloudTransferAttempts,
  lockCloudTransfer,
  lockTransferDocumentRow,
  openCloudTransfer,
  recordCloudTransferAttempt,
  setCloudTransferState,
  type CloudTransferAttemptRow,
  type CloudTransferRow,
  type CloudTransferState,
  type DeclaredTransferFiles
} from "./cloud-transfer.js";
export {
  addTransferPlacements,
  deleteTransferPlacement,
  listRecoveryCopies,
  listTransferPlacements,
  lockProjectFiles,
  pendingPlacementPaths,
  projectsWithStalePlacements,
  recordRecoveryCopy,
  RECOVERY_COPY_LIFETIME_MS,
  type NewRecoveryCopy,
  type NewTransferPlacement,
  type RecoveryCopyRow,
  type TransferPlacementRow,
  findTransferredConversation,
  recordTransferredConversation
} from "./transfer-files.js";
export {
  appendDocumentActivity,
  listDocumentActivity,
  type DocumentActivityEntry,
  type DocumentActivityType
} from "./document-activity.js";
export {
  addRevisionSetEntry,
  addRevisionSetWorkspaceFile,
  createRevisionSet,
  deleteExpiredRevisionSets,
  deleteRevisionSet,
  getLiveRevisionSet,
  getRevisionSet,
  getRevisionSetEntry,
  isHashInLiveRevisionSet,
  removeRevisionSetWorkspaceFile,
  revisionSetFilesWithHash,
  revisionSetWorkspaceFilesWithHash,
  REVISION_SET_LIFETIME_MS,
  type RevisionSetEntryInput,
  type RevisionSetEntryRow,
  type RevisionSetFileRow,
  type RevisionSetRow,
  type RevisionSetWorkspaceFileRow
} from "./revision-set.js";
export {
  createCloudLink,
  createCloudReceive,
  createCloudSend,
  deleteCloudLinkDocument,
  deleteCloudLinkWorkspaceFile,
  deleteCloudReceive,
  deleteCloudSend,
  getCloudLink,
  getCloudLinkById,
  getCloudLinkDocumentByCloudId,
  getCloudLinkDocumentByLocalId,
  getCloudLinkFile,
  getCloudReceive,
  getCloudSend,
  listCloudLinkDocuments,
  listCloudLinkWorkspaceFiles,
  listCloudReceives,
  listCloudSends,
  setCloudLinkDocumentBase,
  setCloudLinkFileBase,
  setCloudLinkWorkspaceFileBase,
  updateCloudReceive,
  updateCloudSend,
  type CloudLinkDocumentRow,
  type CloudLinkFileRow,
  type CloudLinkRow,
  type CloudLinkWorkspaceFileRow,
  type CloudReceiveRow,
  type CloudReceiveState,
  type CloudSendRow,
  type CloudSendState
} from "./cloud-link.js";
