/**
 * The results of recent document saves that named a mutation id. See
 * schema/document-mutations.ts.
 *
 * A save whose reply was lost is delivered again with the same mutation id.
 * The row found here proves that it was committed, so the second delivery
 * gets the stored result and writes nothing.
 *
 * On a daemon-backed SQLite database (`isDaemonDb()`), raw SQL against
 * `document_mutations` is denied by the daemon authorizer (N16), so all four
 * operations route through the daemon's guarded `mutations.*` RPCs (forwarding
 * the active `txId` when inside a transaction lease).
 */

import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { createTimeOrderedUuid } from "./base-model.js";
import { callDaemonInTx, getPortableDb, isDaemonDb } from "./db-runtime.js";
import type { DocumentFileLocation } from "./document-file-sync.js";
import { documentMutations } from "./schema/document-mutations.js";
import { documentUndoEntries } from "./schema/document-undo-entries.js";
import { documentRevisionDeltas } from "./schema/document-revision-deltas.js";

/** How many legacy save results a document keeps. */
export const DOCUMENT_MUTATION_LIMIT = 32;
/** How many live mutation replay results a document keeps. */
export const LIVE_DOCUMENT_MUTATION_LIMIT = 128;
/** How long a result is kept. */
export const DOCUMENT_MUTATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Listener notified after live undo entries are removed or replaced so hosts can schedule blob GC. */
export type LiveHistoryRemovedListener = (info: {
  readonly kind: string;
  readonly documentIds: readonly string[];
  readonly userId?: string;
  readonly projectId?: string;
}) => void;

let liveHistoryRemovedListener: LiveHistoryRemovedListener | null = null;
const liveHistoryRemovedListeners = new Set<LiveHistoryRemovedListener>();

/** Register (or clear) the legacy single-slot host callback invoked when live history rows are deleted. */
export function setLiveHistoryRemovedListener(
  listener: LiveHistoryRemovedListener | null
): void {
  liveHistoryRemovedListener = listener;
}

/** Subscribe a host callback invoked when live history rows are deleted. Returns an unsubscribe function. */
export function addLiveHistoryRemovedListener(
  listener: LiveHistoryRemovedListener
): () => void {
  liveHistoryRemovedListeners.add(listener);
  return () => {
    liveHistoryRemovedListeners.delete(listener);
  };
}

/** Notify registered host callbacks that undo entries may have been orphaned. */
export function notifyLiveHistoryRemoved(info: {
  readonly kind: string;
  readonly documentIds: readonly string[];
  readonly userId?: string;
  readonly projectId?: string;
}): void {
  if (info.documentIds.length === 0) {
    return;
  }
  liveHistoryRemovedListener?.(info);
  for (const listener of [...liveHistoryRemovedListeners]) {
    listener(info);
  }
}

/** The stored result of one save. */
export interface DocumentMutationResult {
  updatedAt: string;
  /** 0 for a kind that records no schema version. */
  schemaVersion: number;
  /** The file a save that moved the document left in its source project. */
  leftFile?: DocumentFileLocation | null;
  /** True when this record was written by a live mutation rather than a legacy save. */
  isLive?: boolean;
}

