/**
 * `WorkspaceDocumentBackend` — Cloud, PostgreSQL, multi-tenant, `:memory:` SQLite,
 * and `NODETOOL_DAEMON=0` implementation of `DocumentBackend` (D1, D2 §1, D5).
 *
 * Enforces the full security, locking, idempotency, asset-attach, and side-effect
 * pipeline (`mayEdit`, `Scope`, `lockDocumentRow`, `lockAccessEpochs`,
 * `checkSaveAttach`, `publishSave`, `host.workflowSaved`, `saveLegacy`) while
 * keeping `@nodetool-ai/document-services` free of daemon or native core imports.
 */
import {
  DocumentRefs,
  lockAccessEpochs as modelsLockAccessEpochs,
  lockDocumentRow as modelsLockDocumentRow,
  projectAccessKey,
  withHeldEffects,
  type AccessKey
} from "@nodetool-ai/models/documents";
import {
  DOCUMENT_MAX_BATCH_OPS,
  DOCUMENT_MAX_INLINE_DELTA_BYTES,
  DOCUMENT_MUTATION_ID_REPLAY_DELTA_CAP_BYTES,
  documentIdSeedSchema,
  isBoolean,
  isNumber,
  isString,
  liveMutationIdSchema,
  normalizeLiveDocumentKind,
  sha256Hex,
  toRefDocumentKind,
  type ApplyDocumentBatchRequest,
  type ApplyDocumentOpRequest,
  type CommitDocumentPatchRequest,
  type DocumentChangeEvent,
  type DocumentCheckpointOutcome,
  type DocumentCheckpointRequest,
  type DocumentDelta,
  type DocumentDeltasSinceResult,
  type DocumentFeedCursor,
  type DocumentHistorySummary,
  type DocumentMutationOutcome,
  type DocumentOperation,
  type DocumentRevisionDeltaEntry,
  type DocumentSnapshotResult,
  type DocumentTransitionType,
  type DocumentUiHintEvent,
  type DocumentUiHintRequest,
  type DocumentUndoPayloadFormat,
  type DocumentUndoRequest,
  type LiveDocumentKind,
  type RefDocumentKind
} from "@nodetool-ai/protocol";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";
import { effectiveAccess } from "../access.js";
import {
  DOCUMENT_KINDS,
  type DocumentKind,
  type DocumentRows,
  type SaveDocumentRequest,
  type SaveHost
} from "../document-kinds.js";
import { requireInScope, ScopeDenied, type ProjectScope } from "../reads/scope.js";
import {
  checkSaveAttach as refsCheckSaveAttach,
  currentContent,
  publishSave as refsPublishSave,
  type DocumentContent
} from "../refs.js";
import { isDocumentSaveRefusal } from "../save-rules.js";
import { saveDocument, type SaveDocumentResult } from "../save.js";
import {
  DocumentBackendError,
  DocumentConflictError,
  DocumentForbiddenError,
  DocumentNotFoundError,
  DocumentUnsupportedError,
  DocumentValidationError
} from "./errors.js";
import type {
  DocumentBackend,
  DocumentCoreApplyPayloadResult,
  DocumentCoreEvaluator,
  DocumentCoreTransitionResult,
  DocumentPatchReducerRegistry
} from "./types.js";

const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

type CanonicalHashValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly CanonicalHashValue[]
  | { readonly [key: string]: CanonicalHashValue };

export type DocumentRequestHashInput =
  | {
      readonly method: "applyOp";
      readonly kind: LiveDocumentKind;
      readonly id: string;
      readonly op: DocumentOperation;
      readonly idSeed: string;
      readonly label: string;
      readonly groupId: string;
      readonly allowIndependent: boolean;
      readonly requiresMutationId: string;
    }
  | {
      readonly method: "applyBatch";
      readonly kind: LiveDocumentKind;
      readonly id: string;
      readonly ops: readonly DocumentOperation[];
      readonly idSeed: string;
      readonly label: string;
      readonly groupId: string;
    }
  | {
      readonly method: "commitPatch";
      readonly kind: LiveDocumentKind;
      readonly id: string;
      readonly payloadFormat: DocumentUndoPayloadFormat;
      readonly nextDocumentJson: string | null;
      readonly fileBytes: Uint8Array | null;
      readonly forwardPayload: string;
      readonly inversePayload: string;
      readonly label: string;
      readonly groupId: string;
    }
  | {
      readonly method: "undo" | "redo";
      readonly kind: LiveDocumentKind;
      readonly id: string;
      readonly targetSeq: number | null;
      readonly targetMutationId: string | null;
      readonly allowCrossUserUndo: boolean;
    };

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

function isCanonicalArray(
  value: CanonicalHashValue
): value is readonly CanonicalHashValue[] {
  return Array.isArray(value);
}

/** Canonical deterministic JSON representation for `document_mutations.request_hash`. */
function canonicalStringify(value: CanonicalHashValue): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (isString(value) || isNumber(value) || isBoolean(value)) {
    return JSON.stringify(value);
  }
  if (isCanonicalArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalStringify(value[key])}`)
    .join(",")}}`;
}

export function computeDocumentRequestHash(fields: DocumentRequestHashInput): string {
  const jsonNormalized: CanonicalHashValue = JSON.parse(
    JSON.stringify(
      fields.method === "commitPatch" && fields.fileBytes !== null
        ? { ...fields, fileBytes: { __bytes__: bytesToHex(fields.fileBytes) } }
        : fields
    )
  );
  return sha256Hex(canonicalStringify(jsonNormalized));
}

interface PreparedDeltaEnvelope {
  readonly outcomeDelta?: DocumentDelta;
  readonly deltaOmitted: boolean;
  readonly deltaBytes: number;
  readonly replayDeltaOmitted: boolean;
}

// ── Persistence & Security Hook Contracts ───────────────────────────────────

export interface LiveDocumentRow {
  readonly id: string;
  readonly kind: LiveDocumentKind;
  readonly userId: string;
  readonly projectId: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly schemaVersion: number;
  readonly document: unknown;
  /** Optional underlying model row for `DOCUMENT_KINDS.mayEdit` / `publishSave` / `workflowSaved`. */
  readonly rawRow?: unknown;
}

export interface PreparedLiveMutation {
  readonly nextDocument: unknown;
  readonly nextDocumentJson: string;
  readonly token: unknown;
  /** Runs after DB commit succeeds (outside `withTransaction`). */
  commit(result: CommitLiveMutationResult): Promise<void>;
  /** Runs if DB transaction fails or replays without committing (outside `withTransaction`). */
  rollback(): Promise<void>;
}

export interface StoredDocumentMutation {
  readonly mutationId: string;
  readonly requestHash: string;
  readonly resultRevision: number;
  readonly outcome: DocumentMutationOutcome;
}

export interface StoredUndoEntry {
  readonly id: string;
  readonly kind: LiveDocumentKind;
  readonly documentId: string;
  readonly userId: string;
  readonly actorUserId: string;
  readonly seq: number;
  readonly state: "applied" | "undone";
  readonly groupId?: string;
  readonly mutationId?: string;
  readonly baseRevision: number;
  readonly resultRevision: number;
  readonly label: string;
  readonly actorInstance: string;
  readonly payloadFormat: DocumentUndoPayloadFormat;
  readonly forwardPayload: string;
  readonly inversePayload: string;
  readonly payloadBytes: number;
  readonly createdAt: string;
}

export interface CommitLiveMutationArgs {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly ownerUserId: string;
  readonly actorUserId: string;
  readonly actorInstance: string;
  readonly transitionType: Extract<DocumentTransitionType, "apply" | "undo" | "redo">;
  readonly baseRevision: number;
  readonly rebasedFrom?: number;
  readonly mutationId: string;
  readonly requestHash: string;
  readonly nextDocument: unknown;
  readonly nextDocumentJson: string;
  readonly fileBytes?: Uint8Array;
  readonly delta?: DocumentDelta;
  readonly deltaOmitted: boolean;
  readonly deltaBytes: number;
  readonly replayDeltaOmitted: boolean;
  readonly idMap?: Readonly<Record<string, string>>;
  /** Present on `apply` transitions. */
  readonly undoEntry?: {
    readonly payloadFormat: DocumentUndoPayloadFormat;
    readonly forwardPayload: string;
    readonly inversePayload: string;
    readonly label: string;
    readonly groupId?: string;
    readonly composeForward?: (
      earlierForwardPayload: string,
      earlierInversePayload?: string
    ) => string | null;
    readonly composeInverse?: (earlierInversePayload: string) => string | null;
  };
  /** Present on `undo` / `redo` transitions (flips entry state in place). */
  readonly flipUndoEntrySeq?: number;
  /** Opaque staging token returned by `persistence.prepareMutation`. */
  readonly prepared?: unknown;
}

export interface CommitLiveMutationResult {
  readonly revision: number;
  readonly updatedAt: string;
  readonly history: DocumentHistorySummary;
  readonly updatedRow: LiveDocumentRow;
}

export interface CommitCheckpointArgs {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly userId: string;
  readonly expectedRevision?: number;
  readonly name?: string;
  readonly saveType?: "autosave" | "manual" | "checkpoint";
  readonly materializedFileBytes?: Uint8Array;
  readonly materializedFileHash?: string;
  /** Optional row snapshot loaded outside the transaction for DB-only checkpointing. */
  readonly loadedRow?: LiveDocumentRow;
}

