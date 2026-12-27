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

export interface LoadWasmCoreOptions {
  /** Optional pre-fetched `.wasm` bytes (for browsers or custom bundlers). */
  readonly wasmBinary?: Uint8Array;
}

interface EmscriptenMemoryRuntime {
  readonly HEAPU8: Uint8Array;
  UTF8ToString(ptr: number, maxBytesToRead?: number): string;
  stringToUTF8(str: string, outPtr: number, maxBytesToWrite: number): void;
  lengthBytesUTF8(str: string): number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
}

interface EmscriptenSmokeInstance extends EmscriptenMemoryRuntime {
  _nt_doc_create(): number;
  _nt_doc_dispose(handlePtr: number): void;
  _nt_doc_destroy(handlePtr: number): void;
  _nt_doc_is_disposed(handlePtr: number): number;
  _nt_doc_smoke_init(handlePtr: number, jsonPtr: number, jsonLen: number): number;
  _nt_doc_smoke_apply_op(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_doc_smoke_get_snapshot(handlePtr: number, indent: number): number;
  _nt_doc_smoke_mint_id(
    handlePtr: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint,
    mintOrdinal: bigint
  ): number;
  _nt_doc_smoke_format_json(
    handlePtr: number,
    jsonPtr: number,
    jsonLen: number,
    indent: number
  ): number;
  _nt_doc_smoke_js_number(handlePtr: number, value: number): number;
  _nt_doc_last_output_ptr(handlePtr: number): number;
  _nt_doc_last_output_len(handlePtr: number): number;
}

interface EmscriptenWorkflowInstance extends EmscriptenMemoryRuntime {
  _nt_wf_create(): number;
  _nt_wf_dispose(handlePtr: number): void;
  _nt_wf_destroy(handlePtr: number): void;
  _nt_wf_is_disposed(handlePtr: number): number;
  _nt_wf_init(handlePtr: number, jsonPtr: number, jsonLen: number): number;
  _nt_wf_apply_op(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint,
    contractsPtr: number,
    contractsLen: number
  ): number;
  _nt_wf_apply_batch(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number,
    contractsPtr: number,
    contractsLen: number
  ): number;
  _nt_wf_apply_delta(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_wf_apply_op_compact(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint,
    contractsPtr: number,
    contractsLen: number
  ): number;
  _nt_wf_apply_batch_compact(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number,
    contractsPtr: number,
    contractsLen: number
  ): number;
  _nt_wf_apply_delta_compact(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_wf_get_snapshot(handlePtr: number, indent: number): number;
  _nt_wf_analyze_code(handlePtr: number, codePtr: number, codeLen: number): number;
  _nt_wf_last_output_ptr(handlePtr: number): number;
  _nt_wf_last_output_len(handlePtr: number): number;
}

interface EmscriptenScriptInstance extends EmscriptenMemoryRuntime {
  _nt_script_create(): number;
  _nt_script_dispose(handlePtr: number): void;
  _nt_script_destroy(handlePtr: number): void;
  _nt_script_is_disposed(handlePtr: number): number;
  _nt_script_init(handlePtr: number, jsonPtr: number, jsonLen: number): number;
  _nt_script_apply_op(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_script_apply_batch(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number
  ): number;
  _nt_script_apply_delta(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_script_apply_op_compact(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_script_apply_batch_compact(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number
  ): number;
  _nt_script_apply_delta_compact(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_script_get_snapshot(handlePtr: number, indent: number): number;
  _nt_script_last_output_ptr(handlePtr: number): number;
  _nt_script_last_output_len(handlePtr: number): number;
}

interface EmscriptenStoryboardInstance extends EmscriptenMemoryRuntime {
  _nt_sb_create(): number;
  _nt_sb_dispose(handlePtr: number): void;
  _nt_sb_destroy(handlePtr: number): void;
  _nt_sb_is_disposed(handlePtr: number): number;
  _nt_sb_init(handlePtr: number, jsonPtr: number, jsonLen: number): number;
  _nt_sb_apply_op(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_sb_apply_batch(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number
  ): number;
  _nt_sb_apply_delta(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_sb_apply_op_compact(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_sb_apply_batch_compact(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number
  ): number;
  _nt_sb_apply_delta_compact(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_sb_get_snapshot(handlePtr: number, indent: number): number;
  _nt_sb_last_output_ptr(handlePtr: number): number;
  _nt_sb_last_output_len(handlePtr: number): number;
}

interface EmscriptenTimelineInstance extends EmscriptenMemoryRuntime {
  _nt_tl_create(): number;
  _nt_tl_dispose(handlePtr: number): void;
  _nt_tl_destroy(handlePtr: number): void;
  _nt_tl_is_disposed(handlePtr: number): number;
  _nt_tl_init(handlePtr: number, jsonPtr: number, jsonLen: number): number;
  _nt_tl_apply_op(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_tl_apply_batch(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number
  ): number;
  _nt_tl_apply_delta(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_tl_apply_op_compact(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_tl_apply_batch_compact(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number
  ): number;
  _nt_tl_apply_delta_compact(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_tl_get_snapshot(handlePtr: number, indent: number): number;
  _nt_tl_are_ops_independent(
    handlePtr: number,
    opAPtr: number,
    opALen: number,
    opBPtr: number,
    opBLen: number
  ): number;
  _nt_tl_last_output_ptr(handlePtr: number): number;
  _nt_tl_last_output_len(handlePtr: number): number;
}

interface EmscriptenExtraInstance extends EmscriptenMemoryRuntime {
  _nt_extra_create(kindPtr: number, kindLen: number): number;
  _nt_extra_dispose(handlePtr: number): void;
  _nt_extra_destroy(handlePtr: number): void;
  _nt_extra_is_disposed(handlePtr: number): number;
  _nt_extra_init(handlePtr: number, jsonPtr: number, jsonLen: number): number;
  _nt_extra_apply_op(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_extra_apply_batch(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number
  ): number;
  _nt_extra_apply_delta(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_extra_apply_op_compact(
    handlePtr: number,
    opPtr: number,
    opLen: number,
    seedPtr: number,
    seedLen: number,
    batchOpIndex: bigint
  ): number;
  _nt_extra_apply_batch_compact(
    handlePtr: number,
    opsPtr: number,
    opsLen: number,
    seedPtr: number,
    seedLen: number
  ): number;
  _nt_extra_apply_delta_compact(handlePtr: number, deltaPtr: number, deltaLen: number): number;
  _nt_extra_get_snapshot(handlePtr: number, indent: number): number;
  _nt_extra_apply_json_patch(
    handlePtr: number,
    docPtr: number,
    docLen: number,
    patchPtr: number,
    patchLen: number
  ): number;
  _nt_extra_compute_json_patch(
    handlePtr: number,
    beforePtr: number,
    beforeLen: number,
    afterPtr: number,
    afterLen: number
  ): number;
  _nt_extra_apply_unified_diff(
    handlePtr: number,
    beforePtr: number,
    beforeLen: number,
    diffPtr: number,
    diffLen: number
  ): number;
  _nt_extra_compute_unified_diff(
    handlePtr: number,
    beforePtr: number,
    beforeLen: number,
    afterPtr: number,
    afterLen: number,
    contextLines: number
  ): number;
  _nt_extra_invert_unified_diff(handlePtr: number, diffPtr: number, diffLen: number): number;
  _nt_extra_last_output_ptr(handlePtr: number): number;
  _nt_extra_last_output_len(handlePtr: number): number;
}

type EmscriptenFactory<T> = (moduleArg?: {
  wasmBinary?: Uint8Array;
  locateFile?: (path: string) => string;
}) => Promise<T>;

const DISPOSED_JSON =
  '{"ok":false,"error":{"code":"handle_disposed","message":"Document handle has been disposed"}}';

interface FinalizerToken {
  readonly destroy: (ptr: number) => void;
  ptr: number;
}

const handleRegistry: FinalizationRegistry<FinalizerToken> | null =
  globalThis.FinalizationRegistry
    ? new globalThis.FinalizationRegistry<FinalizerToken>((token) => {
        if (token.ptr !== 0) {
          const ptr = token.ptr;
          token.ptr = 0;
          token.destroy(ptr);
        }
      })
    : null;

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

// SAFETY: ES2024 String.prototype.toWellFormed is present on modern runtimes and optional on older engines.
const toWellFormedNative = (
  String.prototype as { toWellFormed?: (this: string) => string }
).toWellFormed;

function toWellFormedString(text: string): string {
  if (toWellFormedNative !== undefined) {
    return toWellFormedNative.call(text);
  }
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += text[i] + text[i + 1];
          i += 1;
          continue;
        }
      }
      out += "\uFFFD";
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
    } else {
      out += text[i];
    }
  }
  return out;
}

function withUtf8Buffer<T>(
  instance: EmscriptenMemoryRuntime,
  text: string,
  fn: (ptr: number, byteLen: number) => T
): T {
  const normalized = toWellFormedString(text);
  const byteLen = instance.lengthBytesUTF8(normalized);
  const ptr = instance._malloc(byteLen + 1);
  if (ptr === 0) {
    throw new Error("WASM linear memory allocation failed");
  }
  try {
    instance.stringToUTF8(normalized, ptr, byteLen + 1);
    return fn(ptr, byteLen);
  } finally {
    instance._free(ptr);
  }
}

function readSmokeOutput(instance: EmscriptenSmokeInstance, handlePtr: number): string {
  const outPtr = instance._nt_doc_last_output_ptr(handlePtr);
  const outLen = instance._nt_doc_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function readWorkflowOutput(instance: EmscriptenWorkflowInstance, handlePtr: number): string {
  const outPtr = instance._nt_wf_last_output_ptr(handlePtr);
  const outLen = instance._nt_wf_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function readScriptOutput(instance: EmscriptenScriptInstance, handlePtr: number): string {
  const outPtr = instance._nt_script_last_output_ptr(handlePtr);
  const outLen = instance._nt_script_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function readStoryboardOutput(instance: EmscriptenStoryboardInstance, handlePtr: number): string {
  const outPtr = instance._nt_sb_last_output_ptr(handlePtr);
  const outLen = instance._nt_sb_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function readTimelineOutput(instance: EmscriptenTimelineInstance, handlePtr: number): string {
  const outPtr = instance._nt_tl_last_output_ptr(handlePtr);
  const outLen = instance._nt_tl_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function readExtraOutput(instance: EmscriptenExtraInstance, handlePtr: number): string {
  const outPtr = instance._nt_extra_last_output_ptr(handlePtr);
  const outLen = instance._nt_extra_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function isNumberValue(value: number): boolean {
  return (
    Number.isFinite(value) ||
    Number.isNaN(value) ||
    value === Infinity ||
    value === -Infinity
  );
}

function toNonNegativeBigInt(value: number, name: string): bigint {
  if (!isNumberValue(value)) {
    throw new TypeError(`${name} must be a non-negative integer`);
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return BigInt(value);
}

function toInt32OrDefault(
  value: number | undefined,
  defaultVal: number,
  name: string
): number {
  if (value === undefined) {
    return defaultVal;
  }
  if (!isNumberValue(value)) {
    throw new TypeError(`${name} must be an integer`);
  }
  if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) {
    throw new RangeError(`${name} must be a finite 32-bit integer`);
  }
  return value === 0 ? 0 : value;
}

function createSmokeWasmHandle(
  instance: EmscriptenSmokeInstance,
  initialJson?: string
): SmokeDocumentHandle {
  const ptr = instance._nt_doc_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM document handle");
  }

  if (initialJson !== undefined) {
    const initStatus = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_doc_smoke_init(ptr, jsonPtr, jsonLen)
    );
    if (initStatus !== NT_DOC_STATUS.OK) {
      const errJson = readSmokeOutput(instance, ptr);
      instance._nt_doc_destroy(ptr);
      throw new Error(errJson);
    }
  }

  const token: FinalizerToken = {
    destroy: (p) => instance._nt_doc_destroy(p),
    ptr,
  };

  const handle: SmokeDocumentHandle = {
    applyOp(opJson: string, idSeed: string, batchOpIndex = 0): SmokeCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_doc_smoke_apply_op(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readSmokeOutput(instance, token.ptr) };
        })
      );
    },

    getSnapshot(indent = 0): SmokeCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const normalizedIndent = toInt32OrDefault(indent, 0, "indent");
      const status = instance._nt_doc_smoke_get_snapshot(token.ptr, normalizedIndent);
      return { status, json: readSmokeOutput(instance, token.ptr) };
    },

    mintId(idSeed: string, batchOpIndex: number, mintOrdinal: number): SmokeCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      const ordinalBig = toNonNegativeBigInt(mintOrdinal, "mintOrdinal");
      return withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
        const status = instance._nt_doc_smoke_mint_id(
          token.ptr,
          seedPtr,
          seedLen,
          batchBig,
          ordinalBig
        );
        return { status, json: readSmokeOutput(instance, token.ptr) };
      });
    },

    formatJson(jsonText: string, indent = 0): SmokeCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const normalizedIndent = toInt32OrDefault(indent, 0, "indent");
      return withUtf8Buffer(instance, jsonText, (jsonPtr, jsonLen) => {
        const status = instance._nt_doc_smoke_format_json(
          token.ptr,
          jsonPtr,
          jsonLen,
          normalizedIndent
        );
        return { status, json: readSmokeOutput(instance, token.ptr) };
      });
    },

    jsNumber(value: number): SmokeCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const status = instance._nt_doc_smoke_js_number(token.ptr, value);
      return { status, json: readSmokeOutput(instance, token.ptr) };
    },

    isDisposed(): boolean {
      return token.ptr === 0 || instance._nt_doc_is_disposed(token.ptr) !== 0;
    },

    dispose(): void {
      if (token.ptr === 0) {
        return;
      }
      const currentPtr = token.ptr;
      token.ptr = 0;
      handleRegistry?.unregister(token);
      instance._nt_doc_destroy(currentPtr);
    },
  };

  handleRegistry?.register(handle, token, token);
  return handle;
}

function createWorkflowWasmHandle(
  instance: EmscriptenWorkflowInstance,
  initialJson?: string
): WorkflowDocumentHandle {
  const ptr = instance._nt_wf_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM workflow handle");
  }

  if (initialJson !== undefined && initialJson.length > 0) {
    const initStatus = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_wf_init(ptr, jsonPtr, jsonLen)
    );
    if (initStatus !== NT_DOC_STATUS.OK) {
      const errJson = readWorkflowOutput(instance, ptr);
      instance._nt_wf_destroy(ptr);
      throw new Error(errJson);
    }
  }

  const token: FinalizerToken = {
    destroy: (p) => instance._nt_wf_destroy(p),
    ptr,
  };

  const handle: WorkflowDocumentHandle = {
    applyOp(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0,
      contractsJson = ""
    ): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) =>
          withUtf8Buffer(instance, contractsJson, (cPtr, cLen) => {
            const status = instance._nt_wf_apply_op(
              token.ptr,
              opPtr,
              opLen,
              seedPtr,
              seedLen,
              batchBig,
              cPtr,
              cLen
            );
            return { status, json: readWorkflowOutput(instance, token.ptr) };
          })
        )
      );
    },

    applyBatch(
      opsJson: string,
      idSeed: string,
      contractsJson = ""
    ): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) =>
          withUtf8Buffer(instance, contractsJson, (cPtr, cLen) => {
            const status = instance._nt_wf_apply_batch(
              token.ptr,
              opsPtr,
              opsLen,
              seedPtr,
              seedLen,
              cPtr,
              cLen
            );
            return { status, json: readWorkflowOutput(instance, token.ptr) };
          })
        )
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_wf_apply_delta(token.ptr, dPtr, dLen);
        return { status, json: readWorkflowOutput(instance, token.ptr) };
      });
    },

    applyOpCompact(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0,
      contractsJson = ""
    ): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) =>
          withUtf8Buffer(instance, contractsJson, (cPtr, cLen) => {
            const status = instance._nt_wf_apply_op_compact(
              token.ptr,
              opPtr,
              opLen,
              seedPtr,
              seedLen,
              batchBig,
              cPtr,
              cLen
            );
            return { status, json: readWorkflowOutput(instance, token.ptr) };
          })
        )
      );
    },

    applyBatchCompact(
      opsJson: string,
      idSeed: string,
      contractsJson = ""
    ): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) =>
          withUtf8Buffer(instance, contractsJson, (cPtr, cLen) => {
            const status = instance._nt_wf_apply_batch_compact(
              token.ptr,
              opsPtr,
              opsLen,
              seedPtr,
              seedLen,
              cPtr,
              cLen
            );
            return { status, json: readWorkflowOutput(instance, token.ptr) };
          })
        )
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_wf_apply_delta_compact(token.ptr, dPtr, dLen);
        return { status, json: readWorkflowOutput(instance, token.ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const normalizedIndent = toInt32OrDefault(indent, 0, "indent");
      const status = instance._nt_wf_get_snapshot(token.ptr, normalizedIndent);
      return { status, json: readWorkflowOutput(instance, token.ptr) };
    },

    analyzeCode(code: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, code, (codePtr, codeLen) => {
        const status = instance._nt_wf_analyze_code(token.ptr, codePtr, codeLen);
        return { status, json: readWorkflowOutput(instance, token.ptr) };
      });
    },

    isDisposed(): boolean {
      return token.ptr === 0 || instance._nt_wf_is_disposed(token.ptr) !== 0;
    },

    dispose(): void {
      if (token.ptr === 0) {
        return;
      }
      const currentPtr = token.ptr;
      token.ptr = 0;
      handleRegistry?.unregister(token);
      instance._nt_wf_destroy(currentPtr);
    },
  };

  handleRegistry?.register(handle, token, token);
  return handle;
}

