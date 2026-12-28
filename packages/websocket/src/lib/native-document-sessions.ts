/**
 * Server-managed native document sessions (`timeline-document-service` protocol
 * v2) and daemon-backed asset draft protection for `packages/websocket`.
 *
 * Security invariants (see `packages/service-runtime/README.md`):
 * - Every session is bound server-side to an authenticated `userId`, verified
 *   document ownership/editor role, and the canonical full 32-hex row id.
 * - Callers never supply a raw loopback endpoint, token, or foreign user id.
 * - Seed files are immutable and written alongside a separate checkpoint inside
 *   a private `0o700` per-session directory removed on close.
 *
 * Graceful fallback:
 * - Lazy-imports `@nodetool-ai/document-services/native-session` so bundled
 *   cloud/Docker/Electron artifacts never fail at startup when optional
 *   `@nodetool-ai/service-runtime` peer or native binaries are absent.
 * - Returns `{ mode: "fallback" }` when `timeline-document-service` or
 *   `@nodetool-ai/service-runtime` is unavailable, and no-op draft protection
 *   when `@nodetool-ai/service-runtime` is absent or no daemon advertises
 *   `documents.draft-assets.v1`.
 */

import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, like, or } from "drizzle-orm";
import { createLogger } from "@nodetool-ai/config";
import type {
  ActiveNativeDocumentSession,
  AllProjectSaveModels,
  DocumentServiceEndpoint,
  DocumentServiceKind,
  DocumentServiceSavedRow,
  DocumentSubscriber,
  NativeAssetDraftDaemon,
  NativeAssetDraftHandle,
  NativeDocumentPayload,
  NativeDocumentServiceStatus,
  NativeDocumentServiceUnavailableReason,
  ProjectSaveModels,
  SaveToProjectResult
} from "@nodetool-ai/document-services/native-session";
import type { SaveHost } from "@nodetool-ai/document-services/save";
import { DocumentSaveRefusal } from "@nodetool-ai/document-services/save-rules";
import {
  AmbiguousResourceIdError,
  DocumentCollaborator,
  Script,
  Storyboard,
  TimelineSequence,
  getPortableDb,
  scripts,
  storyboards,
  timelineSequences
} from "@nodetool-ai/models";
import { isShortResourceId } from "@nodetool-ai/protocol";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";
import { hasDocumentRole } from "./document-access.js";
import { documentSaveHost } from "./document-save-host.js";

const log = createLogger("nodetool.websocket.native-document-sessions");

const TEMP_DIR_RM_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 3,
  retryDelay: 100
} as const;

const DEFAULT_PENDING_TEMP_DIR_CLEANUP_TIMEOUT_MS = 5_000;

type NativeSessionModule = typeof import("@nodetool-ai/document-services/native-session");

let nativeSessionModulePromise: Promise<NativeSessionModule | null> | null = null;

async function loadNativeSessionModule(): Promise<NativeSessionModule | null> {
  if (!nativeSessionModulePromise) {
    const pending: Promise<NativeSessionModule | null> = import(
      "@nodetool-ai/document-services/native-session"
    ).catch((error: unknown) => {
      if (nativeSessionModulePromise === pending) {
        nativeSessionModulePromise = null;
      }
      log.warn("Native document service module unavailable; using database fallback", {
        error: error instanceof Error ? error.message : String(error)
      });
      return null;
    });
    nativeSessionModulePromise = pending;
  }
  return nativeSessionModulePromise;
}

function assertDocumentServiceKind(kind: unknown): asserts kind is DocumentServiceKind {
  if (kind !== "timeline" && kind !== "storyboard" && kind !== "script") {
    throw new Error(`Unknown document kind: ${String(kind)}`);
  }
}

function internalStandaloneDraftId(callerDraftId: string): string {
  if (typeof callerDraftId !== "string" || !callerDraftId.trim()) {
    throw new Error("Invalid draft");
  }
  const suffix = randomBytes(16).toString("hex");
  const candidate = `${callerDraftId}#${suffix}`;
  return Buffer.byteLength(candidate, "utf8") <= 256 ? candidate : `ws-draft-${suffix}`;
}

export class DocumentSessionAccessError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "forbidden" = "not_found"
  ) {
    super(message);
    this.name = "DocumentSessionAccessError";
  }
}