export interface WorkspaceDocumentPersistenceAdapter {
  loadRow(kind: LiveDocumentKind, id: string): Promise<LiveDocumentRow | null>;
  /** Optional DB-only header read for verifying revision/ownership inside `withTransaction`. */
  loadRowHeader?(
    kind: LiveDocumentKind,
    id: string
  ): Promise<LiveDocumentRow | null>;
  /**
   * Optional per-document async lock wrapping pre-transaction staging, file I/O,
   * the DB-only transaction, and rollback compensation.
   */
  withDocumentMutationLock?<T>(
    kind: LiveDocumentKind,
    id: string,
    run: () => Promise<T>
  ): Promise<T>;
  /**
   * Optional pre-transaction staging hook for undo-blob externalization,
   * content-addressed blob writes + pinning (strictly outside `withTransaction`),
   * and file writes with rollback compensation.
   */
  prepareMutation?(args: CommitLiveMutationArgs): Promise<PreparedLiveMutation>;
  findMutation(
    kind: LiveDocumentKind,
    documentId: string,
    mutationId: string
  ): Promise<StoredDocumentMutation | null>;
  getHistorySummary(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<DocumentHistorySummary>;
  getTopUndoEntry(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<StoredUndoEntry | null>;
  getTopRedoEntry(
    kind: LiveDocumentKind,
    documentId: string
  ): Promise<StoredUndoEntry | null>;
  listRevisionDeltasSince(
    kind: LiveDocumentKind,
    documentId: string,
    fromRevision: number
  ): Promise<{
    readonly deltas: readonly DocumentRevisionDeltaEntry[];
    readonly fullReloadRequired: boolean;
  }>;
  commitMutation(args: CommitLiveMutationArgs): Promise<CommitLiveMutationResult>;
  commitCheckpoint(args: CommitCheckpointArgs): Promise<DocumentCheckpointOutcome>;
  withTransaction?<T>(run: () => Promise<T>): Promise<T>;
  getFeedCursor?(): Promise<DocumentFeedCursor | undefined> | DocumentFeedCursor | undefined;
}

export interface WorkspaceDocumentSecurityHooks {
  canRead?(row: LiveDocumentRow, userId: string): Promise<boolean>;
  mayEdit?(row: LiveDocumentRow, userId: string): Promise<boolean>;
  lockDocumentRow?(kind: LiveDocumentKind, id: string): Promise<void>;
  lockAccessEpochs?(keys: readonly AccessKey[]): Promise<void>;
  checkSaveAttach?(args: {
    readonly kind: LiveDocumentKind;
    readonly row: LiveDocumentRow;
    readonly userId: string;
    readonly nextDocument: unknown;
    readonly nextDocumentJson: string;
  }): Promise<{ readonly toAdmit: readonly string[]; readonly refs?: readonly string[] }>;
  admitRefs?(
    kind: LiveDocumentKind,
    id: string,
    toAdmit: readonly string[]
  ): Promise<void>;
  publishSave?(args: {
    readonly kind: LiveDocumentKind;
    readonly row: LiveDocumentRow;
    readonly nextDocument: unknown;
    readonly refs?: readonly string[];
  }): Promise<void>;
  publishChangeEvent?(event: DocumentChangeEvent): Promise<void> | void;
  publishUiHint?(event: DocumentUiHintEvent): Promise<void> | void;
}

export interface WorkspaceDocumentBackendOptions {
  readonly persistence: WorkspaceDocumentPersistenceAdapter;
  readonly evaluator?: DocumentCoreEvaluator;
  readonly reducers?: DocumentPatchReducerRegistry;
  readonly hooks?: WorkspaceDocumentSecurityHooks;
  readonly host?: Pick<SaveHost, "workflowSaved" | "afterCommitFailed" | "folderLockOps">;
  readonly saveLegacy?: <K extends RefDocumentKind>(
    req: SaveDocumentRequest<K>
  ) => Promise<SaveDocumentResult<K>>;
}

function asScopeDeniedForbidden(cause: unknown): never {
  if (cause instanceof ScopeDenied) {
    throw new DocumentForbiddenError(cause.message, {
      details: { code: cause.code },
      cause
    });
  }
  throw cause;
}

function assertValidMutationId(mutationId: string): void {
  if (!liveMutationIdSchema.safeParse(mutationId).success) {
    throw new DocumentValidationError(
      "A mutation id is 32 lowercase hex characters"
    );
  }
}

function assertValidIdSeed(idSeed: string | undefined): void {
  if (idSeed !== undefined && !documentIdSeedSchema.safeParse(idSeed).success) {
    throw new DocumentValidationError("An idSeed is 32 lowercase hex characters");
  }
}

function accessKeysForRow(kind: LiveDocumentKind, row: LiveDocumentRow): AccessKey[] {
  const refKind = toRefDocumentKind(kind);
  const keys: AccessKey[] = [];
  if (refKind !== null) {
    keys.push({ kind: refKind, id: row.id });
  }
  keys.push(...projectAccessKey(row.projectId));
  return keys;
}

function throwEvaluatorFailure(
  result: Extract<DocumentCoreTransitionResult | DocumentCoreApplyPayloadResult, { ok: false }>
): never {
  const failedIndex = "failedIndex" in result ? result.failedIndex : undefined;
  if (result.errorCode === "missing_node_type_contract") {
    throw new DocumentValidationError(result.message, {
      conflictCode: "missing_node_type_contract",
      failedIndex,
      details: result.details
    });
  }
  if (result.errorCode === "validation") {
    throw new DocumentValidationError(result.message, {
      failedIndex,
      details: result.details
    });
  }
  throw new DocumentConflictError(result.errorCode, result.message, {
    failedIndex,
    details: result.details
  });
}

// ── WorkspaceDocumentBackend ────────────────────────────────────────────────

export class WorkspaceDocumentBackend implements DocumentBackend {
  readonly backendKind = "workspace" as const;

  private readonly persistence: WorkspaceDocumentPersistenceAdapter;
  private readonly evaluator?: DocumentCoreEvaluator;
  private readonly reducers?: DocumentPatchReducerRegistry;
  private readonly hooks: WorkspaceDocumentSecurityHooks;
  private readonly host?: WorkspaceDocumentBackendOptions["host"];
  private readonly saveLegacyImpl?: WorkspaceDocumentBackendOptions["saveLegacy"];
  private readonly postCommitQueues = new Map<string, Promise<void>>();

  constructor(options: WorkspaceDocumentBackendOptions) {
    this.persistence = options.persistence;
    this.evaluator = options.evaluator;
    this.reducers = options.reducers;
    this.hooks = options.hooks ?? {};
    this.host = options.host;
    this.saveLegacyImpl = options.saveLegacy;
  }

  private normalizeKind(kind: string): LiveDocumentKind {
    try {
      return normalizeLiveDocumentKind(kind);
    } catch (error) {
      throw new DocumentValidationError(
        error instanceof Error ? error.message : `Unknown document kind: ${kind}`
      );
    }
  }

  private async canReadRow(row: LiveDocumentRow, userId: string): Promise<boolean> {
    if (this.hooks.canRead) {
      return this.hooks.canRead(row, userId);
    }
    if (row.userId === userId) {
      return true;
    }
    const refKind = toRefDocumentKind(row.kind);
    if (refKind !== null) {
      if (row.rawRow !== undefined) {
        // SAFETY: refKind is derived from row.kind so DOCUMENT_KINDS[refKind] matches row.rawRow's model row type.
        const kindDef = DOCUMENT_KINDS[refKind] as DocumentKind<typeof refKind>;
        // SAFETY: Persistence adapters populate row.rawRow with the matching DocumentRows[refKind] record.
        if (await kindDef.mayEdit(row.rawRow as DocumentRows[typeof refKind], userId)) {
          return true;
        }
      }
      return (await effectiveAccess(userId, refKind, row.id)) !== null;
    }
    return false;
  }

  private async mayEditRow(row: LiveDocumentRow, userId: string): Promise<boolean> {
    if (this.hooks.mayEdit) {
      return this.hooks.mayEdit(row, userId);
    }
    const refKind = toRefDocumentKind(row.kind);
    if (refKind !== null && row.rawRow !== undefined) {
      // SAFETY: refKind is derived from row.kind so DOCUMENT_KINDS[refKind] matches row.rawRow's model row type.
      const kindDef = DOCUMENT_KINDS[refKind] as DocumentKind<typeof refKind>;
      // SAFETY: Persistence adapters populate row.rawRow with the matching DocumentRows[refKind] record.
      return kindDef.mayEdit(row.rawRow as DocumentRows[typeof refKind], userId);
    }
    return row.userId === userId;
  }

  private checkScope(
    scope: ProjectScope | undefined,
    row: LiveDocumentRow,
    what = "the document"
  ): void {
    try {
      requireInScope(scope, row.userId, row.projectId, what);
    } catch (error) {
      asScopeDeniedForbidden(error);
    }
  }

  private async lockRow(kind: LiveDocumentKind, id: string): Promise<void> {
    if (this.hooks.lockDocumentRow) {
      await this.hooks.lockDocumentRow(kind, id);
      return;
    }
    const refKind = toRefDocumentKind(kind);
    if (refKind !== null) {
      await modelsLockDocumentRow(refKind, id);
    }
  }

  private async lockEpochs(kind: LiveDocumentKind, row: LiveDocumentRow): Promise<void> {
    const keys = accessKeysForRow(kind, row);
    if (keys.length === 0) {
      return;
    }
    if (this.hooks.lockAccessEpochs) {
      await this.hooks.lockAccessEpochs(keys);
      return;
    }
    await modelsLockAccessEpochs(keys);
  }

  private async runCheckSaveAttach(args: {
    readonly kind: LiveDocumentKind;
    readonly row: LiveDocumentRow;
    readonly userId: string;
    readonly nextDocument: unknown;
    readonly nextDocumentJson: string;
  }): Promise<{ readonly toAdmit: readonly string[]; readonly refs?: readonly string[] }> {
    if (this.hooks.checkSaveAttach) {
      try {
        return await this.hooks.checkSaveAttach(args);
      } catch (error) {
        if (isDocumentSaveRefusal(error) && error.code === ApiErrorCode.FILE_NOT_READABLE) {
          throw new DocumentForbiddenError(error.message, {
            details: { apiCode: ApiErrorCode.FILE_NOT_READABLE },
            cause: error
          });
        }
        throw error;
      }
    }
    const refKind = toRefDocumentKind(args.kind);
    if (refKind !== null && args.row.rawRow !== undefined) {
      try {
        // SAFETY: Persistence adapters populate row.rawRow with a model row carrying id and user_id.
        const rawRowWithOwner = args.row.rawRow as { id: string; user_id: string };
        const before = currentContent(refKind, rawRowWithOwner);
        // SAFETY: nextDocumentJson is the serialized content payload accepted by DocumentRefs.checkSaveAttach.
        const nextContent = args.nextDocumentJson as DocumentContent;
        return await refsCheckSaveAttach(
          refKind,
          { id: args.row.id, user_id: args.row.userId, before },
          args.userId,
          nextContent
        );
      } catch (error) {
        if (isDocumentSaveRefusal(error) && error.code === ApiErrorCode.FILE_NOT_READABLE) {
          throw new DocumentForbiddenError(error.message, {
            details: { apiCode: ApiErrorCode.FILE_NOT_READABLE },
            cause: error
          });
        }
        throw error;
      }
    }
    return { toAdmit: [] };
  }

  private async runAdmitRefs(
    kind: LiveDocumentKind,
    id: string,
    toAdmit: readonly string[]
  ): Promise<void> {
    if (toAdmit.length === 0) {
      return;
    }
    if (this.hooks.admitRefs) {
      await this.hooks.admitRefs(kind, id, toAdmit);
      return;
    }
    const refKind = toRefDocumentKind(kind);
    if (refKind !== null) {
      await DocumentRefs.admit(refKind, id, toAdmit);
    }
  }

  private async runPostCommitSideEffects(args: {
    readonly kind: LiveDocumentKind;
    readonly row: LiveDocumentRow;
    readonly nextDocument: unknown;
    readonly refs?: readonly string[];
    readonly changeEvent: DocumentChangeEvent;
  }): Promise<void> {
    const key = `${args.kind}:${args.row.id}`;
    const prev = this.postCommitQueues.get(key) ?? Promise.resolve();
    const run = prev
      .catch(() => undefined)
      .then(async () => {
        const attempt = async (
          step: string,
          work: () => Promise<void> | void
        ): Promise<void> => {
          try {
            await work();
          } catch (error) {
            this.host?.afterCommitFailed?.(step, args.row.id, error);
          }
        };

        let latestRow: LiveDocumentRow | null = args.row;
        try {
          latestRow = await this.persistence.loadRow(args.kind, args.row.id);
        } catch {
          latestRow = args.row;
        }
        if (!latestRow) {
          return;
        }
        if (latestRow.revision !== args.changeEvent.revision) {
          // A newer revision already committed; skip obsolete trigger/ref
          // publication and do not emit an out-of-order stale change event.
          return;
        }

        await attempt("reference set", async () => {
          if (this.hooks.publishSave) {
            await this.hooks.publishSave({
              kind: args.kind,
              row: latestRow,
              nextDocument: args.nextDocument,
              refs: args.refs
            });
            return;
          }
          const refKind = toRefDocumentKind(args.kind);
          if (refKind !== null && latestRow.rawRow !== undefined) {
            // SAFETY: Persistence adapters populate row.rawRow with a model row carrying id and user_id.
            const rawRowWithOwner = latestRow.rawRow as {
              id: string;
              user_id: string;
            };
            await refsPublishSave(refKind, rawRowWithOwner, [], args.refs);
          }
        });

        if (args.kind === "workflow" && this.host?.workflowSaved) {
          await attempt("workflow saved", async () => {
            // SAFETY: Guarded by args.kind === "workflow", so rawRow (or fallback row) targets the workflow saved hook.
            const workflowTarget = (latestRow.rawRow ?? latestRow) as DocumentRows["workflow"];
            await this.host?.workflowSaved?.(workflowTarget);
          });
        }

        if (this.hooks.publishChangeEvent) {
          await attempt("change event", () =>
            this.hooks.publishChangeEvent?.(args.changeEvent)
          );
        }
      });

    this.postCommitQueues.set(key, run);
    try {
      await run;
    } finally {
      if (this.postCommitQueues.get(key) === run) {
        this.postCommitQueues.delete(key);
      }
    }
  }

  private async runInTransaction<T>(run: () => Promise<T>): Promise<T> {
    if (this.persistence.withTransaction) {
      return this.persistence.withTransaction(run);
    }
    const { result } = await withHeldEffects(run);
    return result;
  }

  private async withMutationLock<T>(
    kind: LiveDocumentKind,
    id: string,
    run: () => Promise<T>
  ): Promise<T> {
    if (this.persistence.withDocumentMutationLock) {
      return this.persistence.withDocumentMutationLock(kind, id, run);
    }
    return run();
  }

  private async loadRowHeader(
    kind: LiveDocumentKind,
    id: string
  ): Promise<LiveDocumentRow | null> {
    if (this.persistence.loadRowHeader) {
      return this.persistence.loadRowHeader(kind, id);
    }
    return this.persistence.loadRow(kind, id);
  }

  private async prepareMutationOutsideTx(
    args: CommitLiveMutationArgs
  ): Promise<PreparedLiveMutation | null> {
    if (!this.persistence.prepareMutation) {
      return null;
    }
    return this.persistence.prepareMutation(args);
  }

  private async checkIdempotentReplay(
    kind: LiveDocumentKind,
    id: string,
    mutationId: string,
    requestHash: string
  ): Promise<DocumentMutationOutcome | null> {
    const stored = await this.persistence.findMutation(kind, id, mutationId);
    if (!stored) {
      return null;
    }
    if (stored.requestHash !== requestHash) {
      throw new DocumentConflictError(
        "mutation_id_reused",
        `Mutation id "${mutationId}" was already committed with different arguments`,
        { details: { mutationId } }
      );
    }
    return {
      ...stored.outcome,
      replayed: true
    };
  }

  private prepareDeltaEnvelope(
    delta: DocumentDelta | undefined
  ): PreparedDeltaEnvelope {
    if (delta === undefined) {
      return {
        outcomeDelta: undefined,
        deltaOmitted: false,
        deltaBytes: 0,
        replayDeltaOmitted: false
      };
    }
    const serialized = JSON.stringify(delta);
    const deltaBytes = utf8ByteLength(serialized);
    const deltaOmitted = deltaBytes > DOCUMENT_MAX_INLINE_DELTA_BYTES;
    const replayDeltaOmitted =
      deltaOmitted || deltaBytes > DOCUMENT_MUTATION_ID_REPLAY_DELTA_CAP_BYTES;
    return {
      outcomeDelta: deltaOmitted ? undefined : delta,
      deltaOmitted,
      deltaBytes,
      replayDeltaOmitted
    };
  }

  private async evaluateOp(
    kind: LiveDocumentKind,
    row: LiveDocumentRow,
    req: ApplyDocumentOpRequest,
    idSeed: string
  ): Promise<DocumentCoreTransitionResult> {
    if (this.evaluator?.supportsKind(kind)) {
      return this.evaluator.applyOp({
        kind,
        document: row.document,
        op: req.op,
        idSeed,
        batchOpIndex: 0,
        nodeTypeContracts: req.nodeTypeContracts,
        allowIndependent: req.allowIndependent
      });
    }
    const reducer = this.reducers?.get(kind);
    if (reducer?.applyOp) {
      return reducer.applyOp({
        document: row.document,
        op: req.op,
        idSeed,
        batchOpIndex: 0,
        nodeTypeContracts: req.nodeTypeContracts,
        allowIndependent: req.allowIndependent
      });
    }
    throw new DocumentUnsupportedError(
      `No live document core or reducer registered for kind "${kind}"`
    );
  }

  private async evaluateBatch(
    kind: LiveDocumentKind,
    row: LiveDocumentRow,
    req: ApplyDocumentBatchRequest,
    idSeed: string
  ): Promise<DocumentCoreTransitionResult> {
    if (this.evaluator?.supportsKind(kind)) {
      return this.evaluator.applyBatch({
        kind,
        document: row.document,
        ops: req.ops,
        idSeed,
        nodeTypeContracts: req.nodeTypeContracts
      });
    }
    const reducer = this.reducers?.get(kind);
    if (reducer?.applyBatch) {
      return reducer.applyBatch({
        document: row.document,
        ops: req.ops,
        idSeed,
        nodeTypeContracts: req.nodeTypeContracts
      });
    }
    throw new DocumentUnsupportedError(
      `No live document core or batch reducer registered for kind "${kind}"`
    );
  }

  private async evaluateUndoPayload(
    kind: LiveDocumentKind,
    row: LiveDocumentRow,
    payloadFormat: DocumentUndoPayloadFormat,
    payload: string
  ): Promise<DocumentCoreApplyPayloadResult> {
    if (this.evaluator?.supportsKind(kind)) {
      return this.evaluator.applyUndoPayload({
        kind,
        document: row.document,
        payloadFormat,
        payload,
        userId: row.userId,
        projectId: row.projectId
      });
    }
    const reducer = this.reducers?.get(kind);
    if (reducer?.applyPayload) {
      return reducer.applyPayload({
        document: row.document,
        payloadFormat,
        payload,
        userId: row.userId,
        projectId: row.projectId
      });
    }
    throw new DocumentUnsupportedError(
      `No live document core or undo payload reducer registered for kind "${kind}"`
    );
  }

  // ── Reads ────────────────────────────────────────────────────────────────

  async getSnapshot<TDoc = unknown>(req: {
    userId: string;
    kind: LiveDocumentKind;
    id: string;
    scope?: ProjectScope;
  }): Promise<DocumentSnapshotResult<TDoc>> {
    const kind = this.normalizeKind(req.kind);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const row = await this.persistence.loadRow(kind, req.id);
      if (!row || !(await this.canReadRow(row, req.userId))) {
        throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
      }
      this.checkScope(req.scope, row);
      const [history, cursor] = await Promise.all([
        this.persistence.getHistorySummary(kind, row.id),
        this.persistence.getFeedCursor?.()
      ]);
      const check = await this.persistence.loadRow(kind, row.id);
      if (check && check.revision === row.revision) {
        // SAFETY: Caller supplies TDoc matching the requested document kind loaded from persistence.
        const typedDocument = row.document as TDoc;
        return {
          kind,
          id: row.id,
          projectId: row.projectId,
          document: typedDocument,
          revision: row.revision,
          updatedAt: row.updatedAt,
          schemaVersion: row.schemaVersion,
          history,
          ...(cursor !== undefined && { cursor })
        };
      }
    }
    throw new DocumentConflictError(
      "revision_conflict",
      `Document ${kind}:${req.id} changed concurrently during snapshot read`
    );
  }

  async getDeltasSince(req: {
    userId: string;
    kind: LiveDocumentKind;
    id: string;
    fromRevision: number;
    scope?: ProjectScope;
  }): Promise<DocumentDeltasSinceResult> {
    const kind = this.normalizeKind(req.kind);
    if (!Number.isInteger(req.fromRevision) || req.fromRevision < 0) {
      throw new DocumentValidationError("fromRevision must be a non-negative integer");
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const row = await this.persistence.loadRow(kind, req.id);
      if (!row || !(await this.canReadRow(row, req.userId))) {
        throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
      }
      this.checkScope(req.scope, row);
      const [deltaLog, history] = await Promise.all([
        this.persistence.listRevisionDeltasSince(kind, row.id, req.fromRevision),
        this.persistence.getHistorySummary(kind, row.id)
      ]);
      const check = await this.persistence.loadRow(kind, row.id);
      if (check && check.revision === row.revision) {
        return {
          kind,
          id: row.id,
          currentRevision: row.revision,
          updatedAt: row.updatedAt,
          fullReloadRequired: deltaLog.fullReloadRequired,
          deltas: deltaLog.fullReloadRequired ? [] : deltaLog.deltas,
          history
        };
      }
    }
    throw new DocumentConflictError(
      "revision_conflict",
      `Document ${kind}:${req.id} changed concurrently during delta catch-up`
    );
  }

  // ── Live Mutations ───────────────────────────────────────────────────────

  async applyOp(req: ApplyDocumentOpRequest): Promise<DocumentMutationOutcome> {
    const kind = this.normalizeKind(req.kind);
    assertValidMutationId(req.mutationId);
    assertValidIdSeed(req.idSeed);
    if (req.requiresMutationId !== undefined) {
      assertValidMutationId(req.requiresMutationId);
    }
    const idSeed = req.idSeed ?? req.mutationId;
    const requestHash = computeDocumentRequestHash({
      method: "applyOp",
      kind,
      id: req.id,
      op: req.op,
      idSeed,
      label: req.label ?? "",
      groupId: req.groupId ?? "",
      allowIndependent: req.allowIndependent ?? false,
      requiresMutationId: req.requiresMutationId ?? ""
    });

    const header0 = await this.loadRowHeader(kind, req.id);
    if (!header0 || !(await this.mayEditRow(header0, req.userId))) {
      throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
    }
    this.checkScope(req.scope, header0);
    const replayedBefore = await this.checkIdempotentReplay(
      kind,
      header0.id,
      req.mutationId,
      requestHash
    );
    if (replayedBefore) {
      return replayedBefore;
    }

    const txResult = await this.withMutationLock(kind, header0.id, async () => {
      const maxAttempts = req.allowIndependent === true ? 3 : 1;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const initialRow = await this.persistence.loadRow(kind, header0.id);
        if (!initialRow || !(await this.mayEditRow(initialRow, req.userId))) {
          throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
        }
        this.checkScope(req.scope, initialRow);
        const replayed = await this.checkIdempotentReplay(
          kind,
          initialRow.id,
          req.mutationId,
          requestHash
        );
        if (replayed) {
          return { kind: "replayed" as const, outcome: replayed };
        }

        if (req.requiresMutationId !== undefined) {
          const dep = await this.persistence.findMutation(
            kind,
            initialRow.id,
            req.requiresMutationId
          );
          if (!dep) {
            throw new DocumentConflictError(
              "dependency_failed",
              `Required mutation "${req.requiresMutationId}" has not been committed`,
              {
                currentRevision: initialRow.revision,
                currentUpdatedAt: initialRow.updatedAt,
                details: { requiresMutationId: req.requiresMutationId }
              }
            );
          }
        }

        let transition: DocumentCoreTransitionResult;
        let rebasedFrom: number | undefined;
        if (initialRow.revision !== req.expectedRevision) {
          if (
            req.allowIndependent === true &&
            this.evaluator?.supportsKind(kind) &&
            this.evaluator.tryRebaseIndependentOp
          ) {
            const since = await this.persistence.listRevisionDeltasSince(
              kind,
              initialRow.id,
              req.expectedRevision
            );
            if (since.fullReloadRequired) {
              throw new DocumentConflictError(
                "revision_conflict",
                `Expected revision ${req.expectedRevision}, current revision is ${initialRow.revision}`,
                {
                  currentRevision: initialRow.revision,
                  currentUpdatedAt: initialRow.updatedAt
                }
              );
            }
            const rebased = await this.evaluator.tryRebaseIndependentOp({
              kind,
              document: initialRow.document,
              op: req.op,
              idSeed,
              batchOpIndex: 0,
              nodeTypeContracts: req.nodeTypeContracts,
              allowIndependent: true,
              baseRevision: req.expectedRevision,
              currentRevision: initialRow.revision,
              interveningDeltas: since.deltas
            });
            if (!rebased) {
              throw new DocumentConflictError(
                "revision_conflict",
                `Expected revision ${req.expectedRevision}, current revision is ${initialRow.revision}`,
                {
                  currentRevision: initialRow.revision,
                  currentUpdatedAt: initialRow.updatedAt
                }
              );
            }
            transition = rebased;
            rebasedFrom = req.expectedRevision;
          } else {
            throw new DocumentConflictError(
              "revision_conflict",
              `Expected revision ${req.expectedRevision}, current revision is ${initialRow.revision}`,
              {
                currentRevision: initialRow.revision,
                currentUpdatedAt: initialRow.updatedAt
              }
            );
          }
        } else {
          transition = await this.evaluateOp(kind, initialRow, req, idSeed);
        }

        if (!transition.ok) {
          throwEvaluatorFailure(transition);
        }
        if (!transition.changed) {
          const history = await this.persistence.getHistorySummary(
            kind,
            initialRow.id
          );
          return {
            kind: "replayed" as const,
            outcome: {
              kind,
              id: initialRow.id,
              baseRevision: initialRow.revision,
              revision: initialRow.revision,
              ...(rebasedFrom !== undefined && { rebasedFrom }),
              updatedAt: initialRow.updatedAt,
              history,
              ...(transition.idMap !== undefined && { idMap: transition.idMap }),
              replayed: false
            }
          };
        }

        const deltaEnv = this.prepareDeltaEnvelope(transition.delta);
        const baseCommitArgs: CommitLiveMutationArgs = {
          kind,
          id: initialRow.id,
          ownerUserId: initialRow.userId,
          actorUserId: req.userId,
          actorInstance: req.editingInstance ?? "",
          transitionType: "apply",
          baseRevision: initialRow.revision,
          rebasedFrom,
          mutationId: req.mutationId,
          requestHash,
          nextDocument: transition.nextDocument,
          nextDocumentJson: transition.nextDocumentJson,
          fileBytes: transition.fileBytes,
          delta: deltaEnv.outcomeDelta,
          deltaOmitted: deltaEnv.deltaOmitted,
          deltaBytes: deltaEnv.deltaBytes,
          replayDeltaOmitted: deltaEnv.replayDeltaOmitted,
          idMap: transition.idMap,
          undoEntry: {
            payloadFormat: transition.payloadFormat,
            forwardPayload: transition.forwardPayload,
            inversePayload: transition.inversePayload,
            label: req.label ?? "",
            groupId: req.groupId,
            composeForward: this.evaluator?.composeForwardPayload
              ? (earlierForwardPayload, earlierInversePayload) =>
                  this.evaluator!.composeForwardPayload!({
                    kind,
                    payloadFormat: transition.payloadFormat,
                    earlierForwardPayload,
                    ...(earlierInversePayload !== undefined && {
                      earlierInversePayload
                    }),
                    nextForwardPayload: transition.forwardPayload,
                    intermediateDocument: initialRow.document,
                    nextDocument: transition.nextDocument
                  })
              : undefined,
            composeInverse: this.evaluator?.composeInversePayload
              ? (earlierInversePayload) =>
                  this.evaluator!.composeInversePayload!({
                    kind,
                    payloadFormat: transition.payloadFormat,
                    earlierInversePayload,
                    nextInversePayload: transition.inversePayload,
                    intermediateDocument: initialRow.document,
                    afterDocument: transition.nextDocument
                  })
              : undefined
          }
        };

        // Stage blobs, pin hashes (acquiring+releasing undo-blob lock), and write files
        // strictly outside `withTransaction` so SQLite transactions remain DB-only and
        // cannot AB-BA deadlock with `gcUnreferencedUndoBlobs`.
        const prepared = await this.prepareMutationOutsideTx(baseCommitArgs);
        const effectiveNextDoc = prepared
          ? prepared.nextDocument
          : transition.nextDocument;
        const effectiveNextJson = prepared
          ? prepared.nextDocumentJson
          : transition.nextDocumentJson;

        let attemptResult:
          | { kind: "replayed"; outcome: DocumentMutationOutcome }
          | { kind: "retry" }
          | {
              kind: "committed";
              outcome: DocumentMutationOutcome;
              committed: CommitLiveMutationResult;
              nextDocument: unknown;
              refs?: readonly string[];
            };
        try {
          attemptResult = await this.runInTransaction(async () => {
            await this.lockRow(kind, initialRow.id);
            await this.lockEpochs(kind, initialRow);

            const replayedInTx = await this.checkIdempotentReplay(
              kind,
              initialRow.id,
              req.mutationId,
              requestHash
            );
            if (replayedInTx) {
              return { kind: "replayed" as const, outcome: replayedInTx };
            }

            const now = await this.loadRowHeader(kind, initialRow.id);
            if (!now || !(await this.mayEditRow(now, req.userId))) {
              throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
            }
            this.checkScope(req.scope, now);
            if (now.projectId !== initialRow.projectId) {
              throw new DocumentConflictError(
                "revision_conflict",
                "Document project changed concurrently",
                { currentRevision: now.revision, currentUpdatedAt: now.updatedAt }
              );
            }

            if (req.requiresMutationId !== undefined) {
              const dep = await this.persistence.findMutation(
                kind,
                now.id,
                req.requiresMutationId
              );
              if (!dep) {
                throw new DocumentConflictError(
                  "dependency_failed",
                  `Required mutation "${req.requiresMutationId}" has not been committed`,
                  {
                    currentRevision: now.revision,
                    currentUpdatedAt: now.updatedAt,
                    details: { requiresMutationId: req.requiresMutationId }
                  }
                );
              }
            }

            if (now.revision !== initialRow.revision) {
              if (req.allowIndependent === true && attempt + 1 < maxAttempts) {
                return { kind: "retry" as const };
              }
              throw new DocumentConflictError(
                "revision_conflict",
                `Expected revision ${req.expectedRevision}, current revision is ${now.revision}`,
                { currentRevision: now.revision, currentUpdatedAt: now.updatedAt }
              );
            }

            const attach = await this.runCheckSaveAttach({
              kind,
              row: now,
              userId: req.userId,
              nextDocument: effectiveNextDoc,
              nextDocumentJson: effectiveNextJson
            });
            await this.runAdmitRefs(kind, now.id, attach.toAdmit);

            const commitArgs: CommitLiveMutationArgs = prepared
              ? {
                  ...baseCommitArgs,
                  nextDocument: effectiveNextDoc,
                  nextDocumentJson: effectiveNextJson,
                  prepared: prepared.token
                }
              : {
                  ...baseCommitArgs,
                  nextDocument: effectiveNextDoc,
                  nextDocumentJson: effectiveNextJson
                };
            const committed = await this.persistence.commitMutation(commitArgs);

            const outcome: DocumentMutationOutcome = {
              kind,
              id: now.id,
              baseRevision: now.revision,
              revision: committed.revision,
              ...(rebasedFrom !== undefined && { rebasedFrom }),
              updatedAt: committed.updatedAt,
              ...(deltaEnv.outcomeDelta !== undefined && {
                delta: deltaEnv.outcomeDelta
              }),
              ...(deltaEnv.deltaOmitted && { deltaOmitted: true }),
              history: committed.history,
              ...(transition.idMap !== undefined && { idMap: transition.idMap }),
              replayed: false
            };

            return {
              kind: "committed" as const,
              outcome,
              committed,
              nextDocument: effectiveNextDoc,
              refs: attach.refs
            };
          });
        } catch (error) {
          await prepared?.rollback();
          throw error;
        }

        if (attemptResult.kind === "retry") {
          await prepared?.rollback();
          continue;
        }
        if (attemptResult.kind === "replayed") {
          await prepared?.rollback();
          return attemptResult;
        }
        await prepared?.commit(attemptResult.committed);
        return {
          kind: "committed" as const,
          outcome: attemptResult.outcome,
          row: attemptResult.committed.updatedRow,
          nextDocument: attemptResult.nextDocument,
          refs: attemptResult.refs
        };
      }
      throw new DocumentConflictError(
        "revision_conflict",
        `Expected revision ${req.expectedRevision}; concurrent edits prevented rebase`
      );
    });

    if (txResult.kind === "replayed") {
      return txResult.outcome;
    }

    await this.runPostCommitSideEffects({
      kind,
      row: txResult.row,
      nextDocument: txResult.nextDocument,
      refs: txResult.refs,
      changeEvent: {
        kind,
        id: txResult.outcome.id,
        baseRevision: txResult.outcome.baseRevision,
        revision: txResult.outcome.revision,
        transitionType: "apply",
        mutationId: req.mutationId,
        writerInstance: req.editingInstance,
        ...(txResult.outcome.delta !== undefined && { delta: txResult.outcome.delta }),
        ...(txResult.outcome.deltaOmitted && { deltaOmitted: true }),
        history: txResult.outcome.history
      }
    });

    return txResult.outcome;
  }

