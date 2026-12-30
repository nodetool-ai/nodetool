export * from "../backend/errors.js";
export {
  OptimisticDocumentSession,
  type OptimisticHandleApplyResult,
  type OptimisticConfirmedDeltaResult,
  type OptimisticInFlightSpec,
  type OptimisticDocumentHandle,
  type DocumentQueueLimitCode,
  DocumentQueueLimitError,
  type OptimisticConflictNotice,
  type CrossUserUndoPrompt,
  type OptimisticApplyOpInput,
  type OptimisticApplyBatchInput,
  type OptimisticApplyResult,
  type OptimisticUndoRedoResult,
  type OptimisticSessionStateSnapshot,
  type OptimisticSessionOptions
} from "@nodetool-ai/document-client";