function documentKindsFor(kind: string): string[] {
  const canonical = canonicalLiveDocumentKind(kind);
  if (canonical === "image_document") {
    return ["image_document", "sketch"];
  }
  return canonical === kind ? [kind] : [kind, canonical];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDocumentFileLocation(value: unknown): DocumentFileLocation | null {
  if (!isRecord(value)) {
    return null;
  }
  if (typeof value.project_id !== "string" || typeof value.file_path !== "string") {
    return null;
  }
  const location: DocumentFileLocation = {
    project_id: value.project_id,
    file_path: value.file_path
  };
  if (typeof value.file_hash === "string" || value.file_hash === null) {
    location.file_hash = value.file_hash;
  }
  return location;
}

function ofDocument(kind: string, documentId: string) {
  return and(
    eq(documentMutations.kind, kind),
    eq(documentMutations.document_id, documentId)
  );
}

function expiryOf(now: Date): string {
  return new Date(now.getTime() - DOCUMENT_MUTATION_MAX_AGE_MS).toISOString();
}

export const DocumentMutations = {
  /** The result of the save `mutationId` of this document, if it committed. */
  async find(
    kind: string,
    documentId: string,
    mutationId: string
  ): Promise<DocumentMutationResult | null> {
    if (isDaemonDb()) {
      const reply = await callDaemonInTx("mutations.find", {
        kind,
        documentId,
        mutationId
      });
      const body = isRecord(reply.result) ? reply.result : {};
      if (body.found !== true) {
        return null;
      }
      const leftFile = parseDocumentFileLocation(body.leftFile);
      return {
        updatedAt: typeof body.updatedAt === "string" ? body.updatedAt : "",
        schemaVersion:
          typeof body.schemaVersion === "number" ? body.schemaVersion : 0,
        leftFile
      };
    }
    const [row] = await getPortableDb()
      .select()
      .from(documentMutations)
      .where(
        and(
          ofDocument(kind, documentId),
          eq(documentMutations.mutation_id, mutationId)
        )
      )
      .limit(1);
    if (!row) return null;
    const isLive = row.request_hash !== null || row.outcome_json !== null;
    return {
      updatedAt: row.result_updated_at,
      schemaVersion: row.schema_version,
      leftFile:
        row.left_file_json === null
          ? null
          : (JSON.parse(row.left_file_json) as DocumentFileLocation),
      ...(isLive && { isLive: true })
    };
  },

  /** Record the result of a save. Call it in the transaction of the save. */
  async record(
    kind: string,
    documentId: string,
    mutationId: string,
    result: DocumentMutationResult,
    now: Date = new Date()
  ): Promise<void> {
    if (isDaemonDb()) {
      await callDaemonInTx("mutations.record", {
        kind,
        documentId,
        mutationId,
        updatedAt: result.updatedAt,
        schemaVersion: result.schemaVersion,
        leftFile: result.leftFile ?? null,
        createdAt: now.toISOString()
      });
      return;
    }
    await getPortableDb()
      .insert(documentMutations)
      .values({
        id: createTimeOrderedUuid(),
        kind,
        document_id: documentId,
        mutation_id: mutationId,
        result_updated_at: result.updatedAt,
        schema_version: result.schemaVersion,
        // Saves are strict now, so no save drops a field.
        stripped_json: "[]",
        left_file_json: result.leftFile ? JSON.stringify(result.leftFile) : null,
        created_at: now.toISOString()
      });
  },

  /** Drop the results of a removed document. Its id can be used again. */
  async removeDocument(kind: string, documentId: string): Promise<void> {
    const kinds = documentKindsFor(kind);
    if (isDaemonDb()) {
      for (const k of kinds) {
        await callDaemonInTx("mutations.removeDocument", {
          kind: k,
          documentId
        });
      }
      return;
    }
    await getPortableDb()
      .delete(documentMutations)
      .where(
        and(
          inArray(documentMutations.kind, kinds),
          eq(documentMutations.document_id, documentId)
        )
      );
  },

  /**
   * Drop the results of this document past the newest retention limit:
   * legacy save rows (`request_hash IS NULL AND outcome_json IS NULL`) are
   * pruned to {@link DOCUMENT_MUTATION_LIMIT}, while live replay rows are
   * protected up to {@link LIVE_DOCUMENT_MUTATION_LIMIT}. Expired rows past
   * {@link DOCUMENT_MUTATION_MAX_AGE_MS} are dropped across documents.
   */
  async prune(
    kind: string,
    documentId: string,
    now: Date = new Date()
  ): Promise<void> {
    if (isDaemonDb()) {
      await callDaemonInTx("mutations.prune", {
        kind,
        documentId,
        beforeIso: expiryOf(now),
        limit: LIVE_DOCUMENT_MUTATION_LIMIT
      });
      return;
    }
    const db = getPortableDb();
    await db
      .delete(documentMutations)
      .where(lt(documentMutations.created_at, expiryOf(now)));
    const legacyRows = await db
      .select({ id: documentMutations.id })
      .from(documentMutations)
      .where(
        and(
          ofDocument(kind, documentId),
          isNull(documentMutations.request_hash),
          isNull(documentMutations.outcome_json)
        )
      )
      .orderBy(desc(documentMutations.created_at), desc(documentMutations.id));
    const excessLegacy = legacyRows
      .slice(DOCUMENT_MUTATION_LIMIT)
      .map((row) => row.id);
    if (excessLegacy.length > 0) {
      await db
        .delete(documentMutations)
        .where(inArray(documentMutations.id, excessLegacy));
    }
    const liveRows = await db
      .select({ id: documentMutations.id })
      .from(documentMutations)
      .where(
        and(
          ofDocument(kind, documentId),
          or(
            isNotNull(documentMutations.request_hash),
            isNotNull(documentMutations.outcome_json)
          )
        )
      )
      .orderBy(desc(documentMutations.created_at), desc(documentMutations.id));
    const excessLive = liveRows
      .slice(LIVE_DOCUMENT_MUTATION_LIMIT)
      .map((row) => row.id);
    if (excessLive.length > 0) {
      await db
        .delete(documentMutations)
        .where(inArray(documentMutations.id, excessLive));
    }
  }
};

const ASSET_DOCUMENT_KINDS = ["model3d", "text-document"] as const;

/** Normalize legacy `"sketch"` kind aliases to canonical `"image_document"`. */
export function canonicalLiveDocumentKind(kind: string): string {
  return kind === "sketch" ? "image_document" : kind;
}

/**
 * Remove live undo entries and revision deltas belonging to a deleted document.
 * Call inside the document delete transaction so history never outlives its row.
 */
export async function removeDocumentLiveHistory(
  kind: string,
  documentId: string,
  owner?: { userId?: string; projectId?: string }
): Promise<number> {
  const canonical = canonicalLiveDocumentKind(kind);
  const db = getPortableDb();
  const removedUndo = await db
    .delete(documentUndoEntries)
    .where(
      and(
        eq(documentUndoEntries.kind, canonical),
        eq(documentUndoEntries.document_id, documentId)
      )
    )
    .returning({ id: documentUndoEntries.id });
  await db
    .delete(documentRevisionDeltas)
    .where(
      and(
        eq(documentRevisionDeltas.kind, canonical),
        eq(documentRevisionDeltas.document_id, documentId)
      )
    );
  if (removedUndo.length > 0) {
    notifyLiveHistoryRemoved({
      kind: canonical,
      documentIds: [documentId],
      ...(owner?.userId !== undefined && { userId: owner.userId }),
      ...(owner?.projectId !== undefined && { projectId: owner.projectId })
    });
  }
  return removedUndo.length;
}

/**
 * Remove all three live-state tables (`document_mutations`, `document_undo_entries`,
 * and `document_revision_deltas`) for a deleted document using canonical kinds
 * (and legacy `"sketch"` alias for image documents).
 */
export async function removeDocumentLiveState(
  kind: string,
  documentId: string,
  owner?: { userId?: string; projectId?: string }
): Promise<number> {
  await DocumentMutations.removeDocument(kind, documentId);
  return removeDocumentLiveHistory(kind, documentId, owner);
}

/**
 * Remove live undo entries, revision deltas, and mutation replay records
 * belonging to deleted asset-backed documents (`model3d` and `text-document`).
 */
export async function removeAssetLiveHistory(
  assetIds: string | readonly string[],
  owner?: { userId?: string; projectId?: string }
): Promise<number> {
  const ids = typeof assetIds === "string" ? [assetIds] : assetIds;
  if (ids.length === 0) return 0;
  const db = getPortableDb();
  const removedUndo = await db
    .delete(documentUndoEntries)
    .where(
      and(
        inArray(documentUndoEntries.kind, [...ASSET_DOCUMENT_KINDS]),
        inArray(documentUndoEntries.document_id, [...ids])
      )
    )
    .returning({ id: documentUndoEntries.id });
  await db
    .delete(documentRevisionDeltas)
    .where(
      and(
        inArray(documentRevisionDeltas.kind, [...ASSET_DOCUMENT_KINDS]),
        inArray(documentRevisionDeltas.document_id, [...ids])
      )
    );
  if (isDaemonDb()) {
    for (const id of ids) {
      for (const kind of ASSET_DOCUMENT_KINDS) {
        await DocumentMutations.removeDocument(kind, id);
      }
    }
  } else {
    await db
      .delete(documentMutations)
      .where(
        and(
          inArray(documentMutations.kind, [...ASSET_DOCUMENT_KINDS]),
          inArray(documentMutations.document_id, [...ids])
        )
      );
  }
  if (removedUndo.length > 0) {
    notifyLiveHistoryRemoved({
      kind: "asset",
      documentIds: [...ids],
      ...(owner?.userId !== undefined && { userId: owner.userId }),
      ...(owner?.projectId !== undefined && { projectId: owner.projectId })
    });
  }
  return removedUndo.length;
}

const LEGACY_SAVE_DELTA_RETENTION = 64;

/**
 * Record a legacy content/metadata save inside the caller's guarded write
 * transaction: inserts a `legacy_save` delta row with `delta_omitted = 1`,
 * invalidates incompatible live undo entries atomically, and schedules blob
 * GC notification if any undo entries were removed.
 */
export async function recordLegacySaveInTx(args: {
  readonly kind: string;
  readonly documentId: string;
  readonly ownerUserId: string;
  readonly projectId?: string | null;
  readonly beforeRevision: number;
  readonly nextRevision: number;
  readonly mutationId?: string;
  readonly actorInstance?: string;
  readonly updatedAt: string;
  readonly invalidateUndo?: boolean;
}): Promise<void> {
  if (isDaemonDb()) {
    return;
  }
  const canonical = canonicalLiveDocumentKind(args.kind);
  const db = getPortableDb();
  if (args.invalidateUndo !== false) {
    const removedUndo = await db
      .delete(documentUndoEntries)
      .where(
        and(
          eq(documentUndoEntries.kind, canonical),
          eq(documentUndoEntries.document_id, args.documentId)
        )
      )
      .returning({ id: documentUndoEntries.id });
    if (removedUndo.length > 0) {
      notifyLiveHistoryRemoved({
        kind: canonical,
        documentIds: [args.documentId],
        userId: args.ownerUserId,
        ...(args.projectId !== undefined &&
          args.projectId !== null && { projectId: args.projectId })
      });
    }
  }
  await db
    .insert(documentRevisionDeltas)
    .values({
      kind: canonical,
      document_id: args.documentId,
      user_id: args.ownerUserId,
      revision: args.nextRevision,
      base_revision: args.beforeRevision,
      transition_type: "legacy_save",
      mutation_id: args.mutationId ?? null,
      actor_instance: args.actorInstance ?? "",
      delta_json: null,
      delta_omitted: 1,
      delta_bytes: 0,
      created_at: args.updatedAt
    })
    .onConflictDoNothing();
  const deltaRows = await db
    .select({ revision: documentRevisionDeltas.revision })
    .from(documentRevisionDeltas)
    .where(
      and(
        eq(documentRevisionDeltas.kind, canonical),
        eq(documentRevisionDeltas.document_id, args.documentId)
      )
    )
    .orderBy(desc(documentRevisionDeltas.revision));
  if (deltaRows.length > LEGACY_SAVE_DELTA_RETENTION) {
    const cutoff = deltaRows[LEGACY_SAVE_DELTA_RETENTION - 1]?.revision;
    if (cutoff !== undefined) {
      await db
        .delete(documentRevisionDeltas)
        .where(
          and(
            eq(documentRevisionDeltas.kind, canonical),
            eq(documentRevisionDeltas.document_id, args.documentId),
            sql`${documentRevisionDeltas.revision} < ${cutoff}`
          )
        );
    }
  }
}
