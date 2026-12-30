import type {
  ApplyDocumentBatchRequest,
  ApplyDocumentOpRequest,
  CommitDocumentPatchRequest,
  DocumentCheckpointOutcome,
  DocumentCheckpointRequest,
  DocumentDeltasSinceResult,
  DocumentMutationOutcome,
  DocumentProjectScope as ProjectScope,
  DocumentSnapshotResult,
  DocumentUiHintRequest,
  DocumentUndoRequest,
  LiveDocumentKind
} from "@nodetool-ai/protocol";

export type {
  ApplyDocumentBatchRequest,
  ApplyDocumentOpRequest,
  CommitDocumentPatchRequest,
  DocumentChangeEvent,
  DocumentCheckpointOutcome,
  DocumentCheckpointRequest,
  DocumentConflictCode,
  DocumentDelta,
  DocumentDeltasSinceResult,
  DocumentFeedCursor,
  DocumentHistorySummary,
  DocumentMutationOutcome,
  DocumentOperation,
  DocumentRevisionDeltaEntry,
  DocumentSnapshotResult,
  DocumentTransitionType,
  DocumentUiHintEvent,
  DocumentUiHintRequest,
  DocumentUndoPayloadFormat,
  DocumentUndoRequest,
  LiveDocumentKind,
  NodeTypeContract
} from "@nodetool-ai/protocol";
export type { ProjectScope };

/** Live document operations shared by browsers, workspace hosts and the daemon. */
export interface DocumentBackend {
  readonly backendKind?: "daemon" | "workspace";
  getSnapshot<TDoc = unknown>(req: {
    userId: string;
    kind: LiveDocumentKind;
    id: string;
    scope?: ProjectScope;
  }): Promise<DocumentSnapshotResult<TDoc>>;
  getDeltasSince(req: {
    userId: string;
    kind: LiveDocumentKind;
    id: string;
    fromRevision: number;
    scope?: ProjectScope;
  }): Promise<DocumentDeltasSinceResult>;
  applyOp(req: ApplyDocumentOpRequest): Promise<DocumentMutationOutcome>;
  applyBatch(req: ApplyDocumentBatchRequest): Promise<DocumentMutationOutcome>;
  commitPatch(req: CommitDocumentPatchRequest): Promise<DocumentMutationOutcome>;
  undo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome>;
  redo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome>;
  checkpoint(req: DocumentCheckpointRequest): Promise<DocumentCheckpointOutcome>;
  emitUiHint(req: DocumentUiHintRequest): Promise<void>;
}
