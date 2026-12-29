/**
 * Host `AssetBackend` wiring for `packages/websocket` (D1, D2, D3, Q3, R8).
 *
 * Centralizes:
 * - Host media hooks (`cancelThumbnailRepair`, `discardVideoProxy` / `scheduleVideoProxy`, `onBeforeDelete`).
 * - Host local-path validation (`validateWebsocketExternalPath`) for `createExternal` and absolute-path `relink`.
 * - Single-backend Q3 connection + full-backend fallback (`connectServerAssetBackend`).
 * - R8 multi-tenant resolver installation (`installServerAssetBackendResolver`).
 * - Typed `AssetBackendError` mapping to tRPC and HTTP status codes.
 */
import { isAbsolute } from "node:path";
import { createLogger } from "@nodetool-ai/config";
import {
  AssetBackendError,
  AssetConflictError,
  AssetForbiddenError,
  AssetInUseError,
  AssetNotFoundError,
  AssetPayloadTooLargeError,
  AssetUnavailableError,
  AssetUnsupportedError,
  AssetValidationError,
  WorkspaceAssetBackend,
  createDaemonAssetBackendConnection,
  hasAssetBackendResolver,
  resolveAssetBackend,
  setAssetBackendResolver,
  withAssetMediaHooks,
  type AssetBackend,
  type AssetMediaHooks,
  type DaemonAssetBackendConnection
} from "@nodetool-ai/asset-services/backend";
import { storeAssetThumbnail } from "@nodetool-ai/asset-services/thumbnail";
import { UploadTooLargeError } from "@nodetool-ai/storage";
import { ApiErrorCode, apiError } from "../error-codes.js";
import { throwApiError } from "../trpc/error-formatter.js";
import { externalAssetsAvailable } from "./external-assets.js";
import { LOCAL_DAEMON_OWNER_ID } from "./local-daemon-mode.js";
import { localPathDenialMessage, resolveLocalPath } from "./local-file-access.js";
import { cancelThumbnailRepair } from "./thumbnail-repair.js";
import {
  discardVideoProxy,
  scheduleVideoProxy,
  videoProxyQueue
} from "./video-proxy.js";

const log = createLogger("nodetool.websocket.asset-backend");

const BYTES_PER_MB = 1024 * 1024;

export const EXTERNAL_ASSETS_UNAVAILABLE =
  "External asset references need the local file store and are disabled in production";

/** What the editor shows when storage refuses a file for its size. */
export function formatUploadTooLargeMessage(error: UploadTooLargeError): string {
  const size = (error.byteLength / BYTES_PER_MB).toFixed(1);
  const limit =
    error.maxBytes === null
      ? "the storage limit"
      : `the ${(error.maxBytes / BYTES_PER_MB).toFixed(0)} MB limit`;
  return `This file is ${size} MB, which is over ${limit}, so it was not saved.`;
}

/** Shared D2 host media hooks for both `DaemonAssetBackend` and `WorkspaceAssetBackend`. */
export function websocketAssetMediaHooks(): AssetMediaHooks {
  return {
    cancelThumbnailRepair: (assetId) => cancelThumbnailRepair(assetId),
    storeThumbnail: (userId, assetId, contentType, source) =>
      storeAssetThumbnail(userId, assetId, contentType, source),
    onVideoWritten: async (asset) => {
      await discardVideoProxy(asset);
      scheduleVideoProxy(asset);
    },
    onBeforeDelete: async (assetIds) => {
      for (const assetId of assetIds) {
        videoProxyQueue.cancel(assetId);
        await cancelThumbnailRepair(assetId);
      }
    }
  };
}

/**
 * Validate a host local file path for `createExternal` or absolute-path `relink`
 * against production/cloud disablement and allowed local file roots.
 */
export async function validateWebsocketExternalPath(
  userPath: string
): Promise<string> {
  if (!externalAssetsAvailable()) {
    throw new AssetForbiddenError(EXTERNAL_ASSETS_UNAVAILABLE);
  }
  if (!isAbsolute(userPath)) {
    throw new AssetValidationError("Path must be absolute");
  }
  const resolved = await resolveLocalPath(userPath);
  if (!resolved.ok) {
    throw new AssetForbiddenError(localPathDenialMessage(resolved.reason));
  }
  return resolved.path;
}

