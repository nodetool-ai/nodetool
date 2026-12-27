/**
 * Node-only bridge between `@nodetool-ai/service-runtime` (`timeline-document-service`
 * protocol v2 + daemon draft asset protection) and `@nodetool-ai/document-services`.
 *
 * Kept in its own subpath (`@nodetool-ai/document-services/native-session`) so
 * guest-bundled modules (`./module`, `./settings-module`, `./reads`) stay free
 * of native process and socket imports.
 *
 * Every entry point degrades cleanly when the optional native binary or daemon
 * capability is absent (such as cloud/Docker deployments or `--omit=optional`
 * installs).
 */

import type { PatchScriptInput } from "@nodetool-ai/protocol/api-schemas/scripts.js";
import type { PatchStoryboardInput } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import type { PatchTimelineInput } from "@nodetool-ai/protocol/api-schemas/timeline.js";
import type {
  AllProjectSaveModels,
  AssetDraftDaemon,
  AssetDraftHandle,
  DocumentBinaryInvalidReason,
  DocumentProjectUpdateArgs,
  DocumentServiceEndpoint,
  DocumentServiceEvent,
  DocumentServiceExitInfo,
  DocumentServiceKind,
  DocumentServiceRequest,
  DocumentSessionHandle,
  DocumentSnapshot,
  DocumentSubscriber,
  DraftRegistrationDaemon,
  DraftRegistrationHandle,
  ProjectRowRef,
  ProjectSaveModels,
  SaveToProjectResult,
  SharedDocumentHandle,
  TimelineProjectUpdateArgs,
  UnconfirmedDocumentServiceTerminationError
} from "@nodetool-ai/service-runtime";
import { createNodeSaveHost } from "./node-host.js";
import type { ProjectScope } from "./reads/scope.js";
import { saveDocument, type SaveHost } from "./save.js";

export type NativeDocumentJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly NativeDocumentJsonValue[]
  | { readonly [key: string]: NativeDocumentJsonValue };

/** JSON document payload exchanged over `timeline-document-service` subscriptions. */
export type NativeDocumentPayload = Record<string, NativeDocumentJsonValue>;

type ServiceRuntimeModule = typeof import("@nodetool-ai/service-runtime");

const MISSING_SERVICE_RUNTIME_MESSAGE =
  'Optional peer dependency "@nodetool-ai/service-runtime" is not installed; install "@nodetool-ai/service-runtime" to enable native document sessions and daemon draft protection.';

let serviceRuntimePromise: Promise<ServiceRuntimeModule> | null = null;

function isNotFoundServiceRuntimeError(
  cause: unknown
): cause is Error & { readonly code: string } {
  if (!(cause instanceof Error)) {
    return false;
  }
  if (!("code" in cause) || typeof cause.code !== "string") {
    return false;
  }
  const isNotFound =
    cause.code === "ERR_MODULE_NOT_FOUND" || cause.code === "MODULE_NOT_FOUND";
  return isNotFound && cause.message.includes("@nodetool-ai/service-runtime");
}

function isMissingServiceRuntimeError(cause: unknown): boolean {
  if (isNotFoundServiceRuntimeError(cause)) {
    return true;
  }
  if (cause instanceof Error && "cause" in cause) {
    return isNotFoundServiceRuntimeError(cause.cause);
  }
  return false;
}

/** Raised when an operation requires the optional `@nodetool-ai/service-runtime` peer. */
export class ServiceRuntimeUnavailableError extends Error {
  readonly code = "SERVICE_RUNTIME_UNAVAILABLE";

  constructor(cause?: unknown) {
    super(
      MISSING_SERVICE_RUNTIME_MESSAGE,
      cause !== undefined ? { cause } : undefined
    );
    this.name = "ServiceRuntimeUnavailableError";
  }
}