  async applyBatch(req: ApplyDocumentBatchRequest): Promise<DocumentMutationOutcome> {
    const kind = this.normalizeKind(req.kind);
    assertValidMutationId(req.mutationId);
    assertValidIdSeed(req.idSeed);
    if (!Array.isArray(req.ops) || req.ops.length < 1 || req.ops.length > DOCUMENT_MAX_BATCH_OPS) {
      throw new DocumentValidationError(
        `applyBatch requires between 1 and ${DOCUMENT_MAX_BATCH_OPS} operations`
      );
    }
    const idSeed = req.idSeed ?? req.mutationId;
    const requestHash = computeDocumentRequestHash({
      method: "applyBatch",
      kind,
      id: req.id,
      ops: req.ops,
      idSeed,
      label: req.label ?? "",
      groupId: req.groupId ?? ""
    });

    const header0 = await this.loadRowHeader(kind, req.id);
    if (!header0 || !(await this.mayEditRow(header0, req.userId))) {
      throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
    }
    this.checkScope(req.scope, header0);
    const replayedBefore = await this.checkIdempotentReplay(
      kind,
      header0.id,
      req.mutationId,
      requestHash
    );
    if (replayedBefore) {
      return replayedBefore;
    }

    const txResult = await this.withMutationLock(kind, header0.id, async () => {
      const initialRow = await this.persistence.loadRow(kind, header0.id);
      if (!initialRow || !(await this.mayEditRow(initialRow, req.userId))) {
        throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
      }
      this.checkScope(req.scope, initialRow);
      const replayed = await this.checkIdempotentReplay(
        kind,
        initialRow.id,
        req.mutationId,
        requestHash
      );
      if (replayed) {
        return { kind: "replayed" as const, outcome: replayed };
      }
      if (initialRow.revision !== req.expectedRevision) {
        throw new DocumentConflictError(
          "revision_conflict",
          `Expected revision ${req.expectedRevision}, current revision is ${initialRow.revision}`,
          {
            currentRevision: initialRow.revision,
            currentUpdatedAt: initialRow.updatedAt
          }
        );
      }

      const transition = await this.evaluateBatch(kind, initialRow, req, idSeed);
      if (!transition.ok) {
        throwEvaluatorFailure(transition);
      }
      if (!transition.changed) {
        const history = await this.persistence.getHistorySummary(
          kind,
          initialRow.id
        );
        return {
          kind: "replayed" as const,
          outcome: {
            kind,
            id: initialRow.id,
            baseRevision: initialRow.revision,
            revision: initialRow.revision,
            updatedAt: initialRow.updatedAt,
            history,
            ...(transition.idMap !== undefined && { idMap: transition.idMap }),
            replayed: false
          }
        };
      }

      const deltaEnv = this.prepareDeltaEnvelope(transition.delta);
      const baseCommitArgs: CommitLiveMutationArgs = {
        kind,
        id: initialRow.id,
        ownerUserId: initialRow.userId,
        actorUserId: req.userId,
        actorInstance: req.editingInstance ?? "",
        transitionType: "apply",
        baseRevision: initialRow.revision,
        mutationId: req.mutationId,
        requestHash,
        nextDocument: transition.nextDocument,
        nextDocumentJson: transition.nextDocumentJson,
        fileBytes: transition.fileBytes,
        delta: deltaEnv.outcomeDelta,
        deltaOmitted: deltaEnv.deltaOmitted,
        deltaBytes: deltaEnv.deltaBytes,
        replayDeltaOmitted: deltaEnv.replayDeltaOmitted,
        idMap: transition.idMap,
        undoEntry: {
          payloadFormat: transition.payloadFormat,
          forwardPayload: transition.forwardPayload,
          inversePayload: transition.inversePayload,
          label: req.label ?? "",
          groupId: req.groupId,
          composeForward: this.evaluator?.composeForwardPayload
            ? (earlierForwardPayload, earlierInversePayload) =>
                this.evaluator!.composeForwardPayload!({
                  kind,
                  payloadFormat: transition.payloadFormat,
                  earlierForwardPayload,
                  ...(earlierInversePayload !== undefined && {
                    earlierInversePayload
                  }),
                  nextForwardPayload: transition.forwardPayload,
                  intermediateDocument: initialRow.document,
                  nextDocument: transition.nextDocument
                })
            : undefined,
          composeInverse: this.evaluator?.composeInversePayload
            ? (earlierInversePayload) =>
                this.evaluator!.composeInversePayload!({
                  kind,
                  payloadFormat: transition.payloadFormat,
                  earlierInversePayload,
                  nextInversePayload: transition.inversePayload,
                  intermediateDocument: initialRow.document,
                  afterDocument: transition.nextDocument
                })
            : undefined
        }
      };

      const prepared = await this.prepareMutationOutsideTx(baseCommitArgs);
      const effectiveNextDoc = prepared
        ? prepared.nextDocument
        : transition.nextDocument;
      const effectiveNextJson = prepared
        ? prepared.nextDocumentJson
        : transition.nextDocumentJson;

      let result:
        | { kind: "replayed"; outcome: DocumentMutationOutcome }
        | {
            kind: "committed";
            outcome: DocumentMutationOutcome;
            committed: CommitLiveMutationResult;
            nextDocument: unknown;
            refs?: readonly string[];
          };
      try {
        result = await this.runInTransaction(async () => {
          await this.lockRow(kind, initialRow.id);
          await this.lockEpochs(kind, initialRow);

          const replayedInTx = await this.checkIdempotentReplay(
            kind,
            initialRow.id,
            req.mutationId,
            requestHash
          );
          if (replayedInTx) {
            return { kind: "replayed" as const, outcome: replayedInTx };
          }

          const now = await this.loadRowHeader(kind, initialRow.id);
          if (!now || !(await this.mayEditRow(now, req.userId))) {
            throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
          }
          this.checkScope(req.scope, now);
          if (
            now.projectId !== initialRow.projectId ||
            now.revision !== req.expectedRevision
          ) {
            throw new DocumentConflictError(
              "revision_conflict",
              `Expected revision ${req.expectedRevision}, current revision is ${now.revision}`,
              { currentRevision: now.revision, currentUpdatedAt: now.updatedAt }
            );
          }

          const attach = await this.runCheckSaveAttach({
            kind,
            row: now,
            userId: req.userId,
            nextDocument: effectiveNextDoc,
            nextDocumentJson: effectiveNextJson
          });
          await this.runAdmitRefs(kind, now.id, attach.toAdmit);

          const commitArgs: CommitLiveMutationArgs = prepared
            ? {
                ...baseCommitArgs,
                nextDocument: effectiveNextDoc,
                nextDocumentJson: effectiveNextJson,
                prepared: prepared.token
              }
            : {
                ...baseCommitArgs,
                nextDocument: effectiveNextDoc,
                nextDocumentJson: effectiveNextJson
              };
          const committed = await this.persistence.commitMutation(commitArgs);

          const outcome: DocumentMutationOutcome = {
            kind,
            id: now.id,
            baseRevision: now.revision,
            revision: committed.revision,
            updatedAt: committed.updatedAt,
            ...(deltaEnv.outcomeDelta !== undefined && {
              delta: deltaEnv.outcomeDelta
            }),
            ...(deltaEnv.deltaOmitted && { deltaOmitted: true }),
            history: committed.history,
            ...(transition.idMap !== undefined && { idMap: transition.idMap }),
            replayed: false
          };

          return {
            kind: "committed" as const,
            outcome,
            committed,
            nextDocument: effectiveNextDoc,
            refs: attach.refs
          };
        });
      } catch (error) {
        await prepared?.rollback();
        throw error;
      }

      if (result.kind === "replayed") {
        await prepared?.rollback();
        return result;
      }
      await prepared?.commit(result.committed);
      return {
        kind: "committed" as const,
        outcome: result.outcome,
        row: result.committed.updatedRow,
        nextDocument: result.nextDocument,
        refs: result.refs
      };
    });

    if (txResult.kind === "replayed") {
      return txResult.outcome;
    }

    await this.runPostCommitSideEffects({
      kind,
      row: txResult.row,
      nextDocument: txResult.nextDocument,
      refs: txResult.refs,
      changeEvent: {
        kind,
        id: txResult.outcome.id,
        baseRevision: txResult.outcome.baseRevision,
        revision: txResult.outcome.revision,
        transitionType: "apply",
        mutationId: req.mutationId,
        writerInstance: req.editingInstance,
        ...(txResult.outcome.delta !== undefined && { delta: txResult.outcome.delta }),
        ...(txResult.outcome.deltaOmitted && { deltaOmitted: true }),
        history: txResult.outcome.history
      }
    });

    return txResult.outcome;
  }

