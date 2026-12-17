/**
 * What a document save needs from the models outside its row write: the row
 * lock of its transaction, and the project file after its commit.
 */

import { eq } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { RefDocumentKind } from "@nodetool-ai/protocol";
import { Application } from "./application.js";
import { forUpdate, getDbType, getPortableDb, inTransaction } from "./db-runtime.js";
import {
  withFolderLockOps,
  type DocumentFileLocation,
  type FolderLockOps
} from "./document-file-sync.js";
import { ImageDocument } from "./image-document.js";
import { JsScript } from "./js-script.js";
import { applications } from "./schema/applications.js";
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

const TABLES: Record<RefDocumentKind, SQLiteTable & { id: SQLiteColumn }> = {
  workflow: workflows,
  timeline: timelineSequences,
  storyboard: storyboards,
  script: scripts,
  sketch: imageDocuments,
  application: applications,
  jsscript: jsScripts
};

/**
 * Lock the row of a document until the caller's transaction ends, so that two
 * saves of it run one after the other. SQLite has one writer already.
 */
export async function lockDocumentRow(
  kind: RefDocumentKind,
  id: string
): Promise<void> {
  if (!inTransaction()) throw new Error("lockDocumentRow needs a transaction.");
  if (getDbType() !== "postgres") return;
  const table = TABLES[kind];
  await forUpdate(
    getPortableDb().select({ id: table.id }).from(table).where(eq(table.id, id))
  );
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