/** Build a `WorkspaceAssetBackend` wrapped with the server's D2 media hooks and local-path policy. */
export function createServerWorkspaceAssetBackend(): AssetBackend {
  return withAssetMediaHooks(
    new WorkspaceAssetBackend({
      validateExternalPath: validateWebsocketExternalPath,
      allowExternalPaths: (userId) => externalAssetsAvailable(userId)
    }),
    websocketAssetMediaHooks()
  );
}

export interface ConnectServerAssetBackendOptions {
  readonly database: string;
  /**
   * Whether connecting may start or §6.5-retire an older daemon lacking
   * `assets.unified.v1` when an upgraded binary is installed (`TS-21`).
   * Defaults to `true`.
   */
  readonly start?: boolean;
  readonly daemonArgs?: readonly string[];
  readonly daemonPath?: string;
  readonly connect?: typeof createDaemonAssetBackendConnection;
}

export interface ServerAssetBackendHandle {
  readonly mode: "daemon" | "workspace_fallback";
  readonly connection: DaemonAssetBackendConnection | null;
  readonly daemonBackend: AssetBackend | null;
  readonly workspaceBackend: AssetBackend;
  close(): Promise<void>;
}

/**
 * Connect the dedicated `nodetool-server-assets` `DaemonAssetBackend` enforcing
 * Q3 (all 8 capabilities including `assets.unified.v1`).
 *
 * Allows §6.5 `retire` upgrade handoff when an older daemon is running and a
 * newer binary is installed (`TS-21`). When no upgraded binary is available and
 * the daemon rejects the capability handshake with `AssetUnsupportedError`,
 * falls back cleanly as a whole to `WorkspaceAssetBackend` with zero partial
 * per-route splits.
 */
export async function connectServerAssetBackend(
  options: ConnectServerAssetBackendOptions
): Promise<ServerAssetBackendHandle> {
  const hooks = websocketAssetMediaHooks();
  const workspaceBackend = withAssetMediaHooks(
    new WorkspaceAssetBackend({
      validateExternalPath: validateWebsocketExternalPath,
      allowExternalPaths: (userId) => externalAssetsAvailable(userId)
    }),
    hooks
  );
  const connectFn = options.connect ?? createDaemonAssetBackendConnection;
  try {
    const connection = await connectFn({
      database: options.database,
      start: options.start ?? true,
      ...(options.daemonArgs !== undefined && {
        daemonArgs: [...options.daemonArgs]
      }),
      ...(options.daemonPath !== undefined && {
        daemonPath: options.daemonPath
      }),
      validateExternalPath: validateWebsocketExternalPath
    });
    const daemonBackend = withAssetMediaHooks(connection.backend, hooks);
    return {
      mode: "daemon",
      connection,
      daemonBackend,
      workspaceBackend,
      async close() {
        await connection.close();
      }
    };
  } catch (error) {
    if (error instanceof AssetUnsupportedError) {
      log.warn(
        "Connected nodetool-daemon lacks required asset capabilities (assets.unified.v1); falling back to WorkspaceAssetBackend as a whole (Q3)",
        { error: error.message }
      );
      return {
        mode: "workspace_fallback",
        connection: null,
        daemonBackend: null,
        workspaceBackend,
        async close() {}
      };
    }
    throw error;
  }
}

/**
 * Install the process-wide `AssetBackend` resolver enforcing R8:
 * only local single-user daemon mode for `userId === LOCAL_DAEMON_OWNER_ID`
 * uses `DaemonAssetBackend`; all other callers use `WorkspaceAssetBackend`.
 */
export function installServerAssetBackendResolver(args: {
  readonly usingDaemonDb: () => boolean;
  readonly daemonBackend: AssetBackend | null;
  readonly workspaceBackend?: AssetBackend;
}): void {
  const workspaceBackend =
    args.workspaceBackend ?? createServerWorkspaceAssetBackend();
  setAssetBackendResolver((userId) =>
    args.usingDaemonDb() &&
    args.daemonBackend !== null &&
    userId === LOCAL_DAEMON_OWNER_ID
      ? args.daemonBackend
      : workspaceBackend
  );
}

let defaultServerWorkspaceBackend: AssetBackend | null = null;

