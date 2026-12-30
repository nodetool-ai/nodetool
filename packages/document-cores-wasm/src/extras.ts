import {
  createWasmLoader,
  DISPOSED_JSON,
  handleRegistry,
  withUtf8Buffer,
  toNonNegativeBigInt,
  toInt32OrDefault,
  type EmscriptenMemoryRuntime,
  type FinalizerToken
} from "./runtime.js";
import {
  NT_DOC_STATUS,
  type DocumentCoreBackendKind,
  type DocumentCoreCallResult,
  type LoadWasmCoreOptions
} from "./status.js";

export * from "./status.js";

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

function readExtraOutput(instance: EmscriptenExtraInstance, handlePtr: number): string {
  const outPtr = instance._nt_extra_last_output_ptr(handlePtr);
  const outLen = instance._nt_extra_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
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

const loadInstance = createWasmLoader<EmscriptenExtraInstance>(
  "extras",
  // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
  () => import("../wasm/extras.mjs"),
  () => new URL("../wasm/extras.wasm", import.meta.url)
);

/**
 * Loads the code-split Phase 5 extras WebAssembly document core module (`extras.wasm`)
 * covering `image_document` (`sketch`), `application`, `jsscript`, `game`,
 * `model3d`, and `text-document`, plus RFC 6902 JSON Patch and unified diff utilities.
 */
export async function loadExtraWasmCore(
  options?: LoadWasmCoreOptions
): Promise<ExtraCoreModule> {
  const instance = await loadInstance(options);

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
