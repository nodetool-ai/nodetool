/**
 * What a document save needs from the models outside its row write: the row
 * lock of its transaction, and the project file after its commit.
 */

import { and, eq, sql } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { RefDocumentKind } from "@nodetool-ai/protocol";
import { Application } from "./application.js";
import {
  forUpdate,
  getDatabase,
  getDbType,
  getPortableDb,
  inTransaction
} from "./db-runtime.js";
import {
  withFolderLockOps,
  type DocumentFileLocation,
  type FolderLockOps
} from "./document-file-sync.js";
import { ImageDocument } from "./image-document.js";
import { JsScript } from "./js-script.js";
import { applications } from "./schema/applications.js";
import { assets } from "./schema/assets.js";
import { imageDocuments } from "./schema/image-documents.js";
import { jsScripts } from "./schema/js-scripts.js";
import { scripts } from "./schema/scripts.js";
import { storyboards } from "./schema/storyboards.js";
import { timelineSequences } from "./schema/timeline-sequences.js";
import { workflows } from "./schema/workflows.js";
import { Script } from "./script.js";
import { Storyboard } from "./storyboard.js";
import { TimelineSequence } from "./timeline-sequence.js";
import { Workflow } from "./workflow.js";

interface FileRow {
  id: string;
  syncFile(previous?: DocumentFileLocation | null): Promise<void>;
}

const LOADERS: Record<RefDocumentKind, (id: string) => Promise<FileRow | null>> = {
  workflow: (id) => Workflow.get<Workflow>(id),
  timeline: (id) => TimelineSequence.get<TimelineSequence>(id),
  storyboard: (id) => Storyboard.get<Storyboard>(id),
  script: (id) => Script.get<Script>(id),
  sketch: (id) => ImageDocument.get<ImageDocument>(id),
  application: (id) => Application.get<Application>(id),
  jsscript: (id) => JsScript.get<JsScript>(id)
};

const TABLES: Record<
  RefDocumentKind,
  SQLiteTable & { id: SQLiteColumn; user_id: SQLiteColumn }
> = {
  workflow: workflows,
  timeline: timelineSequences,
  storyboard: storyboards,
  script: scripts,
  sketch: imageDocuments,
  application: applications,
  jsscript: jsScripts
};

/**
 * Acquire a shared transaction-scoped advisory lock on `userId`'s asset
 * references on PostgreSQL, preventing guarded asset deletion from observing a
 * stale pre-save snapshot under `READ COMMITTED` while letting concurrent
 * document saves for the same owner proceed in parallel. SQLite has one writer.
 */
export async function lockAssetReferencesShared(userId: string): Promise<void> {
  if (!inTransaction()) {
    throw new Error("lockAssetReferencesShared needs a transaction.");
  }
  const connection = getDatabase();
  if (connection.dialect !== "postgres") return;
  await connection.db.execute(
    sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${`asset-refs:${userId}`}, 0))`
  );
}

/**
 * Acquire an exclusive transaction-scoped advisory lock on `userId`'s asset
 * references on PostgreSQL so guarded asset deletion serializes against
 * concurrent reference-creating saves (closing `READ COMMITTED` write skew).
 */
export async function lockAssetReferencesForDelete(
  userId: string
): Promise<void> {
  if (!inTransaction()) {
    throw new Error("lockAssetReferencesForDelete needs a transaction.");
  }
  const connection = getDatabase();
  if (connection.dialect !== "postgres") return;
  await connection.db.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`asset-refs:${userId}`}, 0))`
  );
}

/**
 * Lock an asset row `FOR UPDATE` on PostgreSQL inside an active transaction,
 * returning its current `updated_at` and `metadata` (or `null` when absent).
 */
export async function lockAssetRowForUpdate(
  userId: string,
  assetId: string
): Promise<{
  updated_at: string;
  metadata: Record<string, unknown> | null;
} | null> {
  if (!inTransaction()) {
    throw new Error("lockAssetRowForUpdate needs a transaction.");
  }
  const connection = getDatabase();
  if (connection.dialect === "postgres") {
    const table = connection.schema.assets;
    const rows = await connection.db
      .select({ updated_at: table.updated_at, metadata: table.metadata })
      .from(table)
      .where(and(eq(table.id, assetId), eq(table.user_id, userId)))
      .for("update");
    return rows[0] ?? null;
  }
  const rows = await getPortableDb()
    .select({ updated_at: assets.updated_at, metadata: assets.metadata })
    .from(assets)
    .where(and(eq(assets.id, assetId), eq(assets.user_id, userId)))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Lock the row of a document until the caller's transaction ends, so that two
 * saves of it run one after the other. On PostgreSQL, also takes a shared
 * owner asset-reference advisory lock so guarded asset deletion cannot race
 * this save under `READ COMMITTED`. SQLite has one writer already.
 */
export async function lockDocumentRow(
  kind: RefDocumentKind,
  id: string
): Promise<void> {
  if (!inTransaction()) throw new Error("lockDocumentRow needs a transaction.");
  if (getDbType() !== "postgres") return;
  const table = TABLES[kind];
  const rows = (await forUpdate(
    getPortableDb()
      .select({ id: table.id, user_id: table.user_id })
      .from(table)
      .where(eq(table.id, id))
  )) as Array<{ id: string; user_id: string | null }>;
  const ownerId = rows[0]?.user_id;
  if (typeof ownerId === "string" && ownerId.length > 0) {
    await lockAssetReferencesShared(ownerId);
  }
}

/**
 * Write the project file of a document from the row stored now. Nothing is
 * written when the row is gone. `previous` is the file the document had in a
 * project that a save moved it out of.
 */
export async function syncCommittedDocumentFile(
  kind: RefDocumentKind,
  id: string,
  previous: DocumentFileLocation | null = null,
  folderLockOps?: FolderLockOps
): Promise<void> {
  const run = async (): Promise<void> => {
    const row = await LOADERS[kind](id);
    // `get` also answers for a short id.
    if (row?.id === id) await row.syncFile(previous);
  };
  if (folderLockOps) {
    return withFolderLockOps(folderLockOps, run);
  }
  return run();
}
