import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import type {
  DocumentCoreCallResult,
  DocumentCoreModule,
  LoadDocumentCoreOptions,
  WorkflowCoreModule,
  WorkflowDocumentHandle,
} from "./types.js";

export {
  NT_DOC_STATUS,
  type DocumentCoreBackendKind,
  type DocumentCoreCallResult,
  type DocumentCoreModule,
  type LoadDocumentCoreOptions,
  type NtDocStatus,
  type SmokeCallResult,
  type SmokeDocumentHandle,
  type WorkflowCoreModule,
  type WorkflowDocumentHandle,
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
  loadWorkflowWasmCore(options?: { readonly wasmBinary?: Uint8Array }): Promise<WorkflowCoreModule>;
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

interface RawNapiAddonShape {
  readonly backend?: unknown;
  readonly abiVersion?: unknown;
  readonly createHandle?: unknown;
  readonly formatJson?: unknown;
  readonly jsNumber?: unknown;
  readonly mintId?: unknown;
  readonly applyOpStateless?: unknown;
  readonly createWorkflowHandle?: unknown;
  readonly evaluateWorkflowOp?: unknown;
  readonly evaluateWorkflowBatch?: unknown;
  readonly applyWorkflowDelta?: unknown;
  readonly analyzeCode?: unknown;
}

function hasAddonShape(cause: unknown): cause is RawNapiAddonShape {
  return typeof cause === "object" && cause !== null;
}

function isValidCoreModule(cause: unknown): cause is DocumentCoreModule {
  if (!hasAddonShape(cause)) {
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

function isValidWorkflowCoreModule(cause: unknown): cause is WorkflowCoreModule {
  if (!hasAddonShape(cause)) {
    return false;
  }
  return (
    (cause.backend === "napi" || cause.backend === "wasm") &&
    typeof cause.abiVersion === "number" &&
    typeof cause.createWorkflowHandle === "function" &&
    typeof cause.evaluateWorkflowOp === "function" &&
    typeof cause.evaluateWorkflowBatch === "function" &&
    typeof cause.applyWorkflowDelta === "function" &&
    typeof cause.analyzeCode === "function"
  );
}

function tryLoadRawNapiAddon(
  options?: Pick<LoadDocumentCoreOptions, "napiPath">
): RawNapiAddonShape | null {
  const req = createRequire(import.meta.url);

  const explicitPath = options?.napiPath ?? process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH;
  if (explicitPath) {
    const resolvedPath = resolve(explicitPath);
    if (!existsSync(resolvedPath)) {
      throw new Error(`Configured N-API document core addon not found: ${resolvedPath}`);
    }
    const loaded: unknown = req(resolvedPath);
    return hasAddonShape(loaded) ? loaded : null;
  }

  const platformPkg = resolvePlatformPackageName();
  if (!platformPkg) {
    return null;
  }

  try {
    const loaded: unknown = req(platformPkg);
    return hasAddonShape(loaded) ? loaded : null;
  } catch (error) {
    if (isModuleNotFound(error)) {
      return null;
    }
    throw error;
  }
}

async function importWasmPackage(): Promise<WasmPackageModule> {
  try {
    // SAFETY: @nodetool-ai/document-cores-wasm exports loadSmokeWasmCore and loadWorkflowWasmCore.
    return (await import(WASM_PACKAGE_NAME)) as WasmPackageModule;
  } catch (error) {
    if (isModuleNotFound(error)) {
      const siblingUrl = new URL("../../document-cores-wasm/dist/index.js", import.meta.url).href;
      // SAFETY: Sibling dist/index.js is the built entry point of @nodetool-ai/document-cores-wasm.
      return (await import(siblingUrl)) as WasmPackageModule;
    }
    throw error;
  }
}

/**
 * Attempts to load the native N-API v8 smoke core addon. Returns `null` when
 * no matching `.node` addon is installed on this host.
 */
export function tryLoadNapiDocumentCore(
  options?: Pick<LoadDocumentCoreOptions, "napiPath">
): DocumentCoreModule | null {
  const loaded = tryLoadRawNapiAddon(options);
  if (loaded === null) {
    return null;
  }
  if (!isValidCoreModule(loaded)) {
    if (options?.napiPath ?? process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH) {
      throw new Error("Invalid N-API document core module");
    }
    return null;
  }
  return loaded;
}

/**
 * Attempts to load the native N-API v8 workflow core addon. Returns `null`
 * when no matching `.node` addon is installed on this host.
 */
export function tryLoadNapiWorkflowCore(
  options?: Pick<LoadDocumentCoreOptions, "napiPath">
): WorkflowCoreModule | null {
  const loaded = tryLoadRawNapiAddon(options);
  if (loaded === null) {
    return null;
  }
  if (!isValidWorkflowCoreModule(loaded)) {
    if (options?.napiPath ?? process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH) {
      throw new Error("Invalid N-API workflow core module");
    }
    return null;
  }
  return loaded;
}

/**
 * Loads the WebAssembly smoke document core (`@nodetool-ai/document-cores-wasm`).
 */
export async function loadWasmDocumentCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<DocumentCoreModule> {
  const mod = await importWasmPackage();
  return mod.loadSmokeWasmCore(options);
}

/**
 * Loads the WebAssembly workflow document core (`@nodetool-ai/document-cores-wasm`).
 */
export async function loadWasmWorkflowCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<WorkflowCoreModule> {
  const mod = await importWasmPackage();
  return mod.loadWorkflowWasmCore(options);
}

/**
 * Loads the Node.js smoke document core module: uses the native N-API v8 addon
 * when present, falling back automatically to `@nodetool-ai/document-cores-wasm`.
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

/**
 * Loads the Phase 1 workflow core module: uses the native N-API v8 addon when
 * present on the host, falling back automatically to code-split `workflow.wasm`.
 */
export async function loadWorkflowCore(
  options?: LoadDocumentCoreOptions
): Promise<WorkflowCoreModule> {
  if (options?.preferBackend === "wasm") {
    return loadWasmWorkflowCore({ wasmBinary: options.wasmBinary });
  }

  const nativeCore = tryLoadNapiWorkflowCore({ napiPath: options?.napiPath });
  if (nativeCore !== null) {
    return nativeCore;
  }

  if (options?.preferBackend === "napi") {
    const pkg = resolvePlatformPackageName() ?? `${process.platform}-${process.arch}`;
    throw new Error(`Native N-API workflow core is unavailable for ${pkg}`);
  }

  return loadWasmWorkflowCore({ wasmBinary: options?.wasmBinary });
}

export async function createWorkflowHandle(
  initialJson?: string,
  options?: LoadDocumentCoreOptions
): Promise<WorkflowDocumentHandle> {
  const mod = await loadWorkflowCore(options);
  return mod.createWorkflowHandle(initialJson);
}

export async function evaluateWorkflowOp(
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  contractsJson = "",
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadWorkflowCore(options);
  return mod.evaluateWorkflowOp(initialJson, opJson, idSeed, batchOpIndex, contractsJson);
}

export async function evaluateWorkflowBatch(
  initialJson: string,
  opsJson: string,
  idSeed: string,
  contractsJson = "",
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadWorkflowCore(options);
  return mod.evaluateWorkflowBatch(initialJson, opsJson, idSeed, contractsJson);
}

export async function applyWorkflowDelta(
  initialJson: string,
  deltaJson: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadWorkflowCore(options);
  return mod.applyWorkflowDelta(initialJson, deltaJson);
}