  async commitPatch(req: CommitDocumentPatchRequest): Promise<DocumentMutationOutcome> {
    const kind = this.normalizeKind(req.kind);
    assertValidMutationId(req.mutationId);
    if (req.payloadFormat !== "patch" && req.payloadFormat !== "snapshot_ref") {
      throw new DocumentValidationError(
        `commitPatch payloadFormat must be "patch" or "snapshot_ref" (got "${String(req.payloadFormat)}")`
      );
    }
    const requestHash = computeDocumentRequestHash({
      method: "commitPatch",
      kind,
      id: req.id,
      payloadFormat: req.payloadFormat,
      nextDocumentJson: req.nextDocumentJson ?? null,
      fileBytes: req.fileBytes ?? null,
      forwardPayload: req.forwardPayload,
      inversePayload: req.inversePayload,
      label: req.label ?? "",
      groupId: req.groupId ?? ""
    });

    const header0 = await this.loadRowHeader(kind, req.id);
    if (!header0 || !(await this.mayEditRow(header0, req.userId))) {
      throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
    }
    this.checkScope(req.scope, header0);
    const replayedBefore = await this.checkIdempotentReplay(
      kind,
      header0.id,
      req.mutationId,
      requestHash
    );
    if (replayedBefore) {
      return replayedBefore;
    }

    const txResult = await this.withMutationLock(kind, header0.id, async () => {
      const initialRow = await this.persistence.loadRow(kind, header0.id);
      if (!initialRow || !(await this.mayEditRow(initialRow, req.userId))) {
        throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
      }
      this.checkScope(req.scope, initialRow);
      const replayed = await this.checkIdempotentReplay(
        kind,
        initialRow.id,
        req.mutationId,
        requestHash
      );
      if (replayed) {
        return { kind: "replayed" as const, outcome: replayed };
      }
      if (initialRow.revision !== req.expectedRevision) {
        throw new DocumentConflictError(
          "revision_conflict",
          `Expected revision ${req.expectedRevision}, current revision is ${initialRow.revision}`,
          {
            currentRevision: initialRow.revision,
            currentUpdatedAt: initialRow.updatedAt
          }
        );
      }

      const reducer = this.reducers?.get(kind);
      if (!reducer?.validatePatch) {
        throw new DocumentUnsupportedError(
          `commitPatch with payloadFormat "${req.payloadFormat}" is not supported for document kind "${kind}"`
        );
      }
      const validated = await reducer.validatePatch({
        document: initialRow.document,
        request: req,
        userId: initialRow.userId,
        projectId: initialRow.projectId
      });
      if (!validated.ok) {
        throw new DocumentValidationError(validated.message);
      }
      const nextDocument: unknown = validated.nextDocument;
      const nextDocumentJson: string = validated.nextDocumentJson;
      const forwardPayload = validated.forwardPayload ?? req.forwardPayload;
      const inversePayload = validated.inversePayload ?? req.inversePayload;

      const deltaEnv = this.prepareDeltaEnvelope(req.delta);
      const baseCommitArgs: CommitLiveMutationArgs = {
        kind,
        id: initialRow.id,
        ownerUserId: initialRow.userId,
        actorUserId: req.userId,
        actorInstance: req.editingInstance ?? "",
        transitionType: "apply",
        baseRevision: initialRow.revision,
        mutationId: req.mutationId,
        requestHash,
        nextDocument,
        nextDocumentJson,
        fileBytes: req.fileBytes,
        delta: deltaEnv.outcomeDelta,
        deltaOmitted: deltaEnv.deltaOmitted,
        deltaBytes: deltaEnv.deltaBytes,
        replayDeltaOmitted: deltaEnv.replayDeltaOmitted,
        undoEntry: {
          payloadFormat: req.payloadFormat,
          forwardPayload,
          inversePayload,
          label: req.label ?? "",
          groupId: req.groupId
        }
      };

      const prepared = await this.prepareMutationOutsideTx(baseCommitArgs);
      const effectiveNextDoc = prepared ? prepared.nextDocument : nextDocument;
      const effectiveNextJson = prepared
        ? prepared.nextDocumentJson
        : nextDocumentJson;

      let result:
        | { kind: "replayed"; outcome: DocumentMutationOutcome }
        | {
            kind: "committed";
            outcome: DocumentMutationOutcome;
            committed: CommitLiveMutationResult;
            nextDocument: unknown;
            refs?: readonly string[];
          };
      try {
        result = await this.runInTransaction(async () => {
          await this.lockRow(kind, initialRow.id);
          await this.lockEpochs(kind, initialRow);

          const replayedInTx = await this.checkIdempotentReplay(
            kind,
            initialRow.id,
            req.mutationId,
            requestHash
          );
          if (replayedInTx) {
            return { kind: "replayed" as const, outcome: replayedInTx };
          }

          const now = await this.loadRowHeader(kind, initialRow.id);
          if (!now || !(await this.mayEditRow(now, req.userId))) {
            throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
          }
          this.checkScope(req.scope, now);
          if (
            now.projectId !== initialRow.projectId ||
            now.revision !== req.expectedRevision
          ) {
            throw new DocumentConflictError(
              "revision_conflict",
              `Expected revision ${req.expectedRevision}, current revision is ${now.revision}`,
              { currentRevision: now.revision, currentUpdatedAt: now.updatedAt }
            );
          }

          const attach = await this.runCheckSaveAttach({
            kind,
            row: now,
            userId: req.userId,
            nextDocument: effectiveNextDoc,
            nextDocumentJson: effectiveNextJson
          });
          await this.runAdmitRefs(kind, now.id, attach.toAdmit);

          const commitArgs: CommitLiveMutationArgs = prepared
            ? {
                ...baseCommitArgs,
                nextDocument: effectiveNextDoc,
                nextDocumentJson: effectiveNextJson,
                prepared: prepared.token
              }
            : {
                ...baseCommitArgs,
                nextDocument: effectiveNextDoc,
                nextDocumentJson: effectiveNextJson
              };
          const committed = await this.persistence.commitMutation(commitArgs);

          const outcome: DocumentMutationOutcome = {
            kind,
            id: now.id,
            baseRevision: now.revision,
            revision: committed.revision,
            updatedAt: committed.updatedAt,
            ...(deltaEnv.outcomeDelta !== undefined && {
              delta: deltaEnv.outcomeDelta
            }),
            ...(deltaEnv.deltaOmitted && { deltaOmitted: true }),
            history: committed.history,
            replayed: false
          };

          return {
            kind: "committed" as const,
            outcome,
            committed,
            nextDocument: effectiveNextDoc,
            refs: attach.refs
          };
        });
      } catch (error) {
        await prepared?.rollback();
        throw error;
      }

      if (result.kind === "replayed") {
        await prepared?.rollback();
        return result;
      }
      await prepared?.commit(result.committed);
      return {
        kind: "committed" as const,
        outcome: result.outcome,
        row: result.committed.updatedRow,
        nextDocument: result.nextDocument,
        refs: result.refs
      };
    });

    if (txResult.kind === "replayed") {
      return txResult.outcome;
    }

    await this.runPostCommitSideEffects({
      kind,
      row: txResult.row,
      nextDocument: txResult.nextDocument,
      refs: txResult.refs,
      changeEvent: {
        kind,
        id: txResult.outcome.id,
        baseRevision: txResult.outcome.baseRevision,
        revision: txResult.outcome.revision,
        transitionType: "apply",
        mutationId: req.mutationId,
        writerInstance: req.editingInstance,
        ...(txResult.outcome.delta !== undefined && { delta: txResult.outcome.delta }),
        ...(txResult.outcome.deltaOmitted && { deltaOmitted: true }),
        history: txResult.outcome.history
      }
    });

    return txResult.outcome;
  }