export interface NativeDocumentSessionManagerOptions {
  /** Override path to `timeline-document-service` (defaults to auto-discovery). */
  readonly binary?: string;
  /** Parent directory for private per-session seed/checkpoint folders. Defaults to `os.tmpdir()`. */
  readonly sessionRootDir?: string;
  /** Return the active daemon client for `userId` when running in local single-user daemon mode. */
  readonly getDaemonClient?: (
    userId: string
  ) => NativeAssetDraftDaemon<unknown> | null | undefined;
  /**
   * Optional daemon-backed project writer models for `userId` (for example
   * `resolveSessionModelInterfaces(userId)` in local daemon mode). When null or
   * absent, commits route through canonical `saveDocument` with `saveHost`.
   */
  readonly getProjectSaveModels?: (
    userId: string
  ) => AllProjectSaveModels<DocumentServiceSavedRow> | null | undefined;
  /** Host hooks passed to canonical `saveDocument` when committing without daemon-store models. */
  readonly saveHost?: SaveHost;
  /** Optional error hook invoked if daemon draft re-registration fails after a reconnect. */
  readonly onDraftError?: (
    error: unknown,
    context: { readonly sessionId?: string; readonly draftId: string; readonly kind: string }
  ) => void;
  /** Optional error hook invoked if temporary session directory cleanup fails after retries. */
  readonly onError?: (
    error: unknown,
    context: {
      readonly operation: "remove_temp_dir";
      readonly tempDir: string;
      readonly sessionId?: string;
      readonly kind: DocumentServiceKind;
    }
  ) => void;
}

export interface CloseAllNativeDocumentSessionsOptions {
  /** Wait for in-flight `save()` commits before tearing down sessions. Defaults to `true`. */
  readonly drainSaves?: boolean;
  /**
   * Maximum milliseconds to wait after session teardown for deferred temporary
   * directory cleanups whose child process has not yet confirmed exit.
   * Defaults to `5000`.
   */
  readonly tempDirCleanupTimeoutMs?: number;
}

export interface OpenServerDocumentSessionRequest<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly userId: string;
  readonly kind: K;
  /** Full 32-hex id or exact 12-hex prefix resolved within the caller's authorized scope. */
  readonly documentId: string;
  /** Open a dedicated shared-owner subscription (`openSharedDocument`) instead of pooling. */
  readonly shared?: boolean;
}

export interface OpenedNativeDocumentSession<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly mode: "native";
  readonly sessionId: string;
  readonly kind: K;
  /** Canonical full document row id bound to this session. */
  readonly documentId: string;
  readonly baseUpdatedAt: string;
  readonly endpoint: Readonly<DocumentServiceEndpoint<K>>;
  readonly draftProtected: boolean;
  readonly draftActive: boolean;
}

export interface FallbackDocumentSession<
  K extends DocumentServiceKind = DocumentServiceKind
> {
  readonly mode: "fallback";
  readonly reason: NativeDocumentServiceUnavailableReason;
  readonly error?: string;
  readonly kind: K;
  readonly documentId: string;
  readonly baseUpdatedAt: string;
}

export type OpenServerDocumentSessionResult<
  K extends DocumentServiceKind = DocumentServiceKind
> = OpenedNativeDocumentSession<K> | FallbackDocumentSession<K>;

export interface ServerDocumentSessionInfo {
  readonly sessionId: string;
  readonly kind: DocumentServiceKind;
  readonly documentId: string;
  readonly baseUpdatedAt: string;
  readonly draftProtected: boolean;
  readonly draftActive: boolean;
}

export interface SaveServerDocumentSessionOptions {
  readonly revision: number;
  readonly baseUpdatedAt?: string;
  readonly editingInstance?: string;
}

