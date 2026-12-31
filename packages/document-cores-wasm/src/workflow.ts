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

function readWorkflowOutput(instance: EmscriptenWorkflowInstance, handlePtr: number): string {
  const outPtr = instance._nt_wf_last_output_ptr(handlePtr);
  const outLen = instance._nt_wf_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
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

const loadInstance = createWasmLoader<EmscriptenWorkflowInstance>(
  "workflow",
  // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
  () => import("../wasm/workflow.mjs"),
  () => new URL("../wasm/workflow.wasm", import.meta.url)
);

/**
 * Loads the code-split Phase 1 workflow WebAssembly document core module (`workflow.wasm`).
 * All stateless helpers create and dispose a transient handle inside `finally`
 * so server WASM fallback never leaks resident handles in linear memory.
 */
export async function loadWorkflowWasmCore(
  options?: LoadWasmCoreOptions
): Promise<WorkflowCoreModule> {
  const instance = await loadInstance(options);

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