  async undo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome> {
    return this.runUndoOrRedo("undo", req);
  }

  async redo(req: DocumentUndoRequest): Promise<DocumentMutationOutcome> {
    return this.runUndoOrRedo("redo", req);
  }

  private async runUndoOrRedo(
    direction: "undo" | "redo",
    req: DocumentUndoRequest
  ): Promise<DocumentMutationOutcome> {
    const kind = this.normalizeKind(req.kind);
    assertValidMutationId(req.mutationId);
    if (req.targetMutationId !== undefined) {
      assertValidMutationId(req.targetMutationId);
    }
    const requestHash = computeDocumentRequestHash({
      method: direction,
      kind,
      id: req.id,
      targetSeq: req.targetSeq ?? null,
      targetMutationId: req.targetMutationId ?? null,
      allowCrossUserUndo: req.allowCrossUserUndo ?? false
    });

    const header0 = await this.loadRowHeader(kind, req.id);
    if (!header0 || !(await this.mayEditRow(header0, req.userId))) {
      throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
    }
    this.checkScope(req.scope, header0);
    const replayedBefore = await this.checkIdempotentReplay(
      kind,
      header0.id,
      req.mutationId,
      requestHash
    );
    if (replayedBefore) {
      return replayedBefore;
    }

    const txResult = await this.withMutationLock(kind, header0.id, async () => {
      const initialRow = await this.persistence.loadRow(kind, header0.id);
      if (!initialRow || !(await this.mayEditRow(initialRow, req.userId))) {
        throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
      }
      this.checkScope(req.scope, initialRow);
      const replayed = await this.checkIdempotentReplay(
        kind,
        initialRow.id,
        req.mutationId,
        requestHash
      );
      if (replayed) {
        return { kind: "replayed" as const, outcome: replayed };
      }
      if (initialRow.revision !== req.expectedRevision) {
        throw new DocumentConflictError(
          "revision_conflict",
          `Expected revision ${req.expectedRevision}, current revision is ${initialRow.revision}`,
          {
            currentRevision: initialRow.revision,
            currentUpdatedAt: initialRow.updatedAt
          }
        );
      }

      const initialEntry =
        direction === "undo"
          ? await this.persistence.getTopUndoEntry(kind, initialRow.id)
          : await this.persistence.getTopRedoEntry(kind, initialRow.id);

      if (!initialEntry) {
        if (req.targetSeq !== undefined || req.targetMutationId !== undefined) {
          throw new DocumentConflictError(
            "undo_target_changed",
            `No ${direction} entry matches the requested target`,
            {
              currentRevision: initialRow.revision,
              currentUpdatedAt: initialRow.updatedAt
            }
          );
        }
        throw new DocumentValidationError(`Nothing to ${direction}`);
      }

      if (
        (req.targetSeq !== undefined && initialEntry.seq !== req.targetSeq) ||
        (req.targetMutationId !== undefined &&
          initialEntry.mutationId !== req.targetMutationId)
      ) {
        throw new DocumentConflictError(
          "undo_target_changed",
          `Top ${direction} entry changed before request landed`,
          {
            currentRevision: initialRow.revision,
            currentUpdatedAt: initialRow.updatedAt,
            details: {
              expectedTargetSeq: req.targetSeq,
              actualSeq: initialEntry.seq,
              expectedTargetMutationId: req.targetMutationId,
              actualMutationId: initialEntry.mutationId
            }
          }
        );
      }

      if (
        direction === "undo" &&
        initialEntry.actorUserId !== req.userId &&
        req.allowCrossUserUndo !== true
      ) {
        throw new DocumentConflictError(
          "cross_user_undo_confirmation_required",
          "Top undo entry was authored by another collaborator; explicit confirmation is required",
          {
            currentRevision: initialRow.revision,
            currentUpdatedAt: initialRow.updatedAt,
            details: {
              actorUserId: initialEntry.actorUserId,
              topUndoSeq: initialEntry.seq,
              topUndoMutationId: initialEntry.mutationId
            }
          }
        );
      }

      const payload =
        direction === "undo"
          ? initialEntry.inversePayload
          : initialEntry.forwardPayload;
      const applied = await this.evaluateUndoPayload(
        kind,
        initialRow,
        initialEntry.payloadFormat,
        payload
      );
      if (!applied.ok) {
        throwEvaluatorFailure(applied);
      }

      const deltaEnv = applied.deltaOmitted
        ? {
            outcomeDelta: undefined,
            deltaOmitted: true,
            deltaBytes: 0,
            replayDeltaOmitted: true
          }
        : this.prepareDeltaEnvelope(applied.delta);
      const baseCommitArgs: CommitLiveMutationArgs = {
        kind,
        id: initialRow.id,
        ownerUserId: initialRow.userId,
        actorUserId: req.userId,
        actorInstance: req.editingInstance ?? "",
        transitionType: direction,
        baseRevision: initialRow.revision,
        mutationId: req.mutationId,
        requestHash,
        nextDocument: applied.nextDocument,
        nextDocumentJson: applied.nextDocumentJson,
        fileBytes: applied.fileBytes,
        delta: deltaEnv.outcomeDelta,
        deltaOmitted: deltaEnv.deltaOmitted,
        deltaBytes: deltaEnv.deltaBytes,
        replayDeltaOmitted: deltaEnv.replayDeltaOmitted,
        flipUndoEntrySeq: initialEntry.seq
      };

      const prepared = await this.prepareMutationOutsideTx(baseCommitArgs);
      const effectiveNextDoc = prepared
        ? prepared.nextDocument
        : applied.nextDocument;
      const effectiveNextJson = prepared
        ? prepared.nextDocumentJson
        : applied.nextDocumentJson;

      let result:
        | { kind: "replayed"; outcome: DocumentMutationOutcome }
        | {
            kind: "committed";
            outcome: DocumentMutationOutcome;
            committed: CommitLiveMutationResult;
            nextDocument: unknown;
            refs?: readonly string[];
          };
      try {
        result = await this.runInTransaction(async () => {
          await this.lockRow(kind, initialRow.id);
          await this.lockEpochs(kind, initialRow);

          const replayedInTx = await this.checkIdempotentReplay(
            kind,
            initialRow.id,
            req.mutationId,
            requestHash
          );
          if (replayedInTx) {
            return { kind: "replayed" as const, outcome: replayedInTx };
          }

          const now = await this.loadRowHeader(kind, initialRow.id);
          if (!now || !(await this.mayEditRow(now, req.userId))) {
            throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
          }
          this.checkScope(req.scope, now);
          if (
            now.projectId !== initialRow.projectId ||
            now.revision !== req.expectedRevision
          ) {
            throw new DocumentConflictError(
              "revision_conflict",
              `Expected revision ${req.expectedRevision}, current revision is ${now.revision}`,
              { currentRevision: now.revision, currentUpdatedAt: now.updatedAt }
            );
          }

          const entry =
            direction === "undo"
              ? await this.persistence.getTopUndoEntry(kind, now.id)
              : await this.persistence.getTopRedoEntry(kind, now.id);

          if (!entry || entry.seq !== initialEntry.seq) {
            throw new DocumentConflictError(
              "undo_target_changed",
              `Top ${direction} entry changed before request landed`,
              {
                currentRevision: now.revision,
                currentUpdatedAt: now.updatedAt,
                details: {
                  expectedTargetSeq: initialEntry.seq,
                  actualSeq: entry?.seq
                }
              }
            );
          }

          const attach = await this.runCheckSaveAttach({
            kind,
            row: now,
            userId: req.userId,
            nextDocument: effectiveNextDoc,
            nextDocumentJson: effectiveNextJson
          });
          await this.runAdmitRefs(kind, now.id, attach.toAdmit);

          const commitArgs: CommitLiveMutationArgs = prepared
            ? {
                ...baseCommitArgs,
                nextDocument: effectiveNextDoc,
                nextDocumentJson: effectiveNextJson,
                prepared: prepared.token
              }
            : {
                ...baseCommitArgs,
                nextDocument: effectiveNextDoc,
                nextDocumentJson: effectiveNextJson
              };
          const committed = await this.persistence.commitMutation(commitArgs);

          const outcome: DocumentMutationOutcome = {
            kind,
            id: now.id,
            baseRevision: now.revision,
            revision: committed.revision,
            updatedAt: committed.updatedAt,
            ...(deltaEnv.outcomeDelta !== undefined && {
              delta: deltaEnv.outcomeDelta
            }),
            ...(deltaEnv.deltaOmitted && { deltaOmitted: true }),
            history: committed.history,
            replayed: false
          };

          return {
            kind: "committed" as const,
            outcome,
            committed,
            nextDocument: effectiveNextDoc,
            refs: attach.refs
          };
        });
      } catch (error) {
        await prepared?.rollback();
        throw error;
      }

      if (result.kind === "replayed") {
        await prepared?.rollback();
        return result;
      }
      await prepared?.commit(result.committed);
      return {
        kind: "committed" as const,
        outcome: result.outcome,
        row: result.committed.updatedRow,
        nextDocument: result.nextDocument,
        refs: result.refs
      };
    });

    if (txResult.kind === "replayed") {
      return txResult.outcome;
    }

    await this.runPostCommitSideEffects({
      kind,
      row: txResult.row,
      nextDocument: txResult.nextDocument,
      refs: txResult.refs,
      changeEvent: {
        kind,
        id: txResult.outcome.id,
        baseRevision: txResult.outcome.baseRevision,
        revision: txResult.outcome.revision,
        transitionType: direction,
        mutationId: req.mutationId,
        writerInstance: req.editingInstance,
        ...(txResult.outcome.delta !== undefined && { delta: txResult.outcome.delta }),
        ...(txResult.outcome.deltaOmitted && { deltaOmitted: true }),
        history: txResult.outcome.history
      }
    });

    return txResult.outcome;
  }

