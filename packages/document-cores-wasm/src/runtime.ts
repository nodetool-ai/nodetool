import { readWasm } from "#read-wasm";
import { NT_DOC_STATUS, type DocumentCoreCallResult, type LoadWasmCoreOptions } from "./status.js";

export interface EmscriptenMemoryRuntime {
  readonly HEAPU8: Uint8Array;
  UTF8ToString(ptr: number, maxBytesToRead?: number): string;
  stringToUTF8(str: string, outPtr: number, maxBytesToWrite: number): void;
  lengthBytesUTF8(str: string): number;
  _malloc(bytes: number): number;
  _free(ptr: number): void;
}

type EmscriptenFactory<T> = (moduleArg?: {
  wasmBinary?: Uint8Array;
  locateFile?: (path: string) => string;
}) => Promise<T>;

export const DISPOSED_JSON =
  '{"ok":false,"error":{"code":"handle_disposed","message":"Document handle has been disposed"}}';

export interface FinalizerToken {
  readonly destroy: (ptr: number) => void;
  ptr: number;
}

export const handleRegistry: FinalizationRegistry<FinalizerToken> | null =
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

export function withUtf8Buffer<T>(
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

export function isNumberValue(value: number): boolean {
  return (
    Number.isFinite(value) ||
    Number.isNaN(value) ||
    value === Infinity ||
    value === -Infinity
  );
}

export function toNonNegativeBigInt(value: number, name: string): bigint {
  if (!isNumberValue(value)) {
    throw new TypeError(`${name} must be a non-negative integer`);
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
  return BigInt(value);
}

export function toInt32OrDefault(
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

export function runStatelessCore<TInstance extends EmscriptenMemoryRuntime>(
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

/** Each entry supplies its own static import and asset URL for browser bundlers. */
export function createWasmLoader<T>(
  name: string,
  factory: () => Promise<{ default: EmscriptenFactory<T> }>,
  url: () => URL
): (options?: LoadWasmCoreOptions) => Promise<T> {
  let cached: Promise<T> | undefined;
  async function instantiate(bytes?: Uint8Array): Promise<T> {
    const { default: create } = await factory();
    const wasmBinary = bytes ?? await readWasm(url(), name);
    return create({ wasmBinary });
  }

  return (options) => {
    // Supplied bytes are private to the caller. A failed default load may retry.
    if (options?.wasmBinary) {
      return instantiate(options.wasmBinary);
    }
    cached ??= instantiate().catch((error) => {
      cached = undefined;
      throw error;
    });
    return cached;
  };
}
