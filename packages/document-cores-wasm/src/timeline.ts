import {
  createWasmLoader,
  DISPOSED_JSON,
  handleRegistry,
  withUtf8Buffer,
  toNonNegativeBigInt,
  toInt32OrDefault,
  runStatelessCore,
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

function readTimelineOutput(instance: EmscriptenTimelineInstance, handlePtr: number): string {
  const outPtr = instance._nt_tl_last_output_ptr(handlePtr);
  const outLen = instance._nt_tl_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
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

const loadInstance = createWasmLoader<EmscriptenTimelineInstance>(
  "timeline",
  // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
  () => import("../wasm/timeline.mjs"),
  () => new URL("../wasm/timeline.wasm", import.meta.url)
);

/**
 * Loads the code-split Phase 4 timeline WebAssembly document core module (`timeline.wasm`).
 * All stateless helpers create and dispose a transient handle inside `finally`
 * so server WASM fallback never leaks resident handles in linear memory.
 */
export async function loadTimelineWasmCore(
  options?: LoadWasmCoreOptions
): Promise<TimelineCoreModule> {
  const instance = await loadInstance(options);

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
