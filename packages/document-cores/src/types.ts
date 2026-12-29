export type DocumentCoreBackendKind = "napi" | "wasm";

export const NT_DOC_STATUS = {
  OK: 0,
  ERR_INVALID_ARGUMENT: 1,
  ERR_OUT_OF_MEMORY: 2,
  ERR_INTERNAL: 3,
  ERR_UNKNOWN: 4,
  ERR_DISPOSED: 5,
  ERR_NOT_FOUND: 6,
} as const;

export type NtDocStatus = (typeof NT_DOC_STATUS)[keyof typeof NT_DOC_STATUS];

export interface SmokeCallResult {
  readonly status: number;
  readonly json: string;
}

export type DocumentCoreCallResult = SmokeCallResult;

export interface SmokeDocumentHandle {
  applyOp(opJson: string, idSeed: string, batchOpIndex?: number): SmokeCallResult;
  getSnapshot(indent?: number): SmokeCallResult;
  mintId(idSeed: string, batchOpIndex: number, mintOrdinal: number): SmokeCallResult;
  formatJson(jsonText: string, indent?: number): SmokeCallResult;
  jsNumber(value: number): SmokeCallResult;
  isDisposed(): boolean;
  dispose(): void;
}

export interface DocumentCoreModule {
  readonly backend: DocumentCoreBackendKind;
  readonly abiVersion: number;
  createHandle(initialJson?: string): SmokeDocumentHandle;
  formatJson(jsonText: string, indent?: number): SmokeCallResult;
  jsNumber(value: number): SmokeCallResult;
  mintId(idSeed: string, batchOpIndex: number, mintOrdinal: number): SmokeCallResult;
  applyOpStateless(
    initialJson: string,
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): SmokeCallResult;
}

export interface WorkflowDocumentHandle {
  applyOp(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number,
    contractsJson?: string
  ): DocumentCoreCallResult;
  applyBatch(
    opsJson: string,
    idSeed: string,
    contractsJson?: string
  ): DocumentCoreCallResult;
  applyDelta(deltaJson: string): DocumentCoreCallResult;
  applyOpCompact(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number,
    contractsJson?: string
  ): DocumentCoreCallResult;
  applyBatchCompact(
    opsJson: string,
    idSeed: string,
    contractsJson?: string
  ): DocumentCoreCallResult;
  applyDeltaCompact(deltaJson: string): DocumentCoreCallResult;
  getSnapshot(indent?: number): DocumentCoreCallResult;
  analyzeCode(code: string): DocumentCoreCallResult;
  isDisposed(): boolean;
  dispose(): void;
}

export interface WorkflowCoreModule {
  readonly backend: DocumentCoreBackendKind;
  readonly abiVersion: number;
  createWorkflowHandle(initialJson?: string): WorkflowDocumentHandle;
  evaluateWorkflowOp(
    initialJson: string,
    opJson: string,
    idSeed: string,
    batchOpIndex?: number,
    contractsJson?: string
  ): DocumentCoreCallResult;
  evaluateWorkflowBatch(
    initialJson: string,
    opsJson: string,
    idSeed: string,
    contractsJson?: string
  ): DocumentCoreCallResult;
  applyWorkflowDelta(
    initialJson: string,
    deltaJson: string
  ): DocumentCoreCallResult;
  analyzeCode(code: string): DocumentCoreCallResult;
}

