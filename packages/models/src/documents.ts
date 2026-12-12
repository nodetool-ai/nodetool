/**
 * Document models and file-sync entry point (`@nodetool-ai/models/documents`).
 *
 * Exports the SQLite/portable database runtime, base model, document models,
 * versions, sharing, mutations, refs, file sync/state, project/workspace rows,
 * and settings helpers used by `@nodetool-ai/document-services`,
 * `@nodetool-ai/project-services`, and the native documents guest — without
 * pulling in PostgreSQL, database migrations, `Secret`, or `@nodetool-ai/game-runtime`.
 */

export {
  closeDb,
  executeRaw,
  executeRawQuery,
  executeRawWrite,
  forUpdate,
  getDatabase,
  getDb,
  getDbType,
  getPortableDb,
  getRawDb,
  heldNotifications,
  inTransaction,
  initReadOnlyDb,
  initWritableDb,
  isDaemonDb,
  isSqliteBusyError,
  isSqliteUniqueError,
  openSqliteFile,
  pingDb,
  portableDbOf,
  withHeldEffects,
  withSavepoint,
  withTransaction
} from "./db-sqlite.js";
export type {
  DatabaseConnection,
  DbDialect,
  DbTransaction,
  HeldNotification,
  NodetoolDatabase,
  RawWriteResult
} from "./db-sqlite.js";

export {
  DBModel,
  ModelChangeEvent,
  ModelObserver,
  computeEtag,
  createStableUuid,
  createTimeOrderedUuid
} from "./base-model.js";
export { AmbiguousResourceIdError } from "@nodetool-ai/models-core";
export type {
  DrizzleTable,
  ModelChangeMeta,
  ModelObserverCallback
} from "./base-model.js";

export {
  bumpAccessEpochs,
  changingAccess,
  lockAccessEpochs,
  projectAccessKey
} from "./access-epoch.js";
export type { AccessKey } from "./access-epoch.js";

export {
  Application,
  ApplicationConflictError,
  ApplicationIdInUseError,
  InvalidApplicationIdError,
  applicationReleaseVersion,
  deriveCapabilities,
  isApplicationId,
  listApplicationVersions,
  normalizeApplicationId,
  publishApplication,
  releaseApplicationVersion,
  releasedApplicationRelease,
  releasedApplicationVersion,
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
  Asset,
  moveTargetOf,
  saveAssetInProject,
  setAssetFileMover
} from "./asset.js";
export type {
  AssetBatchMutation,
  AssetBatchMutationResult,
  AssetBatchUpdate,
  AssetFileMove,
  AssetFileMover,
  AssetFilePlacement,
  AssetInsert,
  AssetRow
} from "./asset.js";

export {
  lockDocumentRow,
  syncCommittedDocumentFile
} from "./committed-document.js";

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

