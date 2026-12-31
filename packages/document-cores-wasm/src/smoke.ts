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
  type LoadWasmCoreOptions,
  type SmokeCallResult
} from "./status.js";

export * from "./status.js";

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

function readSmokeOutput(instance: EmscriptenSmokeInstance, handlePtr: number): string {
  const outPtr = instance._nt_doc_last_output_ptr(handlePtr);
  const outLen = instance._nt_doc_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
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

const loadInstance = createWasmLoader<EmscriptenSmokeInstance>(
  "smoke",
  // @ts-expect-error -- generated Emscripten ESM module without sibling .d.ts
  () => import("../wasm/smoke.mjs"),
  () => new URL("../wasm/smoke.wasm", import.meta.url)
);

/**
 * Loads the Phase 0 smoke WebAssembly document core module.
 */
export async function loadSmokeWasmCore(
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreModule> {
  const instance = await loadInstance(options);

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
