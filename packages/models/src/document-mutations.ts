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

import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { createTimeOrderedUuid } from "./base-model.js";
import { callDaemonInTx, getPortableDb, isDaemonDb } from "./db-runtime.js";
import type { DocumentFileLocation } from "./document-file-sync.js";
import { documentMutations } from "./schema/document-mutations.js";
import { documentUndoEntries } from "./schema/document-undo-entries.js";
import { documentRevisionDeltas } from "./schema/document-revision-deltas.js";

/** How many results a document keeps. */
export const DOCUMENT_MUTATION_LIMIT = 32;
/** How long a result is kept. */
export const DOCUMENT_MUTATION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The stored result of one save. */
export interface DocumentMutationResult {
  updatedAt: string;
  /** 0 for a kind that records no schema version. */
  schemaVersion: number;
  /** The file a save that moved the document left in its source project. */
  leftFile?: DocumentFileLocation | null;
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
    return {
      updatedAt: row.result_updated_at,
      schemaVersion: row.schema_version,
      leftFile:
        row.left_file_json === null
          ? null
          : (JSON.parse(row.left_file_json) as DocumentFileLocation)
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
    if (isDaemonDb()) {
      await callDaemonInTx("mutations.removeDocument", {
        kind,
        documentId
      });
      return;
    }
    await getPortableDb()
      .delete(documentMutations)
      .where(ofDocument(kind, documentId));
  },

  /**
   * Drop the results of this document past the newest
   * {@link DOCUMENT_MUTATION_LIMIT}, and the results of every document that
   * are older than {@link DOCUMENT_MUTATION_MAX_AGE_MS}.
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
        limit: DOCUMENT_MUTATION_LIMIT
      });
      return;
    }
    const db = getPortableDb();
    await db
      .delete(documentMutations)
      .where(lt(documentMutations.created_at, expiryOf(now)));
    const rows = await db
      .select({ id: documentMutations.id })
      .from(documentMutations)
      .where(ofDocument(kind, documentId))
      .orderBy(desc(documentMutations.created_at), desc(documentMutations.id));
    const excess = rows.slice(DOCUMENT_MUTATION_LIMIT).map((row) => row.id);
    if (excess.length > 0) {
      await db
        .delete(documentMutations)
        .where(inArray(documentMutations.id, excess));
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
  documentId: string
): Promise<void> {
  const canonical = canonicalLiveDocumentKind(kind);
  const db = getPortableDb();
  await db
    .delete(documentUndoEntries)
    .where(
      and(
        eq(documentUndoEntries.kind, canonical),
        eq(documentUndoEntries.document_id, documentId)
      )
    );
  await db
    .delete(documentRevisionDeltas)
    .where(
      and(
        eq(documentRevisionDeltas.kind, canonical),
        eq(documentRevisionDeltas.document_id, documentId)
      )
    );
}

/**
 * Remove live undo entries and revision deltas belonging to deleted
 * asset-backed documents (`model3d` and `text-document`).
 */
export async function removeAssetLiveHistory(
  assetIds: string | readonly string[]
): Promise<void> {
  const ids = typeof assetIds === "string" ? [assetIds] : assetIds;
  if (ids.length === 0) return;
  const db = getPortableDb();
  await db
    .delete(documentUndoEntries)
    .where(
      and(
        inArray(documentUndoEntries.kind, [...ASSET_DOCUMENT_KINDS]),
        inArray(documentUndoEntries.document_id, [...ids])
      )
    );
  await db
    .delete(documentRevisionDeltas)
    .where(
      and(
        inArray(documentRevisionDeltas.kind, [...ASSET_DOCUMENT_KINDS]),
        inArray(documentRevisionDeltas.document_id, [...ids])
      )
    );
}
