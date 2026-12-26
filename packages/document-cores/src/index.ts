import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import type {
  DocumentCoreModule,
  LoadDocumentCoreOptions,
} from "./types.js";

export {
  NT_DOC_STATUS,
  type DocumentCoreBackendKind,
  type DocumentCoreModule,
  type LoadDocumentCoreOptions,
  type NtDocStatus,
  type SmokeCallResult,
  type SmokeDocumentHandle,
} from "./types.js";

const WASM_PACKAGE_NAME = "@nodetool-ai/document-cores-wasm";

const SUPPORTED_PLATFORM_TARGETS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-x64",
]);

interface WasmPackageModule {
  loadSmokeWasmCore(options?: { readonly wasmBinary?: Uint8Array }): Promise<DocumentCoreModule>;
}

/**
 * Returns the optional platform package name for the given platform/arch,
 * or `null` when no prebuilt N-API target exists for that combination.
 */
export function resolvePlatformPackageName(
  platform: string = process.platform,
  arch: string = process.arch
): string | null {
  const target = `${platform}-${arch}`;
  if (!SUPPORTED_PLATFORM_TARGETS.has(target)) {
    return null;
  }
  return `@nodetool-ai/document-cores-${target}`;
}

function isErrorWithCode(cause: unknown): cause is { readonly code?: unknown } {
  return typeof cause === "object" && cause !== null && "code" in cause;
}

function isModuleNotFound(cause: unknown): boolean {
  if (!isErrorWithCode(cause)) {
    return false;
  }
  return cause.code === "ERR_MODULE_NOT_FOUND" || cause.code === "MODULE_NOT_FOUND";
}

function hasCoreShape(
  cause: unknown
): cause is {
  readonly backend?: unknown;
  readonly abiVersion?: unknown;
  readonly createHandle?: unknown;
  readonly formatJson?: unknown;
  readonly jsNumber?: unknown;
  readonly mintId?: unknown;
  readonly applyOpStateless?: unknown;
} {
  return typeof cause === "object" && cause !== null;
}

function isValidCoreModule(cause: unknown): cause is DocumentCoreModule {
  if (!hasCoreShape(cause)) {
    return false;
  }
  return (
    (cause.backend === "napi" || cause.backend === "wasm") &&
    typeof cause.abiVersion === "number" &&
    typeof cause.createHandle === "function" &&
    typeof cause.formatJson === "function" &&
    typeof cause.jsNumber === "function" &&
    typeof cause.mintId === "function" &&
    typeof cause.applyOpStateless === "function"
  );
}

/**
 * Attempts to load the native N-API v8 addon. Returns `null` when no matching
 * `.node` addon is installed on this host (caller should fall back to WASM).
 */
export function tryLoadNapiDocumentCore(
  options?: Pick<LoadDocumentCoreOptions, "napiPath">
): DocumentCoreModule | null {
  const req = createRequire(import.meta.url);

  const explicitPath = options?.napiPath ?? process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH;
  if (explicitPath) {
    const resolvedPath = resolve(explicitPath);
    if (!existsSync(resolvedPath)) {
      throw new Error(`Configured N-API document core addon not found: ${resolvedPath}`);
    }
    const loaded: unknown = req(resolvedPath);
    if (!isValidCoreModule(loaded)) {
      throw new Error(`Invalid N-API document core module at ${resolvedPath}`);
    }
    return loaded;
  }

  const platformPkg = resolvePlatformPackageName();
  if (!platformPkg) {
    return null;
  }

  try {
    const loaded: unknown = req(platformPkg);
    if (!isValidCoreModule(loaded)) {
      return null;
    }
    return loaded;
  } catch (error) {
    if (isModuleNotFound(error)) {
      return null;
    }
    throw error;
  }
}

/**
 * Loads the WebAssembly document core (`@nodetool-ai/document-cores-wasm`).
 */
export async function loadWasmDocumentCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<DocumentCoreModule> {
  try {
    // SAFETY: @nodetool-ai/document-cores-wasm exports loadSmokeWasmCore matching WasmPackageModule.
    const mod = (await import(WASM_PACKAGE_NAME)) as WasmPackageModule;
    return await mod.loadSmokeWasmCore(options);
  } catch (error) {
    if (isModuleNotFound(error)) {
      const siblingUrl = new URL("../../document-cores-wasm/dist/index.js", import.meta.url).href;
      // SAFETY: Sibling dist/index.js is the built entry point of @nodetool-ai/document-cores-wasm.
      const mod = (await import(siblingUrl)) as WasmPackageModule;
      return await mod.loadSmokeWasmCore(options);
    }
    throw error;
  }
}

/**
 * Loads the Node.js document core module: uses the native N-API v8 addon when
 * present on the host, falling back automatically to `@nodetool-ai/document-cores-wasm`.
 */
export async function loadDocumentCore(
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreModule> {
  if (options?.preferBackend === "wasm") {
    return loadWasmDocumentCore({ wasmBinary: options.wasmBinary });
  }

  const nativeCore = tryLoadNapiDocumentCore({ napiPath: options?.napiPath });
  if (nativeCore !== null) {
    return nativeCore;
  }

  if (options?.preferBackend === "napi") {
    const pkg = resolvePlatformPackageName() ?? `${process.platform}-${process.arch}`;
    throw new Error(`Native N-API document core is unavailable for ${pkg}`);
  }

  return loadWasmDocumentCore({ wasmBinary: options?.wasmBinary });
}
