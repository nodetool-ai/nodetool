export { DaemonClient, LOCAL_USER_ID } from "./client.js";
export type {
  CallOptions,
  CallResult,
  ConnectOptions,
  DaemonIdentity,
  SqlBatchOptions,
  SqlExecOptions,
  SqlQueryOptions,
  SqlTransactionContext,
  SqlTxBeginOptions,
  SqlTxCommitOptions,
  SubscribeOptions,
  Subscription
} from "./client.js";
export { ClientErrorCode, DaemonError } from "./errors.js";
export {
  boundsAfterWelcome,
  boundsBeforeWelcome,
  encodeFrame,
  FrameDecoder,
  FrameError,
  FrameType,
  type Frame,
  type FrameBounds,
  type FrameErrorCode
} from "./frame.js";
export {
  DATABASE_FILE_NAME,
  endpointFor,
  endpointKey,
  isNamedPipePath,
  NAMED_PIPE_PREFIX,
  pipeName,
  type Endpoint,
  type EndpointPlatformDeps
} from "./endpoint.js";
export { requestRetire, type DiscoveryInput, type WindowsPipeConnector } from "./discovery.js";
export {
  daemonBinary,
  daemonBundledBinary,
  daemonLaunchEnv,
  daemonPackageDir,
  daemonPlatformPackageName,
  daemonResolutionError,
  discoverOptionalNativeRuntime,
  hasDaemonBinaryOrThrow,
  resolveDaemonService,
  type DaemonBinaryOptions,
  type DaemonLaunchEnvOptions,
  type DiscoverOptionalNativeRuntimeOptions,
  type OptionalNativeRuntimePaths,
  type ResolveDaemonServiceOptions,
  type ResolvedService
} from "./launch.js";
export type {
  DaemonDocumentApplyBatchParams,
  DaemonDocumentApplyOpParams,
  DaemonDocumentCheckpointOutcome,
  DaemonDocumentCheckpointParams,
  DaemonDocumentCommitPatchParams,
  DaemonDocumentDeltasSinceParams,
  DaemonDocumentDeltasSinceResult,
  DaemonDocumentFeedCursor,
  DaemonDocumentHistorySummary,
  DaemonDocumentMutationOutcome,
  DaemonDocumentProjectScope,
  DaemonDocumentRevisionDeltaEntry,
  DaemonDocumentsCallOptions,
  DaemonDocumentsClient,
  DaemonDocumentSnapshotParams,
  DaemonDocumentSnapshotResult,
  DaemonDocumentUiHintParams,
  DaemonDocumentUndoParams
} from "./documents.js";
export {
  DaemonCapability,
  isVersionNewer,
  parseChangeEvent,
  parseEventFrame,
  parseSubscribeResult,
  retireHeader,
  SHIPPED_DAEMON_VERSION,
  WIRE_VERSION,
  type ChangeEvent,
  type ChangeKind,
  type ChangeRevision,
  type ChangeUiHint,
  type EventFrame,
  type FeedCursor,
  type Limits,
  type Priority,
  type Retire,
  type SubscribeParams,
  type SubscribeResult,
  type Welcome,
  type WriteChangeKind,
  type WriteEvent
} from "./messages.js";
export {
  buildRowsWriteParams,
  parseRowsWriteResult,
  type RowsWriteCheckOp,
  type RowsWriteDeleteByIdOp,
  type RowsWriteDeleteOp,
  type RowsWriteDeleteWhereOp,
  type RowsWriteFileOp,
  type RowsWriteFilter,
  type RowsWriteFilterOp,
  type RowsWriteKeepPrevious,
  type RowsWriteMoveFileOp,
  type RowsWriteOp,
  type RowsWriteParams,
  type RowsWritePatchOp,
  type RowsWritePublishFileOp,
  type RowsWritePutOp,
  type RowsWriteRemoveFileOp,
  type RowsWriteResult
} from "./rows.js";
export {
  connectVerifiedWindowsPipe,
  type DaemonSocket,
  type WindowsPipeBridgeProcess,
  type WindowsPipeConnectOptions
} from "./windows-pipe.js";
export {
  decodeSqlRows,
  decodeSqlValue,
  encodeSqlParams,
  encodeSqlValue,
  isSqlTransactionClosedError,
  type SqlBatchResult,
  type SqlDatabase,
  type SqlExecResult,
  type SqlQueryResult,
  type SqlSavepointAction,
  type SqlStatement,
  type SqlTxLease,
  type SqlValue
} from "./sql.js";