async function loadServiceRuntime(): Promise<ServiceRuntimeModule> {
  if (!serviceRuntimePromise) {
    const pending = import("@nodetool-ai/service-runtime").catch(
      (cause: unknown): never => {
        if (serviceRuntimePromise === pending) {
          serviceRuntimePromise = null;
        }
        if (isMissingServiceRuntimeError(cause)) {
          throw new ServiceRuntimeUnavailableError(cause);
        }
        throw cause;
      }
    );
    serviceRuntimePromise = pending;
  }
  return serviceRuntimePromise;
}

export type {
  AllProjectSaveModels,
  AssetDraftDaemon,
  AssetDraftHandle,
  DocumentBinaryInvalidReason,
  DocumentServiceEndpoint,
  DocumentServiceEvent,
  DocumentServiceExitInfo,
  DocumentServiceKind,
  DocumentServiceRequest,
  DocumentSessionHandle,
  DocumentSnapshot,
  DocumentSubscriber,
  DraftRegistrationDaemon,
  DraftRegistrationHandle,
  ProjectRowRef,
  ProjectSaveModels,
  SaveToProjectResult,
  SharedDocumentHandle,
  UnconfirmedDocumentServiceTerminationError
};

/**
 * Type guard for startup or teardown failures where `@nodetool-ai/service-runtime`
 * could not confirm child termination and attached an `exitConfirmed` promise.
 */
export function isUnconfirmedDocumentServiceTerminationError(
  cause: unknown
): cause is UnconfirmedDocumentServiceTerminationError {
  if (typeof cause !== "object" || cause === null) {
    return false;
  }
  if (!("terminationUnconfirmed" in cause) || cause.terminationUnconfirmed !== true) {
    return false;
  }
  if (!("exitConfirmed" in cause)) {
    return false;
  }
  const { exitConfirmed } = cause;
  return (
    (typeof exitConfirmed === "object" || typeof exitConfirmed === "function") &&
    exitConfirmed !== null &&
    "then" in exitConfirmed &&
    typeof exitConfirmed.then === "function"
  );
}

/** Daemon capability required for connection-scoped draft asset protection. */
export const DRAFT_ASSETS_CAPABILITY = "documents.draft-assets.v1";

export type NativeDocumentServiceUnavailableReason =
  | "binary_unavailable"
  | "unsupported_platform"
  | "incompatible_package";

export type NativeDocumentServiceStatus =
  | {
      readonly available: true;
      readonly binaryPath: string;
      readonly reason: "available";
    }
  | {
      readonly available: false;
      readonly binaryPath: null;
      readonly reason: NativeDocumentServiceUnavailableReason;
      readonly invalidReason?: DocumentBinaryInvalidReason;
      readonly error?: string;
    };

export interface ProbeNativeDocumentServiceOptions {
  readonly binary?: string;
  /** Documented absolute invocation directory used once to resolve a relative `binary`. */
  readonly invocationDir?: string;
}

/**
 * Probe whether `timeline-document-service` can be launched on this host.
 * Routes both explicit `binary` arguments and `NODETOOL_DOCUMENT_SERVICE_PATH`
 * overrides through strict `resolveDocumentService()` validation, rejecting
 * relative, bare, missing, or non-executable executables without checking CWD.
 * Never throws; returns a structured unavailable reason (and `invalidReason`
 * when an authoritative override or installation is invalid).
 */