export interface SaveServerDocumentSessionResult {
  readonly row: DocumentServiceSavedRow;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface OpenServerDraftProtectionOptions<TDoc = unknown> {
  readonly userId: string;
  readonly draftId: string;
  readonly kind: DocumentServiceKind | (string & {});
  readonly document: TDoc;
  readonly onError?: (error: unknown) => void;
}

export interface NativeDocumentSessionManager {
  readonly activeCount: number;
  status(): Promise<NativeDocumentServiceStatus>;
  open<K extends DocumentServiceKind>(
    request: OpenServerDocumentSessionRequest<K>
  ): Promise<OpenServerDocumentSessionResult<K>>;
  get(sessionId: string, userId: string): ServerDocumentSessionInfo | null;
  subscribe<
    K extends DocumentServiceKind = DocumentServiceKind,
    TDoc extends NativeDocumentPayload = NativeDocumentPayload
  >(
    sessionId: string,
    userId: string
  ): Promise<DocumentSubscriber<K, TDoc>>;
  updateDraft(
    sessionId: string,
    userId: string,
    document: Record<string, unknown>
  ): Promise<{ readonly draftProtected: boolean; readonly draftActive: boolean }>;
  save(
    sessionId: string,
    userId: string,
    options: SaveServerDocumentSessionOptions
  ): Promise<SaveServerDocumentSessionResult>;
  openDraftProtection<TDoc = unknown>(
    options: OpenServerDraftProtectionOptions<TDoc>
  ): Promise<NativeAssetDraftHandle<TDoc>>;
  close(sessionId: string, userId?: string): Promise<boolean>;
  closeAll(options?: CloseAllNativeDocumentSessionsOptions): Promise<void>;
}

interface AuthorizedDocument {
  readonly id: string;
  readonly baseUpdatedAt: string;
  readonly seedDocument: Record<string, unknown>;
  readonly draftDocument: Record<string, unknown>;
}

type DocumentRowModel<T extends TimelineSequence | Storyboard | Script> = {
  new (data: Record<string, unknown>): T;
  findById(id: string): Promise<T | null>;
};

async function findAuthorizedDocumentRow<T extends TimelineSequence | Storyboard | Script>(
  kind: DocumentServiceKind,
  table: typeof timelineSequences | typeof storyboards | typeof scripts,
  Model: DocumentRowModel<T>,
  userId: string,
  documentId: string
): Promise<T | null> {
  if (!isShortResourceId(documentId)) {
    const row = await Model.findById(documentId);
    if (!row || !(await hasDocumentRole(kind, row, userId, "editor"))) {
      return null;
    }
    return row;
  }

  // Filter prefix candidates by ownership and editor grants before LIMIT 2 so
  // inaccessible rows never leak existence or cause false ambiguity.
  const grants = await DocumentCollaborator.listForUser(userId);
  const editorDocIds = [
    ...new Set(
      grants
        .filter(
          (grant) =>
            grant.document_type === kind &&
            grant.role === "editor" &&
            grant.document_id.startsWith(documentId) // key-boundary-ok: exact 12-char short id; ambiguity refused below
        )
        .map((grant) => grant.document_id)
    )
  ];
  const authorizedFilter =
    editorDocIds.length > 0
      ? or(eq(table.user_id, userId), inArray(table.id, editorDocIds))
      : eq(table.user_id, userId);
  const db = getPortableDb();
  const exactRows = await db
    .select()
    .from(table)
    .where(and(eq(table.id, documentId), authorizedFilter))
    .limit(1);
  if (exactRows[0]) {
    return new Model(exactRows[0] as Record<string, unknown>);
  }
  const matches = await db
    .select()
    .from(table)
    .where(and(like(table.id, `${documentId}%`), authorizedFilter))
    .limit(2);
  if (matches.length > 1) {
    throw new AmbiguousResourceIdError(
      documentId,
      `short id "${documentId}" matches more than one row; use the full id`
    );
  }
  return matches[0] ? new Model(matches[0] as Record<string, unknown>) : null;
}

async function loadAuthorizedDocument(
  userId: string,
  kind: DocumentServiceKind,
  documentId: string
): Promise<AuthorizedDocument> {
  assertDocumentServiceKind(kind);
  if (kind === "timeline") {
    const row = await findAuthorizedDocumentRow(
      "timeline",
      timelineSequences,
      TimelineSequence,
      userId,
      documentId
    );
    if (!row) {
      throw new DocumentSessionAccessError("Timeline sequence not found", "not_found");
    }
    const doc = row.toDocument() as unknown as Record<string, unknown>;
    return {
      id: row.id,
      baseUpdatedAt: row.updated_at,
      seedDocument: doc,
      draftDocument: doc
    };
  }
  if (kind === "storyboard") {
    const row = await findAuthorizedDocumentRow(
      "storyboard",
      storyboards,
      Storyboard,
      userId,
      documentId
    );
    if (!row) {
      throw new DocumentSessionAccessError("Storyboard not found", "not_found");
    }
    const doc = row.toDocument() as unknown as Record<string, unknown>;
    return {
      id: row.id,
      baseUpdatedAt: row.updated_at,
      seedDocument: { id: row.id, document: doc },
      draftDocument: doc
    };
  }
  const row = await findAuthorizedDocumentRow("script", scripts, Script, userId, documentId);
  if (!row) {
    throw new DocumentSessionAccessError("Script not found", "not_found");
  }
  const doc = row.toDocument() as unknown as Record<string, unknown>;
  return {
    id: row.id,
    baseUpdatedAt: row.updated_at,
    seedDocument: { id: row.id, document: doc },
    draftDocument: doc
  };
}

function updatedAtOf(row: DocumentServiceSavedRow, fallback: string): string {
  if (typeof row.updatedAt === "string" && row.updatedAt.length > 0) {
    return row.updatedAt;
  }
  if (typeof row.updated_at === "string" && row.updated_at.length > 0) {
    return row.updated_at;
  }
  return fallback;
}

interface TrackedSubscriber {
  close(): void;
}

interface InternalSession {
  readonly sessionId: string;
  readonly userId: string;
  readonly kind: DocumentServiceKind;
  readonly documentId: string;
  baseUpdatedAt: string;
  readonly tempDir: string;
  readonly nativeSession: ActiveNativeDocumentSession<DocumentServiceKind>;
  readonly draft: NativeAssetDraftHandle<Record<string, unknown>>;
  readonly pendingSaves: Set<Promise<void>>;
  readonly subscribers: Set<TrackedSubscriber>;
  readonly pendingSubscribes: Set<Promise<void>>;
  closing: boolean;
  destroyPromise?: Promise<void>;
}

interface PendingDestroy {
  readonly userId: string;
  readonly promise: Promise<void>;
}

function isPromiseLike(cause: unknown): cause is PromiseLike<unknown> {
  if ((typeof cause !== "object" && typeof cause !== "function") || cause === null) {
    return false;
  }
  return "then" in cause && typeof cause.then === "function";
}

interface UnconfirmedTerminationInfo {
  readonly exitConfirmed: PromiseLike<unknown> | null;
}

function getUnconfirmedTermination(cause: unknown): UnconfirmedTerminationInfo | null {
  if (typeof cause !== "object" || cause === null) {
    return null;
  }
  const terminationUnconfirmed =
    "terminationUnconfirmed" in cause ? cause.terminationUnconfirmed : undefined;
  if (terminationUnconfirmed === false) {
    return null;
  }
  const exitConfirmed = "exitConfirmed" in cause ? cause.exitConfirmed : undefined;
  const hasExitConfirmed = isPromiseLike(exitConfirmed);
  if (terminationUnconfirmed !== true && !hasExitConfirmed) {
    return null;
  }
  return {
    exitConfirmed: hasExitConfirmed ? exitConfirmed : null
  };
}

function unavailableFallbackDraft<TDoc>(): NativeAssetDraftHandle<TDoc> {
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

function isServiceRuntimeUnavailableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    error.code === "SERVICE_RUNTIME_UNAVAILABLE"
  );
}

