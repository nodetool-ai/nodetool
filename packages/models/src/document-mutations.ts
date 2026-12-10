/**
 * The results of recent document saves that named a mutation id. See
 * schema/document-mutations.ts.
 *
 * A save whose reply was lost is delivered again with the same mutation id.
 * The row found here proves that it was committed, so the second delivery
 * gets the stored result and writes nothing.
 */

import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { createTimeOrderedUuid } from "./base-model.js";
import { getPortableDb } from "./db-runtime.js";
import type { DocumentFileLocation } from "./document-file-sync.js";
import { documentMutations } from "./schema/document-mutations.js";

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
  /** The digest of the content the save committed, for a kind that records one. */
  digest?: string | null;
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
    const result: DocumentMutationResult = {
      updatedAt: row.result_updated_at,
      schemaVersion: row.schema_version,
      leftFile:
        row.left_file_json === null
          ? null
          : (JSON.parse(row.left_file_json) as DocumentFileLocation)
    };
    if (row.result_digest !== null) {
      result.digest = row.result_digest;
    }
    return result;
  },

  /** Record the result of a save. Call it in the transaction of the save. */
  async record(
    kind: string,
    documentId: string,
    mutationId: string,
    result: DocumentMutationResult,
    now: Date = new Date()
  ): Promise<void> {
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
        result_digest: result.digest ?? null,
        created_at: now.toISOString()
      });
  },

  /** Drop the results of a removed document. Its id can be used again. */
  async removeDocument(kind: string, documentId: string): Promise<void> {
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