export async function probeNativeDocumentService(
  options?: ProbeNativeDocumentServiceOptions
): Promise<NativeDocumentServiceStatus> {
  let runtime: ServiceRuntimeModule;
  try {
    runtime = await loadServiceRuntime();
  } catch (cause) {
    return {
      available: false,
      binaryPath: null,
      reason:
        cause instanceof ServiceRuntimeUnavailableError
          ? "binary_unavailable"
          : "incompatible_package",
      error: cause instanceof Error ? cause.message : String(cause)
    };
  }
  try {
    const resolved = runtime.resolveDocumentBinary({
      binary: options?.binary,
      invocationDir: options?.invocationDir
    });
    if (resolved.status === "found") {
      return { available: true, binaryPath: resolved.executable, reason: "available" };
    }
    if (resolved.status === "invalid") {
      const reason: NativeDocumentServiceUnavailableReason =
        resolved.source === "npm-package" &&
        (resolved.reason === "protocol_mismatch" ||
          resolved.reason === "version_mismatch")
          ? "incompatible_package"
          : "binary_unavailable";
      return {
        available: false,
        binaryPath: null,
        reason,
        invalidReason: resolved.reason,
        error: resolved.detail
      };
    }
    return {
      available: false,
      binaryPath: null,
      reason:
        resolved.reason === "unsupported_target"
          ? "unsupported_platform"
          : "binary_unavailable",
      error: resolved.detail
    };
  } catch (cause) {
    return {
      available: false,
      binaryPath: null,
      reason: "incompatible_package",
      error: cause instanceof Error ? cause.message : String(cause)
    };
  }
}

export interface DocumentServiceSaveModelsOptions {
  /** Node host hooks for `saveDocument`. Defaults to `createNodeSaveHost()`. */
  readonly host?: SaveHost;
  /** Optional 32-hex writer instance id attached to committed saves. */
  readonly editingInstance?: string;
  /** Optional project scope for limited sessions. */
  readonly scope?: ProjectScope;
}

export interface DocumentServiceSavedRow extends ProjectRowRef {
  readonly updatedAt?: string;
  readonly updated_at?: string;
}

/**
 * Adapt canonical `saveDocument` (`@nodetool-ai/document-services/save`) to the
 * `models` interface expected by `@nodetool-ai/service-runtime`'s `saveToProject`.
 */
export function createDocumentServiceSaveModels(
  options: DocumentServiceSaveModelsOptions = {}
): AllProjectSaveModels<DocumentServiceSavedRow> {
  const host = options.host ?? createNodeSaveHost();
  const common = {
    host,
    ...(options.editingInstance !== undefined && {
      editingInstance: options.editingInstance
    }),
    ...(options.scope !== undefined && { scope: options.scope })
  };

  return {
    async updateTimelineSequence(
      args: TimelineProjectUpdateArgs
    ): Promise<DocumentServiceSavedRow> {
      const saved = await saveDocument({
        ...common,
        kind: "timeline",
        id: args.id,
        userId: args.userId,
        baseUpdatedAt: args.baseUpdatedAt,
        body: {
          // SAFETY: `timeline-document-service` validates and normalizes the
          // timeline document shape before emitting `saved_snapshot`.
          document: args.sequence.document as PatchTimelineInput["document"]
        }
      });
      return saved.row.toTimelineSequence();
    },

    async updateScript(
      args: DocumentProjectUpdateArgs
    ): Promise<DocumentServiceSavedRow> {
      const saved = await saveDocument({
        ...common,
        kind: "script",
        id: args.id,
        userId: args.userId,
        baseUpdatedAt: args.baseUpdatedAt,
        body: {
          // SAFETY: `saveToProject` unwraps and checks `sections` before invoking `updateScript`.
          document: args.document as PatchScriptInput["document"]
        }
      });
      return saved.row.toResponse();
    },

    async updateStoryboard(
      args: DocumentProjectUpdateArgs
    ): Promise<DocumentServiceSavedRow> {
      const saved = await saveDocument({
        ...common,
        kind: "storyboard",
        id: args.id,
        userId: args.userId,
        baseUpdatedAt: args.baseUpdatedAt,
        body: {
          // SAFETY: `saveToProject` unwraps and checks `shots` before invoking `updateStoryboard`.
          document: args.document as PatchStoryboardInput["document"]
        }
      });
      return saved.row.toResponse();
    }
  };
}

