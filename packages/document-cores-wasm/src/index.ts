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

export interface LoadWasmCoreOptions {
  /** Optional pre-fetched `.wasm` bytes (for browsers or custom bundlers). */
  readonly wasmBinary?: Uint8Array;
}

interface EmscriptenSmokeInstance {
  readonly HEAPU8: Uint8Array;
  UTF8ToString(ptr: number, maxBytesToRead?: number): string;
  stringToUTF8(str: string, outPtr: number, maxBytesToWrite: number): void;
  lengthBytesUTF8(str: string): number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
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

type EmscriptenFactory = (moduleArg?: {
  wasmBinary?: Uint8Array;
  locateFile?: (path: string) => string;
}) => Promise<EmscriptenSmokeInstance>;

const DISPOSED_JSON =
  '{"ok":false,"error":{"code":"handle_disposed","message":"Document handle has been disposed"}}';

interface HandleFinalizerToken {
  readonly instance: EmscriptenSmokeInstance;
  ptr: number;
}

const handleRegistry: FinalizationRegistry<HandleFinalizerToken> | null =
  globalThis.FinalizationRegistry
    ? new globalThis.FinalizationRegistry<HandleFinalizerToken>((token) => {
        if (token.ptr !== 0) {
          const ptr = token.ptr;
          token.ptr = 0;
          token.instance._nt_doc_destroy(ptr);
        }
      })
    : null;

function withUtf8Buffer<T>(
  instance: EmscriptenSmokeInstance,
  text: string,
  fn: (ptr: number, byteLen: number) => T
): T {
  const byteLen = instance.lengthBytesUTF8(text);
  const ptr = instance._malloc(byteLen + 1);
  if (ptr === 0) {
    throw new Error("WASM linear memory allocation failed");
  }
  try {
    instance.stringToUTF8(text, ptr, byteLen + 1);
    return fn(ptr, byteLen);
  } finally {
    instance._free(ptr);
  }
}

function readOutput(instance: EmscriptenSmokeInstance, handlePtr: number): string {
  const outPtr = instance._nt_doc_last_output_ptr(handlePtr);
  const outLen = instance._nt_doc_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function toNonNegativeBigInt(value: number, name: string): bigint {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return BigInt(value);
}

function createWasmHandle(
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
      const errJson = readOutput(instance, ptr);
      instance._nt_doc_destroy(ptr);
      throw new Error(errJson);
    }
  }

  const token: HandleFinalizerToken = { instance, ptr };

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
          return { status, json: readOutput(instance, token.ptr) };
        })
      );
    },

    getSnapshot(indent = 0): SmokeCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const status = instance._nt_doc_smoke_get_snapshot(token.ptr, indent);
      return { status, json: readOutput(instance, token.ptr) };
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
        return { status, json: readOutput(instance, token.ptr) };
      });
    },

    formatJson(jsonText: string, indent = 0): SmokeCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, jsonText, (jsonPtr, jsonLen) => {
        const status = instance._nt_doc_smoke_format_json(
          token.ptr,
          jsonPtr,
          jsonLen,
          indent
        );
        return { status, json: readOutput(instance, token.ptr) };
      });
    },

    jsNumber(value: number): SmokeCallResult {
      if (token.ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const status = instance._nt_doc_smoke_js_number(token.ptr, value);
      return { status, json: readOutput(instance, token.ptr) };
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

async function readDefaultWasmBinary(): Promise<Uint8Array> {
  const wasmUrl = new URL("../wasm/smoke.wasm", import.meta.url);
  const isNode = Boolean(globalThis.process?.versions?.node);

  if (isNode && wasmUrl.protocol === "file:") {
    const fsPromisesModule = "node:fs/promises";
    // SAFETY: Guarded by isNode so the built-in node:fs/promises module is available.
    const { readFile } = (await import(fsPromisesModule)) as typeof import("node:fs/promises");
    const buffer = await readFile(wasmUrl);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  }

  const response = await fetch(wasmUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch smoke.wasm (${response.status} ${response.statusText})`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

let cachedInstancePromise: Promise<EmscriptenSmokeInstance> | null = null;

async function instantiateSmokeWasm(options?: LoadWasmCoreOptions): Promise<EmscriptenSmokeInstance> {
  const factoryUrl = new URL("../wasm/smoke.mjs", import.meta.url).href;
  // SAFETY: ../wasm/smoke.mjs is generated by native/document-cores/wasm/build_wasm.py with a default EmscriptenFactory export.
  const imported = (await import(factoryUrl)) as { default: EmscriptenFactory };
  const wasmBinary = options?.wasmBinary ?? (await readDefaultWasmBinary());
  return imported.default({ wasmBinary });
}

/**
 * Loads the Phase 0 smoke WebAssembly document core module.
 * All stateless helpers create and dispose a transient handle inside `finally`
 * so server WASM fallback never leaks resident handles in linear memory.
 */
export async function loadSmokeWasmCore(
  options?: LoadWasmCoreOptions
): Promise<DocumentCoreModule> {
  let instancePromise: Promise<EmscriptenSmokeInstance>;
  if (options?.wasmBinary) {
    instancePromise = instantiateSmokeWasm(options);
  } else {
    cachedInstancePromise ??= instantiateSmokeWasm();
    instancePromise = cachedInstancePromise;
  }
  const instance = await instancePromise;

  const moduleApi: DocumentCoreModule = {
    backend: "wasm",
    abiVersion: 8,

    createHandle(initialJson?: string): SmokeDocumentHandle {
      return createWasmHandle(instance, initialJson);
    },

    formatJson(jsonText: string, indent = 0): SmokeCallResult {
      const handle = createWasmHandle(instance);
      try {
        return handle.formatJson(jsonText, indent);
      } finally {
        handle.dispose();
      }
    },

    jsNumber(value: number): SmokeCallResult {
      const handle = createWasmHandle(instance);
      try {
        return handle.jsNumber(value);
      } finally {
        handle.dispose();
      }
    },

    mintId(idSeed: string, batchOpIndex: number, mintOrdinal: number): SmokeCallResult {
      const handle = createWasmHandle(instance);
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
      const handle = createWasmHandle(instance, initialJson.length > 0 ? initialJson : undefined);
      try {
        return handle.applyOp(opJson, idSeed, batchOpIndex);
      } finally {
        handle.dispose();
      }
    },
  };

  return moduleApi;
}