function createScriptWasmHandle(
  instance: EmscriptenScriptInstance,
  initialJson?: string
): ScriptDocumentHandle {
  const ptr = instance._nt_script_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM script handle");
  }

  if (initialJson !== undefined && initialJson.length > 0) {
    const initStatus = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_script_init(ptr, jsonPtr, jsonLen)
    );
    if (initStatus !== NT_DOC_STATUS.OK) {
      const errJson = readScriptOutput(instance, ptr);
      instance._nt_script_destroy(ptr);
      throw new Error(errJson);
    }
  }

  const token: FinalizerToken = {
    destroy: (p) => instance._nt_script_destroy(p),
    ptr,
  };

  const handle: ScriptDocumentHandle = {
    applyOp(opJson: string, idSeed: string, batchOpIndex = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_script_apply_op(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readScriptOutput(instance, token.ptr) };
        })
      );
    },

    applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_script_apply_batch(
            token.ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readScriptOutput(instance, token.ptr) };
        })
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_script_apply_delta(token.ptr, dPtr, dLen);
        return { status, json: readScriptOutput(instance, token.ptr) };
      });
    },

    applyOpCompact(opJson: string, idSeed: string, batchOpIndex = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_script_apply_op_compact(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readScriptOutput(instance, token.ptr) };
        })
      );
    },

    applyBatchCompact(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_script_apply_batch_compact(
            token.ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readScriptOutput(instance, token.ptr) };
        })
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_script_apply_delta_compact(token.ptr, dPtr, dLen);
        return { status, json: readScriptOutput(instance, token.ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const normalizedIndent = toInt32OrDefault(indent, 0, "indent");
      const status = instance._nt_script_get_snapshot(token.ptr, normalizedIndent);
      return { status, json: readScriptOutput(instance, token.ptr) };
    },

    isDisposed(): boolean {
      return token.ptr === 0 || instance._nt_script_is_disposed(token.ptr) !== 0;
    },

    dispose(): void {
      if (token.ptr === 0) {
        return;
      }
      const currentPtr = token.ptr;
      token.ptr = 0;
      handleRegistry?.unregister(token);
      instance._nt_script_destroy(currentPtr);
    },
  };

  handleRegistry?.register(handle, token, token);
  return handle;
}

