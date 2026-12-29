// Typed `documents.live.v1` request/response contracts and helper types for
// `DaemonClient.documents` (D2 §4). Kept dependency-free so
// `@nodetool-ai/daemon-client` maintains zero workspace package dependencies
// while remaining structurally compatible with `@nodetool-ai/document-services/backend`.

export interface DaemonDocumentProjectScope {
  readonly projects: "*" | readonly string[];
}

export interface DaemonDocumentFeedCursor {
  readonly epoch: string;
  readonly seq: number;
}

export interface DaemonDocumentHistorySummary {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string;
  readonly redoLabel: string;
  readonly undoDepth: number;
  readonly redoDepth: number;
  readonly topUndoSeq?: number;
  readonly topRedoSeq?: number;
  readonly topUndoMutationId?: string;
  readonly topRedoMutationId?: string;
}

export interface DaemonDocumentSnapshotParams {
  readonly kind: string;
  readonly id: string;
  readonly scope?: DaemonDocumentProjectScope;
}

export interface DaemonDocumentSnapshotResult<TDoc = unknown> {
  readonly kind: string;
  readonly id: string;
  readonly projectId: string;
  readonly document: TDoc;
  readonly revision: number;
  readonly updatedAt: string;
  readonly schemaVersion: number;
  readonly history: DaemonDocumentHistorySummary;
  readonly cursor?: DaemonDocumentFeedCursor;
}

export interface DaemonDocumentDeltasSinceParams {
  readonly kind: string;
  readonly id: string;
  readonly fromRevision: number;
  readonly scope?: DaemonDocumentProjectScope;
}

export interface DaemonDocumentRevisionDeltaEntry {
  readonly baseRevision: number;
  readonly revision: number;
  readonly transitionType: "apply" | "undo" | "redo" | "legacy_save";
  readonly mutationId?: string;
  readonly actorInstance: string;
  readonly delta?: Record<string, unknown>;
  readonly deltaOmitted?: boolean;
}

export interface DaemonDocumentDeltasSinceResult {
  readonly kind: string;
  readonly id: string;
  readonly currentRevision: number;
  readonly updatedAt: string;
  readonly fullReloadRequired: boolean;
  readonly deltas: readonly DaemonDocumentRevisionDeltaEntry[];
  readonly history: DaemonDocumentHistorySummary;
}

export interface DaemonDocumentApplyOpParams {
  readonly kind: string;
  readonly id: string;
  readonly op: Record<string, unknown>;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly idSeed?: string;
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
  readonly editingInstance?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, unknown>>;
  readonly scope?: DaemonDocumentProjectScope;
}

export interface DaemonDocumentApplyBatchParams {
  readonly kind: string;
  readonly id: string;
  readonly ops: readonly Record<string, unknown>[];
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly idSeed?: string;
  readonly label?: string;
  readonly groupId?: string;
  readonly editingInstance?: string;
  readonly nodeTypeContracts?: Readonly<Record<string, unknown>>;
  readonly scope?: DaemonDocumentProjectScope;
}

export interface DaemonDocumentCommitPatchParams {
  readonly kind: string;
  readonly id: string;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly payloadFormat: "patch" | "snapshot_ref";
  readonly nextDocumentJson?: string;
  readonly fileBytes?: Uint8Array;
  readonly forwardPayload: string;
  readonly inversePayload: string;
  readonly delta?: Record<string, unknown>;
  readonly label?: string;
  readonly groupId?: string;
  readonly editingInstance?: string;
  readonly scope?: DaemonDocumentProjectScope;
}

export interface DaemonDocumentUndoParams {
  readonly kind: string;
  readonly id: string;
  readonly expectedRevision: number;
  readonly mutationId: string;
  readonly targetSeq?: number;
  readonly targetMutationId?: string;
  readonly allowCrossUserUndo?: boolean;
  readonly editingInstance?: string;
  readonly scope?: DaemonDocumentProjectScope;
}

export interface DaemonDocumentCheckpointParams {
  readonly kind: string;
  readonly id: string;
  readonly expectedRevision?: number;
  readonly name?: string;
  readonly saveType?: "autosave" | "manual" | "checkpoint";
  readonly materializedFileBytes?: Uint8Array;
  readonly materializedFileHash?: string;
  readonly scope?: DaemonDocumentProjectScope;
}

export interface DaemonDocumentCheckpointOutcome {
  readonly kind: string;
  readonly id: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly fileHash?: string;
  readonly versionId?: string;
}

export interface DaemonDocumentUiHintParams {
  readonly kind: string;
  readonly id: string;
  readonly hintType: "focus_nodes" | "timeline_seek" | "switch_tab";
  readonly payload: Readonly<Record<string, unknown>>;
  readonly editingInstance?: string;
  readonly scope?: DaemonDocumentProjectScope;
}

export interface DaemonDocumentMutationOutcome {
  readonly kind: string;
  readonly id: string;
  readonly baseRevision: number;
  readonly revision: number;
  readonly rebasedFrom?: number;
  readonly updatedAt: string;
  readonly delta?: Record<string, unknown>;
  readonly deltaOmitted?: boolean;
  readonly history: DaemonDocumentHistorySummary;
  readonly idMap?: Readonly<Record<string, string>>;
  readonly replayed: boolean;
}

export interface DaemonDocumentsCallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly priority?: 0 | 1 | 2;
  readonly requireCapabilities?: readonly string[];
}

export interface DaemonDocumentsClient {
  getSnapshot<TDoc = unknown>(
    params: DaemonDocumentSnapshotParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<DaemonDocumentSnapshotResult<TDoc>>;
  getDeltasSince(
    params: DaemonDocumentDeltasSinceParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<DaemonDocumentDeltasSinceResult>;
  applyOp(
    params: DaemonDocumentApplyOpParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<DaemonDocumentMutationOutcome>;
  applyBatch(
    params: DaemonDocumentApplyBatchParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<DaemonDocumentMutationOutcome>;
  commitPatch(
    params: DaemonDocumentCommitPatchParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<DaemonDocumentMutationOutcome>;
  undo(
    params: DaemonDocumentUndoParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<DaemonDocumentMutationOutcome>;
  redo(
    params: DaemonDocumentUndoParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<DaemonDocumentMutationOutcome>;
  checkpoint(
    params: DaemonDocumentCheckpointParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<DaemonDocumentCheckpointOutcome>;
  uiHint(
    params: DaemonDocumentUiHintParams,
    options?: DaemonDocumentsCallOptions
  ): Promise<void>;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export function stripUndefinedFields(
  obj: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export function decodeDocumentReply<T>(reply: {
  result: unknown;
  payload?: Uint8Array;
}): T {
  if (reply.payload && reply.payload.byteLength > 0) {
    return JSON.parse(utf8Decoder.decode(reply.payload)) as T;
  }
  return reply.result as T;
}