export interface ScriptDocumentHandle {
  applyOp(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult;
  applyDelta(deltaJson: string): DocumentCoreCallResult;
  applyOpCompact(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  applyBatchCompact(opsJson: string, idSeed: string): DocumentCoreCallResult;
  applyDeltaCompact(deltaJson: string): DocumentCoreCallResult;
  getSnapshot(indent?: number): DocumentCoreCallResult;
  isDisposed(): boolean;
  dispose(): void;
}

export interface ScriptCoreModule {
  readonly backend: DocumentCoreBackendKind;
  readonly abiVersion: number;
  createScriptHandle(initialJson?: string): ScriptDocumentHandle;
  evaluateScriptOp(
    initialJson: string,
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  evaluateScriptBatch(
    initialJson: string,
    opsJson: string,
    idSeed: string
  ): DocumentCoreCallResult;
  applyScriptDelta(
    initialJson: string,
    deltaJson: string
  ): DocumentCoreCallResult;
}

export interface StoryboardDocumentHandle {
  applyOp(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult;
  applyDelta(deltaJson: string): DocumentCoreCallResult;
  applyOpCompact(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  applyBatchCompact(opsJson: string, idSeed: string): DocumentCoreCallResult;
  applyDeltaCompact(deltaJson: string): DocumentCoreCallResult;
  getSnapshot(indent?: number): DocumentCoreCallResult;
  isDisposed(): boolean;
  dispose(): void;
}

export interface StoryboardCoreModule {
  readonly backend: DocumentCoreBackendKind;
  readonly abiVersion: number;
  createStoryboardHandle(initialJson?: string): StoryboardDocumentHandle;
  evaluateStoryboardOp(
    initialJson: string,
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  evaluateStoryboardBatch(
    initialJson: string,
    opsJson: string,
    idSeed: string
  ): DocumentCoreCallResult;
  applyStoryboardDelta(
    initialJson: string,
    deltaJson: string
  ): DocumentCoreCallResult;
}

export interface TimelineDocumentHandle {
  applyOp(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult;
  applyDelta(deltaJson: string): DocumentCoreCallResult;
  applyOpCompact(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  applyBatchCompact(opsJson: string, idSeed: string): DocumentCoreCallResult;
  applyDeltaCompact(deltaJson: string): DocumentCoreCallResult;
  getSnapshot(indent?: number): DocumentCoreCallResult;
  isDisposed(): boolean;
  dispose(): void;
}

export interface TimelineCoreModule {
  readonly backend: DocumentCoreBackendKind;
  readonly abiVersion: number;
  createTimelineHandle(initialJson?: string): TimelineDocumentHandle;
  evaluateTimelineOp(
    initialJson: string,
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  evaluateTimelineBatch(
    initialJson: string,
    opsJson: string,
    idSeed: string
  ): DocumentCoreCallResult;
  applyTimelineDelta(
    initialJson: string,
    deltaJson: string
  ): DocumentCoreCallResult;
  areTimelineOpsIndependent(
    opA: string,
    opB: string
  ): DocumentCoreCallResult;
}

export type ExtraDocumentKindInput =
  | "image_document"
  | "sketch"
  | "application"
  | "jsscript"
  | "game"
  | "model3d"
  | "text-document";

export interface ExtraDocumentHandle {
  applyOp(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult;
  applyDelta(deltaJson: string): DocumentCoreCallResult;
  applyOpCompact(
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  applyBatchCompact(opsJson: string, idSeed: string): DocumentCoreCallResult;
  applyDeltaCompact(deltaJson: string): DocumentCoreCallResult;
  getSnapshot(indent?: number): DocumentCoreCallResult;
  isDisposed(): boolean;
  dispose(): void;
}

export interface ExtraCoreModule {
  readonly backend: DocumentCoreBackendKind;
  readonly abiVersion: number;
  createExtraHandle(
    kind: ExtraDocumentKindInput,
    initialJson?: string
  ): ExtraDocumentHandle;
  evaluateExtraOp(
    kind: ExtraDocumentKindInput,
    initialJson: string,
    opJson: string,
    idSeed: string,
    batchOpIndex?: number
  ): DocumentCoreCallResult;
  evaluateExtraBatch(
    kind: ExtraDocumentKindInput,
    initialJson: string,
    opsJson: string,
    idSeed: string
  ): DocumentCoreCallResult;
  applyExtraDelta(
    kind: ExtraDocumentKindInput,
    initialJson: string,
    deltaJson: string
  ): DocumentCoreCallResult;
  applyJsonPatch(docJson: string, patchJson: string): DocumentCoreCallResult;
  computeJsonPatch(beforeJson: string, afterJson: string): DocumentCoreCallResult;
  applyUnifiedDiff(beforeText: string, diffText: string): DocumentCoreCallResult;
  computeUnifiedDiff(
    beforeText: string,
    afterText: string,
    contextLines?: number
  ): DocumentCoreCallResult;
  invertUnifiedDiff(diffText: string): DocumentCoreCallResult;
}

export interface LoadDocumentCoreOptions {
  /** Force a specific backend instead of N-API with WASM fallback. */
  readonly preferBackend?: DocumentCoreBackendKind;
  /** Explicit path to a built `nodetool_document_cores_napi.node` binary. */
  readonly napiPath?: string;
  /** Optional pre-fetched `.wasm` bytes forwarded to `@nodetool-ai/document-cores-wasm`. */
  readonly wasmBinary?: Uint8Array;
}
