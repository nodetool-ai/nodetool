import type { AppRunContext, AppRunCostAccount, AppRunDocumentRef } from "./run-context.js";
import { getRunTraceScope, type RunTraceScope } from "./run-trace-context.js";
import { traceStorageAdapter } from "./traced-storage.js";
import { CostLedger } from "@nodetool-ai/runtime-core/cost-ledger";
import type {
  GenerationHost,
  GenerationStreamAssetArgs
} from "./node-context/context-host.js";
import * as generation from "./node-context/generation.js";
import { waitForRetry } from "./node-context/generation.js";
import * as messageMedia from "./node-context/message-media.js";
import * as providerDispatch from "./node-context/provider-dispatch.js";
/**
 * ProcessingContext – runtime context for node execution.
 *
 * Port of src/nodetool/workflows/processing_context.py.
 *
 * Provides:
 *   - Message queue for emitting ProcessingMessages.
 *   - Cache get/set interface.
 *   - Output normalization (sanitize memory URIs, etc.).
 *   - Asset handling with pluggable storage adapters.
 */

import type {
  AssetRef,
  Entity,
  GenerationOrigin,
  GenerationReceipt,
  ProcessingMessage,
  ProviderCost
} from "@nodetool-ai/protocol";
import {
  assetFileNameCandidates,
  isShortResourceId,
  packageAssetHttpPath,
  parsePackageAssetUri
} from "@nodetool-ai/protocol";
import { AgentMemory } from "./agent-memory.js";
import {
  recordInvocationAsset,
  recordInvocationCost,
  setNodeCost
} from "./invocation-account.js";
import { VariableChannel } from "./variable-channel.js";
import { loadMediaRefBytes } from "./media-ref-bytes.js";
import { privateMediaFetchAllowed } from "./external-media-fetch.js";
import { isSafePublicHttpsUrl, safeFetch } from "./providers/safe-url.js";
import {
  requestVideoToAudio,
  VIDEO_TO_AUDIO_TASK,
  VideoToAudioRequest
} from "./providers/video-to-audio.js";
import { encodeRawImageRef } from "./image-codec.js";
import { extForImageMime, sniffImageMime } from "./providers/image-mime.js";
import {
  type GenerationProviderRequestOptions,
  type GenerationReceiptScopeOptions,
  currentGenerationReceipt,
  insideGenerationScope
} from "./generation-receipt.js";
import { generationRegistry, type GenerationDelivery } from "./generation-registry.js";
import {
  isCallable,
  isNonEmptyString,
  isObjectLike,
  isRecord,
  isString
} from "@nodetool-ai/protocol";
import {
  getNodeBuiltinSync,
  readPackageMedia,
  stripTrailingSlashes
} from "@nodetool-ai/config";
import type { StorageAdapter, StorageEntry } from "@nodetool-ai/storage";
import type {
  AssetCreateParamsLike,
  AssetInfoEntry,
  AssetOutputMode,
  EntityUpsertResult,
  FolderAssetEntry,
  MessageCreateRequestLike,
  ModelInterfaceArgs,
  NodeContext,
  NodeContextCopyOptions,
  NodeContextTypes,
  PersistedRecordLike,
  ProcessingContextModelInterfaces,
  StagedAssetImport,
  ThreadMessagesResultLike
} from "@nodetool-ai/runtime-core";
import {
  HostError,
  assertLocalPathIsOwn,
  createContextHost,
  createLocalWorkspace,
  localPathIsInNestedFolder,
  notGrantedError,
  parseHostFetchAuth,
  type Host,
  type HostExecOptions,
  type HostExecResult,
  type HostFetchInit,
  type RawAssetRecord,
  type RawImageDocumentRecord,
  type RawScriptRecord,
  type RawStoryboardRecord,
  type RawTimelineSequenceRecord
} from "@nodetool-ai/runtime-core";
import {
  WorkspaceReservedPathError,
  isReservedWorkspaceKey,
  type Workspace
} from "./workspace.js";

// `node:fs/promises`, `node:path`, `node:url`, `node:crypto` are loaded
// lazily so this module loads in browser / Edge runtimes. `resolveWorkspacePath`
// and the `randomUUID` fallback both degrade gracefully when these are
// unavailable.
export {
  ACTIVE_MODEL_CONTEXT_KEY,
  mediaResolverFor,
  type ActiveModelSelection
} from "./active-model.js";

const nodeCrypto =
  getNodeBuiltinSync<typeof import("node:crypto")>("node:crypto");
const nodeFs = getNodeBuiltinSync<typeof import("node:fs")>("node:fs");
const nodeFsP =
  getNodeBuiltinSync<typeof import("node:fs/promises")>("node:fs/promises");
const nodeOs = getNodeBuiltinSync<typeof import("node:os")>("node:os");
const nodePath = getNodeBuiltinSync<typeof import("node:path")>("node:path");
const nodeUrl = getNodeBuiltinSync<typeof import("node:url")>("node:url");

const randomUUID = nodeCrypto?.randomUUID
  ? nodeCrypto.randomUUID
  : (): string => {
      const g = globalThis as { crypto?: { randomUUID?: () => string } };
      if (g.crypto?.randomUUID) return g.crypto.randomUUID();
      return `id_${Date.now().toString(36)}_${Math.random()
        .toString(36)
        .slice(2, 10)}`;
    };

/**
 * `process` is undefined in browser/edge runtimes. Reading `process.env`
 * directly there throws `ReferenceError`, so this context (constructed by the
 * in-browser workflow runner too) reads env through this guard instead.
 */
const safeProcessEnv = (): Record<string, string | undefined> =>
  typeof process !== "undefined" && process.env ? process.env : {};

// Eager local bindings; unavailable off-Node, throw at call time.
const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function notOnNode(api: string): never {
  throw new Error(
    `${api} is unavailable in this runtime — configure a StorageAdapter instead`
  );
}
const mkdir = (...a: Parameters<typeof import("node:fs/promises").mkdir>) =>
  nodeFsP ? nodeFsP.mkdir(...a) : notOnNode("node:fs/promises.mkdir");
const readFile = (
  ...a: Parameters<typeof import("node:fs/promises").readFile>
) =>
  nodeFsP ? nodeFsP.readFile(...a) : notOnNode("node:fs/promises.readFile");
const writeFile = (
  ...a: Parameters<typeof import("node:fs/promises").writeFile>
) =>
  nodeFsP ? nodeFsP.writeFile(...a) : notOnNode("node:fs/promises.writeFile");

const basename = (p: string, ext?: string): string =>
  nodePath ? nodePath.basename(p, ext) : notOnNode("node:path.basename");
const dirname = (p: string): string =>
  nodePath ? nodePath.dirname(p) : notOnNode("node:path.dirname");
const extname = (p: string): string =>
  nodePath ? nodePath.extname(p) : notOnNode("node:path.extname");
const isAbsolute = (p: string): boolean =>
  nodePath ? nodePath.isAbsolute(p) : notOnNode("node:path.isAbsolute");
const join = (...parts: string[]): string =>
  nodePath ? nodePath.join(...parts) : notOnNode("node:path.join");
const relative = (from: string, to: string): string =>
  nodePath ? nodePath.relative(from, to) : notOnNode("node:path.relative");
const resolve = (...parts: string[]): string =>
  nodePath ? nodePath.resolve(...parts) : notOnNode("node:path.resolve");

const pathToFileURL = (p: string): URL =>
  nodeUrl ? nodeUrl.pathToFileURL(p) : notOnNode("node:url.pathToFileURL");
import type {
  BaseProvider,
  EndpointCallRequest,
  EndpointCallResult,
  EndpointProgress
} from "./providers/base-provider.js";
import type {
  EncodedAudioResult,
  Message,
  ProviderStreamItem
} from "./providers/types.js";
import type { NodeExecutor } from "./node-executor.js";
import {
  getProcessSandboxModuleCatalog,
  type SandboxModuleCatalog
} from "./sandbox-module-catalog.js";

// Re-exported from the narrow `/context` subpath so a browser client can type
// its own catalog without importing the package root (providers, tracing).
export type { SandboxModuleCatalog } from "./sandbox-module-catalog.js";

// ---------------------------------------------------------------------------
// Cache interface
// ---------------------------------------------------------------------------

/**
 * A key/value cache for node results.
 *
 * One instance holds the results of many different nodes, so the value type
 * belongs to the key, not to the cache: each caller names the type it stored
 * under that key.
 */
export interface CacheAdapter {
  get<TValue>(key: string): Promise<TValue | undefined>;
  set<TValue>(key: string, value: TValue, ttlSeconds?: number): Promise<void>;
  has(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
}

/**
 * In-memory cache adapter (default for tests and single-process execution).
 */
export class MemoryCache implements CacheAdapter {
  private _store = new Map<
    string,
    { value: unknown; expires: number | null }
  >();

  async get<TValue>(key: string): Promise<TValue | undefined> {
    const entry = this._store.get(key);
    if (!entry) return undefined;
    if (entry.expires !== null && Date.now() > entry.expires) {
      this._store.delete(key);
      return undefined;
    }
    // SAFETY: `TValue` is what the caller stored under this key; a cache
    // hands back exactly the value `set` was given for it.
    return entry.value as TValue;
  }

  async set<TValue>(
    key: string,
    value: TValue,
    ttlSeconds?: number
  ): Promise<void> {
    const expires = ttlSeconds ? Date.now() + ttlSeconds * 1000 : null;
    this._store.set(key, { value, expires });
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== undefined;
  }

  async delete(key: string): Promise<void> {
    this._store.delete(key);
  }
}

/**
 * The storage contract lives in `@nodetool-ai/storage`; it is re-exported here
 * so `@nodetool-ai/runtime/context` — the browser/Edge entry point — keeps
 * naming it without pulling that package's Node-only implementations in.
 */
export type {
  StorageAdapter,
  StorageEntry,
  StorageListResult,
  StorageStat
} from "@nodetool-ai/storage";

/**
 * The node-facing contract and the persistence port live in
 * `@nodetool-ai/runtime-core`. They are re-exported here for existing imports.
 */
export type {
  AssetCreateParamsLike,
  AssetInfoEntry,
  AssetOutputMode,
  EntityUpsertArgs,
  EntityUpsertResult,
  FolderAssetEntry,
  MessageCreateRequestLike,
  NodeContext,
  PersistedRecordLike,
  ProcessingContextModelInterfaces,
  ThreadMessagesResultLike
} from "@nodetool-ai/runtime-core";

export type ProviderCapability =
  | "generate_message"
  | "generate_messages"
  | "text_to_image"
  | "image_to_image"
  | "inpainting"
  | "outpaint_image"
  | "upscale_image"
  | "remove_background"
  | "relight_image"
  | "segment_image"
  | "vectorize_image"
  | "estimate_depth"
  | "svg_layering"
  | "video_to_image"
  | "layer_decomposition"
  | "dense_perception"
  | "text_to_video"
  | "image_to_video"
  | "reference_to_video"
  | "video_to_video"
  | "extend_video"
  | "upscale_video"
  | "interpolate_video"
  | "outpaint_video"
  | "matte_video"
  | "lip_sync"
  | "text_to_speech"
  | "text_to_music"
  | "text_to_sound"
  | "music_cover"
  | "music_extend"
  | "music_inpaint"
  | "stem_separation"
  | "audio_to_audio"
  | "video_to_audio"
  | "automatic_speech_recognition"
  | "generate_embedding"
  | "rerank"
  | "text_to_3d"
  | "image_to_3d"
  | "render_model3d"
  /** A timeline 3D clip rendered to video through Blender (design §D6). */
  | "bake_model3d_clip"
  /** A timeline 3D clip's span rendered as a grey reference video (Blockout 3D). */
  | "render_model3d_reference"
  /**
   * Subject/object tracking through a clip's source (P0 AI Video, Phase 2):
   * an initial box plus a direction in, samples of the subject's position out
   * — the async half of the `track_object` capability
   * (`timeline-track-object.ts`).
   */
  | "track_object";

export type ProviderPredictionRequest = {
  provider: string;
  capability: ProviderCapability;
  model: string;
  nodeId?: string;
  workflowId?: string | null;
  params?: Record<string, unknown>;
};

/**
 * A generation: one provider call that produces media, tracked from before
 * the call to its terminal state (docs/media-generation-tracking-design.md).
 */
export interface GenerationRequest extends ProviderPredictionRequest {
  /**
   * The generation id, when the caller minted it. A background caller needs
   * the id before the call settles; everyone else lets the seam mint one.
   */
  id?: string;
  /** Who asked. Fields left unset default from the context (§5.1). */
  origin?: Partial<GenerationOrigin>;
  /**
   * Save the result as an asset before `completed` is emitted, so the row and
   * the asset name each other. Needs the `createAsset` model interface; a host
   * without one gets the bytes back and `assets: []`.
   */
  persist?: {
    name?: string;
    mime?: string;
    parentId?: string | null;
    /** Target project id override; defaults to the run's bound project. */
    projectId?: string | null;
    /** Project-relative subdirectory when `path` is unset (defaults to `Generated/`). */
    directory?: string | null;
    /**
     * Exact path in the run's project folder for the saved file, when the
     * caller named one. A result with several buffers numbers the rest
     * (`shot.png`, `shot-2.png`).
     */
    path?: string;
    /**
     * Stream each provider result download straight into its asset, where
     * the provider and the host support it, instead of holding the file in
     * memory. Set it only when the call returns the provider's media output
     * unchanged and the caller reads the saved `assets`: a streamed result
     * reaches `output` as an empty marker buffer, not as bytes. Ignored with
     * `path`.
     */
    stream?: boolean;
  };
  /** Caller-side cancellation, chained with `cancel_generation`'s. */
  signal?: AbortSignal;
  /**
   * True when this generation was explicitly initiated by a human clicking a
   * Generate/Render control (e.g. the chat media composer) rather than an
   * autonomous agent tool call.
   */
  interactiveUserAction?: boolean;
  /** Optional destination attachment intent retained for durable recovery. */
  destination?: {
    document_id?: string | null;
    target_type: string;
    target_id: string;
    selected?: boolean;
  };
}

export interface GenerationResult<T = ProviderPredictionResult> {
  /** The row id and the message id: one identity end to end. */
  id: string;
  output: T;
  /** Assets the seam persisted; empty when `persist` was unset or unavailable. */
  assets: AssetRef[];
  receipt: GenerationReceipt | null;
  duration_ms: number;
  delivery?: GenerationDelivery;
}

export { GenerationAlreadyAcceptedError } from "./node-context/generation.js";

export interface GenerationRunOptions {
  /** Deliver saved output before the generation becomes observable as settled. */
  finalizeOutput?: (
    output: unknown,
    assets: readonly AssetRef[]
  ) => Promise<GenerationDelivery>;
  /** A receipt known only after persistence finishes. */
  receiptAfterPersist?: () => Partial<GenerationReceipt> | null;
  /** A host-local generation, such as a Blender render, has no provider. */
  withoutProvider?: true;
  /**
   * Durable host acceptance. When provided, this completes before the first
   * provider call, including the paid queue POST. Without it the run is
   * explicitly ephemeral and only the in-memory receipt is available.
   */
  onGenerationAccepted?: (input: {
    readonly generationId: string;
    readonly request: GenerationRequest;
  }) =>
    | void
    | GenerationProviderRequestOptions
    | Promise<void | GenerationProviderRequestOptions>;
  /** Persist the terminal provider outcome after the live result is decoded. */
  onGenerationTerminal?: (input: {
    readonly generationId: string;
    readonly request: GenerationRequest;
    readonly status: "completed" | "failed" | "cancelled" | "recovering";
    readonly output?: unknown;
    readonly error?: string;
    readonly receipt: GenerationReceipt | null;
    readonly delivery?: GenerationDelivery;
    /** Positional media asset ids. Null preserves a failed save's index. */
    readonly assetIds: readonly (string | null)[];
  }) => void | Promise<void>;
  /** Awaitable host hooks at the provider queue submission/acceptance/binding boundary. */
  onSubmissionStarting?: GenerationReceiptScopeOptions["onSubmissionStarting"];
  onProviderRequestAccepted?: GenerationReceiptScopeOptions["onProviderRequestAccepted"];
  onProviderRequestBound?: GenerationReceiptScopeOptions["onProviderRequestBound"];
  /**
   * The asset identity of media output `mediaIndex`, asked just before the
   * seam saves it. `providerResult` is the result the provider recorded
   * before its downloads, and `mediaIndex` counts the media the seam saves,
   * in the order of `assetIds`. Null: the store picks a new id.
   */
  generationOutputAsset?: (input: {
    readonly generationId: string;
    readonly request: GenerationRequest;
    readonly providerResult: unknown;
    readonly mediaIndex: number;
  }) => GenerationOutputAsset | null;
}

/**
 * How a durable host names the asset of one generation output, so the live
 * save and a recovery save of the same output make one asset.
 */
export interface GenerationOutputAsset {
  /**
   * The id a replay finds again. A store that accepts it saves the asset
   * under it. A store that stages imports ignores it and calls `onStaged`.
   */
  readonly id: string;
  /**
   * Record the staged import on the output under the attempt lease, before
   * the store publishes it. When it throws, nothing is published.
   */
  readonly onStaged: (staged: StagedAssetImport) => Promise<void>;
}

/** Host-owned durable lifecycle callbacks injected into a context. */
export type GenerationLifecycleHooks = Pick<
  GenerationRunOptions,
  | "onGenerationAccepted"
  | "onSubmissionStarting"
  | "onProviderRequestAccepted"
  | "onProviderRequestBound"
  | "onGenerationTerminal"
  | "generationOutputAsset"
>;

/**
 * What a provider prediction answers with: the result of whichever capability
 * the request selected, as {@link ProcessingContext.dispatchCapability} routes
 * it.
 */
export type ProviderPredictionResult = Awaited<
  ReturnType<
    BaseProvider[
      | "generateMessageTraced"
      | "textToImage"
      | "imageToImage"
      | "inpaint"
      | "outpaintImage"
      | "textToVideo"
      | "imageToVideo"
      | "referenceToVideo"
      | "upscaleImage"
      | "removeBackground"
      | "estimateDepth"
      | "rerank"
      | "relightImage"
      | "segmentImage"
      | "vectorizeImage"
      | "svgLayering"
      | "videoToImage"
      | "decomposeLayers"
      | "densePerception"
      | "videoToVideo"
      | "trackObject"
      | "extendVideo"
      | "upscaleVideo"
      | "interpolateVideo"
      | "outpaintVideo"
      | "matteVideo"
      | "lipSync"
      | "textToMusic"
      | "textToSound"
      | "musicCover"
      | "musicExtend"
      | "musicInpaint"
      | "separateStems"
      | "audioToAudio"
      | "videoToAudio"
      | "automaticSpeechRecognition"
      | "generateEmbedding"
      | "textTo3D"
      | "imageTo3D"]
  >
>;

export type HttpRetryOptions = {
  maxRetries?: number;
  backoffMs?: number;
  retryStatuses?: number[];
  headers?: Record<string, string>;
};

export type HttpRequestOptions = Omit<
  RequestInit,
  "method" | "headers" | "body"
> & {
  headers?: Record<string, string>;
  body?: RequestInit["body"] | null;
  retry?: HttpRetryOptions;
};


/**
 * An executable tool the run's owner injects into the context for agent nodes
 * to pick up by name. Structurally satisfied by the agent system's `Tool` base
 * class, which lives in a package `runtime` cannot depend on.
 */
export interface InjectedTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  /**
   * HOLDOUT (anti-slop/no-unknown-returns): this contract is satisfied
   * structurally by `Tool` in `@nodetool-ai/agents`, whose `process` returns
   * `Promise<unknown>`; narrowing here would stop every tool from fitting.
   */
  process: (
    context: ProcessingContext,
    params: Record<string, unknown>
  ) => Promise<unknown>;
  /**
   * Preferred entry point when present: strips reserved fields and coerces
   * params against the tool's schema before dispatching to `process`.
   */
  execute?: (
    context: ProcessingContext,
    params: Record<string, unknown>,
    options?: { toolCallId?: string }
  ) => Promise<unknown>;
  // (`execute` is a HOLDOUT for the same reason as `process` above.)
}