/**
 * Create a server-scoped manager for native `timeline-document-service`
 * sessions and daemon-backed draft asset protection.
 */
export function createNativeDocumentSessionManager(
  options: NativeDocumentSessionManagerOptions = {}
): NativeDocumentSessionManager {
  const sessions = new Map<string, InternalSession>();
  const destroyingSessions = new Map<string, PendingDestroy>();
  const standaloneDrafts = new Set<NativeAssetDraftHandle<unknown>>();
  const releasingDrafts = new Set<Promise<void>>();
  const pendingOpens = new Set<Promise<void>>();
  const pendingDraftOpens = new Set<Promise<void>>();
  const pendingSaves = new Set<Promise<void>>();
  const pendingSubscribes = new Set<Promise<void>>();
  const pendingTempDirCleanups = new Map<Promise<void>, string>();
  let closing = false;
  let closingAllPromise: Promise<void> | null = null;
  let drainSavesAborted = false;
  let abortSaveDrainResolve: (() => void) | null = null;
  const saveDrainAbortedPromise = new Promise<void>((resolve) => {
    abortSaveDrainResolve = resolve;
  });
  const abortSaveDrain = (): void => {
    if (!drainSavesAborted) {
      drainSavesAborted = true;
      abortSaveDrainResolve?.();
    }
  };
  const saveHost = options.saveHost ?? documentSaveHost;

  const removeTempDir = async (
    tempDir: string,
    context: { readonly sessionId?: string; readonly kind: DocumentServiceKind }
  ): Promise<void> => {
    try {
      await rm(tempDir, TEMP_DIR_RM_OPTIONS);
    } catch (error) {
      if (options.onError) {
        options.onError(error, {
          operation: "remove_temp_dir",
          tempDir,
          ...(context.sessionId !== undefined && { sessionId: context.sessionId }),
          kind: context.kind
        });
      } else {
        log.warn("Failed to remove temporary document session directory", {
          tempDir,
          ...(context.sessionId !== undefined && { sessionId: context.sessionId }),
          kind: context.kind,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  };

  const scheduleDeferredTempDirRemoval = (
    tempDir: string,
    exitConfirmed: PromiseLike<unknown> | null,
    context: { readonly sessionId?: string; readonly kind: DocumentServiceKind }
  ): void => {
    if (!exitConfirmed) {
      log.warn(
        "Skipping immediate removal of temporary document session directory because child termination is unconfirmed",
        {
          tempDir,
          ...(context.sessionId !== undefined && { sessionId: context.sessionId }),
          kind: context.kind
        }
      );
      return;
    }
    const cleanupPromise: Promise<void> = Promise.resolve(exitConfirmed)
      .then(
        () => removeTempDir(tempDir, context),
        (exitError: unknown) => {
          log.warn(
            "Skipped deferred removal of temporary document session directory because exit confirmation rejected",
            {
              tempDir,
              ...(context.sessionId !== undefined && { sessionId: context.sessionId }),
              kind: context.kind,
              error: exitError instanceof Error ? exitError.message : String(exitError)
            }
          );
        }
      )
      .finally(() => {
        pendingTempDirCleanups.delete(cleanupPromise);
      });
    pendingTempDirCleanups.set(cleanupPromise, tempDir);
  };

  const requireOwnedSession = (sessionId: string, userId: string): InternalSession => {
    const session = sessions.get(sessionId);
    if (!session || session.userId !== userId) {
      throw new DocumentSessionAccessError("Document session not found", "not_found");
    }
    return session;
  };

  const closeSessionSubscribers = async (session: InternalSession): Promise<void> => {
    while (session.subscribers.size > 0 || session.pendingSubscribes.size > 0) {
      const activeSubs = [...session.subscribers];
      session.subscribers.clear();
      for (const sub of activeSubs) {
        try {
          sub.close();
        } catch {
          // Best-effort subscriber teardown.
        }
      }
      if (session.pendingSubscribes.size > 0) {
        await Promise.allSettled([...session.pendingSubscribes]);
      }
    }
  };

  const destroySession = (session: InternalSession, drainSaves = true): Promise<void> => {
    if (session.destroyPromise) {
      return session.destroyPromise;
    }
    session.closing = true;
    if (sessions.get(session.sessionId) === session) {
      sessions.delete(session.sessionId);
    }
    const promise = (async () => {
      let unconfirmed: UnconfirmedTerminationInfo | null = null;
      try {
        if (drainSaves && !drainSavesAborted) {
          while (!drainSavesAborted && session.pendingSaves.size > 0) {
            await Promise.race([
              Promise.allSettled([...session.pendingSaves]),
              saveDrainAbortedPromise
            ]);
          }
        }
        await closeSessionSubscribers(session);
        try {
          await session.nativeSession.release();
        } catch (releaseErr) {
          const detected = getUnconfirmedTermination(releaseErr);
          if (detected) {
            unconfirmed = {
              exitConfirmed: detected.exitConfirmed ?? session.nativeSession.disconnected ?? null
            };
          }
        }
        await session.draft.release().catch(() => undefined);
      } finally {
        if (unconfirmed) {
          scheduleDeferredTempDirRemoval(session.tempDir, unconfirmed.exitConfirmed, {
            sessionId: session.sessionId,
            kind: session.kind
          });
        } else {
          await removeTempDir(session.tempDir, {
            sessionId: session.sessionId,
            kind: session.kind
          });
        }
        destroyingSessions.delete(session.sessionId);
      }
    })();
    session.destroyPromise = promise;
    destroyingSessions.set(session.sessionId, { userId: session.userId, promise });
    return promise;
  };

  return {
    get activeCount(): number {
      return (
        sessions.size +
        destroyingSessions.size +
        standaloneDrafts.size +
        releasingDrafts.size +
        pendingOpens.size +
        pendingDraftOpens.size +
        pendingSaves.size +
        pendingSubscribes.size +
        pendingTempDirCleanups.size
      );
    },

    async status(): Promise<NativeDocumentServiceStatus> {
      const mod = await loadNativeSessionModule();
      if (!mod) {
        return {
          available: false,
          binaryPath: null,
          reason: "binary_unavailable"
        };
      }
      return mod.probeNativeDocumentService({ binary: options.binary });
    },

    async open<K extends DocumentServiceKind>(
      request: OpenServerDocumentSessionRequest<K>
    ): Promise<OpenServerDocumentSessionResult<K>> {
      assertDocumentServiceKind(request.kind);
      if (closing) {
        throw new Error("Document session manager is closing");
      }
      let resolvePending!: () => void;
      const pendingToken = new Promise<void>((resolve) => {
        resolvePending = resolve;
      });
      pendingOpens.add(pendingToken);
      const finishPending = (): void => {
        if (pendingOpens.delete(pendingToken)) {
          resolvePending();
        }
      };

      let tempDir: string | null = null;
      let opened: ActiveNativeDocumentSession<K> | null = null;
      let draft: NativeAssetDraftHandle<Record<string, unknown>> | null = null;
      try {
        const authorized = await loadAuthorizedDocument(
          request.userId,
          request.kind,
          request.documentId
        );
        if (closing) {
          throw new Error("Document session manager is closing");
        }
        const mod = await loadNativeSessionModule();
        if (closing) {
          throw new Error("Document session manager is closing");
        }
        if (!mod) {
          return {
            mode: "fallback",
            reason: "binary_unavailable",
            kind: request.kind,
            documentId: authorized.id,
            baseUpdatedAt: authorized.baseUpdatedAt
          };
        }
        const probe = await mod.probeNativeDocumentService({ binary: options.binary });
        if (closing) {
          throw new Error("Document session manager is closing");
        }
        if (!probe.available) {
          return {
            mode: "fallback",
            reason: probe.reason,
            ...(probe.error !== undefined && { error: probe.error }),
            kind: request.kind,
            documentId: authorized.id,
            baseUpdatedAt: authorized.baseUpdatedAt
          };
        }

        const sessionId = randomBytes(16).toString("hex");
        const rootDir = options.sessionRootDir ?? tmpdir();
        tempDir = await mkdtemp(join(rootDir, "nt-doc-session-"));
        if (process.platform !== "win32") {
          await chmod(tempDir, 0o700).catch(() => undefined);
        }
        const seedPath = join(tempDir, "seed.json");
        const checkpointPath = join(tempDir, "checkpoint");
        await writeFile(seedPath, JSON.stringify(authorized.seedDocument), {
          encoding: "utf8",
          mode: 0o600,
          flag: "wx"
        });
        if (closing) {
          throw new Error("Document session manager is closing");
        }
        const result = await mod.openNativeDocumentSession({
          kind: request.kind,
          file: seedPath,
          state: checkpointPath,
          shared: request.shared ?? false,
          binary: probe.binaryPath
        });
        if (!result.available) {
          await removeTempDir(tempDir, { kind: request.kind });
          tempDir = null;
          return {
            mode: "fallback",
            reason: result.reason,
            ...(result.error !== undefined && { error: result.error }),
            kind: request.kind,
            documentId: authorized.id,
            baseUpdatedAt: authorized.baseUpdatedAt
          };
        }
        opened = result;

        let nativeDisconnected = false;
        let entryRef: InternalSession | null = null;
        if (opened.disconnected) {
          const handleDisconnect = (): void => {
            nativeDisconnected = true;
            if (entryRef) {
              void destroySession(entryRef);
            }
          };
          void opened.disconnected.then(handleDisconnect, handleDisconnect);
        }
        if (closing) {
          throw new Error("Document session manager is closing");
        }

        const draftId = `ws-${request.kind}-${authorized.id}-${sessionId}`;
        const daemon = options.getDaemonClient?.(request.userId) ?? null;
        draft = await mod.openNativeAssetDraft({
          daemon,
          draftId,
          kind: request.kind,
          document: authorized.draftDocument,
          onError: (error) => {
            if (options.onDraftError) {
              options.onDraftError(error, { sessionId, draftId, kind: request.kind });
            } else {
              log.warn("Daemon draft asset re-registration failed", {
                sessionId,
                draftId,
                kind: request.kind,
                error: error instanceof Error ? error.message : String(error)
              });
            }
          }
        });
        if (closing) {
          throw new Error("Document session manager is closing");
        }
        if (nativeDisconnected) {
          throw new Error("Document service disconnected during session startup");
        }

        const entry: InternalSession = {
          sessionId,
          userId: request.userId,
          kind: request.kind,
          documentId: authorized.id,
          baseUpdatedAt: authorized.baseUpdatedAt,
          tempDir,
          nativeSession: opened,
          draft,
          pendingSaves: new Set(),
          subscribers: new Set(),
          pendingSubscribes: new Set(),
          closing: false
        };
        entryRef = entry;
        sessions.set(sessionId, entry);
        finishPending();

        return {
          mode: "native",
          sessionId,
          kind: request.kind,
          documentId: authorized.id,
          baseUpdatedAt: authorized.baseUpdatedAt,
          endpoint: opened.endpoint,
          draftProtected: draft.protected,
          draftActive: draft.active
        };
      } catch (error) {
        const [openedRelease] = await Promise.allSettled([
          opened?.release(),
          draft?.release()
        ]);
        if (tempDir) {
          const releaseErr =
            openedRelease.status === "rejected" ? openedRelease.reason : undefined;
          const releaseUnconfirmed = getUnconfirmedTermination(releaseErr);
          const unconfirmed =
            getUnconfirmedTermination(error) ??
            (releaseUnconfirmed
              ? {
                  exitConfirmed:
                    releaseUnconfirmed.exitConfirmed ?? opened?.disconnected ?? null
                }
              : null);
          if (unconfirmed) {
            scheduleDeferredTempDirRemoval(tempDir, unconfirmed.exitConfirmed, {
              kind: request.kind
            });
          } else {
            await removeTempDir(tempDir, { kind: request.kind });
          }
        }
        throw error;
      } finally {
        finishPending();
      }
    },

    get(sessionId: string, userId: string): ServerDocumentSessionInfo | null {
      const session = sessions.get(sessionId);
      if (!session || session.userId !== userId) {
        return null;
      }
      return {
        sessionId: session.sessionId,
        kind: session.kind,
        documentId: session.documentId,
        baseUpdatedAt: session.baseUpdatedAt,
        draftProtected: session.draft.protected,
        draftActive: session.draft.active
      };
    },

    async subscribe<
      K extends DocumentServiceKind = DocumentServiceKind,
      TDoc extends NativeDocumentPayload = NativeDocumentPayload
    >(
      sessionId: string,
      userId: string
    ): Promise<DocumentSubscriber<K, TDoc>> {
      if (closing) {
        throw new Error("Document session manager is closing");
      }
      const session = requireOwnedSession(sessionId, userId);
      if (session.closing || session.destroyPromise) {
        throw new Error("Document session is closing");
      }
      let resolvePending!: () => void;
      const pendingToken = new Promise<void>((resolve) => {
        resolvePending = resolve;
      });
      session.pendingSubscribes.add(pendingToken);
      pendingSubscribes.add(pendingToken);
      const finishPending = (): void => {
        session.pendingSubscribes.delete(pendingToken);
        if (pendingSubscribes.delete(pendingToken)) {
          resolvePending();
        }
      };

      try {
        const rawSub = (await session.nativeSession.subscribe<TDoc>()) as DocumentSubscriber<
          K,
          TDoc
        >;
        if (closing || session.closing || session.destroyPromise) {
          try {
            rawSub.close();
          } catch {
            // Best-effort cleanup of subscriber opened after shutdown began.
          }
          throw new Error(
            closing
              ? "Document session manager is closing"
              : "Document session is closing"
          );
        }
        let subClosed = false;
        const trackedEntry: TrackedSubscriber = {
          close(): void {
            if (subClosed) {
              return;
            }
            subClosed = true;
            session.subscribers.delete(trackedEntry);
            rawSub.close();
          }
        };
        session.subscribers.add(trackedEntry);
        return {
          snapshot: rawSub.snapshot,
          send: (request) => rawSub.send(request),
          next: () => rawSub.next(),
          close: () => trackedEntry.close()
        };
      } finally {
        finishPending();
      }
    },

    async updateDraft(
      sessionId: string,
      userId: string,
      document: Record<string, unknown>
    ): Promise<{ readonly draftProtected: boolean; readonly draftActive: boolean }> {
      if (closing) {
        throw new Error("Document session manager is closing");
      }
      const session = requireOwnedSession(sessionId, userId);
      await session.draft.update(document);
      return {
        draftProtected: session.draft.protected,
        draftActive: session.draft.active
      };
    },

    async save(
      sessionId: string,
      userId: string,
      saveOptions: SaveServerDocumentSessionOptions
    ): Promise<SaveServerDocumentSessionResult> {
      if (closing) {
        throw new Error("Document session manager is closing");
      }
      const session = requireOwnedSession(sessionId, userId);
      if (session.closing || session.destroyPromise) {
        throw new Error("Document session is closing");
      }
      const customModels = options.getProjectSaveModels?.(userId) ?? undefined;
      const baseUpdatedAt = session.baseUpdatedAt;
      if (
        saveOptions.baseUpdatedAt !== undefined &&
        saveOptions.baseUpdatedAt !== baseUpdatedAt
      ) {
        throw new DocumentSaveRefusal(
          ApiErrorCode.ALREADY_EXISTS,
          "Document session baseline does not match the current session state",
          409,
          baseUpdatedAt
        );
      }
      let resolveSave!: () => void;
      const saveToken = new Promise<void>((resolve) => {
        resolveSave = resolve;
      });
      session.pendingSaves.add(saveToken);
      pendingSaves.add(saveToken);
      const finishSave = (): void => {
        session.pendingSaves.delete(saveToken);
        if (pendingSaves.delete(saveToken)) {
          resolveSave();
        }
      };

      try {
        const committed: SaveToProjectResult<DocumentServiceSavedRow> =
          await session.nativeSession.saveToProject<DocumentServiceSavedRow>({
            userId,
            id: session.documentId,
            baseUpdatedAt,
            revision: saveOptions.revision,
            models: customModels as
              | ProjectSaveModels<DocumentServiceKind, DocumentServiceSavedRow>
              | undefined,
            host: saveHost,
            editingInstance: saveOptions.editingInstance
          });
        const nextUpdatedAt = updatedAtOf(committed.row, baseUpdatedAt);
        session.baseUpdatedAt = nextUpdatedAt;
        return {
          row: committed.row,
          revision: committed.revision,
          updatedAt: nextUpdatedAt
        };
      } finally {
        finishSave();
      }
    },

    async openDraftProtection<TDoc = unknown>(
      draftOptions: OpenServerDraftProtectionOptions<TDoc>
    ): Promise<NativeAssetDraftHandle<TDoc>> {
      if (closing) {
        throw new Error("Document session manager is closing");
      }
      const internalDraftId = internalStandaloneDraftId(draftOptions.draftId);
      let resolvePending!: () => void;
      const pendingToken = new Promise<void>((resolve) => {
        resolvePending = resolve;
      });
      pendingDraftOpens.add(pendingToken);
      const finishPending = (): void => {
        if (pendingDraftOpens.delete(pendingToken)) {
          resolvePending();
        }
      };

      let handle: NativeAssetDraftHandle<TDoc> | null = null;
      try {
        const mod = await loadNativeSessionModule();
        if (closing) {
          throw new Error("Document session manager is closing");
        }
        if (!mod) {
          return unavailableFallbackDraft<TDoc>();
        }
        const daemon = options.getDaemonClient?.(draftOptions.userId) ?? null;
        try {
          handle = await mod.openNativeAssetDraft({
            daemon,
            draftId: internalDraftId,
            kind: draftOptions.kind,
            document: draftOptions.document,
            onError: (error) => {
              if (draftOptions.onError) {
                draftOptions.onError(error);
              } else if (options.onDraftError) {
                options.onDraftError(error, {
                  draftId: draftOptions.draftId,
                  kind: draftOptions.kind
                });
              } else {
                log.warn("Daemon draft asset re-registration failed", {
                  draftId: draftOptions.draftId,
                  kind: draftOptions.kind,
                  error: error instanceof Error ? error.message : String(error)
                });
              }
            }
          });
        } catch (error) {
          if (isServiceRuntimeUnavailableError(error)) {
            log.warn(
              "Optional @nodetool-ai/service-runtime peer unavailable; skipping daemon draft protection",
              {
                draftId: draftOptions.draftId,
                kind: draftOptions.kind
              }
            );
            return unavailableFallbackDraft<TDoc>();
          }
          throw error;
        }
        if (closing) {
          throw new Error("Document session manager is closing");
        }
        if (!handle.active) {
          return handle;
        }
        const activeHandle = handle;
        let releasePromise: Promise<void> | null = null;
        const tracked: NativeAssetDraftHandle<TDoc> = {
          active: true,
          get protected() {
            return activeHandle.protected;
          },
          update: (next) => activeHandle.update(next),
          release(): Promise<void> {
            if (releasePromise) {
              return releasePromise;
            }
            standaloneDrafts.delete(tracked as NativeAssetDraftHandle<unknown>);
            releasePromise = activeHandle.release().finally(() => {
              releasingDrafts.delete(releasePromise!);
            });
            releasingDrafts.add(releasePromise);
            return releasePromise;
          }
        };
        standaloneDrafts.add(tracked as NativeAssetDraftHandle<unknown>);
        finishPending();
        return tracked;
      } catch (error) {
        if (handle) {
          await handle.release().catch(() => undefined);
        }
        throw error;
      } finally {
        finishPending();
      }
    },

    async close(sessionId: string, userId?: string): Promise<boolean> {
      const session = sessions.get(sessionId);
      if (!session) {
        const pending = destroyingSessions.get(sessionId);
        if (pending && (userId === undefined || pending.userId === userId)) {
          await pending.promise;
        }
        return false;
      }
      if (userId !== undefined && session.userId !== userId) {
        return false;
      }
      await destroySession(session);
      return true;
    },

    closeAll(closeOptions?: CloseAllNativeDocumentSessionsOptions): Promise<void> {
      const drainSaves = closeOptions?.drainSaves !== false;
      if (!drainSaves) {
        abortSaveDrain();
      }
      if (closingAllPromise) {
        return closingAllPromise;
      }
      closing = true;
      const requestedCleanupTimeoutMs = closeOptions?.tempDirCleanupTimeoutMs;
      const cleanupTimeoutMs =
        typeof requestedCleanupTimeoutMs === "number" && Number.isFinite(requestedCleanupTimeoutMs)
          ? Math.max(0, requestedCleanupTimeoutMs)
          : DEFAULT_PENDING_TEMP_DIR_CLEANUP_TIMEOUT_MS;
      closingAllPromise = (async () => {
        while (
          pendingOpens.size > 0 ||
          pendingDraftOpens.size > 0 ||
          (!drainSavesAborted && pendingSaves.size > 0) ||
          pendingSubscribes.size > 0 ||
          sessions.size > 0 ||
          destroyingSessions.size > 0 ||
          standaloneDrafts.size > 0 ||
          releasingDrafts.size > 0
        ) {
          const activeSessions = [...sessions.values()];
          const activeDrafts = [...standaloneDrafts];
          const waitTasks: Promise<unknown>[] = [
            ...activeSessions.map((session) => destroySession(session, !drainSavesAborted)),
            ...activeDrafts.map((draft) => draft.release()),
            ...[...destroyingSessions.values()].map((entry) => entry.promise),
            ...releasingDrafts,
            ...pendingOpens,
            ...pendingDraftOpens,
            ...pendingSubscribes
          ];
          if (!drainSavesAborted && pendingSaves.size > 0) {
            waitTasks.push(
              Promise.race([
                Promise.allSettled([...pendingSaves]),
                saveDrainAbortedPromise
              ])
            );
          }
          await Promise.allSettled(waitTasks);
        }
        if (pendingTempDirCleanups.size > 0) {
          let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              Promise.allSettled([...pendingTempDirCleanups.keys()]),
              new Promise<void>((resolve) => {
                cleanupTimer = setTimeout(resolve, cleanupTimeoutMs);
                cleanupTimer.unref?.();
              })
            ]);
          } finally {
            if (cleanupTimer !== undefined) {
              clearTimeout(cleanupTimer);
            }
          }
          if (pendingTempDirCleanups.size > 0) {
            const remainingTempDirs = [...pendingTempDirCleanups.values()];
            log.warn(
              "Timed out waiting for deferred temporary document session directory cleanups during shutdown",
              {
                pendingCount: remainingTempDirs.length,
                timeoutMs: cleanupTimeoutMs,
                tempDirs: remainingTempDirs
              }
            );
          }
        }
      })();
      return closingAllPromise;
    }
  };
}
