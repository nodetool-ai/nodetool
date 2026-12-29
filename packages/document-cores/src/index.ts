import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

import type {
  DocumentCoreCallResult,
  DocumentCoreModule,
  ExtraCoreModule,
  ExtraDocumentHandle,
  ExtraDocumentKindInput,
  LoadDocumentCoreOptions,
  ScriptCoreModule,
  ScriptDocumentHandle,
  StoryboardCoreModule,
  StoryboardDocumentHandle,
  TimelineCoreModule,
  TimelineDocumentHandle,
  WorkflowCoreModule,
  WorkflowDocumentHandle,
} from "./types.js";

export {
  NT_DOC_STATUS,
  type DocumentCoreBackendKind,
  type DocumentCoreCallResult,
  type DocumentCoreModule,
  type ExtraCoreModule,
  type ExtraDocumentHandle,
  type ExtraDocumentKindInput,
  type LoadDocumentCoreOptions,
  type NtDocStatus,
  type ScriptCoreModule,
  type ScriptDocumentHandle,
  type SmokeCallResult,
  type SmokeDocumentHandle,
  type StoryboardCoreModule,
  type StoryboardDocumentHandle,
  type TimelineCoreModule,
  type TimelineDocumentHandle,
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
  loadScriptWasmCore(options?: { readonly wasmBinary?: Uint8Array }): Promise<ScriptCoreModule>;
  loadStoryboardWasmCore(options?: {
    readonly wasmBinary?: Uint8Array;
  }): Promise<StoryboardCoreModule>;
  loadTimelineWasmCore(options?: {
    readonly wasmBinary?: Uint8Array;
  }): Promise<TimelineCoreModule>;
  loadExtraWasmCore(options?: {
    readonly wasmBinary?: Uint8Array;
  }): Promise<ExtraCoreModule>;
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
  readonly createScriptHandle?: unknown;
  readonly evaluateScriptOp?: unknown;
  readonly evaluateScriptBatch?: unknown;
  readonly applyScriptDelta?: unknown;
  readonly createStoryboardHandle?: unknown;
  readonly evaluateStoryboardOp?: unknown;
  readonly evaluateStoryboardBatch?: unknown;
  readonly applyStoryboardDelta?: unknown;
  readonly createTimelineHandle?: unknown;
  readonly evaluateTimelineOp?: unknown;
  readonly evaluateTimelineBatch?: unknown;
  readonly applyTimelineDelta?: unknown;
  readonly areTimelineOpsIndependent?: unknown;
  readonly createExtraHandle?: unknown;
  readonly evaluateExtraOp?: unknown;
  readonly evaluateExtraBatch?: unknown;
  readonly applyExtraDelta?: unknown;
  readonly applyJsonPatch?: unknown;
  readonly computeJsonPatch?: unknown;
  readonly applyUnifiedDiff?: unknown;
  readonly computeUnifiedDiff?: unknown;
  readonly invertUnifiedDiff?: unknown;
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

function isValidScriptCoreModule(cause: unknown): cause is ScriptCoreModule {
  if (!hasAddonShape(cause)) {
    return false;
  }
  return (
    (cause.backend === "napi" || cause.backend === "wasm") &&
    typeof cause.abiVersion === "number" &&
    typeof cause.createScriptHandle === "function" &&
    typeof cause.evaluateScriptOp === "function" &&
    typeof cause.evaluateScriptBatch === "function" &&
    typeof cause.applyScriptDelta === "function"
  );
}

function isValidStoryboardCoreModule(cause: unknown): cause is StoryboardCoreModule {
  if (!hasAddonShape(cause)) {
    return false;
  }
  return (
    (cause.backend === "napi" || cause.backend === "wasm") &&
    typeof cause.abiVersion === "number" &&
    typeof cause.createStoryboardHandle === "function" &&
    typeof cause.evaluateStoryboardOp === "function" &&
    typeof cause.evaluateStoryboardBatch === "function" &&
    typeof cause.applyStoryboardDelta === "function"
  );
}

function isValidTimelineCoreModule(cause: unknown): cause is TimelineCoreModule {
  if (!hasAddonShape(cause)) {
    return false;
  }
  return (
    (cause.backend === "napi" || cause.backend === "wasm") &&
    typeof cause.abiVersion === "number" &&
    typeof cause.createTimelineHandle === "function" &&
    typeof cause.evaluateTimelineOp === "function" &&
    typeof cause.evaluateTimelineBatch === "function" &&
    typeof cause.applyTimelineDelta === "function" &&
    typeof cause.areTimelineOpsIndependent === "function"
  );
}

function isValidExtraCoreModule(cause: unknown): cause is ExtraCoreModule {
  if (!hasAddonShape(cause)) {
    return false;
  }
  return (
    (cause.backend === "napi" || cause.backend === "wasm") &&
    typeof cause.abiVersion === "number" &&
    typeof cause.createExtraHandle === "function" &&
    typeof cause.evaluateExtraOp === "function" &&
    typeof cause.evaluateExtraBatch === "function" &&
    typeof cause.applyExtraDelta === "function" &&
    typeof cause.applyJsonPatch === "function" &&
    typeof cause.computeJsonPatch === "function" &&
    typeof cause.applyUnifiedDiff === "function" &&
    typeof cause.computeUnifiedDiff === "function" &&
    typeof cause.invertUnifiedDiff === "function"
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

/**
 * Attempts to load the native N-API v8 script core addon. Returns `null`
 * when no matching `.node` addon is installed on this host.
 */
export function tryLoadNapiScriptCore(
  options?: Pick<LoadDocumentCoreOptions, "napiPath">
): ScriptCoreModule | null {
  const loaded = tryLoadRawNapiAddon(options);
  if (loaded === null) {
    return null;
  }
  if (!isValidScriptCoreModule(loaded)) {
    if (options?.napiPath ?? process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH) {
      throw new Error("Invalid N-API script core module");
    }
    return null;
  }
  return loaded;
}

/**
 * Loads the code-split WebAssembly script document core (`script.wasm`).
 */
export async function loadScriptWasmCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<ScriptCoreModule> {
  const mod = await importWasmPackage();
  return mod.loadScriptWasmCore(options);
}

export async function loadWasmScriptCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<ScriptCoreModule> {
  return loadScriptWasmCore(options);
}

/**
 * Loads the Phase 3 script core module: uses the native N-API v8 addon when
 * present on the host, falling back automatically to code-split `script.wasm`.
 */
export async function loadScriptCore(
  options?: LoadDocumentCoreOptions
): Promise<ScriptCoreModule> {
  if (options?.preferBackend === "wasm") {
    return loadScriptWasmCore({ wasmBinary: options.wasmBinary });
  }

  const nativeCore = tryLoadNapiScriptCore({ napiPath: options?.napiPath });
  if (nativeCore !== null) {
    return nativeCore;
  }

  if (options?.preferBackend === "napi") {
    const pkg = resolvePlatformPackageName() ?? `${process.platform}-${process.arch}`;
    throw new Error(`Native N-API script core is unavailable for ${pkg}`);
  }

  return loadScriptWasmCore({ wasmBinary: options?.wasmBinary });
}

export async function createScriptHandle(
  initialJson?: string,
  options?: LoadDocumentCoreOptions
): Promise<ScriptDocumentHandle> {
  const mod = await loadScriptCore(options);
  return mod.createScriptHandle(initialJson);
}

export async function evaluateScriptOp(
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadScriptCore(options);
  return mod.evaluateScriptOp(initialJson, opJson, idSeed, batchOpIndex);
}

export async function evaluateScriptBatch(
  initialJson: string,
  opsJson: string,
  idSeed: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadScriptCore(options);
  return mod.evaluateScriptBatch(initialJson, opsJson, idSeed);
}

export async function applyScriptDelta(
  initialJson: string,
  deltaJson: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadScriptCore(options);
  return mod.applyScriptDelta(initialJson, deltaJson);
}

/**
 * Attempts to load the native N-API v8 storyboard core addon. Returns `null`
 * when no matching `.node` addon is installed on this host.
 */
export function tryLoadNapiStoryboardCore(
  options?: Pick<LoadDocumentCoreOptions, "napiPath">
): StoryboardCoreModule | null {
  const loaded = tryLoadRawNapiAddon(options);
  if (loaded === null) {
    return null;
  }
  if (!isValidStoryboardCoreModule(loaded)) {
    if (options?.napiPath ?? process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH) {
      throw new Error("Invalid N-API storyboard core module");
    }
    return null;
  }
  return loaded;
}

/**
 * Loads the code-split WebAssembly storyboard document core (`storyboard.wasm`).
 */
export async function loadStoryboardWasmCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<StoryboardCoreModule> {
  const mod = await importWasmPackage();
  return mod.loadStoryboardWasmCore(options);
}

export async function loadWasmStoryboardCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<StoryboardCoreModule> {
  return loadStoryboardWasmCore(options);
}

/**
 * Loads the Phase 3 storyboard core module: uses the native N-API v8 addon when
 * present on the host, falling back automatically to code-split `storyboard.wasm`.
 */
export async function loadStoryboardCore(
  options?: LoadDocumentCoreOptions
): Promise<StoryboardCoreModule> {
  if (options?.preferBackend === "wasm") {
    return loadStoryboardWasmCore({ wasmBinary: options.wasmBinary });
  }

  const nativeCore = tryLoadNapiStoryboardCore({ napiPath: options?.napiPath });
  if (nativeCore !== null) {
    return nativeCore;
  }

  if (options?.preferBackend === "napi") {
    const pkg = resolvePlatformPackageName() ?? `${process.platform}-${process.arch}`;
    throw new Error(`Native N-API storyboard core is unavailable for ${pkg}`);
  }

  return loadStoryboardWasmCore({ wasmBinary: options?.wasmBinary });
}

export async function createStoryboardHandle(
  initialJson?: string,
  options?: LoadDocumentCoreOptions
): Promise<StoryboardDocumentHandle> {
  const mod = await loadStoryboardCore(options);
  return mod.createStoryboardHandle(initialJson);
}

export async function evaluateStoryboardOp(
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadStoryboardCore(options);
  return mod.evaluateStoryboardOp(initialJson, opJson, idSeed, batchOpIndex);
}

export async function evaluateStoryboardBatch(
  initialJson: string,
  opsJson: string,
  idSeed: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadStoryboardCore(options);
  return mod.evaluateStoryboardBatch(initialJson, opsJson, idSeed);
}

export async function applyStoryboardDelta(
  initialJson: string,
  deltaJson: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadStoryboardCore(options);
  return mod.applyStoryboardDelta(initialJson, deltaJson);
}

/**
 * Attempts to load the native N-API v8 timeline core addon. Returns `null`
 * when no matching `.node` addon is installed on this host.
 */
export function tryLoadNapiTimelineCore(
  options?: Pick<LoadDocumentCoreOptions, "napiPath">
): TimelineCoreModule | null {
  const loaded = tryLoadRawNapiAddon(options);
  if (loaded === null) {
    return null;
  }
  if (!isValidTimelineCoreModule(loaded)) {
    if (options?.napiPath ?? process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH) {
      throw new Error("Invalid N-API timeline core module");
    }
    return null;
  }
  return loaded;
}

/**
 * Loads the code-split WebAssembly timeline document core (`timeline.wasm`).
 */
export async function loadTimelineWasmCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<TimelineCoreModule> {
  const mod = await importWasmPackage();
  return mod.loadTimelineWasmCore(options);
}

export async function loadWasmTimelineCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<TimelineCoreModule> {
  return loadTimelineWasmCore(options);
}

/**
 * Loads the Phase 4 timeline core module: uses the native N-API v8 addon when
 * present on the host, falling back automatically to code-split `timeline.wasm`.
 */
export async function loadTimelineCore(
  options?: LoadDocumentCoreOptions
): Promise<TimelineCoreModule> {
  if (options?.preferBackend === "wasm") {
    return loadTimelineWasmCore({ wasmBinary: options.wasmBinary });
  }

  const nativeCore = tryLoadNapiTimelineCore({ napiPath: options?.napiPath });
  if (nativeCore !== null) {
    return nativeCore;
  }

  if (options?.preferBackend === "napi") {
    const pkg = resolvePlatformPackageName() ?? `${process.platform}-${process.arch}`;
    throw new Error(`Native N-API timeline core is unavailable for ${pkg}`);
  }

  return loadTimelineWasmCore({ wasmBinary: options?.wasmBinary });
}

export async function createTimelineHandle(
  initialJson?: string,
  options?: LoadDocumentCoreOptions
): Promise<TimelineDocumentHandle> {
  const mod = await loadTimelineCore(options);
  return mod.createTimelineHandle(initialJson);
}

export async function evaluateTimelineOp(
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadTimelineCore(options);
  return mod.evaluateTimelineOp(initialJson, opJson, idSeed, batchOpIndex);
}

export async function evaluateTimelineBatch(
  initialJson: string,
  opsJson: string,
  idSeed: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadTimelineCore(options);
  return mod.evaluateTimelineBatch(initialJson, opsJson, idSeed);
}

export async function applyTimelineDelta(
  initialJson: string,
  deltaJson: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadTimelineCore(options);
  return mod.applyTimelineDelta(initialJson, deltaJson);
}

export async function areTimelineOpsIndependent(
  opA: string,
  opB: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadTimelineCore(options);
  return mod.areTimelineOpsIndependent(opA, opB);
}

/**
 * Attempts to load the native N-API v8 extra cores addon. Returns `null`
 * when no matching `.node` addon is installed on this host.
 */
export function tryLoadNapiExtraCore(
  options?: Pick<LoadDocumentCoreOptions, "napiPath">
): ExtraCoreModule | null {
  const loaded = tryLoadRawNapiAddon(options);
  if (loaded === null) {
    return null;
  }
  if (!isValidExtraCoreModule(loaded)) {
    if (options?.napiPath ?? process.env.NODETOOL_DOCUMENT_CORES_NAPI_PATH) {
      throw new Error("Invalid N-API extra core module");
    }
    return null;
  }
  return loaded;
}

/**
 * Loads the code-split WebAssembly extra document cores (`extras.wasm`).
 */
export async function loadExtraWasmCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<ExtraCoreModule> {
  const mod = await importWasmPackage();
  return mod.loadExtraWasmCore(options);
}

export async function loadWasmExtraCore(
  options?: Pick<LoadDocumentCoreOptions, "wasmBinary">
): Promise<ExtraCoreModule> {
  return loadExtraWasmCore(options);
}

/**
 * Loads the Phase 5 extra document cores module (`image_document`/`sketch`,
 * `application`, `jsscript`, `game`, `model3d`, `text-document`): uses the
 * native N-API v8 addon when present, falling back to code-split `extras.wasm`.
 */
export async function loadExtraCore(
  options?: LoadDocumentCoreOptions
): Promise<ExtraCoreModule> {
  if (options?.preferBackend === "wasm") {
    return loadExtraWasmCore({ wasmBinary: options.wasmBinary });
  }

  const nativeCore = tryLoadNapiExtraCore({ napiPath: options?.napiPath });
  if (nativeCore !== null) {
    return nativeCore;
  }

  if (options?.preferBackend === "napi") {
    const pkg = resolvePlatformPackageName() ?? `${process.platform}-${process.arch}`;
    throw new Error(`Native N-API extra core is unavailable for ${pkg}`);
  }

  return loadExtraWasmCore({ wasmBinary: options?.wasmBinary });
}

export async function createExtraHandle(
  kind: ExtraDocumentKindInput,
  initialJson?: string,
  options?: LoadDocumentCoreOptions
): Promise<ExtraDocumentHandle> {
  const mod = await loadExtraCore(options);
  return mod.createExtraHandle(kind, initialJson);
}

export async function evaluateExtraOp(
  kind: ExtraDocumentKindInput,
  initialJson: string,
  opJson: string,
  idSeed: string,
  batchOpIndex = 0,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraCore(options);
  return mod.evaluateExtraOp(kind, initialJson, opJson, idSeed, batchOpIndex);
}

export async function evaluateExtraBatch(
  kind: ExtraDocumentKindInput,
  initialJson: string,
  opsJson: string,
  idSeed: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraCore(options);
  return mod.evaluateExtraBatch(kind, initialJson, opsJson, idSeed);
}

export async function applyExtraDelta(
  kind: ExtraDocumentKindInput,
  initialJson: string,
  deltaJson: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraCore(options);
  return mod.applyExtraDelta(kind, initialJson, deltaJson);
}

export async function applyJsonPatch(
  docJson: string,
  patchJson: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraCore(options);
  return mod.applyJsonPatch(docJson, patchJson);
}

export async function computeJsonPatch(
  beforeJson: string,
  afterJson: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraCore(options);
  return mod.computeJsonPatch(beforeJson, afterJson);
}

export async function applyUnifiedDiff(
  beforeText: string,
  diffText: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraCore(options);
  return mod.applyUnifiedDiff(beforeText, diffText);
}

export async function computeUnifiedDiff(
  beforeText: string,
  afterText: string,
  contextLines = 3,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraCore(options);
  return mod.computeUnifiedDiff(beforeText, afterText, contextLines);
}

export async function invertUnifiedDiff(
  diffText: string,
  options?: LoadDocumentCoreOptions
): Promise<DocumentCoreCallResult> {
  const mod = await loadExtraCore(options);
  return mod.invertUnifiedDiff(diffText);
}