export interface OpenNativeDocumentSessionOptions<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly kind: K;
  readonly file: string;
  readonly state?: string;
  /** Open a dedicated shared-owner subscription (`openSharedDocument`) instead of pooling. */
  readonly shared?: boolean;
  readonly binary?: string;
  /** Documented absolute invocation directory used once to resolve a relative `binary`. */
  readonly invocationDir?: string;
}

export interface CommitNativeDocumentSessionOptions<
  K extends DocumentServiceKind = DocumentServiceKind,
  TRow extends ProjectRowRef = DocumentServiceSavedRow
> {
  readonly userId: string;
  readonly id: string;
  readonly baseUpdatedAt: string;
  readonly revision: number;
  /**
   * Optional persistence writer override (for example `daemonStoreOf(...)`).
   * Defaults to {@link createDocumentServiceSaveModels}.
   */
  readonly models?: ProjectSaveModels<K, TRow>;
  readonly host?: SaveHost;
  readonly editingInstance?: string;
  readonly scope?: ProjectScope;
}

export interface ActiveNativeDocumentSession<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly available: true;
  readonly binaryPath: string;
  readonly kind: K;
  readonly endpoint: Readonly<DocumentServiceEndpoint<K>>;
  readonly disconnected?: Promise<unknown>;
  readonly handle: DocumentSessionHandle<K> | SharedDocumentHandle<K>;
  subscribe<
    TDoc extends NativeDocumentPayload = NativeDocumentPayload
  >(): Promise<DocumentSubscriber<K, TDoc>>;
  saveToProject<TRow extends ProjectRowRef = DocumentServiceSavedRow>(
    options: CommitNativeDocumentSessionOptions<K, TRow>
  ): Promise<SaveToProjectResult<TRow>>;
  release(): Promise<void>;
}

export interface UnavailableNativeDocumentSession {
  readonly available: false;
  readonly binaryPath: null;
  readonly reason: NativeDocumentServiceUnavailableReason;
  readonly invalidReason?: DocumentBinaryInvalidReason;
  readonly error?: string;
}

export type NativeDocumentSessionResult<
  K extends DocumentServiceKind = DocumentServiceKind
> = ActiveNativeDocumentSession<K> | UnavailableNativeDocumentSession;

/**
 * Open a native `timeline-document-service` session for `timeline`,
 * `storyboard`, or `script`. Returns `{ available: false, reason }` without
 * throwing when the native binary is unavailable or invalid on this host.
 */
export async function openNativeDocumentSession<
  K extends DocumentServiceKind = DocumentServiceKind
>(
  options: OpenNativeDocumentSessionOptions<K>
): Promise<NativeDocumentSessionResult<K>> {
  const status = await probeNativeDocumentService({
    binary: options.binary,
    invocationDir: options.invocationDir
  });
  if (!status.available) {
    return status;
  }
  const runtime = await loadServiceRuntime();
  const handle: DocumentSessionHandle<K> | SharedDocumentHandle<K> =
    options.shared && options.state
      ? await runtime.openSharedDocument<K>({
          file: options.file,
          kind: options.kind,
          state: options.state,
          binary: status.binaryPath
        })
      : await runtime.openDocument<K>({
          file: options.file,
          kind: options.kind,
          state: options.state,
          shared: false,
          binary: status.binaryPath
        });

  return {
    available: true,
    binaryPath: status.binaryPath,
    kind: options.kind,
    endpoint: handle.endpoint,
    disconnected: handle.disconnected,
    handle,
    subscribe<
      TDoc extends NativeDocumentPayload = NativeDocumentPayload
    >(): Promise<DocumentSubscriber<K, TDoc>> {
      return runtime.subscribe<K, TDoc>(handle.endpoint, options.kind);
    },
    saveToProject<TRow extends ProjectRowRef = DocumentServiceSavedRow>(
      commit: CommitNativeDocumentSessionOptions<K, TRow>
    ): Promise<SaveToProjectResult<TRow>> {
      // SAFETY: `createDocumentServiceSaveModels()` implements all three
      // document updaters, satisfying `ProjectSaveModels<K, DocumentServiceSavedRow>`.
      const models = (commit.models ??
        createDocumentServiceSaveModels({
          host: commit.host,
          editingInstance: commit.editingInstance,
          scope: commit.scope
        })) as ProjectSaveModels<K, TRow>;
      return runtime.saveToProject<K, TRow>({
        endpoint: handle.endpoint,
        kind: options.kind,
        userId: commit.userId,
        id: commit.id,
        baseUpdatedAt: commit.baseUpdatedAt,
        revision: commit.revision,
        models
      });
    },
    release(): Promise<void> {
      return handle.release();
    }
  };
}

