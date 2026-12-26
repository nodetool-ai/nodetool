/**
 * Jest loader for `@nodetool-ai/document-cores-wasm` that runs the REAL
 * compiled C++20 `workflow.wasm` binary inside Jest's CommonJS environment
 * (without needing `--experimental-vm-modules`), mirroring `yogaLayoutSync.cjs`.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  DocumentCoreCallResult,
  DocumentCoreModule,
  LoadWasmCoreOptions,
  WorkflowCoreModule,
  WorkflowDocumentHandle
} from "../../../packages/document-cores-wasm/src/index";

export const NT_DOC_STATUS = {
  OK: 0,
  ERR_INVALID_ARGUMENT: 1,
  ERR_OUT_OF_MEMORY: 2,
  ERR_INTERNAL: 3,
  ERR_UNKNOWN: 4,
  ERR_DISPOSED: 5,
  ERR_NOT_FOUND: 6
} as const;

export type {
  DocumentCoreBackendKind,
  DocumentCoreCallResult,
  DocumentCoreModule,
  LoadWasmCoreOptions,
  NtDocStatus,
  SmokeCallResult,
  SmokeDocumentHandle,
  WorkflowCoreModule,
  WorkflowDocumentHandle
} from "../../../packages/document-cores-wasm/src/index";

interface EmscriptenWorkflowInstance {
  UTF8ToString(ptr: number, maxBytesToRead?: number): string;
  stringToUTF8(str: string, outPtr: number, maxBytesToWrite: number): void;
  lengthBytesUTF8(str: string): number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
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
  _nt_wf_apply_delta(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
  _nt_wf_get_snapshot(handlePtr: number, indent: number): number;
  _nt_wf_analyze_code(
    handlePtr: number,
    codePtr: number,
    codeLen: number
  ): number;
  _nt_wf_last_output_ptr(handlePtr: number): number;
  _nt_wf_last_output_len(handlePtr: number): number;
}

const DISPOSED_JSON =
  '{"ok":false,"error":{"code":"handle_disposed","message":"Document handle has been disposed"}}';

function withUtf8Buffer<T>(
  instance: EmscriptenWorkflowInstance,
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

function readOutput(
  instance: EmscriptenWorkflowInstance,
  handlePtr: number
): string {
  const outPtr = instance._nt_wf_last_output_ptr(handlePtr);
  const outLen = instance._nt_wf_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function createHandle(
  instance: EmscriptenWorkflowInstance,
  initialJson?: string
): WorkflowDocumentHandle {
  let ptr = instance._nt_wf_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM workflow handle");
  }
  if (initialJson !== undefined && initialJson.length > 0) {
    const status = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_wf_init(ptr, jsonPtr, jsonLen)
    );
    if (status !== NT_DOC_STATUS.OK) {
      const errJson = readOutput(instance, ptr);
      instance._nt_wf_destroy(ptr);
      throw new Error(errJson);
    }
  }

  return {
    applyOp(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0,
      contractsJson = ""
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) =>
          withUtf8Buffer(instance, contractsJson, (cPtr, cLen) => {
            const status = instance._nt_wf_apply_op(
              ptr,
              opPtr,
              opLen,
              seedPtr,
              seedLen,
              BigInt(batchOpIndex),
              cPtr,
              cLen
            );
            return { status, json: readOutput(instance, ptr) };
          })
        )
      );
    },

    applyBatch(
      opsJson: string,
      idSeed: string,
      contractsJson = ""
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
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
            return { status, json: readOutput(instance, ptr) };
          })
        )
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_wf_apply_delta(ptr, dPtr, dLen);
        return { status, json: readOutput(instance, ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const status = instance._nt_wf_get_snapshot(ptr, indent);
      return { status, json: readOutput(instance, ptr) };
    },

    analyzeCode(code: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, code, (codePtr, codeLen) => {
        const status = instance._nt_wf_analyze_code(ptr, codePtr, codeLen);
        return { status, json: readOutput(instance, ptr) };
      });
    },

    isDisposed(): boolean {
      return ptr === 0 || instance._nt_wf_is_disposed(ptr) !== 0;
    },

    dispose(): void {
      if (ptr === 0) {
        return;
      }
      const current = ptr;
      ptr = 0;
      instance._nt_wf_destroy(current);
    }
  };
}

let cachedWorkflowInstance: Promise<EmscriptenWorkflowInstance> | null = null;

function instantiateWorkflowWasm(
  options?: LoadWasmCoreOptions
): Promise<EmscriptenWorkflowInstance> {
  const wasmDir = resolve(__dirname, "../../../packages/document-cores-wasm/wasm");
  const gluePath = resolve(wasmDir, "workflow.mjs");
  const wasmPath = resolve(wasmDir, "workflow.wasm");
  const glueUrl = pathToFileURL(gluePath).href;

  const rawGlue = readFileSync(gluePath, "utf8");
  const cjsGlue = rawGlue
    .replace(
      /await\(import\("node:module"\)\)/g,
      "({ createRequire: __ntCreateRequire })"
    )
    .replace(/import\.meta\.url/g, JSON.stringify(glueUrl))
    .replace(/export default Module;?\s*$/, "return Module;");

  // SAFETY: Evaluates the repository's own Emscripten-generated workflow.mjs glue.
  const factory = new Function("__ntCreateRequire", cjsGlue)(createRequire) as (
    moduleArg?: {
      wasmBinary?: Uint8Array;
      instantiateWasm?: (
        imports: WebAssembly.Imports,
        receiveInstance: (instance: WebAssembly.Instance) => void
      ) => WebAssembly.Exports;
    }
  ) => Promise<EmscriptenWorkflowInstance>;

  const rawBytes = options?.wasmBinary ?? readFileSync(wasmPath);
  const wasmBytes = new Uint8Array(rawBytes);
  const wasmModule = new WebAssembly.Module(wasmBytes);

  return factory({
    instantiateWasm(imports, receiveInstance) {
      const instance = new WebAssembly.Instance(wasmModule, imports);
      receiveInstance(instance);
      return instance.exports;
    }
  });
}

export async function loadWorkflowWasmCore(
  options?: LoadWasmCoreOptions
): Promise<WorkflowCoreModule> {
  const instance = options?.wasmBinary
    ? await instantiateWorkflowWasm(options)
    : await (cachedWorkflowInstance ??= instantiateWorkflowWasm());

  return {
    backend: "wasm",
    abiVersion: 8,
    createWorkflowHandle(initialJson?: string): WorkflowDocumentHandle {
      return createHandle(instance, initialJson);
    },
    evaluateWorkflowOp(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0,
      contractsJson = ""
    ): DocumentCoreCallResult {
      const handle = createHandle(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyOp(opJson, idSeed, batchOpIndex, contractsJson);
      } finally {
        handle.dispose();
      }
    },
    evaluateWorkflowBatch(
      initialJson: string,
      opsJson: string,
      idSeed: string,
      contractsJson = ""
    ): DocumentCoreCallResult {
      const handle = createHandle(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyBatch(opsJson, idSeed, contractsJson);
      } finally {
        handle.dispose();
      }
    },
    applyWorkflowDelta(
      initialJson: string,
      deltaJson: string
    ): DocumentCoreCallResult {
      const handle = createHandle(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyDelta(deltaJson);
      } finally {
        handle.dispose();
      }
    },
    analyzeCode(code: string): DocumentCoreCallResult {
      const handle = createHandle(instance);
      try {
        return handle.analyzeCode(code);
      } finally {
        handle.dispose();
      }
    }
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
  return mod.evaluateWorkflowOp(
    initialJson,
    opJson,
    idSeed,
    batchOpIndex,
    contractsJson
  );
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

export async function loadSmokeWasmCore(): Promise<DocumentCoreModule> {
  throw new Error("loadSmokeWasmCore is not used in web unit tests");
}