export {
  DocumentFileMoveError,
  deleteWithFile,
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

export {
  DocumentMutations,
  DOCUMENT_MUTATION_LIMIT,
  DOCUMENT_MUTATION_MAX_AGE_MS
} from "./document-mutations.js";
export type { DocumentMutationResult } from "./document-mutations.js";

export { DocumentRefs } from "./document-refs.js";
export type {
  DocumentRefScopeValue,
  DocumentRefSetFiles,
  DocumentRefSetRow
} from "./document-refs.js";

export {
  DocumentCollaborator,
  DocumentShare,
  SHARED_DOCUMENT_TYPES,
  isSharedDocumentType,
  removeDocumentSharing
} from "./document-sharing.js";
export type { SharedDocumentType } from "./document-sharing.js";

export { entityFromAsset } from "./entity.js";

export {
  hostSettingsRefusalMessage,
  refusedHostSettingKeys,
  userSettingCatalog
} from "./host-settings.js";

export {
  ImageDocument,
  ImageDocumentConflictError,
  setImageDocumentFileSync
} from "./image-document.js";
export type {
  ImageDocumentData,
  ImageDocumentMutationResult,
  ImageDocumentResponse
} from "./image-document.js";

export { ImageDocumentVersion } from "./image-document-version.js";
export type { ImageDocumentSaveType } from "./image-document-version.js";

export { Job } from "./job.js";
export type { JobStatus } from "./job.js";

export {
  JsScript,
  JsScriptConflictError,
  setJsScriptFileSync
} from "./js-script.js";
export type { JsScriptResponse } from "./js-script.js";

export { JsScriptVersion } from "./js-script-version.js";
export type { JsScriptSaveType } from "./js-script-version.js";

export type { KeepRevision } from "./kept-revision.js";

export {
  Message,
  COMPACTION_EVENT_TYPE,
  compactionMessageContent,
  isCompactionMessage,
  turnContextText
} from "./message.js";
export type { MessageFork, TurnContextSection } from "./message.js";

export {
  BLOB_HASH_PATTERN,
  BLOB_LOCK_TIMEOUT_MS,
  STAGED_BLOB_LIFETIME_MS,
  commitProjectBlobs,
  committedHashesOfOwner,
  committedSizeOfOwner,
  deleteExpiredStagedBlobs,
  deleteStagedBlobsOfTransfer,
  deleteUnnamedBlob,
  isBlobHashNamed,
  readableProjectBlob,
  stageProjectBlob,
  withBlobLock
} from "./project-blob.js";
export type { ProjectBlobRow } from "./project-blob.js";

export { Memory } from "./memory.js";

export {
  answeredProjectId,
  isLooseProjectId,
  personalProjectId,
  projectScopeCondition
} from "./project-scope.js";

export {
  Project,
  LOOSE_PROJECT_ID,
  PERSONAL_PROJECT_KIND,
  PERSONAL_PROJECT_NAME,
  setPersonalFolderProvider
} from "./project.js";
export type { PersonalMigrationReport, ProjectResponse } from "./project.js";

export {
  Script,
  ScriptConflictError,
  countScriptLines,
  emptyScriptDocument,
  setScriptFileSync
} from "./script.js";
export type {
  ScriptCaptionWord,
  ScriptDocument,
  ScriptLine,
  ScriptResponse,
  ScriptSection,
  ScriptSetup,
  ScriptSpeaker,
  ScriptTake,
  VoiceBinding as ScriptVoiceBinding
} from "./script.js";

export { Setting } from "./setting.js";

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
  TextDocumentVersion,
  TEXT_DOCUMENT_SAVE_TYPES,
  textDocumentContentHash
} from "./text-document-version.js";
export type { TextDocumentSaveType } from "./text-document-version.js";

export { Thread } from "./thread.js";
export type { ThreadKind } from "./thread.js";

export {
  TimelineSequence,
  TimelineSequenceConflictError,
  setTimelineFileSync,
  timelineDocumentDurationMs
} from "./timeline-sequence.js";
export type {
  TimelineDocument,
  TimelineSequenceMutationResult
} from "./timeline-sequence.js";

export { TimelineSequenceVersion } from "./timeline-sequence-version.js";
export type { TimelineSequenceSaveType } from "./timeline-sequence-version.js";

export {
  Workflow,
  setWorkflowFileSync,
  workflowFileLeftBy
} from "./workflow.js";
export type {
  AccessLevel,
  WorkflowGraph,
  WorkflowSummary,
  WorkflowUpdateFields
} from "./workflow.js";

export {
  WorkflowCollaborator,
  isCollaboratorRole
} from "./workflow-collaborator.js";
export type { CollaboratorRole } from "./workflow-collaborator.js";

export { WorkflowShare, applyShareOptions } from "./workflow-share.js";
export type { ShareOptions, ShareRole } from "./workflow-share.js";

export { WorkflowVersion } from "./workflow-version.js";

export { Workspace } from "./workspace.js";
export type { WorkspaceOrigin } from "./workspace.js";

export {
  AmbiguousGameIdError,
  commitNativeGameSource,
  findNativeGameRow,
  isNativeGameRow,
  nativeGameSourceDigest,
  nativeGameSourcePath,
  readNativeGameSource,
  writeNativeGameSource
} from "./native-game-source.js";
export type { NativeGameRow, NativeGameSourceWorkspace } from "./native-game-source.js";
