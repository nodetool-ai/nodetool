import {
  hasDeletedDocumentKind,
  restoreDeletedDocumentRegistered,
  type RestoreDeletedOutcome
} from "./deleted-document.js";

let builtinRestoreHandlersPromise: Promise<void> | null = null;

/**
 * Ensures the built-in workflow and timeline restore handlers are registered
 * even when `@nodetool-ai/models` is bundled with `"sideEffects": false` and
 * the caller imported only `restoreDeletedDocument`.
 */
async function ensureBuiltinRestoreHandlers(kind?: string): Promise<void> {
  if (kind && hasDeletedDocumentKind(kind)) return;
  if (hasDeletedDocumentKind("workflow") && hasDeletedDocumentKind("timeline")) return;
  builtinRestoreHandlersPromise ??= Promise.all([
    import("./workflow.js").then((mod) => mod.ensureWorkflowRestoreHandler()),
    import("./timeline-sequence.js").then((mod) => mod.ensureTimelineRestoreHandler())
  ]).then(() => undefined);
  await builtinRestoreHandlersPromise;
}

/**
 * Puts the owner's deleted document back under its id. A row past its purge
 * time, a row whose purge started, another user's row and an unknown kind
 * are not found.
 *
 * The kept row is locked, the document and its rows are inserted, and the
 * kept row is deleted, in one transaction. A purge that claimed the row
 * first wins, and a purge that comes later finds no row. Any failure leaves
 * the kept row as it was, so the restore can be tried again.
 */
export async function restoreDeletedDocument(
  userId: string,
  kind: string,
  documentId: string,
  now: Date = new Date()
): Promise<RestoreDeletedOutcome> {
  await ensureBuiltinRestoreHandlers(kind);
  return restoreDeletedDocumentRegistered(userId, kind, documentId, now);
}