export type NativeAssetDraftDaemon<TWelcome = unknown> =
  AssetDraftDaemon<TWelcome> & {
    readonly capabilities?: ReadonlySet<string>;
  };

export type NativeAssetDraftFallbackReason =
  | "no_daemon"
  | "missing_capability";

export type NativeAssetDraftHandle<TDoc = unknown> =
  | (AssetDraftHandle<TDoc> & { readonly active: true })
  | (AssetDraftHandle<TDoc> & {
      readonly active: false;
      readonly reason: NativeAssetDraftFallbackReason;
    });

export interface OpenNativeAssetDraftOptions<
  TDoc = unknown,
  TWelcome = unknown
> {
  readonly daemon: NativeAssetDraftDaemon<TWelcome> | null | undefined;
  readonly draftId: string;
  readonly kind: DocumentServiceKind | (string & {});
  readonly document: TDoc;
  readonly onError: (cause: unknown) => void;
}

interface WelcomeWithCapabilities {
  readonly capabilities: readonly unknown[];
}

function hasWelcomeCapabilities<TWelcome>(
  welcome: TWelcome
): welcome is TWelcome & WelcomeWithCapabilities {
  return (
    welcome !== null &&
    typeof welcome === "object" &&
    "capabilities" in welcome &&
    Array.isArray(welcome.capabilities)
  );
}

function daemonSupportsDraftAssets<TWelcome>(
  daemon: NativeAssetDraftDaemon<TWelcome>
): boolean {
  if (daemon.capabilities !== undefined) {
    return daemon.capabilities.has(DRAFT_ASSETS_CAPABILITY);
  }
  if (hasWelcomeCapabilities(daemon.welcome)) {
    return daemon.welcome.capabilities.includes(DRAFT_ASSETS_CAPABILITY);
  }
  return false;
}

/**
 * Open daemon-backed draft asset protection when an active daemon advertises
 * `documents.draft-assets.v1`, or return a safe no-op handle when running
 * without a daemon (cloud/Docker/direct SQLite) or against an older daemon.
 */
export async function openNativeAssetDraft<
  TDoc = unknown,
  TWelcome = unknown
>(
  options: OpenNativeAssetDraftOptions<TDoc, TWelcome>
): Promise<NativeAssetDraftHandle<TDoc>> {
  const { daemon } = options;
  if (!daemon || !daemon.welcome) {
    return {
      active: false,
      reason: "no_daemon",
      get protected() {
        return false;
      },
      async update() {},
      async release() {}
    };
  }
  if (!daemonSupportsDraftAssets(daemon)) {
    return {
      active: false,
      reason: "missing_capability",
      get protected() {
        return false;
      },
      async update() {},
      async release() {}
    };
  }
  const runtime = await loadServiceRuntime();
  const draft = await runtime.openAssetDraft({
    daemon,
    draftId: options.draftId,
    kind: options.kind,
    document: options.document,
    onError: options.onError
  });
  return {
    active: true,
    get protected() {
      return draft.protected;
    },
    update(next: TDoc): Promise<void> {
      return draft.update(next);
    },
    release(): Promise<void> {
      return draft.release();
    }
  };
}