function createStoryboardWasmHandle(
  instance: EmscriptenStoryboardInstance,
  initialJson?: string
): StoryboardDocumentHandle {
  const ptr = instance._nt_sb_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM storyboard handle");
  }

  if (initialJson !== undefined && initialJson.length > 0) {
    const initStatus = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_sb_init(ptr, jsonPtr, jsonLen)
    );
    if (initStatus !== NT_DOC_STATUS.OK) {
      const errJson = readStoryboardOutput(instance, ptr);
      instance._nt_sb_destroy(ptr);
      throw new Error(errJson);
    }
  }

  const token: FinalizerToken = {
    destroy: (p) => instance._nt_sb_destroy(p),
    ptr,
  };

  const handle: StoryboardDocumentHandle = {
    applyOp(opJson: string, idSeed: string, batchOpIndex = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_sb_apply_op(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readStoryboardOutput(instance, token.ptr) };
        })
      );
    },

    applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_sb_apply_batch(
            token.ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readStoryboardOutput(instance, token.ptr) };
        })
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_sb_apply_delta(token.ptr, dPtr, dLen);
        return { status, json: readStoryboardOutput(instance, token.ptr) };
      });
    },

    applyOpCompact(opJson: string, idSeed: string, batchOpIndex = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_sb_apply_op_compact(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readStoryboardOutput(instance, token.ptr) };
        })
      );
    },

    applyBatchCompact(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_sb_apply_batch_compact(
            token.ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readStoryboardOutput(instance, token.ptr) };
        })
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_sb_apply_delta_compact(token.ptr, dPtr, dLen);
        return { status, json: readStoryboardOutput(instance, token.ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const normalizedIndent = toInt32OrDefault(indent, 0, "indent");
      const status = instance._nt_sb_get_snapshot(token.ptr, normalizedIndent);
      return { status, json: readStoryboardOutput(instance, token.ptr) };
    },

    isDisposed(): boolean {
      return token.ptr === 0 || instance._nt_sb_is_disposed(token.ptr) !== 0;
    },

    dispose(): void {
      if (token.ptr === 0) {
        return;
      }
      const currentPtr = token.ptr;
      token.ptr = 0;
      handleRegistry?.unregister(token);
      instance._nt_sb_destroy(currentPtr);
    },
  };

  handleRegistry?.register(handle, token, token);
  return handle;
}

