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

export interface LoadWasmCoreOptions {
  /** Optional pre-fetched `.wasm` bytes (for browsers or custom bundlers). */
  readonly wasmBinary?: Uint8Array;
}