let defaultModelInterfaces: ProcessingContextModelInterfaces | null = null;

/**
 * Install the model interfaces every context in this process falls back to.
 *
 * A host installs its persistence once at startup instead of each entrance
 * remembering to wire it onto the context it builds. That forgetting is a
 * defect generator: `nodetool debug` wired none while `workflows run` wired
 * four, so a workflow that saves an image ran under one command and threw
 * under the other. A context that sets its own interfaces still wins — this
 * is the floor, not an override.
 *
 * Pass `null` to uninstall (a test restoring global state).
 */
export function setDefaultModelInterfaces(
  interfaces: ProcessingContextModelInterfaces | null
): void {
  defaultModelInterfaces = interfaces;
}

/** The process-wide default, or null when no host installed one. */
export function getDefaultModelInterfaces(): ProcessingContextModelInterfaces | null {
  return defaultModelInterfaces;
}

function isWithinRoot(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Refuse a resolved path inside the directory NodeTool reserves in every
 * workspace, or in the folder of another project inside the workspace. The
 * local-path twin of the checks every `Workspace` operation runs, for the
 * tools that still resolve a real path instead of using the interface.
 */
function assertNotReserved(root: string, target: string, path: string): void {
  const key = relative(root, target).replaceAll("\\", "/");
  if (isReservedWorkspaceKey(key)) {
    throw new WorkspaceReservedPathError(path);
  }
  if (localPathIsInNestedFolder(root, key)) {
    throw new WorkspaceReservedPathError(path, "nested");
  }
}

/**
 * Deterministic JSON serialization with object keys sorted at every depth.
 * Unlike `JSON.stringify(value, sortedKeys)` (a recursive replacer allow-list
 * that drops nested values), this preserves the full nested structure, so two
 * values are equal-keyed iff they are deeply equal.
 */
function stableStringifyDeep(value: unknown): string {
  if (!isObjectLike(value)) {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringifyDeep(v)).join(",")}]`;
  }
  const entries = Object.keys(value as Record<string, unknown>)
    .sort()
    .map(
      (k) =>
        `${JSON.stringify(k)}:${stableStringifyDeep(
          (value as Record<string, unknown>)[k]
        )}`
    );
  return `{${entries.join(",")}}`;
}

/**
 * Resolve paths relative to a configured workspace root.
 *
 * Supported path forms:
 * - /workspace/foo/bar.txt
 * - workspace/foo/bar.txt
 * - absolute paths (treated as workspace-relative)
 * - relative paths
 */
export function resolveWorkspacePath(
  workspaceDir: string | null | undefined,
  path: string
): string {
  if (workspaceDir == null) {
    throw new Error(
      "No workspace is assigned. File operations require a user-defined workspace. Please configure a workspace before performing disk I/O operations."
    );
  }
  if (workspaceDir === "") {
    throw new Error("Workspace directory is required");
  }

  const workspaceRoot = resolve(workspaceDir);
  const normalizedPath = path.replaceAll("\\", "/");

  let relativePath: string;
  if (normalizedPath.startsWith("/workspace/")) {
    relativePath = normalizedPath.slice("/workspace/".length);
  } else if (normalizedPath.startsWith("workspace/")) {
    relativePath = normalizedPath.slice("workspace/".length);
  } else if (
    isAbsolute(normalizedPath) ||
    /^[A-Za-z]:\//.test(normalizedPath)
  ) {
    if (normalizedPath.startsWith("/")) {
      relativePath = normalizedPath.slice(1);
    } else {
      relativePath = normalizedPath.replace(/^[A-Za-z]:\//, "");
    }
  } else {
    relativePath = normalizedPath;
  }

  const absPath = resolve(join(workspaceRoot, relativePath));
  if (!isWithinRoot(workspaceRoot, absPath)) {
    throw new Error(
      `Resolved path '${absPath}' is outside the workspace directory.`
    );
  }
  assertNotReserved(workspaceRoot, absPath, path);
  return absPath;
}

// ---------------------------------------------------------------------------
// ProcessingContext
// ---------------------------------------------------------------------------

/**
 * Build the run's workspace from whatever the host supplied.
 *
 * Hosts are migrating from `workspaceDir` (a real folder) and `workspaceStorage`
 * (a bare adapter) to `workspace`. Accepting all three keeps the call sites
 * working while they move, and means a consumer only ever reads
 * `context.workspace`. Constructed lazily through a setter the storage module
 * installs, so `context.ts` does not import the implementation and stays
 * loadable off Node.
 */
type WorkspaceFactory = (opts: {
  workspace?: Workspace | null;
  workspaceDir?: string | null;
  workspaceStorage?: StorageAdapter | null;
}) => Workspace | null;

let workspaceFactory: WorkspaceFactory = (opts) => opts.workspace ?? null;

/** Installed once by `storage-workspace.ts`; see {@link ProcessingContext.workspace}. */
export function setWorkspaceFactory(factory: WorkspaceFactory): void {
  workspaceFactory = factory;
}

function resolveWorkspaceOption(opts: {
  workspace?: Workspace | null;
  workspaceDir?: string | null;
  workspaceStorage?: StorageAdapter | null;
}): Workspace | null {
  return workspaceFactory(opts);
}

/**
 * The listed entry holding the asset `bareId`, or undefined.
 *
 * A short resource id is a prefix of the stored id, so the key continues with
 * more hex before its extension; a full id is followed by the extension
 * itself. A hierarchical id (`user-1/image`) lives in the full key, a flat id
 * in the last segment — both forms are matched. Generated thumbnails
 * (`<id>_thumb.<ext>`) are skipped unless they are the id being resolved, so a
 * legit `banner_thumb` still matches instead of being dropped by a substring
 * test. Preview proxies (`<id>_proxy.<ext>`) are skipped the same way.
 */
function findListedAsset(
  entries: readonly StorageEntry[],
  bareId: string
): StorageEntry | undefined {
  const bareEndsWithThumb = bareId.endsWith("_thumb");
  const needle = isShortResourceId(bareId) ? bareId : `${bareId}.`;
  return entries.find((entry) => {
    const key = entry.key;
    const lastSegment = key.split("/").pop() ?? "";
    if (!key.startsWith(needle) && !lastSegment.startsWith(needle)) {
      return false;
    }
    // A preview proxy (`<id>_proxy.mp4`) and its manifest sit next to the
    // asset. A short id must never resolve to them: renders read the original.
    if (/_proxy\.[^./]+$/.test(lastSegment) && !bareId.endsWith("_proxy")) {
      return false;
    }
    const isThumb = /_thumb\.[^./]+$/.test(lastSegment);
    return !isThumb || bareEndsWithThumb;
  });
}

/** Binds the runtime-owned slots of {@link NodeContext}. */
export interface RuntimeNodeContextTypes extends NodeContextTypes {
  provider: BaseProvider;
  message: Message;
  providerCapability: ProviderCapability;
  providerRequest: ProviderPredictionRequest;
  generationRequest: GenerationRequest;
  generationResult: GenerationResult;
  encodedAudio: EncodedAudioResult;
  endpointProgress: EndpointProgress;
  endpointResult: EndpointCallResult;
  injectedTool: InjectedTool;
  sandboxModuleCatalog: SandboxModuleCatalog;
  nodeExecutor: NodeExecutor;
  copyOptions: NodeContextCopyOptions & {
    appRunContext?: AppRunContext;
    runTraceContext?: RunTraceScope;
    generationLifecycle?: GenerationLifecycleHooks;
  };
}

/** The context node code receives, with the runtime's types bound. */
export type RuntimeNodeContext = NodeContext<RuntimeNodeContextTypes>;

export class ProcessingContext implements RuntimeNodeContext {
  /** Host policy inherited by native calls and copied contexts. */
  readonly nodeExecutorGuard?: (executor: import("./node-executor.js").NodeExecutor, nodeType: string, inputs: Record<string, unknown>) => import("./node-executor.js").NodeExecutor;
  readonly jobId: string;
  readonly workflowId: string | null;
  /** Chat thread id, when this context is serving a chat-driven agent run. */
  readonly threadId: string | null;
  readonly userId: string;
  readonly workspaceDir: string | null;
  readonly assetOutputMode: AssetOutputMode;
  /**
   * Whether Output nodes should turn transient media into durable Asset rows.
   * Hosts can disable this for explicitly temporary SDK executions.
   */
  readonly persistOutputAssets: boolean;
  readonly environment: Record<string, string>;
  /** Bearer token for authenticated calls back to the owning NodeTool API. */
  readonly authToken: string | null;
  /** Read-only sandbox module catalog supplied by the execution host. */
  readonly sandboxModuleCatalog: SandboxModuleCatalog | null;
  /**
   * Run-level cancellation. Set by the kernel to the signal
   * `WorkflowRunner.cancel()` aborts, so long-running node work (agent loops,
   * provider calls) can be interrupted rather than merely having its result
   * discarded. Nodes reached through the streaming `run()` path can also read
   * the same signal via `inputs.signal`.
   *
   * Defaults to a never-aborted signal so contexts built outside a kernel run
   * (tools, tests, CLI) need not supply one.
   */
  signal: AbortSignal = new AbortController().signal;

  /**
   * Wake-up payload for a trigger-driven run. Set by the kernel
   * (`WorkflowRunner._runImpl`) from `RunJobRequest.trigger_event` at the
   * start of each run, alongside {@link signal} — so it must be a mutable
   * property, not a constructor-only value. The trigger node's actor reads
   * `triggerEvent?.node_id === this.id` to enter its event-emitting entry
   * point instead of the normal streaming path. `null` for interactive/
   * live-test runs.
   */
  triggerEvent: { node_id: string; payload: unknown; input_id: string } | null;

  /** Message queue: all emitted processing messages. */
  private _messages: ProcessingMessage[] = [];
  /** Index of the next unread entry; `shift()` copies large arrays. */
  private _messageHead = 0;
  /** Whether emit() feeds the pull queue (see constructor option). */
  private _retainMessageQueue = true;
  /** Latest node status by node id. */
  private _nodeStatuses = new Map<string, ProcessingMessage>();
  /** Latest edge status by edge id. */
  private _edgeStatuses = new Map<string, ProcessingMessage>();

  /** Message listeners (for real-time streaming). */
  private _messageListeners = new Set<(msg: ProcessingMessage) => void>();

  /**
   * One media object can appear in both a live output_update and the
   * authoritative terminal result. Reuse its materialization within this
   * execution instead of encoding/storing the same large payload twice.
   */
  private readonly _normalizedOutputAssets = new WeakMap<
    object,
    Map<AssetOutputMode, Promise<Record<string, unknown>>>
  >();

  /** Cache adapter. */
  readonly cache: CacheAdapter;

  /** Storage adapter (optional, for asset handling). */
  readonly storage: StorageAdapter | null;
  /**
   * Asset storage adapter — where user assets (`asset://<id>.<ext>`) live.
   * Separate from {@link storage}, which servers point at the *temp* store:
   * without this, an `asset://` reference could only be resolved over HTTP
   * through `/api/storage`, which authorizes by `x-user-id` and 404s for
   * anyone but user `1`. Null falls back to {@link storage}.
   */
  readonly assetStorage: StorageAdapter | null;
  /**
   * Workspace storage adapter — the agent's working directory abstracted
   * behind {@link StorageAdapter}. Tools that read/write/list files use
   * this adapter so the same code paths work locally (FS-backed) and in
   * cloud deployments (S3/Supabase-backed).
   *
   * If null, file-tool operations should return a clear error rather than
   * fall back to direct FS access — there is no implicit workspace.
   */
  /**
   * @deprecated Use {@link workspace}, which works on a cloud deployment too.
   * Only set when a host passed a bare adapter; a host that passes a
   * `workspace` leaves this null.
   */
  readonly workspaceStorage: StorageAdapter | null;
  /**
   * The run's workspace as an interface — the way to read and write run files.
   *
   * Null when the host wired none, in which case a file operation must report
   * that plainly rather than reaching for the process working directory.
   * Prefer this over {@link workspaceDir}, which is only non-null when the
   * workspace happens to be a real folder: a cloud run's workspace lives in
   * object storage and has no path.
   */
  readonly workspace: Workspace | null;
  /** Project captured when this run started. */
  readonly projectId: string | null;
  /**
   * Unified, structured agent memory. The single source of truth for results
   * shared between agents, tasks, steps and tools. Keys use the namespaces
   * `step:`, `task:`, `input:`, `shared:` (see {@link memoryKeys}).
   */
  readonly memory: AgentMemory = new AgentMemory();
  /** Variables shared across node execution. */
  private _variables: Record<string, unknown>;
  /** Named async channels backing Set/Get Variable (see {@link getChannel}). */
  private _channels = new Map<string, VariableChannel>();
  /** Remaining Set Variable writers per channel; channel closes at zero. */
  private _channelWriters = new Map<string, number>();
  /** Optional async secret resolver. */
  private _secretResolver:
    | ((
        key: string,
        userId: string
      ) => Promise<string | null | undefined> | string | null | undefined)
    | null = null;
  /** Every secret value the resolver handed out this run (see {@link ProcessingContext.getResolvedSecretValues}). */
  private _resolvedSecrets = new Set<string>();
  /** Identity shared by all work beneath an app operation. */
  readonly appRunContext: AppRunContext | null;
  runTraceContext: RunTraceScope | null;
  readonly appRunCostAccount: AppRunCostAccount | null;
  private _appRunDocuments = new Map<string, AppRunDocumentRef>();
  /** Fetch function used by HTTP helpers. */
  private _fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Optional temporary URL resolver for stored assets. */
  private _tempUrlResolver: ((uri: string) => Promise<string> | string) | null =
    null;
  /** Optional async provider resolver by provider id. */
  private _providerResolver:
    | ((providerId: string) => Promise<BaseProvider> | BaseProvider)
    | null = null;
  /** Optional model-layer adapters used to mirror Python ProcessingContext APIs. */
  private _modelInterfaces: ProcessingContextModelInterfaces | null = null;
  private _host: Host | null = null;
  private _hostScratchDir: string | null = null;
  private _hostScratchWorkspace: Workspace | null = null;
  private _hostTempStorage: Map<string, Uint8Array> | null = null;
  private _hostExecAllowlist = new Map<string, string>();
  private readonly _inheritHostDefaults: boolean;
  private readonly _assetBytesResolver?: (reference: string) => Promise<Uint8Array | null>;
  /** Provider cache keyed by provider id. */
  private _providers = new Map<string, BaseProvider>();
  /** Explicitly registered provider overrides (test doubles, custom mounts). */
  private _explicitProviders = new Set<string>();
  /** Credential identity each registry-resolved cached provider was built for. */
  private _providerCredentialIds = new Map<string, string | null>();
  private _providerPromises = new Map<string, Promise<BaseProvider>>();
  /** In-context memory URI cache (memory:// key-value objects). */
  private _memory = new Map<string, unknown>();
  /** Optional control event dispatcher (set by workflow runner). */
  private _sendControlEvent:
    | ((
        targetNodeId: string,
        properties: Record<string, unknown>
      ) => Promise<Record<string, unknown>>)
    | null = null;
  /**
   * Executable tools supplied by the caller that owns this run (set by the
   * agent workflow runner). Agent nodes merge these into their own tool list
   * by name, so a node that selects `read_file` gets the caller's live,
   * fully-wired tool instead of a builtin stub. Tools the caller does not
   * provide fall back to builtin hydration.
   */
  private _injectedTools: InjectedTool[] = [];
  /** Provider charge (USD) reported by the current node execution (e.g. FAL/KIE generation). */
  private _providerCost: ProviderCost | null = null;
  /** Optional executor resolver for sub-workflow execution. */
  private _resolveExecutor:
    | ((node: {
        id: string;
        type: string;
        [key: string]: unknown;
      }) => NodeExecutor)
    | null = null;
  /** Optional node type resolver for sub-workflow graph hydration. */
  private _resolveNodeType:
    | ((nodeType: string) => Promise<{
        nodeType: string;
        propertyTypes?: Record<string, string>;
        outputs?: Record<string, string>;
        supportsDynamicInputs?: boolean;
        descriptorDefaults?: Record<string, unknown>;
      } | null>)
    | null = null;
  /** Total cost and per-operation entries of operations run via this context. */
  private _costs = new CostLedger();
  private readonly _generationLifecycle: GenerationLifecycleHooks | null;

  constructor(opts: {
    /** Explicit isolated hosts disable process environment and model-interface defaults. */
    inheritHostDefaults?: boolean;
    assetBytesResolver?: (reference: string) => Promise<Uint8Array | null>;
    jobId: string;
    workflowId?: string | null;
    projectId?: string | null;
    threadId?: string | null;
    userId?: string;
    workspaceDir?: string | null;
    assetOutputMode?: AssetOutputMode;
    persistOutputAssets?: boolean;
    cache?: CacheAdapter;
    storage?: StorageAdapter | null;
    assetStorage?: StorageAdapter | null;
    workspaceStorage?: StorageAdapter | null;
    /**
     * The run's workspace. Preferred over `workspaceDir`/`workspaceStorage`,
     * which are kept for hosts that still hand over a directory or a bare
     * adapter — either one is wrapped into a Workspace here so every consumer
     * sees the same interface whatever the host passed.
     */
    workspace?: Workspace | null;
    onMessage?: (msg: ProcessingMessage) => void;
    variables?: Record<string, unknown>;
    environment?: Record<string, string>;
    authToken?: string | null;
    sandboxModuleCatalog?: SandboxModuleCatalog | null;
    nodeExecutorGuard?: ProcessingContext["nodeExecutorGuard"];
    secretResolver?: (
      key: string,
      userId: string
    ) => Promise<string | null | undefined> | string | null | undefined;
    fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
    tempUrlResolver?: (uri: string) => Promise<string> | string;
    modelInterfaces?: ProcessingContextModelInterfaces;
    /**
     * Wake-up payload for a trigger-driven run. Usually left unset at
     * construction and assigned later by the kernel (see {@link triggerEvent});
     * accepted here too so tests and single-node harnesses can construct a
     * context with it directly.
     */
    triggerEvent?: {
      node_id: string;
      payload: unknown;
      input_id: string;
    } | null;
    /**
     * Keep emitted messages in the pull queue (popMessage/waitMessage).
     * Consumers that stream via message listeners instead (the browser/
     * workflow-runner path) should pass false — with nothing draining the
     * queue, an infinite realtime stream otherwise retains every chunk
     * payload for the lifetime of the run. Default true (server paths pull
     * from the queue).
     */
    retainMessageQueue?: boolean;
    /** Optional durable lifecycle owned by the host. */
    generationLifecycle?: GenerationLifecycleHooks;
    appRunContext?: AppRunContext;
    runTraceContext?: RunTraceScope;
    appRunCostAccount?: AppRunCostAccount;
    hostExecAllowlist?: Readonly<Record<string, string>> | readonly string[];
  }) {
    this._inheritHostDefaults = opts.inheritHostDefaults ?? true;
    this._assetBytesResolver = opts.assetBytesResolver;
    this.jobId = opts.jobId;
    this.workflowId = opts.workflowId ?? null;
    this.projectId = opts.projectId ?? null;
    this.threadId = opts.threadId ?? null;
    this.userId = opts.userId ?? "default";
    this.workspace = resolveWorkspaceOption(opts);
    this.workspaceDir = this.workspace?.localDir ?? opts.workspaceDir ?? null;
    this.assetOutputMode = opts.assetOutputMode ?? "native";
    this.persistOutputAssets = opts.persistOutputAssets ?? true;
    this._generationLifecycle = opts.generationLifecycle ?? null;
    this.appRunContext = opts.appRunContext ? Object.freeze({ ...opts.appRunContext }) : null;
    this.runTraceContext = opts.runTraceContext ?? getRunTraceScope() ?? null;
    if (this.runTraceContext?.secretValues instanceof Set) { this._resolvedSecrets = this.runTraceContext.secretValues; }
    this.appRunCostAccount = opts.appRunCostAccount ?? (this.appRunContext ? { llmCostUsd: 0, unpriced: false } : null);
    this.cache = opts.cache ?? new MemoryCache();
    this.storage = traceStorageAdapter(opts.storage ?? null);
    this.assetStorage = traceStorageAdapter(opts.assetStorage ?? null);
    this.workspaceStorage = opts.workspaceStorage ?? null;
    if (opts.onMessage) {
      this._messageListeners.add(opts.onMessage);
    }
    this._variables = { ...(opts.variables ?? {}) };
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(this._inheritHostDefaults ? safeProcessEnv() : {})) {
      if (v != null) env[k] = v;
    }
    this.environment = { ...env, ...(opts.environment ?? {}) };
    this.authToken = opts.authToken ?? null;
    this.nodeExecutorGuard = opts.nodeExecutorGuard;
    // An explicit option — including null — wins over the host default.
    this.sandboxModuleCatalog =
      opts.sandboxModuleCatalog !== undefined
        ? opts.sandboxModuleCatalog
        : getProcessSandboxModuleCatalog();
    this._secretResolver = opts.secretResolver ?? null;
    this._fetch =
      opts.fetchFn ??
      ((input: string, init?: RequestInit) => fetch(input, init));
    this._tempUrlResolver = opts.tempUrlResolver ?? null;
    this._modelInterfaces = opts.modelInterfaces ?? null;
    this._retainMessageQueue = opts.retainMessageQueue ?? true;
    this.triggerEvent = opts.triggerEvent ?? null;
    if (opts.hostExecAllowlist) {
      this.setHostExecAllowlist(opts.hostExecAllowlist);
    }
  }

  /**
   * Derive a child context.
   *
   * Defaults to full isolation: fresh agent memory, fresh message queue, the
   * parent's message listeners inherited. Two opt-ins exist because a child
   * that must *not* be isolated in one respect should not have to reach around
   * the copy:
   *
   *   - `shareMemory` shares the parent's {@link AgentMemory} instance, so a
   *     scoped run (own injected tools, own emit fan-out) still reads and
   *     writes the same step/task results.
   *   - `inheritMessageListeners: false` drops the parent's listeners, for a
   *     child that forwards messages itself and would otherwise double-notify.
   *
   * The run-level cancellation {@link signal} always carries over: a child that
   * cannot observe the parent's Stop keeps burning provider calls after the
   * user cancelled.
   */
  copy(opts?: {
    shareMemory?: boolean;
    inheritMessageListeners?: boolean;
    jobId?: string;
    workflowId?: string | null;
    appRunContext?: AppRunContext;
    runTraceContext?: RunTraceScope;
    generationLifecycle?: GenerationLifecycleHooks;
    workspace?: Workspace | null;
  }): ProcessingContext {
    const next = new ProcessingContext({
      inheritHostDefaults: this._inheritHostDefaults,
      assetBytesResolver: this._assetBytesResolver,
      jobId: opts?.jobId ?? this.jobId,
      projectId: this.projectId,
      workflowId: opts?.workflowId !== undefined ? opts.workflowId : this.workflowId,
      threadId: this.threadId,
      userId: this.userId,
      workspace: opts?.workspace !== undefined ? opts.workspace : this.workspace,
      assetOutputMode: this.assetOutputMode,
      persistOutputAssets: this.persistOutputAssets,
      cache: this.cache,
      storage: this.storage,
      assetStorage: this.assetStorage,
      workspaceStorage: this.workspaceStorage,
      variables: { ...this._variables },
      environment: { ...this.environment },
      authToken: this.authToken,
      sandboxModuleCatalog: this.sandboxModuleCatalog,
      nodeExecutorGuard: this.nodeExecutorGuard,
      fetchFn: this._fetch,
      secretResolver: this._secretResolver ?? undefined,
      tempUrlResolver: this._tempUrlResolver ?? undefined,
      modelInterfaces: this._modelInterfaces ?? undefined,
      retainMessageQueue: this._retainMessageQueue,
      triggerEvent: this.triggerEvent,
      generationLifecycle: opts?.generationLifecycle ?? this._generationLifecycle ?? undefined,
      appRunContext: opts?.appRunContext ?? this.appRunContext ?? undefined,
      runTraceContext: opts?.runTraceContext ?? this.runTraceContext ?? undefined,
      appRunCostAccount: !opts?.appRunContext || opts.appRunContext.appRunId === this.appRunContext?.appRunId ? this.appRunCostAccount ?? undefined : undefined
    });
    if (opts?.inheritMessageListeners !== false) {
      for (const listener of this._messageListeners) {
        next.addMessageListener(listener);
      }
    }
    if (opts?.shareMemory) {
      (next as { memory: AgentMemory }).memory = this.memory;
    }
    if (!opts?.runTraceContext) { next._resolvedSecrets = this._resolvedSecrets; }
    if (next.appRunContext?.appRunId === this.appRunContext?.appRunId) {
      next._appRunDocuments = this._appRunDocuments;
    }
    next.signal = this.signal;
    next._providerResolver = this._providerResolver;
    next._modelInterfaces = this._modelInterfaces;
    next._sendControlEvent = this._sendControlEvent;
    next._injectedTools = this._injectedTools;
    next._providers = new Map(this._providers);
    next._explicitProviders = new Set(this._explicitProviders);
    next._providerCredentialIds = new Map(this._providerCredentialIds);
    next._hostExecAllowlist = new Map(this._hostExecAllowlist);
    next._costs = this._costs.clone();
    return next;
  }

  // -----------------------------------------------------------------------
  // Provider resolution
  // -----------------------------------------------------------------------

  setProviderResolver(
    resolver: (providerId: string) => Promise<BaseProvider> | BaseProvider
  ): void {
    this._providerResolver = resolver;
  }

  /**
   * Whether this context serves providers from an injected resolver rather
   * than the process-wide registry.
   *
   * When it does, {@link getProvider} never reaches the registry and never
   * reads a credential — so a credential the run will not use is not a reason
   * to refuse the run. The execution preflight reads this to decide whether
   * its credential check applies at all.
   */
  get hasProviderResolver(): boolean {
    return this._providerResolver !== null;
  }

  setModelInterfaces(modelInterfaces: ProcessingContextModelInterfaces): void {
    this._modelInterfaces = modelInterfaces;
  }

  /**
   * The interfaces this context answers with: its own when a caller wired
   * them, else the host's process-wide default.
   *
   * The default is what keeps a run from depending on which entrance built
   * its context. Six hosts assembled these by hand and three of them forgot
   * `createAsset`, so the same workflow saved an image under `workflows run`
   * and died under `debug` with "model interface is not configured".
   *
   * The two compose key by key, the context's own winning, so wiring one
   * interface does not uninstall the rest of the floor.
   */
  private modelInterfaces(): ProcessingContextModelInterfaces | null {
    const own = this._modelInterfaces;
    const floor = this._inheritHostDefaults ? getDefaultModelInterfaces() : null;
    if (!own) return floor;
    if (!floor) return own;
    // Per key, not per object: a host that wires two interfaces of its own
    // keeps the other twelve. Replacing wholesale is how the HTTP run route
    // lost `getTimelineSequence` while setting only the asset pair.
    return { ...floor, ...own };
  }

  /**
   * Whether a given model interface is wired for this context — its own or
   * the host default. Lets callers decide between the DB-backed path
   * (interface present — let errors propagate) and an in-memory fallback
   * (interface absent — hermetic CLI runs, tests) without invoking a method
   * that would throw when unwired.
   */
  hasModelInterface(name: keyof ProcessingContextModelInterfaces): boolean {
    return isCallable(this.modelInterfaces()?.[name]);
  }

  /** Read a user setting, falling back to this run's environment. */
  async getSetting(key: string): Promise<string | null> {
    const fn = this.modelInterfaces()?.getSetting;
    if (fn) {
      const value = await fn({ userId: this.userId, key });
      if (value !== null && value.length > 0) return value;
    }
    const value = this.environment[key];
    return value !== undefined && value.length > 0 ? value : null;
  }

  /**
   * The unified {@link Host} interface over this context's own members and
   * model interfaces. Built lazily once per context; model interfaces are read
   * dynamically so late `setModelInterfaces` calls take effect immediately.
   */
  get host(): Host {
    if (!this._host) {
      this._host = createContextHost({
        backend: "server-context",
        getSignal: () => this.signal,
        getUserId: () => this.userId,
        getProjectId: () => this.projectId ?? "default",
        getProjectWorkspace: () => this.workspace,
        getScratchWorkspace: () => this.ensureHostScratchWorkspace(),
        fetch: async (url, init) => this.hostFetch(url, init),
        exec: async (program, args, options) =>
          this.hostExec(program, args, options),
        getSecret: async (key) => this.getSecret(key),
        getSetting: async (key) => this.getSetting(key),
        listSettings: async (keys) => {
          const fn = this.modelInterfaces()?.listSettings;
          if (fn) {
            return fn({ userId: this.userId, keys });
          }
          if (keys && keys.length > 0) {
            const out: Array<{
              key: string;
              value: string | null;
              description: string;
              updated_at: string | null;
            }> = [];
            for (const key of keys) {
              const value = await this.getSetting(key);
              if (value !== null) {
                out.push({
                  key,
                  value,
                  description: "",
                  updated_at: null
                });
              }
            }
            return out;
          }
          throw notGrantedError("db.settings", "server-context");
        },
        getAsset: async (id) => {
          const fn = this.modelInterfaces()?.getAsset;
          if (fn) {
            return fn({ userId: this.userId, id });
          }
          const infoFn = this.modelInterfaces()?.getAssetInfo;
          if (!infoFn) {
            throw notGrantedError("db.assets", "server-context");
          }
          const info = await infoFn({ userId: this.userId, assetId: id });
          if (!info) return null;
          return {
            id: info.id,
            name: info.name,
            content_type: info.content_type,
            metadata: info.metadata,
            workspace_path: info.workspace_path ?? undefined
          };
        },
        listAssets: async (query, cursor) => {
          const fn = this.modelInterfaces()?.listAssets;
          if (fn) {
            return fn({
              userId: this.userId,
              projectId: this.projectId,
              query,
              cursor
            });
          }
          if (query.parent_id && this.modelInterfaces()?.listFolderAssets) {
            const entries = await this.listFolderAssets(query.parent_id);
            const rows: RawAssetRecord[] = (entries ?? []).map((entry) => ({
              id: entry.id,
              name: entry.name,
              content_type: entry.content_type,
              parent_id: query.parent_id ?? null
            }));
            return { rows, next: null };
          }
          throw notGrantedError("db.assets", "server-context");
        },
        createAsset: async (bytes, meta) => {
          if (!this.hasModelInterface("createAsset")) {
            throw notGrantedError("storage.assets", "server-context");
          }
          const created = await this.createAsset({
            name: meta.name,
            contentType: meta.contentType,
            content: bytes,
            parentId: meta.parentId ?? null,
            nodeId: meta.nodeId ?? null,
            metadata: meta.metadata ?? null,
            path: meta.path ?? null
          });
          if (!isRecord(created) || !isString(created["id"])) {
            throw new Error("createAsset did not return an asset record with an id");
          }
          // SAFETY: `createAsset` returns an Asset model / response object
          // whose fields match `RawAssetRecord`, validated next by Zod.
          return created as unknown as RawAssetRecord;
        },
        resolveAssetBytes: async (id) => {
          const resolved = await this.resolveAssetBytes(id, {
            requireOwnedAsset: true
          });
          return resolved.bytes;
        },
        updateAssetBytes: async (id, bytes, meta) => {
          if (!this.hasModelInterface("updateAssetBytes")) {
            throw notGrantedError("storage.assets.update", "server-context");
          }
          const updated = await this.updateAssetBytes({
            assetId: id,
            content: bytes,
            contentType: meta?.contentType,
            name: meta?.name
          });
          if (!updated) return null;
          const getAssetFn = this.modelInterfaces()?.getAsset;
          if (getAssetFn) {
            const full = await getAssetFn({ userId: this.userId, id });
            if (full) return full;
          }
          return {
            id: updated.id,
            name: updated.name,
            content_type: updated.content_type,
            size: bytes.byteLength,
            metadata: updated.metadata,
            workspace_path: updated.workspace_path ?? undefined
          };
        },
        getAssetUrl: async (id) => this.hostAssetUrl(id),
        putTempBytes: async (key, bytes, contentType) => {
          const normalized = key.startsWith("memory://")
            ? key.slice("memory://".length)
            : key;
          if (this.storage) {
            return this.storage.store(normalized, bytes, contentType);
          }
          if (!this._hostTempStorage) {
            this._hostTempStorage = new Map();
          }
          this._hostTempStorage.set(normalized, new Uint8Array(bytes));
          return `memory://${normalized}`;
        },
        readTempBytes: async (keyOrUri) => {
          if (this.storage) {
            const uri = keyOrUri.includes("://")
              ? keyOrUri
              : this.storage.uriForKey(keyOrUri);
            return this.storage.retrieve(uri);
          }
          const normalized = keyOrUri.startsWith("memory://")
            ? keyOrUri.slice("memory://".length)
            : keyOrUri;
          const bytes = this._hostTempStorage?.get(normalized);
          return bytes ? new Uint8Array(bytes) : null;
        },
        deleteTempBytes: async (keyOrUri) => {
          if (this.storage) {
            const uri = keyOrUri.includes("://")
              ? keyOrUri
              : this.storage.uriForKey(keyOrUri);
            return this.storage.delete(uri);
          }
          const normalized = keyOrUri.startsWith("memory://")
            ? keyOrUri.slice("memory://".length)
            : keyOrUri;
          return this._hostTempStorage?.delete(normalized) ?? false;
        },
        cacheGet: async <T>(key: string): Promise<T | null> => {
          const scopedKey = `host:${this.userId}:${key}`;
          const value = await this.cache.get<T>(scopedKey);
          return value === undefined ? null : value;
        },
        cacheSet: async <T>(
          key: string,
          value: T,
          ttlMs?: number
        ): Promise<void> => {
          const scopedKey = `host:${this.userId}:${key}`;
          const ttlSeconds = ttlMs !== undefined ? ttlMs / 1000 : undefined;
          await this.cache.set(scopedKey, value, ttlSeconds);
        },
        cacheDelete: async (key: string): Promise<boolean> => {
          const scopedKey = `host:${this.userId}:${key}`;
          const existed = await this.cache.has(scopedKey);
          if (existed) {
            await this.cache.delete(scopedKey);
          }
          return existed;
        },
        getStoryboard: async (id) => {
          if (!this.hasModelInterface("getStoryboard")) {
            throw notGrantedError("db.storyboards", "server-context");
          }
          const raw = await this.getStoryboard(id);
          // SAFETY: `getStoryboard` returns a storyboard response object
          // validated next by `storyboardRow`.
          return raw as RawStoryboardRecord | null;
        },
        listStoryboards: async ({ limit }) => {
          if (!this.hasModelInterface("listStoryboards")) {
            throw notGrantedError("db.storyboards", "server-context");
          }
          const args: { projectId?: string; limit?: number } = {};
          if (this.projectId) args.projectId = this.projectId;
          if (limit !== undefined) args.limit = limit;
          const rows = await this.listStoryboards(args);
          // SAFETY: `listStoryboards` returns storyboard response objects
          // validated next by `storyboardRow`.
          return rows as RawStoryboardRecord[];
        },
        findRecastStoryboard: async ({ templateId, recastKey }) => {
          if (!this.hasModelInterface("findRecastStoryboard")) {
            if (!this.hasModelInterface("listStoryboards")) {
              throw notGrantedError("db.storyboards", "server-context");
            }
            const args: { projectId?: string; limit?: number } = {
              limit: 1000
            };
            if (this.projectId) args.projectId = this.projectId;
            const rows = (await this.listStoryboards(
              args
            )) as RawStoryboardRecord[];
            return (
              rows.find(
                (row) =>
                  row.document?.templateId === templateId &&
                  row.document?.recastKey === recastKey
              ) ?? null
            );
          }
          const args: {
            projectId?: string;
            templateId: string;
            recastKey: string;
          } = { templateId, recastKey };
          if (this.projectId) args.projectId = this.projectId;
          const found = await this.findRecastStoryboard(args);
          // SAFETY: `findRecastStoryboard` returns a storyboard response object
          // validated next by `storyboardRow`.
          return found as RawStoryboardRecord | null;
        },
        createStoryboard: async ({ id, name, document }) => {
          if (!this.hasModelInterface("createStoryboard")) {
            throw notGrantedError("db.storyboards", "server-context");
          }
          const args: ModelInterfaceArgs<"createStoryboard"> = {
            name,
            projectId: this.projectId ?? "default",
            document
          };
          if (id !== undefined) args.id = id;
          const created = await this.createStoryboard(args);
          // SAFETY: `createStoryboard` returns a storyboard response object
          // validated next by `storyboardRow`.
          return created as RawStoryboardRecord;
        },
        updateStoryboard: async (id, args) => {
          if (!this.hasModelInterface("updateStoryboard")) {
            throw notGrantedError("db.storyboards", "server-context");
          }
          const updated = await this.updateStoryboard(id, args);
          // SAFETY: `updateStoryboard` returns a storyboard response object
          // validated next by `storyboardRow`.
          return updated as RawStoryboardRecord | null;
        },
        deleteStoryboard: async (id) => {
          const fn = this.modelInterfaces()?.deleteStoryboard;
          if (!fn) {
            throw notGrantedError("db.storyboards", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        getScript: async (id) => {
          if (!this.hasModelInterface("getScript")) {
            throw notGrantedError("db.scripts", "server-context");
          }
          const raw = await this.getScript(id);
          // SAFETY: `getScript` returns a script response object validated next by `scriptRow`.
          return raw as RawScriptRecord | null;
        },
        listScripts: async ({ timelineId, limit }) => {
          const fn = this.modelInterfaces()?.listScripts;
          if (!fn) {
            throw notGrantedError("db.scripts", "server-context");
          }
          const args: {
            userId: string;
            projectId?: string;
            timelineId?: string;
            limit?: number;
          } = { userId: this.userId };
          if (this.projectId) args.projectId = this.projectId;
          if (timelineId !== undefined) args.timelineId = timelineId;
          if (limit !== undefined) args.limit = limit;
          const rows = await fn(args);
          // SAFETY: `listScripts` returns script response objects validated next by `scriptRow`.
          return rows as RawScriptRecord[];
        },
        createScript: async ({ id, name, document }) => {
          if (!this.hasModelInterface("createScript")) {
            throw notGrantedError("db.scripts", "server-context");
          }
          const args: ModelInterfaceArgs<"createScript"> = {
            name,
            projectId: this.projectId ?? "default",
            document
          };
          if (id !== undefined) args.id = id;
          const created = await this.createScript(args);
          // SAFETY: `createScript` returns a script response object validated next by `scriptRow`.
          return created as RawScriptRecord;
        },
        updateScript: async (id, args) => {
          if (!this.hasModelInterface("updateScript")) {
            throw notGrantedError("db.scripts", "server-context");
          }
          const updated = await this.updateScript(id, args);
          // SAFETY: `updateScript` returns a script response object validated next by `scriptRow`.
          return updated as RawScriptRecord | null;
        },
        deleteScript: async (id) => {
          const fn = this.modelInterfaces()?.deleteScript;
          if (!fn) {
            throw notGrantedError("db.scripts", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        getTimelineSequence: async (id) => {
          if (!this.hasModelInterface("getTimelineSequence")) {
            throw notGrantedError("db.timelineSequences", "server-context");
          }
          const raw = await this.getTimelineSequence(id);
          // SAFETY: `getTimelineSequence` returns a sequence response validated next by `timelineSequenceRow`.
          return raw as RawTimelineSequenceRecord | null;
        },
        listTimelineSequences: async ({ limit }) => {
          const fn = this.modelInterfaces()?.listTimelineSequences;
          if (!fn) {
            throw notGrantedError("db.timelineSequences", "server-context");
          }
          const args: { userId: string; projectId?: string; limit?: number } = {
            userId: this.userId
          };
          if (this.projectId) args.projectId = this.projectId;
          if (limit !== undefined) args.limit = limit;
          const rows = await fn(args);
          // SAFETY: `listTimelineSequences` returns sequence objects validated next by `timelineSequenceRow`.
          return rows as RawTimelineSequenceRecord[];
        },
        createTimelineSequence: async (sequence) => {
          if (!this.hasModelInterface("createTimelineSequence")) {
            throw notGrantedError("db.timelineSequences", "server-context");
          }
          const created = await this.createTimelineSequence(sequence);
          // SAFETY: `createTimelineSequence` returns a sequence object validated next by `timelineSequenceRow`.
          return created as RawTimelineSequenceRecord;
        },
        updateTimelineSequence: async (id, sequence, baseUpdatedAt) => {
          const fn = this.modelInterfaces()?.updateTimelineSequence;
          if (!fn) {
            throw notGrantedError("db.timelineSequences", "server-context");
          }
          const args: {
            userId: string;
            id: string;
            sequence: unknown;
            baseUpdatedAt?: string;
          } = { userId: this.userId, id, sequence };
          if (baseUpdatedAt !== undefined) {
            args.baseUpdatedAt = baseUpdatedAt;
          }
          const updated = await fn(args);
          // SAFETY: `updateTimelineSequence` returns a sequence object validated next by `timelineSequenceRow`.
          return updated as RawTimelineSequenceRecord | null;
        },
        deleteTimelineSequence: async (id) => {
          const fn = this.modelInterfaces()?.deleteTimelineSequence;
          if (!fn) {
            throw notGrantedError("db.timelineSequences", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        getImageDocument: async (id) => {
          if (!this.hasModelInterface("getImageDocument")) {
            throw notGrantedError("db.imageDocuments", "server-context");
          }
          const raw = await this.getImageDocument(id);
          // SAFETY: `getImageDocument` returns an image document response validated next by `imageDocumentRow`.
          return raw as RawImageDocumentRecord | null;
        },
        listImageDocuments: async ({ limit }) => {
          const fn = this.modelInterfaces()?.listImageDocuments;
          if (!fn) {
            throw notGrantedError("db.imageDocuments", "server-context");
          }
          const args: { userId: string; projectId?: string; limit?: number } = {
            userId: this.userId
          };
          if (this.projectId) args.projectId = this.projectId;
          if (limit !== undefined) args.limit = limit;
          const rows = await fn(args);
          // SAFETY: `listImageDocuments` returns image document responses validated next by `imageDocumentRow`.
          return rows as RawImageDocumentRecord[];
        },
        createImageDocument: async ({
          id,
          name,
          width,
          height,
          backgroundColor,
          document
        }) => {
          if (!this.hasModelInterface("createImageDocument")) {
            throw notGrantedError("db.imageDocuments", "server-context");
          }
          const args: ModelInterfaceArgs<"createImageDocument"> = {
            name,
            projectId: this.projectId ?? "default",
            width,
            height,
            backgroundColor,
            document
          };
          if (id !== undefined) args.id = id;
          const created = await this.createImageDocument(args);
          // SAFETY: `createImageDocument` returns an image document response validated next by `imageDocumentRow`.
          return created as RawImageDocumentRecord;
        },
        updateImageDocument: async (id, args) => {
          const fn = this.modelInterfaces()?.updateImageDocument;
          if (!fn) {
            throw notGrantedError("db.imageDocuments", "server-context");
          }
          const updated = await fn({ userId: this.userId, id, ...args });
          // SAFETY: `updateImageDocument` returns an image document response validated next by `imageDocumentRow`.
          return updated as RawImageDocumentRecord | null;
        },
        deleteImageDocument: async (id) => {
          const fn = this.modelInterfaces()?.deleteImageDocument;
          if (!fn) {
            throw notGrantedError("db.imageDocuments", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        getEntity: async (id) => {
          if (!this.hasModelInterface("getEntity")) {
            throw notGrantedError("db.entities", "server-context");
          }
          return this.getEntity(id);
        },
        listEntities: async (args) => {
          if (!this.hasModelInterface("listEntities")) {
            throw notGrantedError("db.entities", "server-context");
          }
          const listArgs: ModelInterfaceArgs<"listEntities"> = { ...args };
          if (this.projectId) listArgs.projectId = this.projectId;
          return this.listEntities(listArgs);
        },
        createEntity: async (args) => {
          if (!this.hasModelInterface("upsertEntity")) {
            throw notGrantedError("db.entities", "server-context");
          }
          const upsertArgs: ModelInterfaceArgs<"upsertEntity"> = {
            ...args,
            projectId: this.projectId ?? "default"
          };
          const result = await this.upsertEntity(upsertArgs);
          return result.entity;
        },
        updateEntity: async (id, args) => {
          const fn = this.modelInterfaces()?.updateEntity;
          if (!fn) {
            throw notGrantedError("db.entities", "server-context");
          }
          const updateArgs: Parameters<typeof fn>[0] = {
            userId: this.userId,
            id,
            ...args
          };
          if (this.projectId) updateArgs.projectId = this.projectId;
          return fn(updateArgs);
        },
        deleteEntity: async (id) => {
          const fn = this.modelInterfaces()?.deleteEntity;
          if (!fn) {
            throw notGrantedError("db.entities", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        getWorkflow: async (id) => {
          const fn = this.modelInterfaces()?.getWorkflow;
          if (!fn) {
            throw notGrantedError("db.workflows", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        listWorkflows: async (query, cursor) => {
          const fn = this.modelInterfaces()?.listWorkflows;
          if (!fn) {
            throw notGrantedError("db.workflows", "server-context");
          }
          return fn({
            userId: this.userId,
            projectId: this.projectId,
            query,
            cursor
          });
        },
        createWorkflow: async (input) => {
          const fn = this.modelInterfaces()?.createWorkflow;
          if (!fn) {
            throw notGrantedError("db.workflows", "server-context");
          }
          return fn({
            userId: this.userId,
            projectId: this.projectId ?? "default",
            input
          });
        },
        updateWorkflow: async (id, patch) => {
          const fn = this.modelInterfaces()?.updateWorkflow;
          if (!fn) {
            throw notGrantedError("db.workflows", "server-context");
          }
          return fn({ userId: this.userId, id, patch });
        },
        deleteWorkflow: async (id) => {
          const fn = this.modelInterfaces()?.deleteWorkflow;
          if (!fn) {
            throw notGrantedError("db.workflows", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        getJob: async (id) => {
          const fn = this.modelInterfaces()?.getHostJob;
          if (!fn) {
            throw notGrantedError("db.jobs", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        listJobs: async (query, cursor) => {
          const fn = this.modelInterfaces()?.listJobs;
          if (!fn) {
            throw notGrantedError("db.jobs", "server-context");
          }
          return fn({
            userId: this.userId,
            projectId: this.projectId,
            query,
            cursor
          });
        },
        getThread: async (id) => {
          const fn = this.modelInterfaces()?.getThread;
          if (!fn) {
            throw notGrantedError("db.threads", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        listThreads: async (query, cursor) => {
          const fn = this.modelInterfaces()?.listThreads;
          if (!fn) {
            throw notGrantedError("db.threads", "server-context");
          }
          return fn({
            userId: this.userId,
            projectId: this.projectId,
            query,
            cursor
          });
        },
        createThread: async (input) => {
          const fn = this.modelInterfaces()?.createThread;
          if (!fn) {
            throw notGrantedError("db.threads", "server-context");
          }
          return fn({
            userId: this.userId,
            projectId: this.projectId ?? "default",
            input
          });
        },
        updateThread: async (id, patch) => {
          const fn = this.modelInterfaces()?.updateThread;
          if (!fn) {
            throw notGrantedError("db.threads", "server-context");
          }
          return fn({ userId: this.userId, id, patch });
        },
        deleteThread: async (id) => {
          const fn = this.modelInterfaces()?.deleteThread;
          if (!fn) {
            throw notGrantedError("db.threads", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        getMessage: async (id) => {
          const fn = this.modelInterfaces()?.getMessage;
          if (!fn) {
            throw notGrantedError("db.messages", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        listMessages: async (query, cursor) => {
          const fn = this.modelInterfaces()?.listMessages;
          if (!fn) {
            throw notGrantedError("db.messages", "server-context");
          }
          return fn({ userId: this.userId, query, cursor });
        },
        createMessage: async (input) => {
          const fn = this.modelInterfaces()?.createHostMessage;
          if (!fn) {
            throw notGrantedError("db.messages", "server-context");
          }
          return fn({ userId: this.userId, input });
        },
        getProject: async (id) => {
          const fn = this.modelInterfaces()?.getProject;
          if (!fn) {
            throw notGrantedError("db.projects", "server-context");
          }
          return fn({ userId: this.userId, id });
        },
        listProjects: async (query) => {
          const fn = this.modelInterfaces()?.listProjects;
          if (!fn) {
            throw notGrantedError("db.projects", "server-context");
          }
          return fn({ userId: this.userId, query });
        },
        createProject: async (input) => {
          const fn = this.modelInterfaces()?.createProject;
          if (!fn) {
            throw notGrantedError("db.projects", "server-context");
          }
          return fn({ userId: this.userId, input });
        },
        updateProject: async (id, patch) => {
          const fn = this.modelInterfaces()?.updateProject;
          if (!fn) {
            throw notGrantedError("db.projects", "server-context");
          }
          return fn({ userId: this.userId, id, patch });
        },
        deleteProject: async (id) => {
          const fn = this.modelInterfaces()?.deleteProject;
          if (!fn) {
            throw notGrantedError("db.projects", "server-context");
          }
          return fn({ userId: this.userId, id });
        }
      });
    }
    return this._host;
  }

  /**
   * Configure the explicit allowlist of logical programs `host.io.exec` may
   * invoke on this context. An array maps each program name to itself on PATH;
   * a record maps logical names to explicit executables.
   */
  setHostExecAllowlist(
    programs: Readonly<Record<string, string>> | readonly string[]
  ): void {
    this._hostExecAllowlist.clear();
    if (Array.isArray(programs)) {
      for (const name of programs) {
        this._hostExecAllowlist.set(name, name);
      }
      return;
    }
    for (const [name, executable] of Object.entries(programs)) {
      this._hostExecAllowlist.set(name, executable);
    }
  }

  private async hostAssetUrl(id: string): Promise<string | null> {
    let row: { id: string; content_type: string } | null;
    const getAssetFn = this.modelInterfaces()?.getAsset;
    if (getAssetFn) {
      row = await getAssetFn({ userId: this.userId, id });
    } else if (this.hasModelInterface("getAssetInfo")) {
      row = await this.getAssetInfo(id);
    } else {
      throw notGrantedError("storage.assets.url", "server-context");
    }
    if (!row) return null;

    const candidates = assetFileNameCandidates(row.id, row.content_type);
    const adapters = this.assetAdapters();
    for (const adapter of adapters) {
      for (const candidate of candidates) {
        for (const key of this.assetKeysFor(candidate)) {
          const storageUri = adapter.uriForKey(key);
          const exists = await adapter.exists(storageUri).catch(() => false);
          if (!exists) continue;
          if (adapter.createDownloadUrl) {
            const signed = await adapter
              .createDownloadUrl(storageUri)
              .catch(() => null);
            if (signed) return signed;
          }
          const local = await adapter.localPath(storageUri).catch(() => null);
          if (local && nodeUrl) {
            return nodeUrl.pathToFileURL(local).toString();
          }
          if (this._tempUrlResolver) {
            const resolved = await this._tempUrlResolver(storageUri);
            if (resolved) return resolved;
          }
          return storageUri;
        }
      }
    }
    return `asset://${row.id}`;
  }

  private async hostExec(
    program: string,
    args: readonly string[],
    options: HostExecOptions
  ): Promise<HostExecResult> {
    const backend = "server-context" as const;
    const executable = this._hostExecAllowlist.get(program);
    if (!executable || !nodeFsP || !nodeOs || !nodePath) {
      throw notGrantedError(`io.exec("${program}")`, backend);
    }
    const { runHostBinary } = await import("./host-binaries.js");
    const stageDir = await nodeFsP.mkdtemp(
      nodePath.join(nodeOs.tmpdir(), "nodetool-host-exec-")
    );
    const stageRoot = nodePath.resolve(stageDir);
    const stagePrefix = `${stageRoot}${nodePath.sep}`;
    const resolveStagedPath = (relPath: string): string => {
      const target = nodePath.resolve(stageRoot, relPath);
      if (target !== stageRoot && !target.startsWith(stagePrefix)) {
        throw new HostError(
          "invalid",
          `Staged path escapes exec directory: "${relPath}"`,
          backend
        );
      }
      return target;
    };

    try {
      if (options.files) {
        for (const [relPath, bytes] of Object.entries(options.files)) {
          const target = resolveStagedPath(relPath);
          await nodeFsP.mkdir(nodePath.dirname(target), { recursive: true });
          await nodeFsP.writeFile(target, bytes);
        }
      }
      const res = await runHostBinary(executable, [...args], {
        cwd: stageRoot,
        timeoutMs: options.timeoutMs ?? 60_000,
        signal: options.signal
      });
      const outputs: Record<string, Uint8Array> = {};
      if (options.outputPaths) {
        for (const relPath of options.outputPaths) {
          const target = resolveStagedPath(relPath);
          try {
            const buf = await nodeFsP.readFile(target);
            outputs[relPath] = new Uint8Array(buf);
          } catch {
            // Absent output file is omitted from `outputs`.
          }
        }
      }
      return {
        exitCode: res.exitCode,
        stdout: res.stdout,
        stderr: res.stderr,
        outputs
      };
    } finally {
      await nodeFsP.rm(stageDir, { recursive: true, force: true });
    }
  }

  private async hostFetch(
    url: string,
    init: HostFetchInit
  ): Promise<Response> {
    const backend = "server-context" as const;
    if (!isSafePublicHttpsUrl(url)) {
      throw new HostError(
        "not_granted",
        `Refusing to fetch unsafe URL (must be https to a public host) on backend "${backend}": ${url}`,
        backend
      );
    }

    const headers = new Headers(init.headers);
    const providerId = parseHostFetchAuth(init.auth, backend);
    if (providerId !== undefined) {
      const {
        getProviderSecretKey,
        getRegisteredProvider,
        resolveActiveProviderCredential
      } = await import("./providers/builtin-registry.js");
      if (!getRegisteredProvider(providerId)) {
        throw new HostError(
          "invalid",
          `Unknown provider for io.fetch auth: "${providerId}"`,
          backend
        );
      }
      const secretKey = getProviderSecretKey(providerId);
      if (secretKey) {
        const active = await resolveActiveProviderCredential(providerId, (k) =>
          this.getSecret(k)
        );
        if (!active) {
          throw new HostError(
            "not_granted",
            `Provider "${providerId}" has no configured credential (${secretKey}) on backend "${backend}"`,
            backend
          );
        }
        const credential = active.value;
        if (providerId === "anthropic") {
          headers.set("x-api-key", credential);
        } else if (providerId === "gemini" || providerId === "google") {
          headers.set("x-goog-api-key", credential);
        } else if (providerId === "fal") {
          headers.set("authorization", `Key ${credential}`);
        } else if (providerId === "elevenlabs") {
          headers.set("xi-api-key", credential);
        } else {
          headers.set("authorization", `Bearer ${credential}`);
        }
      }
    }

    const requestInit: RequestInit = {
      headers
    };
    if (init.method !== undefined) requestInit.method = init.method;
    if (init.body !== undefined) requestInit.body = init.body;
    if (init.signal !== undefined) requestInit.signal = init.signal;

    try {
      if (init.redirect === "manual") {
        return await fetch(url, { ...requestInit, redirect: "manual" });
      }
      if (init.redirect === "error") {
        return await safeFetch(url, requestInit, 0);
      }
      return await safeFetch(url, requestInit);
    } catch (err) {
      if (
        err instanceof Error &&
        err.message.startsWith("Refusing to fetch unsafe URL")
      ) {
        throw new HostError("not_granted", err.message, backend);
      }
      throw err;
    }
  }

  private ensureHostScratchWorkspace(): Workspace | null {
    if (this._hostScratchWorkspace) return this._hostScratchWorkspace;
    if (!nodeFs || !nodeOs || !nodePath) return null;
    const dir = nodeFs.mkdtempSync(
      nodePath.join(nodeOs.tmpdir(), "nodetool-host-scratch-")
    );
    this._hostScratchDir = dir;
    this._hostScratchWorkspace = createLocalWorkspace(dir);
    return this._hostScratchWorkspace;
  }

  /** Remove the per-run `host.io.files("scratch")` directory and temp bytes if allocated. */
  async cleanupHostScratch(): Promise<void> {
    const dir = this._hostScratchDir;
    this._hostScratchDir = null;
    this._hostScratchWorkspace = null;
    this._hostTempStorage?.clear();
    this._hostTempStorage = null;
    if (dir && nodeFsP) {
      await nodeFsP.rm(dir, { recursive: true, force: true });
    }
  }

  // -----------------------------------------------------------------------
  // Control event dispatch
  // -----------------------------------------------------------------------

  /**
   * Set the control event dispatcher (called by the workflow runner).
   * This allows agent nodes to dispatch control events to controlled nodes
   * and await their results.
   */
  setSendControlEvent(
    fn: (
      targetNodeId: string,
      properties: Record<string, unknown>
    ) => Promise<Record<string, unknown>>
  ): void {
    this._sendControlEvent = fn;
  }

  /**
   * Dispatch a control event to a target node and await its output.
   * Returns null if no control event dispatcher is configured.
   */
  async sendControlEvent(
    targetNodeId: string,
    properties: Record<string, unknown>
  ): Promise<Record<string, unknown> | null> {
    if (!this._sendControlEvent) return null;
    return this._sendControlEvent(targetNodeId, properties);
  }

  /**
   * Supply the live tool set for this run. Agent nodes match their selected
   * tool names against these and prefer them over builtin hydration, so tools
   * that only the caller can wire (MCP, workspace, skills, security-gated
   * wrappers) reach nodes the caller did not author.
   */
  setInjectedTools(tools: InjectedTool[]): void {
    this._injectedTools = tools;
  }

  /** Injected tool matching `name`, or null when the caller supplied none. */
  getInjectedTool(name: string): InjectedTool | null {
    return this._injectedTools.find((tool) => tool.name === name) ?? null;
  }

  // -----------------------------------------------------------------------
  // Sub-workflow executor resolution
  // -----------------------------------------------------------------------

  setResolveExecutor(
    fn: (node: {
      id: string;
      type: string;
      [key: string]: unknown;
    }) => NodeExecutor
  ): void {
    this._resolveExecutor = fn;
  }

  get resolveExecutor():
    | ((node: {
        id: string;
        type: string;
        [key: string]: unknown;
      }) => NodeExecutor)
    | null {
    return this._resolveExecutor;
  }

  setResolveNodeType(
    fn: (nodeType: string) => Promise<{
      nodeType: string;
      propertyTypes?: Record<string, string>;
      outputs?: Record<string, string>;
      supportsDynamicInputs?: boolean;
      descriptorDefaults?: Record<string, unknown>;
    } | null>
  ): void {
    this._resolveNodeType = fn;
  }

  get resolveNodeType():
    | ((nodeType: string) => Promise<{
        nodeType: string;
        propertyTypes?: Record<string, string>;
        outputs?: Record<string, string>;
        supportsDynamicInputs?: boolean;
        descriptorDefaults?: Record<string, unknown>;
      } | null>)
    | null {
    return this._resolveNodeType;
  }

  get hasControlEventSupport(): boolean {
    return this._sendControlEvent !== null;
  }

  registerProvider(providerId: string, provider: BaseProvider): void {
    this._providers.set(providerId, provider);
    this._explicitProviders.add(providerId);
    this._providerCredentialIds.delete(providerId);
  }

  async getProvider(providerId: string): Promise<BaseProvider> {
    if (!providerId || providerId.trim() === "") {
      throw new Error("providerId is required");
    }

    if (this._explicitProviders.has(providerId) || this._providerResolver) {
      const cached = this._providers.get(providerId);
      if (cached) return cached;

      const pending = this._providerPromises.get(providerId);
      if (pending) return pending;

      const resolution = (async () => {
        const resolved = await this._providerResolver!(providerId);
        this._providers.set(providerId, resolved);
        resolved.setMessageEmitter((msg) =>
          this.postMessage(msg as ProcessingMessage)
        );
        return resolved;
      })();
      this._providerPromises.set(providerId, resolution);
      try {
        return await resolution;
      } finally {
        this._providerPromises.delete(providerId);
      }
    }

    const registry = await import("./providers/builtin-registry.js");
    const hasSecret = registry.getProviderSecretKey(providerId) !== null;
    const pinned = registry.currentBoundProviderCredential(providerId);
    const active = pinned
      ? pinned
      : hasSecret
        ? await registry.resolveActiveProviderCredential(providerId, (key) =>
            this.getSecret(key)
          )
        : null;

    const cached = this._providers.get(providerId);
    const cachedLiveBearer =
      cached !== undefined && registry.hasLiveBearerResolver(cached);
    // Reuse by credential key ONLY for providers that actually carry a live
    // `_resolveAccessToken` bearer resolver (Pika, Runway, OAuth-backed Krea).
    // Static-bearer providers such as Codex keep the constructor bearer, so
    // they must rebuild whenever the bearer value changes (F57).
    const lookupIdentity = active
      ? cachedLiveBearer
        ? active.key
        : `${active.key}\0${active.value}`
      : null;

    if (
      cached &&
      (!hasSecret ||
        (lookupIdentity !== null &&
          this._providerCredentialIds.get(providerId) === lookupIdentity))
    ) {
      if (
        cachedLiveBearer &&
        active &&
        typeof cached.bindCreditAccount === "function"
      ) {
        cached.bindCreditAccount(
          registry.creditAccountFor(providerId, active.value)
        );
      }
      return cached;
    }
    if (cached) {
      this._providers.delete(providerId);
      this._providerCredentialIds.delete(providerId);
    }

    const pendingIdentity = active ? `${active.key}\0${active.value}` : "";
    const pendingKey = `${providerId}\0${pendingIdentity}`;
    const pending = this._providerPromises.get(pendingKey);
    if (pending) return pending;

    const resolution = (async () => {
      const resolved = await registry.getProvider(
        providerId,
        (key) => this.getSecret(key),
        this.userId
      );
      const bound = registry.getBoundProviderCredential(resolved);
      const actualCredential = bound !== undefined ? bound : active;
      const actualLiveBearer = registry.hasLiveBearerResolver(resolved);
      const actualIdentity = actualCredential
        ? actualLiveBearer
          ? actualCredential.key
          : `${actualCredential.key}\0${actualCredential.value}`
        : null;
      this._providers.set(providerId, resolved);
      this._providerCredentialIds.set(providerId, actualIdentity);
      resolved.setMessageEmitter((msg) =>
        this.postMessage(msg as ProcessingMessage)
      );
      return resolved;
    })();
    this._providerPromises.set(pendingKey, resolution);
    try {
      return await resolution;
    } finally {
      this._providerPromises.delete(pendingKey);
    }
  }

  /**
   * Check whether a registered provider has all required credentials
   * resolvable through this context (DB/keychain/env).
   */
  async isProviderConfigured(providerId: string): Promise<boolean> {
    const { isProviderConfigured: check } =
      await import("./providers/builtin-registry.js");
    return check(providerId, (key) => this.getSecret(key));
  }

  // -----------------------------------------------------------------------
  // Secrets / Variables API
  // -----------------------------------------------------------------------

  setSecretResolver(
    resolver: (
      key: string,
      userId: string
    ) => Promise<string | null | undefined> | string | null | undefined
  ): void {
    this._secretResolver = resolver;
  }

  setTempUrlResolver(
    resolver: (uri: string) => Promise<string> | string
  ): void {
    this._tempUrlResolver = resolver;
  }

  /**
   * Resolve a raw storage URI (e.g. `file:///.../storage/<key>`) to a URL the
   * UI can fetch (e.g. `/api/storage/<key>`). Falls back to returning the URI
   * unchanged when no resolver is wired (DSL / tests).
   *
   * Use this from tools that write binary output via `context.storage.store()`
   * and want to surface a UI-renderable URL in their result.
   */
  async resolveTempUrl(uri: string): Promise<string> {
    if (!this._tempUrlResolver) return uri;
    const resolvedUri = await this._tempUrlResolver(uri);
    if (ProcessingContext.isClientFetchableResolvedAssetUri(uri, resolvedUri)) {
      return resolvedUri;
    }
    throw new Error(
      `Temp URL resolver returned an unsafe URL for '${uri}': '${resolvedUri}'`
    );
  }

  /**
   * Whether this run can reach a secret store at all.
   *
   * {@link getSecret} answers `null` both for "no store is wired" and for "the
   * store does not hold this key", which a caller asking *which* of a list of
   * credentials exists cannot tell apart — and reporting every declared
   * credential as missing because no store was reachable is exactly the
   * false alarm the graph validator's `missing_secret` check refuses to raise.
   * A host installs the availability callback only when this is true.
   */
  get hasSecretResolver(): boolean {
    return this._secretResolver !== null;
  }

  async getSecret(key: string): Promise<string | null> {
    if (!this._secretResolver) return null;
    const value = await this._secretResolver(key, this.userId);
    if (value != null && value.length > 0) {
      this._resolvedSecrets.add(value);
    }
    return value ?? null;
  }

  /**
   * Every secret value handed out during this run. The supervisor's escalation
   * constructor masks against this set — without it, "mask every secret" has no
   * subject, because the resolver forgets each key as soon as it answers.
   * Values shorter than `MIN_MASKABLE_SECRET_LENGTH` are not recorded: masking
   * a two-character value would redact unrelated text everywhere it occurs.
   */
  getResolvedSecretValues(): ReadonlySet<string> {
    return this._resolvedSecrets;
  }

  async getSecretRequired(key: string): Promise<string> {
    const value = await this.getSecret(key);
    if (value === null || value === "") {
      throw new Error(`Missing required secret: ${key}`);
    }
    return value;
  }

  get<T = unknown>(key: string, defaultValue?: T): T {
    if (Object.prototype.hasOwnProperty.call(this._variables, key)) {
      return this._variables[key] as T;
    }
    return defaultValue as T;
  }

  set(key: string, value: unknown): void {
    this._variables[key] = value;
    if (key.startsWith("memory://")) {
      this._memory.set(key, value);
    }
  }

  /** Whether a shared variable with this name has been set. */
  hasVariable(key: string): boolean {
    return Object.prototype.hasOwnProperty.call(this._variables, key);
  }

  /**
   * Snapshot of all shared variables (name → value). Used by nodes that
   * resolve variable references against the workflow's shared context — e.g.
   * the Prompt node merges these into its `{{ name }}` template variables so a
   * Set Variable node upstream can supply values without an explicit wire.
   */
  getVariables() {
    return { ...this._variables };
  }

  // -----------------------------------------------------------------------
  // Variable channels (Set/Get Variable)
  // -----------------------------------------------------------------------

  /**
   * Declare how many Set Variable nodes write to `name`. The runner calls this
   * before any actor runs so a channel with no writers can close immediately
   * (readers get end-of-stream instead of hanging).
   */
  registerChannelWriters(name: string, count: number): void {
    this._channelWriters.set(
      name,
      (this._channelWriters.get(name) ?? 0) + count
    );
  }

  /**
   * Get (or lazily create) the named variable channel. A channel created for a
   * name with no registered writers is returned already closed, so a reader
   * referencing an undefined variable resolves immediately rather than waiting
   * forever.
   */
  getChannel<T = unknown>(name: string): VariableChannel<T> {
    let channel = this._channels.get(name);
    if (!channel) {
      channel = new VariableChannel();
      this._channels.set(name, channel);
      if ((this._channelWriters.get(name) ?? 0) === 0) {
        channel.close();
      }
    }
    return channel as VariableChannel<T>;
  }

  /**
   * Record that one Set Variable writer for `name` has finished. When the last
   * writer finishes, the channel closes — readers drain the buffered values
   * then end. The runner calls this from each Set Variable actor's completion.
   */
  markChannelWriterDone(name: string): void {
    const remaining = (this._channelWriters.get(name) ?? 0) - 1;
    this._channelWriters.set(name, Math.max(0, remaining));
    if (remaining <= 0) {
      this.getChannel(name).close();
    }
  }

  /** Close every channel — a teardown backstop so no reader is left waiting. */
  closeAllChannels(): void {
    for (const channel of this._channels.values()) {
      channel.close();
    }
  }

  /** Whether any Set Variable node was registered as writing to `name`. */
  hasChannelWriters(name: string): boolean {
    return (this._channelWriters.get(name) ?? 0) > 0;
  }

  async storeStepResult(key: string, value: unknown): Promise<string> {
    this._variables[key] = value;
    return "";
  }

  async loadStepResult<T = unknown>(key: string, defaultValue?: T): Promise<T> {
    if (Object.prototype.hasOwnProperty.call(this._variables, key)) {
      return this._variables[key] as T;
    }
    return defaultValue as T;
  }

  // -----------------------------------------------------------------------
  // Node result cache helpers
  // -----------------------------------------------------------------------

  generateNodeCacheKey(nodeType: string, nodeProps: unknown): string {
    // Deep, deterministic serialization: keys are sorted at EVERY nesting
    // level. The previous `JSON.stringify(props, sortedTopLevelKeys)` form used
    // the key array as a recursive replacer allow-list, which silently dropped
    // every nested value — so nodes differing only in a nested prop collided on
    // the same key and returned each other's cached (wrong) results.
    return `${this.userId}:${nodeType}:${stableStringifyDeep(nodeProps ?? null)}`;
  }

  async getCachedResult<TResult>(
    nodeType: string,
    nodeProps: unknown
  ): Promise<TResult | undefined> {
    const key = this.generateNodeCacheKey(nodeType, nodeProps);
    return this.cache.get<TResult>(key);
  }

  async cacheResult<TResult>(
    nodeType: string,
    nodeProps: unknown,
    result: TResult,
    ttlSeconds = 3600
  ): Promise<void> {
    const key = this.generateNodeCacheKey(nodeType, nodeProps);
    await this.cache.set(key, result, ttlSeconds);
  }

  // -----------------------------------------------------------------------
  // Message queue API
  // -----------------------------------------------------------------------

  addMessageListener(listener: (msg: ProcessingMessage) => void): () => void {
    this._messageListeners.add(listener);
    return () => {
      this._messageListeners.delete(listener);
    };
  }

  /**
   * Emit a processing message.
   * Appended to the internal queue and forwarded to listeners if set.
   */
  emit(msg: ProcessingMessage): void {
    if (this._retainMessageQueue) {
      this._messages.push(msg);
    }
    this._notifyMessage();
    if (msg.type === "node_update" && msg.node_id) {
      this._nodeStatuses.set(msg.node_id, msg);
    }
    if (msg.type === "edge_update" && msg.edge_id) {
      this._edgeStatuses.set(msg.edge_id, msg);
    }
    for (const listener of this._messageListeners) {
      try {
        listener(msg);
      } catch {
        // Listeners are observers and must not interrupt workflow execution.
      }
    }
  }

  postMessage(msg: ProcessingMessage): void {
    this.emit(msg);
  }

  /** Record actual provider charge for the current node run (attached to completed NodeUpdate). */
  setProviderCost(
    provider: string,
    amount: number,
    unit: string,
    details?: Pick<
      ProviderCost,
      | "model"
      | "billing_unit"
      | "quantity"
      | "unit_price"
      | "currency"
      | "provider_request_id"
      | "input_tokens"
      | "output_tokens"
      | "cached_tokens"
    >
  ): void {
    this._providerCost = { provider, amount, unit, ...details };
    setNodeCost(this._providerCost);
    recordInvocationCost(amount);
  }

  getProviderCost(): ProviderCost | null {
    return this._providerCost;
  }

  clearProviderCost(): void {
    this._providerCost = null;
  }

  getMessages(): ReadonlyArray<ProcessingMessage> {
    this._compactMessages();
    return this._messages;
  }

  hasMessages(): boolean {
    return this._messages.length > this._messageHead;
  }

  /** The next unread message, left in the queue. */
  peekMessage(): ProcessingMessage | undefined {
    return this._messages[this._messageHead];
  }

  popMessage(): ProcessingMessage | undefined {
    if (this._messages.length <= this._messageHead) return undefined;
    const msg = this._messages[this._messageHead];
    // Release the slot so a consumed message can be collected.
    this._messages[this._messageHead] = undefined as never;
    this._messageHead += 1;
    if (this._messageHead === this._messages.length) {
      this._messages = [];
      this._messageHead = 0;
    } else if (
      this._messageHead >= 1024 &&
      this._messageHead * 2 >= this._messages.length
    ) {
      this._compactMessages();
    }
    return msg;
  }

  private _compactMessages(): void {
    if (this._messageHead === 0) return;
    this._messages.splice(0, this._messageHead);
    this._messageHead = 0;
  }

  private _messageWaiters: Array<() => void> = [];

  /** Notify that a new message has been pushed. */
  private _notifyMessage(): void {
    const waiters = this._messageWaiters;
    this._messageWaiters = [];
    for (const resolve of waiters) resolve();
  }

  async popMessageAsync(): Promise<ProcessingMessage> {
    while (!this.hasMessages()) {
      await new Promise<void>((r) => {
        this._messageWaiters.push(r);
      });
    }
    return this.popMessage() as ProcessingMessage;
  }

  getNodeStatuses(): Readonly<Record<string, ProcessingMessage>> {
    return Object.fromEntries(this._nodeStatuses);
  }

  getEdgeStatuses(): Readonly<Record<string, ProcessingMessage>> {
    return Object.fromEntries(this._edgeStatuses);
  }

  clearMessages(): void {
    this._messages = [];
    this._messageHead = 0;
  }

  trackOperationCost(
    operation: string,
    cost: number,
    metadata?: Record<string, unknown>
  ): void {
    this._costs.track(operation, cost, metadata);
  }

  addToTotalCost(cost: number): void {
    this._costs.add(cost);
  }

  resetTotalCost(): void {
    this._costs.reset();
  }

  getTotalCost(): number {
    return this._costs.total;
  }

  /** Null means at least one LLM call could not be priced. */
  getAppRunLlmCost(): number | null {
    return this.appRunCostAccount && !this.appRunCostAccount.unpriced
      ? this.appRunCostAccount.llmCostUsd
      : null;
  }

  getAppRunDocuments(): AppRunDocumentRef[] {
    return [...this._appRunDocuments.values()].map((reference) => ({
      ...reference
    }));
  }

  private recordAppRunDocument<T extends PersistedRecordLike | null>(
    kind: AppRunDocumentRef["kind"],
    document: T
  ): T {
    if (this.appRunContext && document) {
      this._appRunDocuments.set(`${kind}:${document.id}`, {
        kind,
        id: document.id
      });
    }
    return document;
  }

  getOperationCosts(): ReadonlyArray<Record<string, unknown>> {
    return this._costs.operations;
  }

  // -----------------------------------------------------------------------
  // Memory cache helpers
  // -----------------------------------------------------------------------

  clearMemory(pattern?: string): void {
    if (!pattern) {
      this._memory.clear();
      return;
    }
    for (const key of this._memory.keys()) {
      if (key.includes(pattern)) {
        this._memory.delete(key);
      }
    }
  }

  getMemoryStats() {
    const byPrefix: Record<string, number> = {};
    for (const key of this._memory.keys()) {
      const withoutScheme = key.replace(/^memory:\/\//, "");
      const prefix = withoutScheme.includes("/")
        ? withoutScheme.split("/")[0]
        : withoutScheme;
      byPrefix[prefix] = (byPrefix[prefix] ?? 0) + 1;
    }
    return { total: this._memory.size, byPrefix };
  }

  // -----------------------------------------------------------------------
  // HTTP helpers
  // -----------------------------------------------------------------------

  /**
   * Issue an HTTP request with the retry/backoff policy every node shares.
   * `httpGet` is the GET shorthand; other verbs go through this directly.
   */
  async httpRequestWithRetries(
    method: string,
    url: string,
    opts: HttpRequestOptions = {}
  ): Promise<Response> {
    const retry = opts.retry ?? {};
    const maxRetries = retry.maxRetries ?? 3;
    const backoffMs = retry.backoffMs ?? 500;
    const retryStatuses = retry.retryStatuses ?? [
      408, 425, 429, 500, 502, 503, 504
    ];
    const headers = {
      "User-Agent": "nodetool-ts-runtime/0.1",
      Accept: "*/*",
      ...(opts.headers ?? {})
    };
    let lastError: unknown;

    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
      try {
        const response = await this._fetch(url, {
          ...opts,
          method,
          headers
        });
        if (
          retryStatuses.includes(response.status) &&
          attempt < maxRetries - 1
        ) {
          const retryAfter = response.headers.get("Retry-After");
          const retryDelay = retryAfter ? Number(retryAfter) * 1000 : NaN;
          const delayMs = Number.isFinite(retryDelay)
            ? Math.min(Math.max(0, retryDelay), 30_000)
            : backoffMs * 2 ** attempt;
          // Drain/cancel the unconsumed body before retrying, or under undici
          // the socket stays checked out of the connection pool (leaked until
          // GC) and emits a "body not consumed" warning.
          await response.body?.cancel().catch(() => {});
          await waitForRetry(Math.max(0, delayMs), opts.signal);
          continue;
        }
        if (!response.ok) {
          // Non-retryable HTTP error (status not in retryStatuses): fail fast.
          // Throwing into the generic catch below would treat it like a network
          // error and retry it, hammering 4xx responses maxRetries times.
          const nonRetryable = new Error(
            `HTTP ${response.status} ${response.statusText} for ${method} ${url}`
          ) as Error & { nonRetryable?: boolean };
          nonRetryable.nonRetryable = true;
          await response.body?.cancel().catch(() => {});
          throw nonRetryable;
        }
        return response;
      } catch (error) {
        lastError = error;
        if (opts.signal?.aborted) break;
        // A non-retryable HTTP error must not loop; only thrown fetch/network
        // errors and retryable statuses are retried.
        if ((error as { nonRetryable?: boolean })?.nonRetryable) break;
        if (attempt >= maxRetries - 1) break;
        const delayMs = backoffMs * 2 ** attempt;
        await waitForRetry(delayMs, opts.signal);
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`HTTP request failed: ${method} ${url}`);
  }

  async httpGet(url: string, opts: HttpRequestOptions = {}): Promise<Response> {
    return this.httpRequestWithRetries("GET", url, opts);
  }

  async downloadFile(
    url: string,
    opts: HttpRequestOptions = {}
  ): Promise<Uint8Array> {
    const response = await this.httpGet(url, opts);
    const arr = await response.arrayBuffer();
    return new Uint8Array(arr);
  }

  private requireModelInterface<
    K extends keyof ProcessingContextModelInterfaces
  >(name: K): NonNullable<ProcessingContextModelInterfaces[K]> {
    const fn = this.modelInterfaces()?.[name];
    if (!fn) {
      throw new Error(
        `ProcessingContext model interface '${String(name)}' is not configured${this._inheritHostDefaults ? '' : '. Install and configure an explicit server feature providing this persistence operation'}`
      );
    }
    return fn as NonNullable<ProcessingContextModelInterfaces[K]>;
  }

  async getJob(jobId: string): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("getJob");
    return fn({ userId: this.userId, jobId });
  }

  /**
   * HOLDOUT (anti-slop/no-unknown-returns): see the `createAsset` port above —
   * narrowing the result breaks the `as Record<string, unknown>` assertions in
   * `image-nodes` and `audio-nodes`.
   */
  async createAsset(
    args: Omit<
      ModelInterfaceArgs<"createAsset">,
      "workflowId" | "jobId" | "content"
    > & {
      content?: Uint8Array | null;
      /** Legacy name for `content`; used when `content` is absent. */
      instructions?: Uint8Array | null;
    }
  ): Promise<unknown> {
    const fn = this.requireModelInterface("createAsset");
    const content = args.content ?? args.instructions;
    if (!content) {
      throw new Error("Asset content is required");
    }
    recordInvocationAsset();
    const createArgs: AssetCreateParamsLike = {
      userId: this.userId,
      workflowId: this.workflowId,
      jobId: this.jobId,
      projectId: args.projectId !== undefined ? args.projectId : this.projectId,
      name: args.name,
      contentType: args.contentType,
      content,
      parentId: args.parentId ?? null,
      nodeId: args.nodeId ?? null,
      metadata: args.metadata ?? null
    };
    if (args.path) createArgs.path = args.path;
    if (args.directory !== undefined) createArgs.directory = args.directory;
    return fn(createArgs);
  }

  /**
   * Save an asset from a stream of bytes through the port's
   * `createAssetFromStream`, without holding the file in memory. The
   * generation seam calls it for a result it streams (`persist.stream`).
   */
  async createAssetFromStream(
    args: GenerationStreamAssetArgs
  ): Promise<unknown> {
    const fn = this.requireModelInterface("createAssetFromStream");
    recordInvocationAsset();
    return fn({
      userId: this.userId,
      workflowId: this.workflowId,
      jobId: this.jobId,
      projectId: args.projectId !== undefined ? args.projectId : this.projectId,
      name: args.name,
      contentType: args.contentType,
      stream: args.stream,
      parentId: args.parentId,
      nodeId: args.nodeId,
      metadata: args.metadata,
      ...(args.directory !== undefined && { directory: args.directory }),
      ...(args.signal && { signal: args.signal }),
      ...(args.id !== undefined && { id: args.id }),
      ...(args.onStaged && { onStaged: args.onStaged })
    });
  }

  /**
   * Replace an owned asset's bytes, keeping its id. Null when the asset is
   * missing or belongs to someone else.
   */
  async updateAssetBytes(
    args: ModelInterfaceArgs<"updateAssetBytes">
  ): Promise<AssetInfoEntry | null> {
    const fn = this.requireModelInterface("updateAssetBytes");
    return fn({ userId: this.userId, ...args });
  }

  /**
   * Replace or append to an owned Markdown document. Null when the asset is
   * missing or belongs to someone else.
   */
  async writeTextDocument(
    args: ModelInterfaceArgs<"writeTextDocument">
  ): Promise<AssetInfoEntry | null> {
    const fn = this.requireModelInterface("writeTextDocument");
    return fn({ userId: this.userId, ...args });
  }

  /**
   * The asset of the file at `path` in this run's project folder. Null when
   * the run has no project, the host has no asset lookup, or no asset row
   * names the file.
   */
  async findProjectAsset(path: string): Promise<AssetInfoEntry | null> {
    const fn = this.modelInterfaces()?.findProjectAsset;
    if (!fn || !this.projectId) {
      return null;
    }
    return fn({ userId: this.userId, projectId: this.projectId, path });
  }

  /**
   * Convert document bytes (`.html`, `.docx`, `.pdf`) into Markdown when the
   * host has installed a document converter. Returns `null` when none is
   * configured or the format is unrecognized.
   */
  async convertDocumentToMarkdown(args: {
    bytes: Uint8Array;
    filename?: string | null;
    contentType?: string | null;
  }): Promise<string | null> {
    const fn = this.modelInterfaces()?.convertDocumentToMarkdown;
    if (!fn) {
      return null;
    }
    return fn(args);
  }

  /** Load a persisted sketch (image document) owned by the current user. */
  async getImageDocument(id: string): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("getImageDocument");
    return fn({ userId: this.userId, id });
  }

  /** Create a persisted sketch (image document) owned by the current user. */
  async createImageDocument(
    args: ModelInterfaceArgs<"createImageDocument">
  ): Promise<PersistedRecordLike> {
    const fn = this.requireModelInterface("createImageDocument");
    const document = await fn({ userId: this.userId, ...args });
    return this.recordAppRunDocument("sketch", document);
  }

  /** Load a persisted timeline sequence owned by the current user. */
  async getTimelineSequence(id: string): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("getTimelineSequence");
    return fn({ userId: this.userId, id });
  }

  /** Create a persisted timeline sequence owned by the current user. */
  async createTimelineSequence(
    sequence: unknown
  ): Promise<PersistedRecordLike> {
    const fn = this.requireModelInterface("createTimelineSequence");
    const document = await fn({ userId: this.userId, sequence });
    return this.recordAppRunDocument("timeline", document);
  }

  /** Replace a persisted timeline sequence's document. */
  async updateTimelineSequence(
    id: string,
    sequence: unknown
  ): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("updateTimelineSequence");
    const document = await fn({ userId: this.userId, id, sequence });
    return this.recordAppRunDocument("timeline", document);
  }

  /** Load a persisted script owned by the current user. */
  async getScript(id: string): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("getScript");
    return fn({ userId: this.userId, id });
  }

  /** Create a persisted script owned by the current user. */
  async createScript(
    args: ModelInterfaceArgs<"createScript">
  ): Promise<PersistedRecordLike> {
    const fn = this.requireModelInterface("createScript");
    const document = await fn({ userId: this.userId, ...args });
    return this.recordAppRunDocument("script", document);
  }

  /** Replace a persisted script's document (and optional timeline link). */
  async updateScript(
    id: string,
    args: Omit<ModelInterfaceArgs<"updateScript">, "id">
  ): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("updateScript");
    const document = await fn({ userId: this.userId, id, ...args });
    return this.recordAppRunDocument("script", document);
  }

  /** Load a persisted storyboard owned by the current user. */
  async getStoryboard(id: string): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("getStoryboard");
    return fn({ userId: this.userId, id });
  }

  /** The current user's storyboards, narrowed by the given filters. */
  async listStoryboards(
    args: ModelInterfaceArgs<"listStoryboards"> = {}
  ): Promise<PersistedRecordLike[]> {
    const fn = this.requireModelInterface("listStoryboards");
    return fn({ userId: this.userId, ...args });
  }

  /** The copy this user derived from a template for one recast mapping. */
  async findRecastStoryboard(
    args: ModelInterfaceArgs<"findRecastStoryboard">
  ): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("findRecastStoryboard");
    return fn({ userId: this.userId, ...args });
  }

  /** Create a persisted storyboard owned by the current user. */
  async createStoryboard(
    args: ModelInterfaceArgs<"createStoryboard">
  ): Promise<PersistedRecordLike> {
    const fn = this.requireModelInterface("createStoryboard");
    const document = await fn({ userId: this.userId, ...args });
    return this.recordAppRunDocument("storyboard", document);
  }

  /** Replace a persisted storyboard's document (and optional timeline link). */
  async updateStoryboard(
    id: string,
    args: Omit<ModelInterfaceArgs<"updateStoryboard">, "id">
  ): Promise<PersistedRecordLike | null> {
    const fn = this.requireModelInterface("updateStoryboard");
    const document = await fn({ userId: this.userId, id, ...args });
    return this.recordAppRunDocument("storyboard", document);
  }

  /** The current user's entity library, narrowed by the given filters. */
  async listEntities(
    args: ModelInterfaceArgs<"listEntities"> = {}
  ): Promise<Entity[]> {
    const fn = this.requireModelInterface("listEntities");
    return fn({ userId: this.userId, ...args });
  }

  /** Read one entity owned by the current user. */
  async getEntity(id: string): Promise<Entity | null> {
    const fn = this.requireModelInterface("getEntity");
    return fn({ userId: this.userId, id });
  }

  /** Create or update one entity in the current user's library. */
  async upsertEntity(
    args: ModelInterfaceArgs<"upsertEntity">
  ): Promise<EntityUpsertResult> {
    const fn = this.requireModelInterface("upsertEntity");
    return fn({ userId: this.userId, ...args });
  }

  /**
   * Recursively list the non-folder assets in `folderId`, or `null` when the id
   * is not a folder. Backed by the optional `listFolderAssets` model interface;
   * returns `null` when that interface is not configured.
   */
  async listFolderAssets(folderId: string): Promise<FolderAssetEntry[] | null> {
    const fn = this.modelInterfaces()?.listFolderAssets;
    if (!fn) {
      return null;
    }
    return fn({ userId: this.userId, folderId });
  }

  /**
   * Look up one owned asset's identity + metadata, or `null` when missing /
   * not owned. Backed by the optional `getAssetInfo` model interface; returns
   * `null` when that interface is not configured.
   */
  async getAssetInfo(assetId: string): Promise<AssetInfoEntry | null> {
    const fn = this.modelInterfaces()?.getAssetInfo;
    if (!fn) {
      return null;
    }
    return fn({ userId: this.userId, assetId });
  }

  private resolveSandboxFilePath(path: string): string {
    if (this.workspaceDir == null || this.workspaceDir === "") {
      throw new Error("workspaceDir is required for sandbox file operations");
    }
    const workspaceRoot = resolve(this.workspaceDir);
    const normalizedPath = path.replaceAll("\\", "/");
    if (
      (isAbsolute(normalizedPath) || /^[A-Za-z]:\//.test(normalizedPath)) &&
      isWithinRoot(workspaceRoot, resolve(normalizedPath))
    ) {
      assertNotReserved(workspaceRoot, resolve(normalizedPath), path);
      return resolve(normalizedPath);
    }
    return resolveWorkspacePath(this.workspaceDir, path);
  }

  private static guessMimeFromPath(path: string): string {
    const ext = extname(path).toLowerCase();
    const byExt: Record<string, string> = {
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".gif": "image/gif",
      ".bmp": "image/bmp",
      ".svg": "image/svg+xml",
      ".wav": "audio/wav",
      ".mp3": "audio/mpeg",
      ".ogg": "audio/ogg",
      ".flac": "audio/flac",
      ".m4a": "audio/mp4",
      ".mp4": "video/mp4",
      ".webm": "video/webm",
      ".mov": "video/quicktime",
      ".txt": "text/plain",
      ".md": "text/markdown",
      ".json": "application/json",
      ".pdf": "application/pdf",
      ".csv": "text/csv"
    };
    return byExt[ext] ?? "application/octet-stream";
  }

  private static assetTypeForMime(mime: string): AssetRef["type"] {
    if (mime.startsWith("image/")) return "image";
    if (mime.startsWith("audio/")) return "audio";
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("text/")) return "text";
    if (mime === "application/pdf") return "document";
    return "asset";
  }

  private parseAssetIdCandidates(assetId: string): string[] {
    const trimmed = assetId.trim();
    if (!trimmed) {
      return [];
    }
    // Strip a leading reference prefix down to the bare storage key. `asset://`
    // is the ref scheme; `/api/storage/` (and its slash-less variant) is the
    // browser-facing storage route that older messages / callers still carry —
    // treating that whole path as the id probes a bogus key and builds a
    // double-prefixed, percent-encoded HTTP url that 404s.
    let raw = trimmed;
    if (raw.startsWith("asset://")) {
      raw = raw.slice("asset://".length);
    } else if (raw.startsWith("/api/storage/")) {
      raw = raw.slice("/api/storage/".length);
    } else if (raw.startsWith("api/storage/")) {
      raw = raw.slice("api/storage/".length);
    }
    // Preserve sub-paths: `asset://user-1/image.png` -> primary `user-1/image.png`,
    // so storage keys with hierarchical layouts still resolve. Drop any
    // `?query`/`#hash` before deriving the key.
    const primary = raw.split(/[?#]/)[0];
    if (!primary) {
      return [];
    }
    // Strip the extension from the LAST path segment only. A `.` in an earlier
    // segment (`folder.v2/img`) is part of the id, not an extension — slicing
    // across `/` would yield a wrong-bytes candidate (`folder`).
    const slash = primary.lastIndexOf("/");
    const dir = slash >= 0 ? primary.slice(0, slash + 1) : "";
    const lastSegment = slash >= 0 ? primary.slice(slash + 1) : primary;
    const withoutExt = dir + lastSegment.replace(/\.[^.]+$/, "");
    return Array.from(new Set([primary, withoutExt].filter(Boolean)));
  }

  /**
   * The adapters an asset reference is looked up in. Assets live in the asset
   * store; `this.storage` is the *temp* store on server paths. The asset
   * adapter goes first and the temp adapter stays as the fallback so
   * runtime-materialized refs still resolve.
   */
  private assetAdapters(): StorageAdapter[] {
    return [this.assetStorage, this.storage].filter(
      (adapter, index, all): adapter is StorageAdapter =>
        adapter !== null && all.indexOf(adapter) === index
    );
  }

  /**
   * Keys an asset id candidate may be stored under: `<userId>/<id>.<ext>`
   * (uploads — the current owner-prefixed layout), `<id>.<ext>` (the flat
   * legacy layout) and `assets/<id>` (runtime-materialized refs). The
   * owner-prefixed key goes first: without it every reference misses all the
   * exact lookups and falls through to the prefix listing, which degrades to
   * `list("")` — a full recursive walk / whole-bucket `listObjectsV2` across
   * every tenant, on every asset reference.
   */
  private assetKeysFor(candidate: string): string[] {
    const keys = [candidate, `assets/${candidate}`];
    if (this.userId && !candidate.startsWith(`${this.userId}/`)) {
      keys.unshift(`${this.userId}/${candidate}`);
    }
    return keys;
  }

  /**
   * Prefixes to list, narrowest first, when no exact key matched.
   *
   * S3 treats `list(<owner>/<bareId>)` as a raw-string prefix match — bounded
   * to a handful of entries. `list("")` is the last resort: it is a
   * multi-thousand-object scan on production S3 backends, and on Supabase it
   * lists only the bucket's immediate children — which under the
   * owner-prefixed layout are folders, so it never sees an asset at all.
   *
   * The owner prefix is what makes this work for uploads. They are stored at
   * `<userId>/<id>.<ext>`, and a ref that carries no extension (`asset://<id>`,
   * or a bare `asset_id`) misses every exact-key lookup. Listing the owner's
   * own folder finds it on every adapter: hierarchical ones
   * (file/supabase/memory) list its children, and prefix-matching ones (S3)
   * stay scoped to that one user.
   */
  private assetListingPrefixes(bareId: string): string[] {
    const owner = this.userId;
    return owner && !bareId.startsWith(`${owner}/`)
      ? [`${owner}/${bareId}`, bareId, owner, ""]
      : [bareId, ""];
  }

  /**
   * Resolve an asset reference to a local file holding its bytes — the path
   * counterpart of {@link resolveAssetBytes}, for callers such as libav that
   * read a file in place instead of loading it into memory.
   *
   * Looks the reference up in the same adapters and under the same keys,
   * including the extension-tolerant listing, and asks each adapter for
   * `localPath`. That finds a managed file under the local asset root and an
   * external asset's in-place file. Returns null when no adapter keeps a local
   * file for it (object stores, the in-memory store, HTTP-only and
   * `package://` references); the caller then falls back to
   * {@link resolveAssetBytes}. The path is for reading only, and it is an
   * asset-store path, not a workspace file.
   */
  async localPath(uri: string): Promise<string | null> {
    const trimmed = uri.trim();
    if (!trimmed || parsePackageAssetUri(trimmed)) {
      return null;
    }
    const adapters = this.assetAdapters();
    const tryLocalPath = async (
      adapter: StorageAdapter,
      storageUri: string
    ): Promise<string | null> => {
      try {
        return await adapter.localPath(storageUri);
      } catch {
        // An adapter that cannot answer is treated as having no local file.
        return null;
      }
    };

    if (trimmed.includes("://") && !trimmed.startsWith("asset://")) {
      for (const adapter of adapters) {
        const direct = await tryLocalPath(adapter, trimmed);
        if (direct) {
          return direct;
        }
      }
    }

    const idCandidates = this.parseAssetIdCandidates(trimmed);
    for (const adapter of adapters) {
      for (const candidate of idCandidates) {
        for (const key of this.assetKeysFor(candidate)) {
          const found = await tryLocalPath(adapter, adapter.uriForKey(key));
          if (found) {
            return found;
          }
        }
      }
      const bareId = idCandidates[idCandidates.length - 1];
      if (!bareId) {
        continue;
      }
      for (const prefix of this.assetListingPrefixes(bareId)) {
        try {
          const listing = await adapter.list(prefix);
          const match = findListedAsset(listing.entries, bareId);
          const found = match ? await tryLocalPath(adapter, match.uri) : null;
          if (found) {
            return found;
          }
        } catch {
          // A listing that fails leaves the next, wider prefix to try.
        }
      }
    }
    return null;
  }

  private isOwnProjectStorageRoute(uri: string): boolean {
    const stripped = uri.replace(/^\/?api\/storage\//i, "");
    if (stripped === uri) {
      return false;
    }
    const clean = stripped.split(/[?#]/, 1)[0] ?? "";
    let decoded: string;
    try {
      decoded = decodeURIComponent(clean);
    } catch {
      return false;
    }
    const projectId = this.projectId?.trim() || "default";
    const expectedPrefix = `projects/${projectId}/`;
    if (!decoded.startsWith(expectedPrefix)) {
      return false;
    }
    const rest = decoded.slice(expectedPrefix.length);
    return (
      rest.length > 0 &&
      !rest.includes("\\") &&
      !rest.split("/").some((segment) => segment === "..")
    );
  }

  /** Base URL of the NodeTool API, without trailing slashes. */
  private apiBaseUrl(): string {
    const url =
      this.environment.NODETOOL_API_URL ??
      safeProcessEnv().NODETOOL_API_URL ??
      "http://localhost:7777";
    return stripTrailingSlashes(url);
  }

  private downloadAssetFile(url: string): Promise<Uint8Array> {
    return this.downloadFile(url, { retry: { maxRetries: 1, backoffMs: 200 } });
  }

  /**
   * Bytes of a `package://` asset: the configured package-assets dir first,
   * then the server's package-asset route. Appends each miss to `attempts`.
   */
  private async resolvePackageAssetBytes(
    packageRef: { packageName: string; path: string },
    uri: string,
    attempts: string[]
  ): Promise<Uint8Array | null> {
    const root =
      this.environment.NODETOOL_PACKAGE_ASSETS_DIR ??
      safeProcessEnv().NODETOOL_PACKAGE_ASSETS_DIR;
    if (root) {
      const segments = `${packageRef.packageName}/${packageRef.path}`
        .split("/")
        .filter((s) => s && s !== ".");
      const filePath = segments.includes("..")
        ? null
        : resolve(join(root, ...segments));
      if (filePath && !relative(resolve(root), filePath).startsWith("..")) {
        try {
          const bytes = (await readFile(filePath)) as Uint8Array;
          attempts.push(`package asset: ${filePath}`);
          return bytes;
        } catch (error) {
          attempts.push(
            `package asset miss: ${filePath} (${describeError(error)})`
          );
        }
      }
      try {
        const bytes = await readPackageMedia(
          [root],
          packageRef.packageName,
          packageRef.path
        );
        if (bytes) {
          attempts.push(`package media: ${uri}`);
          return bytes;
        }
      } catch (error) {
        attempts.push(`package media miss: ${uri} (${describeError(error)})`);
      }
    }
    const httpPath = packageAssetHttpPath(uri);
    if (!httpPath) {
      return null;
    }
    const url = `${this.apiBaseUrl()}${httpPath}`;
    try {
      const bytes = await this.downloadAssetFile(url);
      attempts.push(`downloaded: ${url}`);
      return bytes;
    } catch (error) {
      attempts.push(`package asset http miss: ${url} (${describeError(error)})`);
      return null;
    }
  }

  /** Download an http(s) asset URL, through `safeFetch` unless private media is allowed. */
  private async downloadHttpAsset(url: string): Promise<Uint8Array> {
    if (privateMediaFetchAllowed()) {
      return this.downloadAssetFile(url);
    }
    const response = await safeFetch(url, undefined, undefined, (input, init) =>
      this._fetch(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url,
        init
      )
    );
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  /** The asset row for the first id candidate that has one, also trying each id without the owner prefix. */
  private async findAssetRow(
    idCandidates: string[]
  ): Promise<AssetInfoEntry | null> {
    const ownerPrefix = `${this.userId}/`;
    const rowIdCandidates = new Set(idCandidates);
    for (const candidate of idCandidates) {
      if (candidate.startsWith(ownerPrefix)) {
        rowIdCandidates.add(candidate.slice(ownerPrefix.length));
      }
    }
    for (const candidate of rowIdCandidates) {
      const asset = await this.getAssetInfo(candidate);
      if (asset) {
        return asset;
      }
    }
    return null;
  }

  /**
   * Resolve an `asset://<id>[.ext]` reference (or bare id / storage URI) to its
   * raw bytes.
   *
   * Server-uploaded assets are stored under the key `<id>.<ext>` and served at
   * `/api/storage/<id>.<ext>`; runtime-materialized refs live under `assets/`.
   * Resolution order: the in-process storage adapter (file/s3/supabase/memory),
   * a prefix listing that tolerates extension mismatches, then an HTTP download
   * from the server's `/api/storage` route. Returns the bytes plus an `attempts`
   * trail for callers that build detailed errors; `null` bytes means unresolved.
   */
  async resolveAssetBytes(
    assetId: string,
    options?: { requireOwnedAsset?: boolean }
  ): Promise<{ bytes: Uint8Array | null; attempts: string[] }> {
    if (this._assetBytesResolver) {
      return {bytes:await this._assetBytesResolver(assetId),attempts:["host-scoped asset resolver"]};
    }
    let idCandidates = this.parseAssetIdCandidates(assetId);
    const trimmed = assetId.trim();
    const attempts: string[] = [];

    const adapters = this.assetAdapters();

    const tryStorageUri = async (
      adapter: StorageAdapter,
      uri: string
    ): Promise<Uint8Array | null> => {
      try {
        const retrieved = await adapter.retrieve(uri);
        if (retrieved) {
          return retrieved;
        }
        attempts.push(`storage miss: ${uri}`);
      } catch (error) {
        attempts.push(`storage error: ${uri} (${describeError(error)})`);
      }
      return null;
    };

    // Constant package assets (`package://<pkg>/<path>`) ship with the install
    // — they have stable URIs and don't live in per-user storage.
    const packageRef = parsePackageAssetUri(trimmed);
    if (packageRef) {
      const bytes = await this.resolvePackageAssetBytes(
        packageRef,
        trimmed,
        attempts
      );
      return { bytes, attempts };
    }

    // A concrete storage URI / http URL handed in directly.
    if (trimmed.includes("://") && !trimmed.startsWith("asset://")) {
      const enforceOwnership =
        Boolean(options?.requireOwnedAsset) &&
        this.hasModelInterface("getAssetInfo");
      if (!enforceOwnership) {
        for (const adapter of adapters) {
          const direct = await tryStorageUri(adapter, trimmed);
          if (direct) {
            return { bytes: direct, attempts };
          }
        }
      }
      if (/^https?:\/\//.test(trimmed)) {
        try {
          const bytes = await this.downloadHttpAsset(trimmed);
          attempts.push(`downloaded: ${trimmed}`);
          return { bytes, attempts };
        } catch (error) {
          attempts.push(`http error: ${trimmed} (${describeError(error)})`);
          return { bytes: null, attempts };
        }
      }
      if (enforceOwnership) {
        attempts.push(`asset unavailable or not owned: ${trimmed}`);
        return { bytes: null, attempts };
      }
    }

    // An asset row names the stored file exactly (`<owner>/<id>.<ext>`), so a
    // reference that resolves to one is read by key and never by listing.
    let assetRowFound = false;
    if (this.hasModelInterface("getAssetInfo")) {
      const asset = await this.findAssetRow(idCandidates);
      if (asset) {
        assetRowFound = true;
        idCandidates = assetFileNameCandidates(asset.id, asset.content_type);
      } else if (
        options?.requireOwnedAsset &&
        !this.isOwnProjectStorageRoute(trimmed)
      ) {
        attempts.push(`asset unavailable or not owned: ${trimmed}`);
        return { bytes: null, attempts };
      }
    }

    for (const adapter of adapters) {
      for (const candidate of idCandidates) {
        for (const key of this.assetKeysFor(candidate)) {
          const bytes = await tryStorageUri(adapter, adapter.uriForKey(key));
          if (bytes) {
            return { bytes, attempts };
          }
        }
      }
      // Extension-tolerant fallback: locate the stored file whose name starts
      // with the id, since the URN extension may differ from the one on disk
      // (e.g. jpeg vs jpg). Only reached when the exact-key lookups all miss
      // and no asset row named the file.
      const bareId = idCandidates[idCandidates.length - 1];
      if (bareId && !assetRowFound) {
        for (const prefix of this.assetListingPrefixes(bareId)) {
          try {
            const listing = await adapter.list(prefix);
            const match = findListedAsset(listing.entries, bareId);
            const bytes = match ? await tryStorageUri(adapter, match.uri) : null;
            if (bytes) {
              return { bytes, attempts };
            }
          } catch (error) {
            attempts.push(`storage list error (${describeError(error)})`);
          }
        }
      }
    }

    // HTTP fallback: the server streams bytes at `/api/storage/<key>`. The
    // route is keyed by filename (`<id>.<ext>`), so extensionless ids skip it.
    const baseUrl = this.apiBaseUrl();
    for (const candidate of idCandidates.filter((c) => c.includes("."))) {
      const url = `${baseUrl}/api/storage/${encodeURIComponent(candidate)}`;
      try {
        const bytes = await this.downloadAssetFile(url);
        attempts.push(`downloaded: ${url}`);
        return { bytes, attempts };
      } catch (error) {
        attempts.push(`http miss: ${url} (${describeError(error)})`);
      }
    }

    // Last resort: ask the asset API for metadata and follow its `get_url`.
    // Handles bare ids (no extension, so the storage route can't be addressed
    // directly) and backends that expose a single-asset metadata endpoint.
    for (const candidate of idCandidates) {
      try {
        const metaResponse = await this.httpGet(
          `${baseUrl}/api/assets/${encodeURIComponent(candidate)}`
        );
        const metadata = (await metaResponse.json()) as Record<string, unknown>;
        const getUrl = metadata.get_url;
        if (isNonEmptyString(getUrl)) {
          const downloadUrl = getUrl.startsWith("/")
            ? `${baseUrl}${getUrl}`
            : getUrl;
          const bytes = await this.downloadAssetFile(downloadUrl);
          attempts.push(`downloaded: ${downloadUrl}`);
          return { bytes, attempts };
        }
        const uri = metadata.uri;
        if (isString(uri)) {
          for (const adapter of adapters) {
            const bytes = await tryStorageUri(adapter, uri);
            if (bytes) {
              return { bytes, attempts };
            }
          }
        }
      } catch (error) {
        attempts.push(
          `api lookup error for ${candidate}: ${describeError(error)}`
        );
      }
    }

    return { bytes: null, attempts };
  }

  /**
   * Refuse a real path that is in the folder of another project inside the
   * run's workspace. `resolveWorkspacePath` reads only the `.nodetool/` mark
   * on disk. The workspace also knows the folders the host names, such as a
   * game's, so whatever opens a resolved path asks here first.
   */
  private async assertOwnSandboxFile(file: string, path: string): Promise<void> {
    if (!this.workspace || !this.workspaceDir) return;
    await assertLocalPathIsOwn(this.workspace, this.workspaceDir, file, path);
  }

  async assetToSandbox(assetId: string, path: string): Promise<string> {
    const outputPath = this.resolveSandboxFilePath(path);
    await this.assertOwnSandboxFile(outputPath, path);
    const { bytes, attempts } = await this.resolveAssetBytes(assetId, {
      requireOwnedAsset: true
    });

    if (!bytes) {
      const details =
        attempts.length > 0 ? ` Attempts: ${attempts.join("; ")}` : "";
      throw new Error(
        `Unable to resolve asset '${assetId}' to sandbox bytes.${details}`
      );
    }

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, bytes);
    return outputPath;
  }

  async sandboxToAsset(path: string): Promise<AssetRef> {
    const filePath = this.resolveSandboxFilePath(path);
    await this.assertOwnSandboxFile(filePath, path);
    const bytes = (await readFile(filePath)) as Uint8Array;
    const contentType = ProcessingContext.guessMimeFromPath(filePath);
    // SAFETY: the host's asset persistence answers with its own asset record;
    // both reads below re-check the field before using it.
    const created = (await this.createAsset({
      name: basename(filePath),
      contentType,
      content: bytes
    })) as Record<string, unknown>;

    const type = ProcessingContext.assetTypeForMime(contentType);
    const assetId = isString(created.id) ? created.id : null;
    const uri =
      assetId !== null
        ? `asset://${assetId}`
        : isString(created.uri)
          ? created.uri
          : pathToFileURL(filePath).toString();

    return {
      type,
      uri,
      asset_id: assetId
    };
  }

  async createMessage(
    req: MessageCreateRequestLike
  ): Promise<PersistedRecordLike> {
    if (!req.thread_id) {
      throw new Error("Thread ID is required");
    }
    const fn = this.requireModelInterface("createMessage");
    return fn({ userId: this.userId, req });
  }

  async getThreadMessages(
    threadId: string,
    limit = 10,
    startKey: string | null = null,
    reverse = false
  ): Promise<ThreadMessagesResultLike> {
    const fn = this.requireModelInterface("getMessages");
    return fn({
      userId: this.userId,
      threadId,
      limit,
      startKey,
      reverse
    });
  }

  // The four wrappers below and `normalizeOutputValue` are HOLDOUTs
  // (anti-slop/no-unknown-returns): they rewrite an arbitrary workflow value —
  // any node output, at any nesting depth — and NodeTool has no named union
  // for that value domain.
  async assetsToDataUri(value: unknown): Promise<unknown> {
    return this.normalizeOutputValue(value, "data_uri");
  }

  async assetsToStorageUrl(value: unknown): Promise<unknown> {
    return this.normalizeOutputValue(value, "storage_url");
  }

  async assetsToWorkspaceFiles(value: unknown): Promise<unknown> {
    return this.normalizeOutputValue(value, "workspace");
  }

  async uploadAssetsToTemp(value: unknown): Promise<unknown> {
    return this.normalizeOutputValue(value, "temp_url");
  }

  // -----------------------------------------------------------------------
  // Provider prediction pipeline
  // -----------------------------------------------------------------------

  /** The host the shared generation envelope runs against. */
  private generationHost(): GenerationHost {
    return {
      context: this,
      lifecycle: this._generationLifecycle,
      registry: generationRegistry,
      insideAppRun: () => Boolean(this.appRunContext)
    };
  }

  /**
   * Resolve non-data, non-http media URIs in message content to data URIs so
   * providers can consume them directly. Covers `/api/storage/` and other
   * storage URIs as well as the `asset://<id>` reference scheme (assets
   * mentioned inline in a prompt). Text parts that contain `asset://<id>.<ext>`
   * image / audio tokens are first split into proper blocks via
   * `expandAssetReferences` so the same provider path handles chat
   * surfaces (where the user typed / dropped a reference) and workflow node
   * surfaces (where the agent node builds the message). Text document mentions
   * (`asset://doc.md`, `.txt`, `.csv`, …) are inlined as their decoded
   * contents in place of the token.
   */
  async resolveMessageMediaUris(messages: Message[]): Promise<Message[]> {
    return messageMedia.resolveMessageMediaUris(this, messages);
  }

  /**
   * HOLDOUT (anti-slop/no-unknown-returns): the honest return type is
   * {@link ProviderPredictionResult} (see {@link dispatchCapability}), but the
   * node and capability call sites assert their own capability's result off it
   * (`as Uint8Array`, `as number[][]`, …), and those assertions do not compile
   * against the union. Typing it means editing every one of them. `text-nodes`
   * is done — it parses each result with a predicate instead.
   */
  async runProviderPrediction(
    req: ProviderPredictionRequest
  ): Promise<unknown> {
    return (await this.runGeneration(req)).output;
  }

  /**
   * Run one generation: open the record, call the provider inside a receipt
   * scope, persist what came back, close the record. Every terminal state is
   * a message — `completed`, `failed`, `cancelled` — and the tracker turns
   * those into the row. Design: docs/media-generation-tracking-design.md § 5.
   */
  async runGeneration(req: GenerationRequest): Promise<GenerationResult> {
    return generation.runGeneration(this.generationHost(), req);
  }

  /**
   * The generation envelope around an arbitrary provider call: the same
   * record, receipt scope, persistence and terminal messages as
   * {@link runGeneration}, for a caller whose call shape the capability
   * switch has no case for — N images in one request, streamed PCM wrapped
   * into a WAV. `call` receives the provider and the generation's abort
   * signal; what it returns is the output, and its media buffers are what
   * `persist` saves.
   */
  async runGenerationWith<T>(
    req: GenerationRequest,
    call: (provider: BaseProvider | null, signal: AbortSignal) => Promise<T>,
    opts?: GenerationRunOptions
  ): Promise<GenerationResult<T>> {
    return generation.runGenerationWith(this.generationHost(), req, call, opts);
  }

  /**
   * Call a vendor endpoint through its provider, inside the generation seam.
   * This is the one entry point provider node packs use: the node never holds
   * the API key and every call writes the same record, receipt and terminal
   * messages.
   *
   * Inside an enclosing seam the provider is called directly, so the call
   * records into that generation and no second row opens. The returned
   * `requestId` falls back to the receipt's provider request id when the
   * provider left it null.
   */
  async callProviderEndpoint(args: {
    provider: string;
    capability: GenerationRequest["capability"];
    model: string;
    input: Record<string, unknown>;
    route?: string;
    nodeId?: string;
    onProgress?: (event: EndpointProgress) => void;
    signal?: AbortSignal;
  }): Promise<EndpointCallResult> {
    const provider = await this.getProvider(args.provider);
    if (!provider.supportsEndpointCalls()) {
      throw new Error(`${provider.provider} does not support endpoint calls`);
    }
    const endpointRequest = (signal?: AbortSignal): EndpointCallRequest => {
      const request: EndpointCallRequest = {
        model: args.model,
        input: args.input
      };
      if (args.route !== undefined) request.route = args.route;
      if (signal) request.signal = signal;
      if (args.onProgress) request.onProgress = args.onProgress;
      return request;
    };

    if (insideGenerationScope()) {
      const result = await provider.callEndpoint(endpointRequest(args.signal));
      return {
        ...result,
        requestId:
          result.requestId ??
          currentGenerationReceipt()?.provider_request_id ??
          null
      };
    }

    const generationRequest: GenerationRequest = {
      provider: args.provider,
      capability: args.capability,
      model: args.model,
      params: args.input,
      origin:
        args.nodeId !== undefined
          ? { surface: "workflow", node_id: args.nodeId }
          : { surface: "workflow" }
    };
    if (args.nodeId !== undefined) generationRequest.nodeId = args.nodeId;
    if (args.signal) generationRequest.signal = args.signal;

    // The seam's output is the vendor JSON, as the prediction message carries
    // it. The rest of the provider result travels beside it.
    let result: EndpointCallResult | undefined;
    const generation = await this.runGenerationWith(
      generationRequest,
      async (_provider, signal) => {
        result = await provider.callEndpoint(endpointRequest(signal));
        return result.output;
      }
    );
    if (!result) {
      throw new Error(`${args.provider} endpoint call returned no result`);
    }
    return {
      ...result,
      requestId:
        result.requestId ?? generation.receipt?.provider_request_id ?? null
    };
  }

  /** Store bytes where a provider's vendor can read them and return the URL. */
  async uploadProviderMedia(args: {
    provider: string;
    bytes: Uint8Array;
    mimeType: string;
    filename?: string;
    signal?: AbortSignal;
  }): Promise<string> {
    const { provider, ...upload } = args;
    return (await this.getProvider(provider)).uploadMedia(upload);
  }

  /** Fetch a result URL a provider's vendor returned. */
  async downloadProviderMedia(args: {
    provider: string;
    url: string;
    signal?: AbortSignal;
  }): Promise<Uint8Array> {
    return (await this.getProvider(args.provider)).downloadMedia(
      args.url,
      args.signal
    );
  }

  /**
   * Whether a provider streams raw PCM for text-to-speech. When false, the
   * caller should use {@link textToSpeechEncoded} (the provider returns an
   * encoded audio file rather than samples).
   */
  async providerSupportsStreamingTTS(providerId: string): Promise<boolean> {
    return providerDispatch.providerSupportsStreamingTTS(this, providerId);
  }

  /**
   * Whether a provider's chat API accepts a `video` content part. Lets a
   * caller refuse before paying for a prediction that the provider would
   * reject while resolving the message, which is where the video bytes have
   * already been fetched and inlined.
   */
  async providerSupportsVideoInput(providerId: string, model?: string): Promise<boolean> {
    const provider = await this.getProvider(providerId);
    return model ? provider.supportsVideoInputForModel(model) : provider.supportsVideoInput;
  }

  /**
   * Generate speech as an encoded audio file (mp3/wav/…). Returns null when the
   * provider doesn't implement the encoded path. Used for providers (FAL, KIE,
   * ElevenLabs) that return audio files instead of streaming PCM.
   */
  async textToSpeechEncoded(
    req: GenerationRequest
  ): Promise<EncodedAudioResult | null> {
    return generation.textToSpeechEncoded(this.generationHost(), req);
  }

  /**
   * Generate music as an encoded audio file (mp3/wav/flac). Mirrors
   * {@link textToSpeechEncoded} for the `text_to_music` capability — the
   * provider returns a fully-encoded audio file rather than streaming PCM.
   */
  async textToMusic(req: GenerationRequest): Promise<EncodedAudioResult> {
    return generation.textToMusic(this.generationHost(), req);
  }

  /**
   * Generate a sound effect, foley clip, one-shot, or loop as an encoded audio
   * file (`text_to_sound`).
   */
  async textToSound(req: GenerationRequest): Promise<EncodedAudioResult> {
    return generation.textToSound(this.generationHost(), req);
  }

  /**
   * Rewrite a recording into another one. Mirrors {@link textToMusic} for the
   * `audio_to_audio` capability: the provider hands back an encoded file, and
   * the source bytes ride in `params.audio`.
   */
  async audioToAudio(req: GenerationRequest): Promise<EncodedAudioResult> {
    return generation.audioToAudio(this.generationHost(), req);
  }

  /**
   * Generate an audio result conditioned on a captured video window and scene
   * context. The encoded-audio lifecycle persists the result without touching
   * the source video's soundtrack or timeline placement.
   */
  async videoToAudio(req: GenerationRequest): Promise<EncodedAudioResult> {
    return generation.runEncodedGeneration(this.generationHost(), req, async (provider, signal) => {
      const params = req.params ?? {};
      const source = isRecord(params.source)
        ? {
            assetId: params.source.assetId ?? params.source.asset_id,
            durationSeconds:
              params.source.durationSeconds ?? params.source.duration_seconds,
            startSeconds:
              params.source.startSeconds ?? params.source.start_seconds,
            endSeconds: params.source.endSeconds ?? params.source.end_seconds
          }
        : params.source;
      const request = VideoToAudioRequest.parse({
        task: VIDEO_TO_AUDIO_TASK,
        model: {
          id: req.model,
          provider: req.provider,
          supportedTasks: [VIDEO_TO_AUDIO_TASK]
        },
        source,
        sceneContext: params.sceneContext ?? params.scene_context
      });
      const video =
        params.video instanceof Uint8Array
          ? params.video
          : await loadMediaRefBytes(
              { type: "video", asset_id: request.source.assetId },
              this
            );
      if (!video?.byteLength) {
        throw new Error("video_to_audio requires nonempty source video bytes");
      }
      return requestVideoToAudio(provider, video, request, { signal });
    });
  }

  async *streamProviderPrediction(
    req: GenerationRequest
  ): AsyncGenerator<ProviderStreamItem | unknown> {
    yield* generation.streamGeneration(this, req);
  }

  // -----------------------------------------------------------------------
  // Output normalization
  // -----------------------------------------------------------------------

  /**
   * Sanitize memory URIs from output values before sending to client.
   * Replaces internal memory:// URIs with safe placeholders.
   *
   * Port of sanitize_memory_uris_for_client() from types.py.
   */
  // HOLDOUT (anti-slop/no-unknown-returns): same value domain as
  // `normalizeOutputValue` — an arbitrary node output, rewritten in place.
  static sanitizeForClient(value: unknown): unknown {
    if (value === null || value === undefined) return value;
    const binary = ProcessingContext.toClientBytes(value);
    if (binary) return binary;
    if (Array.isArray(value)) {
      return value.map((v) => ProcessingContext.sanitizeForClient(v));
    }
    if (!isRecord(value)) return value;

    const obj = value;
    const uri = obj.uri;
    const isAssetLike = "type" in obj && isString(uri);

    if (isAssetLike && uri.startsWith("memory://")) {
      const sanitized: Record<string, unknown> = { ...obj };
      if (sanitized.data !== undefined && sanitized.data !== null) {
        sanitized.uri = "";
      } else if (sanitized.asset_id) {
        sanitized.uri = `asset://${String(sanitized.asset_id)}`;
      } else {
        sanitized.uri = "";
      }

      const result: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(sanitized)) {
        if (k === "uri" || k === "data" || k === "asset_id") {
          result[k] = v;
        } else {
          result[k] = ProcessingContext.sanitizeForClient(v);
        }
      }
      return result;
    }

    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      result[k] = ProcessingContext.sanitizeForClient(v);
    }
    return result;
  }

  private static toClientBytes(value: unknown): Record<string, unknown> | null {
    if (value instanceof Uint8Array) {
      return { type: "bytes", length: value.length };
    }
    if (value instanceof ArrayBuffer) {
      return { type: "bytes", length: value.byteLength };
    }
    return null;
  }

  /**
   * Resolve a file path against the configured workspace root.
   */
  resolveWorkspacePath(path: string): string {
    return resolveWorkspacePath(this.workspaceDir, path);
  }

  private static isAssetLike(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const v = value as Record<string, unknown>;
    return "type" in v && ("uri" in v || "data" in v || "asset_id" in v);
  }

  /**
   * `mimeType` comes first because it is the field `ImageRef` declares — this
   * used to read only `mime_type`, which nothing sets, so a node's sniffed
   * `image/webp` was discarded and every provider's WebP stored as PNG.
   * `image/unknown` is `image-nodes` reporting its own sniff found nothing, so
   * it counts as undeclared here rather than as a type to forward.
   */
  private static guessAssetMime(
    asset: Record<string, unknown>,
    bytes?: Uint8Array
  ): string {
    const declared = asset.mimeType ?? asset.mime_type ?? asset.content_type;
    if (isNonEmptyString(declared) && declared !== "image/unknown") {
      return declared;
    }

    const type = String(asset.type ?? "").toLowerCase();
    if (type.includes("image")) {
      return (bytes && sniffImageMime(bytes)) ?? "image/png";
    }
    if (type.includes("audio")) return "audio/wav";
    if (type.includes("video")) return "video/mp4";
    if (type.includes("text")) return "text/plain";
    if (type.includes("model3d")) return "model/gltf-binary";
    return "application/octet-stream";
  }

  private static extForMime(mime: string): string {
    const imageExt = extForImageMime(mime);
    if (imageExt) return imageExt;
    const map: Record<string, string> = {
      "audio/wav": "wav",
      "audio/mpeg": "mp3",
      "video/mp4": "mp4",
      "text/plain": "txt",
      "application/json": "json",
      "model/gltf-binary": "glb"
    };
    return map[mime] ?? "bin";
  }

  private static decodeAssetData(data: unknown): Uint8Array | null {
    if (data === null || data === undefined) return null;
    if (data instanceof Uint8Array) return data.length > 0 ? data : null;
    if (
      Array.isArray(data) &&
      data.length > 0 &&
      data.every((v) => Number.isInteger(v))
    ) {
      return new Uint8Array(data as number[]);
    }
    if (isString(data)) {
      if (data.length === 0) return null;
      const decoded = Uint8Array.from(Buffer.from(data, "base64"));
      return decoded.length > 0 ? decoded : null;
    }
    return null;
  }

  private static isClientFetchableResolvedAssetUri(
    sourceUri: string,
    resolvedUri: string
  ): boolean {
    return (
      resolvedUri.startsWith("/api/storage/") ||
      resolvedUri.startsWith("api/storage/") ||
      (/^(memory|file|s3|supabase):\/\//.test(sourceUri) &&
        resolvedUri !== sourceUri &&
        /^https?:\/\//.test(resolvedUri))
    );
  }

  private async getAssetBytes(
    asset: Record<string, unknown>
  ): Promise<Uint8Array | null> {
    const decoded = ProcessingContext.decodeAssetData(asset.data);
    if (decoded) return decoded;

    const uri = asset.uri;
    if (isString(uri)) {
      if (
        uri.startsWith("asset://") ||
        uri.startsWith("/api/storage/") ||
        uri.startsWith("api/storage/")
      ) {
        const isTempRoute = messageMedia.isTempStorageRoute(uri);
        const { bytes } = await this.resolveAssetBytes(
          uri,
          isTempRoute ? undefined : { requireOwnedAsset: true }
        );
        if (bytes) return bytes;
      } else if (this.storage && !this.hasModelInterface("getAssetInfo")) {
        const stored = await this.storage.retrieve(uri);
        if (stored) return stored;
      }
    }
    // No usable uri but an asset_id is present: resolve directly by id.
    // resolveAssetBytes has its own HTTP fallback, so this works even without a
    // storage adapter (which the early `!this.storage` return used to preclude).
    const assetId = asset.asset_id;
    if (isNonEmptyString(assetId)) {
      const { bytes } = await this.resolveAssetBytes(`asset://${assetId}`, {
        requireOwnedAsset: true
      });
      if (bytes) return bytes;
    }
    return null;
  }

  private async materializeAsset(
    rawAsset: Record<string, unknown>,
    mode: AssetOutputMode
  ): Promise<Record<string, unknown>> {
    if (mode === "native" || mode === "raw") {
      // In-process consumers handle the raw asset as-is (incl. raw RGBA).
      return rawAsset;
    }

    // A fetchable reference with no inline bytes is already materialized for
    // an HTTP client. Reuse it instead of downloading the asset into this
    // process and writing an identical second temp object. This is especially
    // important for SDK pass-through workflows: their large input was already
    // uploaded once and should not be copied again on output.
    if (mode === "temp_url") {
      const uri = isString(rawAsset.uri) ? rawAsset.uri : "";
      const hasInlineBytes =
        ProcessingContext.decodeAssetData(rawAsset.data) !== null;
      const isStorageRoute =
        uri.startsWith("/api/storage/") || uri.startsWith("api/storage/");
      const isAdapterUri = /^(file|s3|supabase):\/\//.test(uri);
      if (uri && !hasInlineBytes && (isStorageRoute || isAdapterUri)) {
        const resolvedUri = this._tempUrlResolver
          ? await this._tempUrlResolver(uri)
          : uri;
        if (
          ProcessingContext.isClientFetchableResolvedAssetUri(uri, resolvedUri)
        ) {
          return {
            ...rawAsset,
            uri: resolvedUri,
            data: undefined
          };
        }
      }
    }

    // Raw in-flight RGBA → encode to PNG up front so every downstream mode
    // treats it as an ordinary image (correct mime, extension, and bytes).
    const asset = (await encodeRawImageRef(rawAsset)) as Record<
      string,
      unknown
    >;

    const bytes = await this.getAssetBytes(asset);
    if (!bytes) return asset;

    const mime = ProcessingContext.guessAssetMime(asset, bytes);

    if (mode === "data_uri") {
      const base64 = Buffer.from(bytes).toString("base64");
      return {
        ...asset,
        uri: `data:${mime};base64,${base64}`
      };
    }

    if (mode === "storage_url") {
      if (!this.storage) return asset;
      const key = `assets/${randomUUID()}.${ProcessingContext.extForMime(mime)}`;
      const uri = await this.storage.store(key, bytes, mime);
      return {
        ...asset,
        uri,
        data: undefined
      };
    }

    if (mode === "temp_url") {
      if (!this.storage) return asset;
      const key = `temp/${randomUUID()}.${ProcessingContext.extForMime(mime)}`;
      const storedUri = await this.storage.store(key, bytes, mime);
      return {
        ...asset,
        uri: await this.resolveTempUrl(storedUri),
        data: undefined
      };
    }

    if (mode === "workspace") {
      if (!this.workspaceDir) {
        throw new Error("workspace_dir is required for workspace asset output");
      }
      // Imported here rather than at module scope: this module also loads in
      // browser / Edge runtimes, and `@nodetool-ai/storage` reaches `node:fs`.
      // Only this branch, which already requires a workspace directory, needs it.
      const { FileStorageAdapter } = await import("@nodetool-ai/storage");
      const workspaceAssets = new FileStorageAdapter(
        resolveWorkspacePath(this.workspaceDir, "assets")
      );
      const key = `${randomUUID()}.${ProcessingContext.extForMime(mime)}`;
      const uri = await workspaceAssets.store(key, bytes, mime);
      return {
        ...asset,
        uri,
        data: undefined
      };
    }

    return asset;
  }

  /**
   * Recursively normalize workflow outputs, materializing asset-like values
   * according to the selected output mode.
   */
  // HOLDOUT (anti-slop/no-unknown-returns): the input and the result are an
  // arbitrary workflow value; naming that domain is a bigger change than a
  // typing pass.
  async normalizeOutputValue(
    value: unknown,
    mode: AssetOutputMode = this.assetOutputMode
  ): Promise<unknown> {
    if (value === null || value === undefined) return value;
    const binary = ProcessingContext.toClientBytes(value);
    if (binary) return binary;

    if (Array.isArray(value)) {
      return Promise.all(
        value.map((item) => this.normalizeOutputValue(item, mode))
      );
    }

    if (ProcessingContext.isAssetLike(value)) {
      let byMode = this._normalizedOutputAssets.get(value);
      if (!byMode) {
        byMode = new Map();
        this._normalizedOutputAssets.set(value, byMode);
      }
      let normalized = byMode.get(mode);
      if (!normalized) {
        normalized = this.materializeAsset(value, mode);
        byMode.set(mode, normalized);
      }
      try {
        return await normalized;
      } catch (error) {
        // A transient storage failure must remain retryable.
        if (byMode.get(mode) === normalized) byMode.delete(mode);
        throw error;
      }
    }

    if (isRecord(value)) {
      const entries = Object.entries(value);
      const normalized = await Promise.all(
        entries.map(
          async ([k, v]) =>
            [k, await this.normalizeOutputValue(v, mode)] as const
        )
      );
      return Object.fromEntries(normalized);
    }

    return value;
  }
}