function createTimelineWasmHandle(
  instance: EmscriptenTimelineInstance,
  initialJson?: string
): TimelineDocumentHandle {
  const ptr = instance._nt_tl_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM timeline handle");
  }

  if (initialJson !== undefined && initialJson.length > 0) {
    const initStatus = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_tl_init(ptr, jsonPtr, jsonLen)
    );
    if (initStatus !== NT_DOC_STATUS.OK) {
      const errJson = readTimelineOutput(instance, ptr);
      instance._nt_tl_destroy(ptr);
      throw new Error(errJson);
    }
  }

  const token: FinalizerToken = {
    destroy: (p) => instance._nt_tl_destroy(p),
    ptr,
  };

  const handle: TimelineDocumentHandle = {
    applyOp(opJson: string, idSeed: string, batchOpIndex = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_tl_apply_op(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readTimelineOutput(instance, token.ptr) };
        })
      );
    },

    applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_tl_apply_batch(
            token.ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readTimelineOutput(instance, token.ptr) };
        })
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_tl_apply_delta(token.ptr, dPtr, dLen);
        return { status, json: readTimelineOutput(instance, token.ptr) };
      });
    },

    applyOpCompact(opJson: string, idSeed: string, batchOpIndex = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_tl_apply_op_compact(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readTimelineOutput(instance, token.ptr) };
        })
      );
    },

    applyBatchCompact(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_tl_apply_batch_compact(
            token.ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readTimelineOutput(instance, token.ptr) };
        })
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_tl_apply_delta_compact(token.ptr, dPtr, dLen);
        return { status, json: readTimelineOutput(instance, token.ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const normalizedIndent = toInt32OrDefault(indent, 0, "indent");
      const status = instance._nt_tl_get_snapshot(token.ptr, normalizedIndent);
      return { status, json: readTimelineOutput(instance, token.ptr) };
    },

    isDisposed(): boolean {
      return token.ptr === 0 || instance._nt_tl_is_disposed(token.ptr) !== 0;
    },

    dispose(): void {
      if (token.ptr === 0) {
        return;
      }
      const currentPtr = token.ptr;
      token.ptr = 0;
      handleRegistry?.unregister(token);
      instance._nt_tl_destroy(currentPtr);
    },
  };

  handleRegistry?.register(handle, token, token);
  return handle;
}

type WasmCoreName =
  | "smoke"
  | "workflow"
  | "script"
  | "storyboard"
  | "timeline"
  | "extras";

function resolveDefaultWasmUrl(coreName: WasmCoreName): URL {
  switch (coreName) {
    case "smoke":
      return new URL("../wasm/smoke.wasm", import.meta.url);
    case "workflow":
      return new URL("../wasm/workflow.wasm", import.meta.url);
    case "script":
      return new URL("../wasm/script.wasm", import.meta.url);
    case "storyboard":
      return new URL("../wasm/storyboard.wasm", import.meta.url);
    case "timeline":
      return new URL("../wasm/timeline.wasm", import.meta.url);
    case "extras":
      return new URL("../wasm/extras.wasm", import.meta.url);
  }
}

async function loadWasmFactory<T>(coreName: WasmCoreName): Promise<EmscriptenFactory<T>> {
  let imported: { default: unknown };
  // Static relative imports so Vite code-splits each core cleanly in dev &
  // production builds with zero dynamic-import warnings, and Node ESM resolves
  // ../wasm/<name>.mjs identically from both src/ and dist/.
  switch (coreName) {
    case "smoke":
      // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
      imported = await import("../wasm/smoke.mjs");
      break;
    case "workflow":
      // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
      imported = await import("../wasm/workflow.mjs");
      break;
    case "script":
      // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
      imported = await import("../wasm/script.mjs");
      break;
    case "storyboard":
      // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
      imported = await import("../wasm/storyboard.mjs");
      break;
    case "timeline":
      // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
      imported = await import("../wasm/timeline.mjs");
      break;
    case "extras":
      // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
      imported = await import("../wasm/extras.mjs");
      break;
  }
  // SAFETY: Every ../wasm/<coreName>.mjs file is generated by
  // native/document-cores/wasm/build_wasm.py with a default EmscriptenFactory export.
  return imported.default as EmscriptenFactory<T>;
}

