/**
 * Jest loader for `@nodetool-ai/document-cores-wasm` that runs the REAL
 * compiled C++20 `workflow.wasm`, `script.wasm`, `storyboard.wasm`,
 * `timeline.wasm`, and `extras.wasm` binaries inside Jest's CommonJS
 * environment (without needing `--experimental-vm-modules`), mirroring
 * `yogaLayoutSync.cjs`.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  DocumentCoreCallResult,
  DocumentCoreModule,
  ExtraCoreModule,
  ExtraDocumentHandle,
  ExtraDocumentKindInput,
  LoadWasmCoreOptions,
  ScriptCoreModule,
  ScriptDocumentHandle,
  StoryboardCoreModule,
  StoryboardDocumentHandle,
  TimelineCoreModule,
  TimelineDocumentHandle,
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
  ExtraCoreModule,
  ExtraDocumentHandle,
  ExtraDocumentKindInput,
  LoadWasmCoreOptions,
  NtDocStatus,
  ScriptCoreModule,
  ScriptDocumentHandle,
  SmokeCallResult,
  SmokeDocumentHandle,
  StoryboardCoreModule,
  StoryboardDocumentHandle,
  TimelineCoreModule,
  TimelineDocumentHandle,
  WorkflowCoreModule,
  WorkflowDocumentHandle
} from "../../../packages/document-cores-wasm/src/index";

interface EmscriptenMemoryRuntime {
  UTF8ToString(ptr: number, maxBytesToRead?: number): string;
  stringToUTF8(str: string, outPtr: number, maxBytesToWrite: number): void;
  lengthBytesUTF8(str: string): number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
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
  _nt_wf_apply_delta(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_wf_apply_delta_compact(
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
  _nt_script_apply_delta(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_script_apply_delta_compact(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_sb_apply_delta(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_sb_apply_delta_compact(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_tl_apply_delta(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_tl_apply_delta_compact(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_extra_apply_delta(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_extra_apply_delta_compact(
    handlePtr: number,
    deltaPtr: number,
    deltaLen: number
  ): number;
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
  _nt_extra_invert_unified_diff(
    handlePtr: number,
    diffPtr: number,
    diffLen: number
  ): number;
  _nt_extra_last_output_ptr(handlePtr: number): number;
  _nt_extra_last_output_len(handlePtr: number): number;
}

const INVALID_KIND_JSON =
  '{"ok":false,"error":{"code":"invalid_kind","message":"Unsupported extra document kind"}}';

const DISPOSED_JSON =
  '{"ok":false,"error":{"code":"handle_disposed","message":"Document handle has been disposed"}}';

function withUtf8Buffer<T>(
  instance: EmscriptenMemoryRuntime,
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

function readScriptOutput(
  instance: EmscriptenScriptInstance,
  handlePtr: number
): string {
  const outPtr = instance._nt_script_last_output_ptr(handlePtr);
  const outLen = instance._nt_script_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function readStoryboardOutput(
  instance: EmscriptenStoryboardInstance,
  handlePtr: number
): string {
  const outPtr = instance._nt_sb_last_output_ptr(handlePtr);
  const outLen = instance._nt_sb_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function readTimelineOutput(
  instance: EmscriptenTimelineInstance,
  handlePtr: number
): string {
  const outPtr = instance._nt_tl_last_output_ptr(handlePtr);
  const outLen = instance._nt_tl_last_output_len(handlePtr);
  if (outPtr === 0 || outLen === 0) {
    return "";
  }
  return instance.UTF8ToString(outPtr, outLen);
}

function readExtraOutput(
  instance: EmscriptenExtraInstance,
  handlePtr: number
): string {
  const outPtr = instance._nt_extra_last_output_ptr(handlePtr);
  const outLen = instance._nt_extra_last_output_len(handlePtr);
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

    applyOpCompact(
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
            const status = instance._nt_wf_apply_op_compact(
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

    applyBatchCompact(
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
            const status = instance._nt_wf_apply_batch_compact(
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

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_wf_apply_delta_compact(ptr, dPtr, dLen);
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

function createScriptHandleInternal(
  instance: EmscriptenScriptInstance,
  initialJson?: string
): ScriptDocumentHandle {
  let ptr = instance._nt_script_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM script handle");
  }
  if (initialJson !== undefined && initialJson.length > 0) {
    const status = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_script_init(ptr, jsonPtr, jsonLen)
    );
    if (status !== NT_DOC_STATUS.OK) {
      const errJson = readScriptOutput(instance, ptr);
      instance._nt_script_destroy(ptr);
      throw new Error(errJson);
    }
  }

  return {
    applyOp(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_script_apply_op(
            ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            BigInt(batchOpIndex)
          );
          return { status, json: readScriptOutput(instance, ptr) };
        })
      );
    },

    applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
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
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_script_apply_delta(ptr, dPtr, dLen);
        return { status, json: readScriptOutput(instance, ptr) };
      });
    },

    applyOpCompact(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_script_apply_op_compact(
            ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            BigInt(batchOpIndex)
          );
          return { status, json: readScriptOutput(instance, ptr) };
        })
      );
    },

    applyBatchCompact(
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_script_apply_batch_compact(
            ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readScriptOutput(instance, ptr) };
        })
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_script_apply_delta_compact(ptr, dPtr, dLen);
        return { status, json: readScriptOutput(instance, ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const status = instance._nt_script_get_snapshot(ptr, indent);
      return { status, json: readScriptOutput(instance, ptr) };
    },

    isDisposed(): boolean {
      return ptr === 0 || instance._nt_script_is_disposed(ptr) !== 0;
    },

    dispose(): void {
      if (ptr === 0) {
        return;
      }
      const current = ptr;
      ptr = 0;
      instance._nt_script_destroy(current);
    }
  };
}

function createStoryboardHandleInternal(
  instance: EmscriptenStoryboardInstance,
  initialJson?: string
): StoryboardDocumentHandle {
  let ptr = instance._nt_sb_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM storyboard handle");
  }
  if (initialJson !== undefined && initialJson.length > 0) {
    const status = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_sb_init(ptr, jsonPtr, jsonLen)
    );
    if (status !== NT_DOC_STATUS.OK) {
      const errJson = readStoryboardOutput(instance, ptr);
      instance._nt_sb_destroy(ptr);
      throw new Error(errJson);
    }
  }

  return {
    applyOp(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_sb_apply_op(
            ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            BigInt(batchOpIndex)
          );
          return { status, json: readStoryboardOutput(instance, ptr) };
        })
      );
    },

    applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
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
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_sb_apply_delta(ptr, dPtr, dLen);
        return { status, json: readStoryboardOutput(instance, ptr) };
      });
    },

    applyOpCompact(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_sb_apply_op_compact(
            ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            BigInt(batchOpIndex)
          );
          return { status, json: readStoryboardOutput(instance, ptr) };
        })
      );
    },

    applyBatchCompact(
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_sb_apply_batch_compact(
            ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readStoryboardOutput(instance, ptr) };
        })
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_sb_apply_delta_compact(ptr, dPtr, dLen);
        return { status, json: readStoryboardOutput(instance, ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const status = instance._nt_sb_get_snapshot(ptr, indent);
      return { status, json: readStoryboardOutput(instance, ptr) };
    },

    isDisposed(): boolean {
      return ptr === 0 || instance._nt_sb_is_disposed(ptr) !== 0;
    },

    dispose(): void {
      if (ptr === 0) {
        return;
      }
      const current = ptr;
      ptr = 0;
      instance._nt_sb_destroy(current);
    }
  };
}

function createTimelineHandleInternal(
  instance: EmscriptenTimelineInstance,
  initialJson?: string
): TimelineDocumentHandle {
  let ptr = instance._nt_tl_create();
  if (ptr === 0) {
    throw new Error("Failed to allocate WASM timeline handle");
  }
  if (initialJson !== undefined && initialJson.length > 0) {
    const status = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_tl_init(ptr, jsonPtr, jsonLen)
    );
    if (status !== NT_DOC_STATUS.OK) {
      const errJson = readTimelineOutput(instance, ptr);
      instance._nt_tl_destroy(ptr);
      throw new Error(errJson);
    }
  }

  return {
    applyOp(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_tl_apply_op(
            ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            BigInt(batchOpIndex)
          );
          return { status, json: readTimelineOutput(instance, ptr) };
        })
      );
    },

    applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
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
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_tl_apply_delta(ptr, dPtr, dLen);
        return { status, json: readTimelineOutput(instance, ptr) };
      });
    },

    applyOpCompact(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_tl_apply_op_compact(
            ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            BigInt(batchOpIndex)
          );
          return { status, json: readTimelineOutput(instance, ptr) };
        })
      );
    },

    applyBatchCompact(
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_tl_apply_batch_compact(
            ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readTimelineOutput(instance, ptr) };
        })
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_tl_apply_delta_compact(ptr, dPtr, dLen);
        return { status, json: readTimelineOutput(instance, ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const status = instance._nt_tl_get_snapshot(ptr, indent);
      return { status, json: readTimelineOutput(instance, ptr) };
    },

    isDisposed(): boolean {
      return ptr === 0 || instance._nt_tl_is_disposed(ptr) !== 0;
    },

    dispose(): void {
      if (ptr === 0) {
        return;
      }
      const current = ptr;
      ptr = 0;
      instance._nt_tl_destroy(current);
    }
  };
}

let cachedWorkflowInstance: Promise<EmscriptenWorkflowInstance> | null = null;
let cachedScriptInstance: Promise<EmscriptenScriptInstance> | null = null;
let cachedStoryboardInstance: Promise<EmscriptenStoryboardInstance> | null =
  null;
let cachedTimelineInstance: Promise<EmscriptenTimelineInstance> | null = null;
let cachedExtraInstance: Promise<EmscriptenExtraInstance> | null = null;

function createExtraHandleInternal(
  instance: EmscriptenExtraInstance,
  kind: ExtraDocumentKindInput,
  initialJson?: string
): ExtraDocumentHandle {
  let ptr = withUtf8Buffer(instance, kind, (kPtr, kLen) =>
    instance._nt_extra_create(kPtr, kLen)
  );
  if (ptr === 0) {
    throw new Error(
      `Unsupported extra document kind or WASM allocation failed: ${kind}`
    );
  }
  if (initialJson !== undefined && initialJson.length > 0) {
    const status = withUtf8Buffer(instance, initialJson, (jsonPtr, jsonLen) =>
      instance._nt_extra_init(ptr, jsonPtr, jsonLen)
    );
    if (status !== NT_DOC_STATUS.OK) {
      const errJson = readExtraOutput(instance, ptr);
      instance._nt_extra_destroy(ptr);
      throw new Error(errJson);
    }
  }

  return {
    applyOp(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_extra_apply_op(
            ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            BigInt(batchOpIndex)
          );
          return { status, json: readExtraOutput(instance, ptr) };
        })
      );
    },

    applyBatch(opsJson: string, idSeed: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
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
      );
    },

    applyDelta(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_extra_apply_delta(ptr, dPtr, dLen);
        return { status, json: readExtraOutput(instance, ptr) };
      });
    },

    applyOpCompact(
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_extra_apply_op_compact(
            ptr,
            opPtr,
            opLen,
            seedPtr,
            seedLen,
            BigInt(batchOpIndex)
          );
          return { status, json: readExtraOutput(instance, ptr) };
        })
      );
    },

    applyBatchCompact(
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, opsJson, (opsPtr, opsLen) =>
        withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
          const status = instance._nt_extra_apply_batch_compact(
            ptr,
            opsPtr,
            opsLen,
            seedPtr,
            seedLen
          );
          return { status, json: readExtraOutput(instance, ptr) };
        })
      );
    },

    applyDeltaCompact(deltaJson: string): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      return withUtf8Buffer(instance, deltaJson, (dPtr, dLen) => {
        const status = instance._nt_extra_apply_delta_compact(ptr, dPtr, dLen);
        return { status, json: readExtraOutput(instance, ptr) };
      });
    },

    getSnapshot(indent = 0): DocumentCoreCallResult {
      if (ptr === 0) {
        return { status: NT_DOC_STATUS.ERR_DISPOSED, json: DISPOSED_JSON };
      }
      const status = instance._nt_extra_get_snapshot(ptr, indent);
      return { status, json: readExtraOutput(instance, ptr) };
    },

    isDisposed(): boolean {
      return ptr === 0 || instance._nt_extra_is_disposed(ptr) !== 0;
    },

    dispose(): void {
      if (ptr === 0) {
        return;
      }
      const current = ptr;
      ptr = 0;
      instance._nt_extra_destroy(current);
    }
  };
}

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
    return {
      status: NT_DOC_STATUS.ERR_INVALID_ARGUMENT,
      json: INVALID_KIND_JSON
    };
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

function instantiateWasmModule<T>(
  baseName: "workflow" | "script" | "storyboard" | "timeline" | "extras",
  options?: LoadWasmCoreOptions
): Promise<T> {
  const wasmDir = resolve(__dirname, "../../../packages/document-cores-wasm/wasm");
  const gluePath = resolve(wasmDir, `${baseName}.mjs`);
  const wasmPath = resolve(wasmDir, `${baseName}.wasm`);
  const glueUrl = pathToFileURL(gluePath).href;

  const rawGlue = readFileSync(gluePath, "utf8");
  const cjsGlue = rawGlue
    .replace(
      /await\(import\("node:module"\)\)/g,
      "({ createRequire: __ntCreateRequire })"
    )
    .replace(/import\.meta\.url/g, JSON.stringify(glueUrl))
    .replace(/export default Module;?\s*$/, "return Module;");

  // SAFETY: Evaluates the repository's own Emscripten-generated .mjs glue.
  const factory = new Function("__ntCreateRequire", cjsGlue)(createRequire) as (
    moduleArg?: {
      wasmBinary?: Uint8Array;
      instantiateWasm?: (
        imports: WebAssembly.Imports,
        receiveInstance: (instance: WebAssembly.Instance) => void
      ) => WebAssembly.Exports;
    }
  ) => Promise<T>;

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
    ? await instantiateWasmModule<EmscriptenWorkflowInstance>(
        "workflow",
        options
      )
    : await (cachedWorkflowInstance ??=
        instantiateWasmModule<EmscriptenWorkflowInstance>("workflow"));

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

export async function loadScriptWasmCore(
  options?: LoadWasmCoreOptions
): Promise<ScriptCoreModule> {
  const instance = options?.wasmBinary
    ? await instantiateWasmModule<EmscriptenScriptInstance>("script", options)
    : await (cachedScriptInstance ??=
        instantiateWasmModule<EmscriptenScriptInstance>("script"));

  return {
    backend: "wasm",
    abiVersion: 8,
    createScriptHandle(initialJson?: string): ScriptDocumentHandle {
      return createScriptHandleInternal(instance, initialJson);
    },
    evaluateScriptOp(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      const handle = createScriptHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyOp(opJson, idSeed, batchOpIndex);
      } finally {
        handle.dispose();
      }
    },
    evaluateScriptBatch(
      initialJson: string,
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      const handle = createScriptHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyBatch(opsJson, idSeed);
      } finally {
        handle.dispose();
      }
    },
    applyScriptDelta(
      initialJson: string,
      deltaJson: string
    ): DocumentCoreCallResult {
      const handle = createScriptHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyDelta(deltaJson);
      } finally {
        handle.dispose();
      }
    }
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

export async function loadStoryboardWasmCore(
  options?: LoadWasmCoreOptions
): Promise<StoryboardCoreModule> {
  const instance = options?.wasmBinary
    ? await instantiateWasmModule<EmscriptenStoryboardInstance>(
        "storyboard",
        options
      )
    : await (cachedStoryboardInstance ??=
        instantiateWasmModule<EmscriptenStoryboardInstance>("storyboard"));

  return {
    backend: "wasm",
    abiVersion: 8,
    createStoryboardHandle(initialJson?: string): StoryboardDocumentHandle {
      return createStoryboardHandleInternal(instance, initialJson);
    },
    evaluateStoryboardOp(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      const handle = createStoryboardHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyOp(opJson, idSeed, batchOpIndex);
      } finally {
        handle.dispose();
      }
    },
    evaluateStoryboardBatch(
      initialJson: string,
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      const handle = createStoryboardHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyBatch(opsJson, idSeed);
      } finally {
        handle.dispose();
      }
    },
    applyStoryboardDelta(
      initialJson: string,
      deltaJson: string
    ): DocumentCoreCallResult {
      const handle = createStoryboardHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyDelta(deltaJson);
      } finally {
        handle.dispose();
      }
    }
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

export async function loadTimelineWasmCore(
  options?: LoadWasmCoreOptions
): Promise<TimelineCoreModule> {
  const instance = options?.wasmBinary
    ? await instantiateWasmModule<EmscriptenTimelineInstance>(
        "timeline",
        options
      )
    : await (cachedTimelineInstance ??=
        instantiateWasmModule<EmscriptenTimelineInstance>("timeline"));

  return {
    backend: "wasm",
    abiVersion: 8,
    createTimelineHandle(initialJson?: string): TimelineDocumentHandle {
      return createTimelineHandleInternal(instance, initialJson);
    },
    evaluateTimelineOp(
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      const handle = createTimelineHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyOp(opJson, idSeed, batchOpIndex);
      } finally {
        handle.dispose();
      }
    },
    evaluateTimelineBatch(
      initialJson: string,
      opsJson: string,
      idSeed: string
    ): DocumentCoreCallResult {
      const handle = createTimelineHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyBatch(opsJson, idSeed);
      } finally {
        handle.dispose();
      }
    },
    applyTimelineDelta(
      initialJson: string,
      deltaJson: string
    ): DocumentCoreCallResult {
      const handle = createTimelineHandleInternal(
        instance,
        initialJson.length > 0 ? initialJson : undefined
      );
      try {
        return handle.applyDelta(deltaJson);
      } finally {
        handle.dispose();
      }
    },
    areTimelineOpsIndependent(opA: string, opB: string): DocumentCoreCallResult {
      const ptr = instance._nt_tl_create();
      if (ptr === 0) {
        throw new Error("Failed to allocate WASM timeline handle");
      }
      try {
        return withUtf8Buffer(instance, opA, (aPtr, aLen) =>
          withUtf8Buffer(instance, opB, (bPtr, bLen) => {
            const status = instance._nt_tl_are_ops_independent(
              ptr,
              aPtr,
              aLen,
              bPtr,
              bLen
            );
            return { status, json: readTimelineOutput(instance, ptr) };
          })
        );
      } finally {
        instance._nt_tl_destroy(ptr);
      }
    }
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

export async function loadExtraWasmCore(
  options?: LoadWasmCoreOptions
): Promise<ExtraCoreModule> {
  const instance = options?.wasmBinary
    ? await instantiateWasmModule<EmscriptenExtraInstance>("extras", options)
    : await (cachedExtraInstance ??=
        instantiateWasmModule<EmscriptenExtraInstance>("extras"));

  return {
    backend: "wasm",
    abiVersion: 8,
    createExtraHandle(
      kind: ExtraDocumentKindInput,
      initialJson?: string
    ): ExtraDocumentHandle {
      return createExtraHandleInternal(instance, kind, initialJson);
    },
    evaluateExtraOp(
      kind: ExtraDocumentKindInput,
      initialJson: string,
      opJson: string,
      idSeed: string,
      batchOpIndex = 0
    ): DocumentCoreCallResult {
      return runStatelessExtra(instance, kind, initialJson, (ptr) =>
        withUtf8Buffer(instance, opJson, (opPtr, opLen) =>
          withUtf8Buffer(instance, idSeed, (seedPtr, seedLen) => {
            const status = instance._nt_extra_apply_op(
              ptr,
              opPtr,
              opLen,
              seedPtr,
              seedLen,
              BigInt(batchOpIndex)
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
            const status = instance._nt_extra_apply_json_patch(
              ptr,
              dPtr,
              dLen,
              pPtr,
              pLen
            );
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },
    computeJsonPatch(
      beforeJson: string,
      afterJson: string
    ): DocumentCoreCallResult {
      return runStatelessExtra(instance, "application", "", (ptr) =>
        withUtf8Buffer(instance, beforeJson, (bPtr, bLen) =>
          withUtf8Buffer(instance, afterJson, (aPtr, aLen) => {
            const status = instance._nt_extra_compute_json_patch(
              ptr,
              bPtr,
              bLen,
              aPtr,
              aLen
            );
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },
    applyUnifiedDiff(
      beforeText: string,
      diffText: string
    ): DocumentCoreCallResult {
      return runStatelessExtra(instance, "text-document", "", (ptr) =>
        withUtf8Buffer(instance, beforeText, (bPtr, bLen) =>
          withUtf8Buffer(instance, diffText, (dPtr, dLen) => {
            const status = instance._nt_extra_apply_unified_diff(
              ptr,
              bPtr,
              bLen,
              dPtr,
              dLen
            );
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
      return runStatelessExtra(instance, "text-document", "", (ptr) =>
        withUtf8Buffer(instance, beforeText, (bPtr, bLen) =>
          withUtf8Buffer(instance, afterText, (aPtr, aLen) => {
            const status = instance._nt_extra_compute_unified_diff(
              ptr,
              bPtr,
              bLen,
              aPtr,
              aLen,
              contextLines
            );
            return { status, json: readExtraOutput(instance, ptr) };
          })
        )
      );
    },
    invertUnifiedDiff(diffText: string): DocumentCoreCallResult {
      return runStatelessExtra(instance, "text-document", "", (ptr) =>
        withUtf8Buffer(instance, diffText, (dPtr, dLen) => {
          const status = instance._nt_extra_invert_unified_diff(
            ptr,
            dPtr,
            dLen
          );
          return { status, json: readExtraOutput(instance, ptr) };
        })
      );
    }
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

export async function loadSmokeWasmCore(): Promise<DocumentCoreModule> {
  throw new Error("loadSmokeWasmCore is not used in web unit tests");
}