/**
 * Resolve the active `AssetBackend` for `userId`.
 *
 * Uses the installed process-wide resolver (set by `server.ts` or tests via
 * `setAssetBackendResolver`) when present; otherwise lazily creates the
 * server's default `WorkspaceAssetBackend` wrapped in D2 media hooks so direct
 * router/handler callers without `server.ts` bootstrap stay consistent.
 */
export function getServerAssetBackend(userId: string): AssetBackend {
  if (hasAssetBackendResolver()) {
    return resolveAssetBackend(userId);
  }
  defaultServerWorkspaceBackend ??= createServerWorkspaceAssetBackend();
  return defaultServerWorkspaceBackend;
}

/** Map typed `AssetBackendError` (and `UploadTooLargeError`) to tRPC errors. */
export function rethrowAssetBackendTrpcError(error: unknown): never {
  if (error instanceof UploadTooLargeError) {
    throwApiError(
      ApiErrorCode.INVALID_INPUT,
      formatUploadTooLargeMessage(error),
      "PAYLOAD_TOO_LARGE"
    );
  }
  if (error instanceof AssetPayloadTooLargeError) {
    throwApiError(
      ApiErrorCode.INVALID_INPUT,
      error.message,
      "PAYLOAD_TOO_LARGE"
    );
  }
  if (error instanceof AssetInUseError) {
    const details =
      error.reason !== undefined || error.documents !== undefined
        ? {
            ...(error.reason !== undefined && { reason: error.reason }),
            ...(error.documents !== undefined && { documents: error.documents })
          }
        : undefined;
    throwApiError(
      ApiErrorCode.ALREADY_EXISTS,
      error.message,
      "CONFLICT",
      details !== undefined
        ? {
            ...(error.reason !== undefined && { conflictCode: error.reason }),
            details
          }
        : undefined
    );
  }
  if (error instanceof AssetConflictError) {
    throwApiError(ApiErrorCode.ALREADY_EXISTS, error.message, "CONFLICT");
  }
  if (error instanceof AssetNotFoundError) {
    throwApiError(ApiErrorCode.NOT_FOUND, error.message, "NOT_FOUND");
  }
  if (error instanceof AssetValidationError) {
    throwApiError(ApiErrorCode.INVALID_INPUT, error.message, "BAD_REQUEST");
  }
  if (
    error instanceof AssetForbiddenError ||
    error instanceof AssetUnsupportedError
  ) {
    throwApiError(ApiErrorCode.FORBIDDEN, error.message, "FORBIDDEN");
  }
  if (error instanceof AssetUnavailableError) {
    throwApiError(
      ApiErrorCode.SERVICE_UNAVAILABLE,
      error.message,
      "PRECONDITION_FAILED"
    );
  }
  throw error;
}

/** Map typed `AssetBackendError` (and `UploadTooLargeError`) to an HTTP Response, or null if unrelated. */
export function assetBackendErrorToHttpResponse(
  error: unknown
): Response | null {
  if (error instanceof UploadTooLargeError) {
    return new Response(
      JSON.stringify(
        apiError(ApiErrorCode.INVALID_INPUT, formatUploadTooLargeMessage(error))
      ),
      { status: 413, headers: { "content-type": "application/json" } }
    );
  }
  if (!(error instanceof AssetBackendError)) {
    return null;
  }
  let status: number;
  let code: ApiErrorCode;
  if (error instanceof AssetPayloadTooLargeError) {
    status = 413;
    code = ApiErrorCode.INVALID_INPUT;
  } else if (error instanceof AssetInUseError || error instanceof AssetConflictError) {
    status = 409;
    code = ApiErrorCode.ALREADY_EXISTS;
  } else if (error instanceof AssetNotFoundError) {
    status = 404;
    code = ApiErrorCode.NOT_FOUND;
  } else if (error instanceof AssetValidationError) {
    status = 400;
    code = ApiErrorCode.INVALID_INPUT;
  } else if (
    error instanceof AssetForbiddenError ||
    error instanceof AssetUnsupportedError
  ) {
    status = 403;
    code = ApiErrorCode.FORBIDDEN;
  } else {
    status = 503;
    code = ApiErrorCode.SERVICE_UNAVAILABLE;
  }
  const body: Record<string, unknown> = { ...apiError(code, error.message) };
  if (error instanceof AssetInUseError) {
    if (error.reason !== undefined) {
      body["reason"] = error.reason;
    }
    if (error.documents !== undefined) {
      body["documents"] = error.documents;
    }
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}