async function readDefaultWasmBinary(coreName: WasmCoreName): Promise<Uint8Array> {
  const wasmUrl = resolveDefaultWasmUrl(coreName);
  const isNode = Boolean(globalThis.process?.versions?.node);

  if (isNode && wasmUrl.protocol === "file:") {
    const fsPromisesModule = "node:fs/promises";
    // SAFETY: Guarded by isNode so the built-in node:fs/promises module is available.
    const { readFile } = (await import(
      /* @vite-ignore */ fsPromisesModule
    )) as typeof import("node:fs/promises");
    const buffer = await readFile(wasmUrl);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  const response = await fetch(wasmUrl);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${coreName}.wasm (${response.status} ${response.statusText})`
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

let cachedSmokeInstancePromise: Promise<EmscriptenSmokeInstance> | null = null;
let cachedWorkflowInstancePromise: Promise<EmscriptenWorkflowInstance> | null = null;
let cachedScriptInstancePromise: Promise<EmscriptenScriptInstance> | null = null;
let cachedStoryboardInstancePromise: Promise<EmscriptenStoryboardInstance> | null = null;
let cachedTimelineInstancePromise: Promise<EmscriptenTimelineInstance> | null = null;
let cachedExtraInstancePromise: Promise<EmscriptenExtraInstance> | null = null;

async function instantiateWasm<T>(
  coreName: WasmCoreName,
  options?: LoadWasmCoreOptions
): Promise<T> {
  const factory = await loadWasmFactory<T>(coreName);
  const wasmBinary = options?.wasmBinary ?? (await readDefaultWasmBinary(coreName));
  return factory({ wasmBinary });
}

function runStatelessCore<TInstance extends EmscriptenMemoryRuntime>(
  instance: TInstance,
  create: (inst: TInstance) => number,
  init: (inst: TInstance, ptr: number, jsonPtr: number, jsonLen: number) => number,
  readOutput: (inst: TInstance, ptr: number) => string,
  destroy: (inst: TInstance, ptr: number) => void,
  initialJson: string,
  fn: (ptr: number) => DocumentCoreCallResult,
  allocErrorMessage: string
): DocumentCoreCallResult {
  const ptr = create(instance);
  if (ptr === 0) {
    throw new Error(allocErrorMessage);
  }
  try {
    if (initialJson.length > 0) {
      const initStatus = withUtf8Buffer(instance, initialJson, (jPtr, jLen) =>
        init(instance, ptr, jPtr, jLen)
      );
      if (initStatus !== NT_DOC_STATUS.OK) {
        return { status: initStatus, json: readOutput(instance, ptr) };
      }
    }
    return fn(ptr);
  } finally {
    destroy(instance, ptr);
  }
}

function loadCachedWasmInstance<T>(
  coreName: WasmCoreName,
  getCached: () => Promise<T> | null,
  setCached: (next: Promise<T> | null) => void,
  options?: LoadWasmCoreOptions
): Promise<T> {
  if (options?.wasmBinary) {
    return instantiateWasm<T>(coreName, options);
  }
  const existing = getCached();
  if (existing !== null) {
    return existing;
  }
  const created = instantiateWasm<T>(coreName).catch((error) => {
    if (getCached() === created) {
      setCached(null);
    }
    throw error;
  });
  setCached(created);
  return created;
}

/**
 * Loads the Phase 0 smoke WebAssembly document core module.
 */
export async function loadSmokeWasmCore(
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreModule> {
  const instance = await loadCachedWasmInstance(
    "smoke",
    () => cachedSmokeInstancePromise,
    (next) => {
      cachedSmokeInstancePromise = next;
    },
    options
  );

  return {
    backend: "wasm",
    abiVersion: 8,

    createHandle(initialJson?: string): SmokeDocumentHandle {
      return createSmokeWasmHandle(instance, initialJson);
    },

    formatJson(jsonText: string, indent = 0): SmokeCallResult {
      const handle = createSmokeWasmHandle(instance);
      try {
        return handle.formatJson(jsonText, indent);
      } finally {
        handle.dispose();
      }
    },

    jsNumber(value: number): SmokeCallResult {
      const handle = createSmokeWasmHandle(instance);
      try {
        return handle.jsNumber(value);
      } finally {
        handle.dispose();
      }
    },

    mintId(idSeed: string, batchOpIndex: number, mintOrdinal: number): SmokeCallResult {
      const handle = createSmokeWasmHandle(instance);
      try {
        return handle.mintId(idSeed, batchOpIndex, mintOrdinal);
      } finally {
        handle.dispose();
      }
    },

    applyOpStateless(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): SmokeCallResult {
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return runStatelessCore(
        instance,
        (inst) => inst._nt_doc_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_doc_smoke_init(ptr, jsonPtr, jsonLen),
        readSmokeOutput,
        (inst, ptr) => inst._nt_doc_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
              const status = instance._nt_doc_smoke_apply_op(
                ptr,
                opPtr,
                opLen,
                seedPtr,
                seedLen,
                batchBig
              );
              return { status, json: readSmokeOutput(instance, ptr) };
            })
          ),
        "Failed to allocate WASM document handle"
      );
    },
  };
}

/**
 * Loads the code-split Phase 1 workflow WebAssembly document core module (`workflow.wasm`).
 * All stateless helpers create and dispose a transient handle inside `finally`
 * so server WASM fallback never leaks resident handles in linear memory.
 */
export async function loadWorkflowWasmCore(
  options?: LoadWasmCoreOptions
): Promise<WorkflowCoreModule> {
  const instance = await loadCachedWasmInstance(
    "workflow",
    () => cachedWorkflowInstancePromise,
    (next) => {
      cachedWorkflowInstancePromise = next;
    },
    options
  );

  return {
    backend: "wasm",
    abiVersion: 8,

    createWorkflowHandle(initialJson?: string): WorkflowDocumentHandle {
      return createWorkflowWasmHandle(instance, initialJson);
    },

    evaluateWorkflowOp(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0,
      contractsJson = ""
    ): DocumentCoreCallResult {
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return runStatelessCore(
        instance,
        (inst) => inst._nt_wf_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_wf_init(ptr, jsonPtr, jsonLen),
        readWorkflowOutput,
        (inst, ptr) => inst._nt_wf_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) =>
              withUtf8Buffer(instance, contractsJson, (cPtr, cLen) => {
                const status = instance._nt_wf_apply_op(
                  ptr,
                  opPtr,
                  opLen,
                  seedPtr,
                  seedLen,
                  batchBig,
                  cPtr,
                  cLen
                );
                return { status, json: readWorkflowOutput(instance, ptr) };
              })
            )
          ),
        "Failed to allocate WASM workflow handle"
      );
    },

    evaluateWorkflowBatch(
      initialJson: string,
      opsJson: string,
      idSeed: string,
      contractsJson = ""
    ): DocumentCoreCallResult {
      return runStatelessCore(
        instance,
        (inst) => inst._nt_wf_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_wf_init(ptr, jsonPtr, jsonLen),
        readWorkflowOutput,
        (inst, ptr) => inst._nt_wf_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) =>
              withUtf8Buffer(instance, contractsJson, (cPtr, cLen) => {
                const status = instance._nt_wf_apply_batch(
                  ptr,
                  opsPtr,
                  opsLen,
                  seedPtr,
                  seedLen,
                  cPtr,
                  cLen
                );
                return { status, json: readWorkflowOutput(instance, ptr) };
              })
            )
          ),
        "Failed to allocate WASM workflow handle"
      );
    },

    applyWorkflowDelta(initialJson: string, deltaJson: string): DocumentCoreCallResult {
      return runStatelessCore(
        instance,
        (inst) => inst._nt_wf_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_wf_init(ptr, jsonPtr, jsonLen),
        readWorkflowOutput,
        (inst, ptr) => inst._nt_wf_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
            const status = instance._nt_wf_apply_delta(ptr, dPtr, dLen);
            return { status, json: readWorkflowOutput(instance, ptr) };
          }),
        "Failed to allocate WASM workflow handle"
      );
    },

    analyzeCode(code: string): DocumentCoreCallResult {
      const handle = createWorkflowWasmHandle(instance);
      try {
        return handle.analyzeCode(code);
      } finally {
        handle.dispose();
      }
    },
  };
}

export async function loadWorkflowCore(
  options?: LoadWasmCoreOptions
): Promise<WorkflowCoreModule> {
  return loadWorkflowWasmCore(options);
}

export async function createWorkflowHandle(
  initialJson?: string,
  options?: LoadWasmCoreOptions
): Promise<WorkflowDocumentHandle> {
  const mod = await loadWorkflowWasmCore(options);
  return mod.createWorkflowHandle(initialJson);
}

export async function evaluateWorkflowOp(
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  contractsJson = "",
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadWorkflowWasmCore(options);
  return mod.evaluateWorkflowOp(initialJson, opJson, idSeed, batchOpIndex, contractsJson);
}

export async function evaluateWorkflowBatch(
  initialJson: string,
  opsJson: string,
  idSeed: string,
  contractsJson = "",
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadWorkflowWasmCore(options);
  return mod.evaluateWorkflowBatch(initialJson, opsJson, idSeed, contractsJson);
}

export async function applyWorkflowDelta(
  initialJson: string,
  deltaJson: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadWorkflowWasmCore(options);
  return mod.applyWorkflowDelta(initialJson, deltaJson);
}

/**
 * Loads the code-split Phase 3 script WebAssembly document core module (`script.wasm`).
 * All stateless helpers create and dispose a transient handle inside `finally`
 * so server WASM fallback never leaks resident handles in linear memory.
 */
export async function loadScriptWasmCore(
  options?: LoadWasmCoreOptions
): Promise<ScriptCoreModule> {
  const instance = await loadCachedWasmInstance(
    "script",
    () => cachedScriptInstancePromise,
    (next) => {
      cachedScriptInstancePromise = next;
    },
    options
  );

  return {
    backend: "wasm",
    abiVersion: 8,

    createScriptHandle(initialJson?: string): ScriptDocumentHandle {
      return createScriptWasmHandle(instance, initialJson);
    },

    evaluateScriptOp(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return runStatelessCore(
        instance,
        (inst) => inst._nt_script_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_script_init(ptr, jsonPtr, jsonLen),
        readScriptOutput,
        (inst, ptr) => inst._nt_script_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
              const status = instance._nt_script_apply_op(
                ptr,
                opPtr,
                opLen,
                seedPtr,
                seedLen,
                batchBig
              );
              return { status, json: readScriptOutput(instance, ptr) };
            })
          ),
        "Failed to allocate WASM script handle"
      );
    },

    evaluateScriptBatch(
      initialJson: string,
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      return runStatelessCore(
        instance,
        (inst) => inst._nt_script_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_script_init(ptr, jsonPtr, jsonLen),
        readScriptOutput,
        (inst, ptr) => inst._nt_script_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
              const status = instance._nt_script_apply_batch(
                ptr,
                opsPtr,
                opsLen,
                seedPtr,
                seedLen
              );
              return { status, json: readScriptOutput(instance, ptr) };
            })
          ),
        "Failed to allocate WASM script handle"
      );
    },

    applyScriptDelta(initialJson: string, deltaJson: string): DocumentCoreCallResult {
      return runStatelessCore(
        instance,
        (inst) => inst._nt_script_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_script_init(ptr, jsonPtr, jsonLen),
        readScriptOutput,
        (inst, ptr) => inst._nt_script_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
            const status = instance._nt_script_apply_delta(ptr, dPtr, dLen);
            return { status, json: readScriptOutput(instance, ptr) };
          }),
        "Failed to allocate WASM script handle"
      );
    },
  };
}

export async function loadScriptCore(
  options?: LoadWasmCoreOptions
): Promise<ScriptCoreModule> {
  return loadScriptWasmCore(options);
}

export async function createScriptHandle(
  initialJson?: string,
  options?: LoadWasmCoreOptions
): Promise<ScriptDocumentHandle> {
  const mod = await loadScriptWasmCore(options);
  return mod.createScriptHandle(initialJson);
}

export async function evaluateScriptOp(
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadScriptWasmCore(options);
  return mod.evaluateScriptOp(initialJson, opJson, idSeed, batchOpIndex);
}

export async function evaluateScriptBatch(
  initialJson: string,
  opsJson: string,
  idSeed: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadScriptWasmCore(options);
  return mod.evaluateScriptBatch(initialJson, opsJson, idSeed);
}

export async function applyScriptDelta(
  initialJson: string,
  deltaJson: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadScriptWasmCore(options);
  return mod.applyScriptDelta(initialJson, deltaJson);
}

/**
 * Loads the code-split Phase 3 storyboard WebAssembly document core module (`storyboard.wasm`).
 * All stateless helpers create and dispose a transient handle inside `finally`
 * so server WASM fallback never leaks resident handles in linear memory.
 */
export async function loadStoryboardWasmCore(
  options?: LoadWasmCoreOptions
): Promise<StoryboardCoreModule> {
  const instance = await loadCachedWasmInstance(
    "storyboard",
    () => cachedStoryboardInstancePromise,
    (next) => {
      cachedStoryboardInstancePromise = next;
    },
    options
  );

  return {
    backend: "wasm",
    abiVersion: 8,

    createStoryboardHandle(initialJson?: string): StoryboardDocumentHandle {
      return createStoryboardWasmHandle(instance, initialJson);
    },

    evaluateStoryboardOp(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return runStatelessCore(
        instance,
        (inst) => inst._nt_sb_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_sb_init(ptr, jsonPtr, jsonLen),
        readStoryboardOutput,
        (inst, ptr) => inst._nt_sb_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
              const status = instance._nt_sb_apply_op(
                ptr,
                opPtr,
                opLen,
                seedPtr,
                seedLen,
                batchBig
              );
              return { status, json: readStoryboardOutput(instance, ptr) };
            })
          ),
        "Failed to allocate WASM storyboard handle"
      );
    },

    evaluateStoryboardBatch(
      initialJson: string,
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      return runStatelessCore(
        instance,
        (inst) => inst._nt_sb_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_sb_init(ptr, jsonPtr, jsonLen),
        readStoryboardOutput,
        (inst, ptr) => inst._nt_sb_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
              const status = instance._nt_sb_apply_batch(
                ptr,
                opsPtr,
                opsLen,
                seedPtr,
                seedLen
              );
              return { status, json: readStoryboardOutput(instance, ptr) };
            })
          ),
        "Failed to allocate WASM storyboard handle"
      );
    },

    applyStoryboardDelta(initialJson: string, deltaJson: string): DocumentCoreCallResult {
      return runStatelessCore(
        instance,
        (inst) => inst._nt_sb_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_sb_init(ptr, jsonPtr, jsonLen),
        readStoryboardOutput,
        (inst, ptr) => inst._nt_sb_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
            const status = instance._nt_sb_apply_delta(ptr, dPtr, dLen);
            return { status, json: readStoryboardOutput(instance, ptr) };
          }),
        "Failed to allocate WASM storyboard handle"
      );
    },
  };
}

export async function loadStoryboardCore(
  options?: LoadWasmCoreOptions
): Promise<StoryboardCoreModule> {
  return loadStoryboardWasmCore(options);
}

export async function createStoryboardHandle(
  initialJson?: string,
  options?: LoadWasmCoreOptions
): Promise<StoryboardDocumentHandle> {
  const mod = await loadStoryboardWasmCore(options);
  return mod.createStoryboardHandle(initialJson);
}

export async function evaluateStoryboardOp(
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadStoryboardWasmCore(options);
  return mod.evaluateStoryboardOp(initialJson, opJson, idSeed, batchOpIndex);
}

export async function evaluateStoryboardBatch(
  initialJson: string,
  opsJson: string,
  idSeed: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadStoryboardWasmCore(options);
  return mod.evaluateStoryboardBatch(initialJson, opsJson, idSeed);
}

export async function applyStoryboardDelta(
  initialJson: string,
  deltaJson: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadStoryboardWasmCore(options);
  return mod.applyStoryboardDelta(initialJson, deltaJson);
}

/**
 * Loads the code-split Phase 4 timeline WebAssembly document core module (`timeline.wasm`).
 * All stateless helpers create and dispose a transient handle inside `finally`
 * so server WASM fallback never leaks resident handles in linear memory.
 */
export async function loadTimelineWasmCore(
  options?: LoadWasmCoreOptions
): Promise<TimelineCoreModule> {
  const instance = await loadCachedWasmInstance(
    "timeline",
    () => cachedTimelineInstancePromise,
    (next) => {
      cachedTimelineInstancePromise = next;
    },
    options
  );

  return {
    backend: "wasm",
    abiVersion: 8,

    createTimelineHandle(initialJson?: string): TimelineDocumentHandle {
      return createTimelineWasmHandle(instance, initialJson);
    },

    evaluateTimelineOp(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return runStatelessCore(
        instance,
        (inst) => inst._nt_tl_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_tl_init(ptr, jsonPtr, jsonLen),
        readTimelineOutput,
        (inst, ptr) => inst._nt_tl_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
              const status = instance._nt_tl_apply_op(
                ptr,
                opPtr,
                opLen,
                seedPtr,
                seedLen,
                batchBig
              );
              return { status, json: readTimelineOutput(instance, ptr) };
            })
          ),
        "Failed to allocate WASM timeline handle"
      );
    },

    evaluateTimelineBatch(
      initialJson: string,
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      return runStatelessCore(
        instance,
        (inst) => inst._nt_tl_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_tl_init(ptr, jsonPtr, jsonLen),
        readTimelineOutput,
        (inst, ptr) => inst._nt_tl_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
            withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
              const status = instance._nt_tl_apply_batch(
                ptr,
                opsPtr,
                opsLen,
                seedPtr,
                seedLen
              );
              return { status, json: readTimelineOutput(instance, ptr) };
            })
          ),
        "Failed to allocate WASM timeline handle"
      );
    },

    applyTimelineDelta(initialJson: string, deltaJson: string): DocumentCoreCallResult {
      return runStatelessCore(
        instance,
        (inst) => inst._nt_tl_create(),
        (inst, ptr, jsonPtr, jsonLen) => inst._nt_tl_init(ptr, jsonPtr, jsonLen),
        readTimelineOutput,
        (inst, ptr) => inst._nt_tl_destroy(ptr),
        initialJson,
        (ptr) =>
          withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
            const status = instance._nt_tl_apply_delta(ptr, dPtr, dLen);
            return { status, json: readTimelineOutput(instance, ptr) };
          }),
        "Failed to allocate WASM timeline handle"
      );
    },

    areTimelineOpsIndependent(opA: string, opB: string): DocumentCoreCallResult {
      const ptr = instance._nt_tl_create();
      if (ptr === 0) {
        throw new Error("Failed to allocate WASM timeline handle");
      }
      try {
        return withUtf8Buffer(instance, opA, (aPtr, aLen) =>
          withUtf8Buffer(instance, opB, (bPtr, bLen) => {
            const status = instance._nt_tl_are_ops_independent(ptr, aPtr, aLen, bPtr, bLen);
            return { status, json: readTimelineOutput(instance, ptr) };
          })
        );
      } finally {
        instance._nt_tl_destroy(ptr);
      }
    },
  };
}

export async function loadTimelineCore(
  options?: LoadWasmCoreOptions
): Promise<TimelineCoreModule> {
  return loadTimelineWasmCore(options);
}

export async function createTimelineHandle(
  initialJson?: string,
  options?: LoadWasmCoreOptions
): Promise<TimelineDocumentHandle> {
  const mod = await loadTimelineWasmCore(options);
  return mod.createTimelineHandle(initialJson);
}

export async function evaluateTimelineOp(
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadTimelineWasmCore(options);
  return mod.evaluateTimelineOp(initialJson, opJson, idSeed, batchOpIndex);
}

export async function evaluateTimelineBatch(
  initialJson: string,
  opsJson: string,
  idSeed: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadTimelineWasmCore(options);
  return mod.evaluateTimelineBatch(initialJson, opsJson, idSeed);
}

export async function applyTimelineDelta(
  initialJson: string,
  deltaJson: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadTimelineWasmCore(options);
  return mod.applyTimelineDelta(initialJson, deltaJson);
}

export async function areTimelineOpsIndependent(
  opA: string,
  opB: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadTimelineWasmCore(options);
  return mod.areTimelineOpsIndependent(opA, opB);
}

function createExtraWasmHandle(
  instance: EmscriptenExtraInstance,
  kind: ExtraDocumentKindInput,
  initialJson?: string
): ExtraDocumentHandle {
  const ptr = withUtf8Buffer(instance, kind, (kPtr, kLen) =>
    instance._nt_extra_create(kPtr, kLen)
  );
  if (ptr === 0) {
    throw new Error(`Unsupported extra document kind or WASM allocation failed: ${kind}`);
  }

  if (initialJson !== undefined && initialJson.length > 0) {
    const initStatus = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_extra_init(ptr, jsonPtr, jsonLen)
    );
    if (initStatus !== NT_DOC_STATUS.OK) {
      const errJson = readExtraOutput(instance, ptr);
      instance._nt_extra_destroy(ptr);
      throw new Error(errJson);
    }
  }

  const token: FinalizerToken = {
    destroy: (p) => instance._nt_extra_destroy(p),
    ptr,
  };

  const handle: ExtraDocumentHandle = {
    applyOp(opJson: string, idSeed: string, batchOpIndex = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_extra_apply_op(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readExtraOutput(instance, token.ptr) };
        })
      );
    },

    applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_extra_apply_batch(
            token.ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readExtraOutput(instance, token.ptr) };
        })
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_extra_apply_delta(token.ptr, dPtr, dLen);
        return { status, json: readExtraOutput(instance, token.ptr) };
      });
    },

    applyOpCompact(opJson: string, idSeed: string, batchOpIndex = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_extra_apply_op_compact(
            token.ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            batchBig
          );
          return { status, json: readExtraOutput(instance, token.ptr) };
        })
      );
    },

    applyBatchCompact(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_extra_apply_batch_compact(
            token.ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readExtraOutput(instance, token.ptr) };
        })
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_extra_apply_delta_compact(token.ptr, dPtr, dLen);
        return { status, json: readExtraOutput(instance, token.ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const normalizedIndent = toInt32OrDefault(indent, 0, "indent");
      const status = instance._nt_extra_get_snapshot(token.ptr, normalizedIndent);
      return { status, json: readExtraOutput(instance, token.ptr) };
    },

    isDisposed(): boolean {
      return token.ptr === 0 || instance._nt_extra_is_disposed(token.ptr) !== 0;
    },

    dispose(): void {
      if (token.ptr === 0) {
        return;
      }
      const currentPtr = token.ptr;
      token.ptr = 0;
      handleRegistry?.unregister(token);
      instance._nt_extra_destroy(currentPtr);
    },
  };

  handleRegistry?.register(handle, token, token);
  return handle;
}

const INVALID_KIND_JSON =
  '{"ok":false,"error":{"code":"invalid_kind","message":"Unsupported extra document kind"}}';

function runStatelessExtra(
  instance: EmscriptenExtraInstance,
  kind: ExtraDocumentKindInput,
  initialJson: string,
  fn: (ptr: number) => DocumentCoreCallResult
): DocumentCoreCallResult {
  const ptr = withUtf8Buffer(instance, kind, (kPtr, kLen) =>
    instance._nt_extra_create(kPtr, kLen)
  );
  if (ptr === 0) {
    return { status: NT_DOC_STATUS.ERR_INVALID_ARGUMENT, json: INVALID_KIND_JSON };
  }
  try {
    if (initialJson.length > 0) {
      const initStatus = withUtf8Buffer(instance, initialJson, (jPtr, jLen) =>
        instance._nt_extra_init(ptr, jPtr, jLen)
      );
      if (initStatus !== NT_DOC_STATUS.OK) {
        return { status: initStatus, json: readExtraOutput(instance, ptr) };
      }
    }
    return fn(ptr);
  } finally {
    instance._nt_extra_destroy(ptr);
  }
}

/**
 * Loads the code-split Phase 5 extras WebAssembly document core module (`extras.wasm`)
 * covering `image_document` (`sketch`), `application`, `jsscript`, `game`,
 * `model3d`, and `text-document`, plus RFC 6902 JSON Patch and unified diff utilities.
 */
export async function loadExtraWasmCore(
  options?: LoadWasmCoreOptions
): Promise<ExtraCoreModule> {
  const instance = await loadCachedWasmInstance(
    "extras",
    () => cachedExtraInstancePromise,
    (next) => {
      cachedExtraInstancePromise = next;
    },
    options
  );

  return {
    backend: "wasm",
    abiVersion: 8,

    createExtraHandle(
      kind: ExtraDocumentKindInput,
      initialJson?: string
    ): ExtraDocumentHandle {
      return createExtraWasmHandle(instance, kind, initialJson);
    },

    evaluateExtraOp(
      kind: ExtraDocumentKindInput,
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      const batchBig = toNonNegativeBigInt(batchOpIndex, "batchOpIndex");
      return runStatelessExtra(instance, kind, initialJson, (ptr) =>
        withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
          withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
            const status = instance._nt_extra_apply_op(
              ptr,
              opPtr,
              opLen,
              seedPtr,
              seedLen,
              batchBig
            );
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },

    evaluateExtraBatch(
      kind: ExtraDocumentKindInput,
      initialJson: string,
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      return runStatelessExtra(instance, kind, initialJson, (ptr) =>
        withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
          withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
            const status = instance._nt_extra_apply_batch(
              ptr,
              opsPtr,
              opsLen,
              seedPtr,
              seedLen
            );
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },

    applyExtraDelta(
      kind: ExtraDocumentKindInput,
      initialJson: string,
      deltaJson: string
    ): DocumentCoreCallResult {
      return runStatelessExtra(instance, kind, initialJson, (ptr) =>
        withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
          const status = instance._nt_extra_apply_delta(ptr, dPtr, dLen);
          return { status, json: readExtraOutput(instance, ptr) };
        })
      );
    },

    applyJsonPatch(docJson: string, patchJson: string): DocumentCoreCallResult {
      return runStatelessExtra(instance, "application", "", (ptr) =>
        withUtf8Buffer(instance, docJson, (dPtr, dLen) =>
          withUtf8Buffer(instance, patchJson, (pPtr, pLen) => {
            const status = instance._nt_extra_apply_json_patch(ptr, dPtr, dLen, pPtr, pLen);
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },

    computeJsonPatch(beforeJson: string, afterJson: string): DocumentCoreCallResult {
      return runStatelessExtra(instance, "application", "", (ptr) =>
        withUtf8Buffer(instance, beforeJson, (bPtr, bLen) =>
          withUtf8Buffer(instance, afterJson, (aPtr, aLen) => {
            const status = instance._nt_extra_compute_json_patch(ptr, bPtr, bLen, aPtr, aLen);
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },

    applyUnifiedDiff(beforeText: string, diffText: string): DocumentCoreCallResult {
      return runStatelessExtra(instance, "text-document", "", (ptr) =>
        withUtf8Buffer(instance, beforeText, (bPtr, bLen) =>
          withUtf8Buffer(instance, diffText, (dPtr, dLen) => {
            const status = instance._nt_extra_apply_unified_diff(ptr, bPtr, bLen, dPtr, dLen);
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },

    computeUnifiedDiff(
      beforeText: string,
      afterText: string,
      contextLines = 3
    ): DocumentCoreCallResult {
      const normalizedContextLines = toInt32OrDefault(contextLines, 3, "contextLines");
      return runStatelessExtra(instance, "text-document", "", (ptr) =>
        withUtf8Buffer(instance, beforeText, (bPtr, bLen) =>
          withUtf8Buffer(instance, afterText, (aPtr, aLen) => {
            const status = instance._nt_extra_compute_unified_diff(
              ptr,
              bPtr,
              bLen,
              aPtr,
              aLen,
              normalizedContextLines
            );
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },

    invertUnifiedDiff(diffText: string): DocumentCoreCallResult {
      return runStatelessExtra(instance, "text-document", "", (ptr) =>
        withUtf8Buffer(instance, diffText, (dPtr, dLen) => {
          const status = instance._nt_extra_invert_unified_diff(ptr, dPtr, dLen);
          return { status, json: readExtraOutput(instance, ptr) };
        })
      );
    },
  };
}

export async function loadExtraCore(
  options?: LoadWasmCoreOptions
): Promise<ExtraCoreModule> {
  return loadExtraWasmCore(options);
}

export async function createExtraHandle(
  kind: ExtraDocumentKindInput,
  initialJson?: string,
  options?: LoadWasmCoreOptions
): Promise<ExtraDocumentHandle> {
  const mod = await loadExtraWasmCore(options);
  return mod.createExtraHandle(kind, initialJson);
}

export async function evaluateExtraOp(
  kind: ExtraDocumentKindInput,
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraWasmCore(options);
  return mod.evaluateExtraOp(kind, initialJson, opJson, idSeed, batchOpIndex);
}

export async function evaluateExtraBatch(
  kind: ExtraDocumentKindInput,
  initialJson: string,
  opsJson: string,
  idSeed: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraWasmCore(options);
  return mod.evaluateExtraBatch(kind, initialJson, opsJson, idSeed);
}

export async function applyExtraDelta(
  kind: ExtraDocumentKindInput,
  initialJson: string,
  deltaJson: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraWasmCore(options);
  return mod.applyExtraDelta(kind, initialJson, deltaJson);
}

export async function applyJsonPatch(
  docJson: string,
  patchJson: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraWasmCore(options);
  return mod.applyJsonPatch(docJson, patchJson);
}

export async function computeJsonPatch(
  beforeJson: string,
  afterJson: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraWasmCore(options);
  return mod.computeJsonPatch(beforeJson, afterJson);
}

export async function applyUnifiedDiff(
  beforeText: string,
  diffText: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraWasmCore(options);
  return mod.applyUnifiedDiff(beforeText, diffText);
}

export async function computeUnifiedDiff(
  beforeText: string,
  afterText: string,
  contextLines = 3,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraWasmCore(options);
  return mod.computeUnifiedDiff(beforeText, afterText, contextLines);
}

export async function invertUnifiedDiff(
  diffText: string,
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraWasmCore(options);
  return mod.invertUnifiedDiff(diffText);
}