  // ── Checkpoint, UI Hint, Legacy Save ─────────────────────────────────────

  async checkpoint(
    req: DocumentCheckpointRequest
  ): Promise<DocumentCheckpointOutcome> {
    const kind = this.normalizeKind(req.kind);
    const header0 = await this.loadRowHeader(kind, req.id);
    if (!header0 || !(await this.mayEditRow(header0, req.userId))) {
      throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
    }
    this.checkScope(req.scope, header0);

    return this.withMutationLock(kind, header0.id, async () => {
      const initialRow = await this.persistence.loadRow(kind, header0.id);
      if (!initialRow || !(await this.mayEditRow(initialRow, req.userId))) {
        throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
      }
      this.checkScope(req.scope, initialRow);
      if (
        req.expectedRevision !== undefined &&
        initialRow.revision !== req.expectedRevision
      ) {
        throw new DocumentConflictError(
          "revision_conflict",
          `Checkpoint expected revision ${req.expectedRevision}, current revision is ${initialRow.revision}`,
          {
            currentRevision: initialRow.revision,
            currentUpdatedAt: initialRow.updatedAt
          }
        );
      }

      return this.runInTransaction(async () => {
        await this.lockRow(kind, initialRow.id);
        await this.lockEpochs(kind, initialRow);

        const now = await this.loadRowHeader(kind, initialRow.id);
        if (!now || !(await this.mayEditRow(now, req.userId))) {
          throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
        }
        this.checkScope(req.scope, now);
        if (
          now.projectId !== initialRow.projectId ||
          now.revision !== initialRow.revision ||
          (req.expectedRevision !== undefined &&
            now.revision !== req.expectedRevision)
        ) {
          throw new DocumentConflictError(
            "revision_conflict",
            `Checkpoint expected revision ${req.expectedRevision ?? initialRow.revision}, current revision is ${now.revision}`,
            { currentRevision: now.revision, currentUpdatedAt: now.updatedAt }
          );
        }

        return this.persistence.commitCheckpoint({
          kind,
          id: now.id,
          userId: req.userId,
          expectedRevision: req.expectedRevision,
          name: req.name,
          saveType: req.saveType,
          materializedFileBytes: req.materializedFileBytes,
          materializedFileHash: req.materializedFileHash,
          loadedRow: initialRow
        });
      });
    });
  }

  async emitUiHint(req: DocumentUiHintRequest): Promise<void> {
    const kind = this.normalizeKind(req.kind);
    const row = await this.persistence.loadRow(kind, req.id);
    if (!row || !(await this.canReadRow(row, req.userId))) {
      throw new DocumentNotFoundError(`Document ${kind}:${req.id} not found`);
    }
    this.checkScope(req.scope, row);
    await this.hooks.publishUiHint?.({
      kind,
      id: row.id,
      hintType: req.hintType,
      payload: req.payload,
      writerInstance: req.editingInstance
    });
  }

  async saveLegacy<K extends RefDocumentKind = RefDocumentKind>(
    req: SaveDocumentRequest<K>
  ): Promise<SaveDocumentResult<K>> {
    if (this.saveLegacyImpl) {
      return this.saveLegacyImpl(req);
    }
    try {
      return await saveDocument(req);
    } catch (error) {
      if (error instanceof DocumentBackendError) {
        throw error;
      }
      throw error;
    }
  }
}
