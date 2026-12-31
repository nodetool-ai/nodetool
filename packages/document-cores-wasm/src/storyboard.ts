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

function readStoryboardOutput(instance: EmscriptenStoryboardInstance, handlePtr: number): string {
  const outPtr = instance._nt_sb_last_output_ptr(handlePtr);
  const outLen = instance._nt_sb_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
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

const loadInstance = createWasmLoader<EmscriptenStoryboardInstance>(
  "storyboard",
  // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
  () => import("../wasm/storyboard.mjs"),
  () => new URL("../wasm/storyboard.wasm", import.meta.url)
);

/**
 * Loads the code-split Phase 3 storyboard WebAssembly document core module (`storyboard.wasm`).
 * All stateless helpers create and dispose a transient handle inside `finally`
 * so server WASM fallback never leaks resident handles in linear memory.
 */
export async function loadStoryboardWasmCore(
  options?: LoadWasmCoreOptions
): Promise<StoryboardCoreModule> {
  const instance = await loadInstance(options);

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
