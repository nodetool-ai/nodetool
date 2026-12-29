/**
 * The one way a document is saved, created and removed, for every kind a
 * router saves today. A save has three phases:
 *
 * 1. Prepare, outside the transaction: load, authorize, look for a committed
 *    save with this mutation id, compare the base, and run the rules that
 *    read other rows.
 * 2. Commit, in one transaction: the lookup again, the compare-and-set with
 *    the revision it keeps, the file admissions, the snapshot and the record
 *    of the mutation. On SQLite the transaction awaits only database calls.
 * 3. After the commit: the project file, the reference set, the notification
 *    and the pruning. Each works from the row stored now and can be repeated,
 *    so a second delivery of a save whose process died here repairs it.
 *
 * A save with a mutation id that was committed before writes nothing. It
 * answers with the stored result and runs phase 3 again. With
 * `request.afterReply` the save answers before phase 3, so a process that
 * dies after the answer leaves phase 3 to the replay.
 */

import {
  DocumentMutations,
  DocumentRefs,
  ModelChangeEvent,
  ModelObserver,
  heldNotifications,
  isDaemonDb,
  lockAccessEpochs,
  lockDocumentRow,
  projectAccessKey,
  syncCommittedDocumentFile,
  withFolderLockOps,
  withHeldEffects,
  withSavepoint,
  type DocumentFileLocation,
  type DocumentMutationResult,
  type FolderLockOps,
  type ModelChangeMeta
} from "@nodetool-ai/models/documents";
import type { RefDocumentKind } from "@nodetool-ai/protocol";
import { ApiErrorCode } from "@nodetool-ai/protocol/api-schemas/api-error-code.js";
import { documentMutationId } from "@nodetool-ai/protocol/api-schemas/sync.js";
import {
  DOCUMENT_KINDS,
  notFound,
  type DocumentKind,
  type DocumentRows,
  type SaveDocumentRequest,
  type SnapshotRows
} from "./document-kinds.js";
import { checkSaveAttach, currentContent, publishSave } from "./refs.js";
import { DocumentSaveRefusal } from "./save-rules.js";
import { requireInScope } from "./reads/scope.js";

export type {
  DocumentRows,
  FolderLockHandle,
  FolderLockOps,
  SaveBodies,
  SaveDocumentRequest,
  SaveHost,
  SketchSaveBody,
  WorkflowSaveBody
} from "./document-kinds.js";

export interface DocumentRevision {
  updatedAt: string;
  /** 0 for a kind that records no schema version. */
  schemaVersion: number;
}

/**
 * The answer to a save. On `replayed` a client adopts the revision and not
 * the body. The row is the one stored now and can hold a later edit of
 * another writer, while the revision is the one this save wrote. With the
 * newer revision the client would save its next edit over that other edit.
 */
export interface SaveDocumentResult<K extends RefDocumentKind> {
  /** The revision this save wrote. */
  revision: DocumentRevision;
  /** The project the document is in. */
  projectId: string;
  /** The save was committed before, and this call wrote nothing. */
  replayed: boolean;
  /** The row this save wrote, or on a replay the row stored now. */
  row: DocumentRows[K];
  /** The snapshot this save made, if any. */
  snapshot: SnapshotRows[K] | null;
}

function conflict<K extends RefDocumentKind>(
  kind: DocumentKind<K>,
  currentUpdatedAt: string
): DocumentSaveRefusal {
  return new DocumentSaveRefusal(
    ApiErrorCode.ALREADY_EXISTS,
    kind.conflictMessage,
    409,
    currentUpdatedAt
  );
}

type Committed<K extends RefDocumentKind> =
  | { outcome: "written"; row: DocumentRows[K]; snapshot: SnapshotRows[K] | null }
  | { outcome: "replayed"; stored: DocumentMutationResult }
  | { outcome: "lost"; currentUpdatedAt: string | null };

/** Save a document. Throws {@link DocumentSaveRefusal} when it is refused. */
export async function saveDocument<K extends RefDocumentKind>(
  request: SaveDocumentRequest<K>
): Promise<SaveDocumentResult<K>> {
  // SAFETY: DOCUMENT_KINDS maps each kind to the DocumentKind of that kind.
  const kind = DOCUMENT_KINDS[request.kind] as DocumentKind<K>;
  const { mutationId, userId } = request;
  const folderLockOps = request.host?.folderLockOps;
  if (mutationId !== undefined && !documentMutationId.safeParse(mutationId).success) {
    throw new DocumentSaveRefusal(
      ApiErrorCode.INVALID_INPUT,
      "A mutation id is 32 lowercase hex characters",
      400
    );
  }

  // The row is loaded before the lookup. A row that already holds this save
  // then always comes with its record.
  const row = await kind.load(request.id, userId);
  if (!row || !(await kind.mayEdit(row, userId))) throw notFound(kind);
  requireInScope(request.scope, row.user_id, row.project_id, "the document");
  const id = row.id;
  const before =
    mutationId === undefined
      ? null
      : await DocumentMutations.find(request.kind, id, mutationId);
  if (before) {
    if (before.isLive) {
      throw new DocumentSaveRefusal(
        ApiErrorCode.ALREADY_EXISTS,
        "Mutation id was already committed by a live mutation",
        409,
        row.updated_at
      );
    }
    return replay(kind, request, id, before, folderLockOps);
  }
  // A workflow save answers the other refusals first, as it always has. The
  // write compares the base of every kind.
  if (
    request.kind !== "workflow" &&
    request.baseUpdatedAt !== undefined &&
    request.baseUpdatedAt !== row.updated_at
  ) {
    throw conflict(kind, row.updated_at);
  }
  const plan = folderLockOps
    ? await withFolderLockOps(folderLockOps, () => kind.prepare(row, request))
    : await kind.prepare(row, request);
  const { toAdmit, refs } =
    plan.content === undefined
      ? { toAdmit: [], refs: undefined }
      : await checkSaveAttach(
          request.kind,
          {
            id,
            user_id: row.user_id,
            before: currentContent(request.kind, row),
            parsedBefore: plan.stored
          },
          userId,
          plan.content
        );
  // The parsed stored content is not needed after the attach rule.
  plan.stored = undefined;

  const { result, held } = await withHeldEffects(async (): Promise<Committed<K>> => {
    await lockDocumentRow(request.kind, id);
    // A revocation or a move commits before this point or waits for the
    // commit. The check of phase 1 is repeated on the row stored now.
    await lockAccessEpochs([
      { kind: request.kind, id },
      ...projectAccessKey(row.project_id)
    ]);
    if (mutationId !== undefined) {
      const stored = await DocumentMutations.find(request.kind, id, mutationId);
      if (stored) {
        if (stored.isLive) {
          throw new DocumentSaveRefusal(
            ApiErrorCode.ALREADY_EXISTS,
            "Mutation id was already committed by a live mutation",
            409,
            row.updated_at
          );
        }
        return { outcome: "replayed", stored };
      }
    }
    const now = await loadExactly(kind, id);
    if (!now || !(await kind.mayEdit(now, userId))) {
      return { outcome: "lost", currentUpdatedAt: null };
    }
    if (now.project_id !== row.project_id) {
      return { outcome: "lost", currentUpdatedAt: now.updated_at };
    }
    // The scope check of phase 1 again, on the row this transaction locked.
    requireInScope(request.scope, now.user_id, now.project_id, "the document");
    const written = await plan.write(request.baseUpdatedAt ?? row.updated_at);
    // A write that moved the document out of the scope rolls back.
    if (written) requireInScope(request.scope, written.user_id, written.project_id, "the target project");
    if (!written) {
      const current = await loadExactly(kind, id);
      return { outcome: "lost", currentUpdatedAt: current?.updated_at ?? null };
    }
    if (toAdmit.length > 0) await DocumentRefs.admit(request.kind, id, toAdmit);
    let snapshot: SnapshotRows[K] | null = null;
    const makeSnapshot = plan.snapshot;
    if (makeSnapshot) {
      try {
        snapshot = await withSavepoint(() => makeSnapshot(written));
      } catch {
        // History is best effort. It never fails the save the user asked for.
      }
    }
    if (mutationId !== undefined) {
      await DocumentMutations.record(request.kind, id, mutationId, {
        ...revisionOf(kind, written),
        leftFile: plan.previousFile ?? null
      });
    }
    // Ensure the document's own change event rides the originating transaction
    // commit (e.g. daemon `sql.tx.commit`) even if `plan.write()` did not emit
    // a held notification itself. Because we are inside `withHeldEffects`,
    // local `ModelObserver` delivery remains deferred until `afterCommit`.
    const heldInTx = heldNotifications();
    if (!heldInTx?.some((item) => item.instance === written)) {
      ModelObserver.notify(
        written,
        ModelChangeEvent.UPDATED,
        changeMeta(kind, request, written)
      );
    }
    return { outcome: "written", row: written, snapshot };
  });

  if (result.outcome === "replayed") {
    return replay(kind, request, id, result.stored, folderLockOps);
  }
  if (result.outcome === "lost") {
    throw result.currentUpdatedAt === null
      ? notFound(kind)
      : conflict(kind, result.currentUpdatedAt);
  }
  const written = result.row;
  await phase3(request, folderLockOps, async () => {
    await afterCommit(
      kind,
      request,
      id,
      {
        updatedAt: written.updated_at,
        written,
        previousFile: plan.previousFile ?? null,
        publish: plan.content !== undefined,
        refs,
        prune: result.snapshot !== null
      },
      folderLockOps
    );
    for (const { instance, event, meta } of held) {
      // The document's own notification was sent after the commit.
      if (instance !== written) ModelObserver.notify(instance, event, meta);
    }
  });
  return {
    revision: revisionOf(kind, result.row),
    projectId: result.row.project_id,
    replayed: false,
    row: result.row,
    snapshot: result.snapshot
  };
}

function revisionOf<K extends RefDocumentKind>(
  kind: DocumentKind<K>,
  row: DocumentRows[K]
): DocumentRevision {
  return {
    updatedAt: row.updated_at,
    schemaVersion: kind.schemaVersion?.(row) ?? 0
  };
}

/** The row with exactly this id. A model's lookup also answers a short id. */
async function loadExactly<K extends RefDocumentKind>(
  kind: DocumentKind<K>,
  id: string
): Promise<DocumentRows[K] | null> {
  const row = kind.loadExact ? await kind.loadExact(id) : await kind.load(id);
  return row?.id === id ? row : null;
}

async function replay<K extends RefDocumentKind>(
  kind: DocumentKind<K>,
  request: SaveDocumentRequest<K>,
  id: string,
  stored: DocumentMutationResult,
  folderLockOps?: FolderLockOps
): Promise<SaveDocumentResult<K>> {
  await phase3(request, folderLockOps, () =>
    afterCommit(
      kind,
      request,
      id,
      {
        updatedAt: stored.updatedAt,
        written: null,
        previousFile: stored.leftFile ?? null,
        publish: true,
        prune: true
      },
      folderLockOps
    )
  );
  const row = await loadExactly(kind, id);
  if (!row) throw notFound(kind);
  return {
    revision: { updatedAt: stored.updatedAt, schemaVersion: stored.schemaVersion },
    projectId: row.project_id,
    replayed: true,
    row,
    snapshot: null
  };
}

/** Runs phase 3 now, or hands it to `request.afterReply`, retaining `folderLockOps`. */
async function phase3<K extends RefDocumentKind>(
  request: SaveDocumentRequest<K>,
  folderLockOps: FolderLockOps | undefined,
  work: () => Promise<void>
): Promise<void> {
  const scopedWork = folderLockOps
    ? () => withFolderLockOps(folderLockOps, work)
    : work;
  if (request.afterReply) request.afterReply(scopedWork);
  else await scopedWork();
}

interface AfterCommit<K extends RefDocumentKind> {
  /** The revision the save wrote. */
  updatedAt: string;
  /** The row the save wrote, null on a replay. */
  written: DocumentRows[K] | null;
  previousFile: DocumentFileLocation | null;
  /** Whether the save stored content. */
  publish: boolean;
  /** `refsOf` of the content the save wrote, when it wrote content. */
  refs?: readonly string[];
  /** Whether a snapshot may be past the limit. */
  prune: boolean;
}

/** Phase 3. Each step works from the row stored now, and none throws. */
async function afterCommit<K extends RefDocumentKind>(
  kind: DocumentKind<K>,
  request: SaveDocumentRequest<K>,
  id: string,
  save: AfterCommit<K>,
  folderLockOps?: FolderLockOps
): Promise<void> {
  const attempt = async <T,>(step: string, run: () => T): Promise<void> => {
    try {
      await run();
    } catch (error) {
      request.host?.afterCommitFailed?.(step, id, error);
    }
  };
  const lockOps = folderLockOps ?? request.host?.folderLockOps;
  await attempt("file", () =>
    syncCommittedDocumentFile(request.kind, id, save.previousFile, lockOps)
  );
  let stored: DocumentRows[K] | null = null;
  try {
    stored = await loadExactly(kind, id);
  } catch (error) {
    request.host?.afterCommitFailed?.("stored row", id, error);
    // The save is announced from the row it wrote.
    if (save.written) {
      ModelObserver.notify(
        save.written,
        ModelChangeEvent.UPDATED,
        changeMeta(kind, request, save.written)
      );
    }
  }
  if (stored) {
    const current = stored.updated_at === save.updatedAt;
    const row = current && save.written ? save.written : stored;
    if (save.publish && current) {
      // The refs of the save's own content apply only to the row it wrote.
      const refs = row === save.written ? save.refs : undefined;
      await attempt("reference set", () => publishSave(request.kind, row, [], refs));
    }
    // A save that a later one has passed is silent. The later one announces
    // its own revision. In local daemon mode, a replay of an already-committed
    // mutation writes nothing and must not emit a duplicate change-feed event;
    // on direct SQLite/Postgres, a replay after a post-commit crash still
    // announces the committed revision.
    if (current && (!isDaemonDb() || save.written !== null)) {
      ModelObserver.notify(row, ModelChangeEvent.UPDATED, changeMeta(kind, request, row));
    }
    if (current && request.kind === "workflow") {
      // SAFETY: the request kind is workflow, so its row is a workflow row.
      const saved = row as DocumentRows["workflow"];
      await attempt("workflow saved", () => request.host?.workflowSaved?.(saved));
    }
  }
  if (save.prune) {
    await attempt("prune snapshots", () => kind.pruneSnapshots?.(id, request));
  }
  if (request.mutationId !== undefined) {
    await attempt("prune mutations", () => DocumentMutations.prune(request.kind, id));
  }
}

function changeMeta<K extends RefDocumentKind>(
  kind: DocumentKind<K>,
  request: SaveDocumentRequest<K>,
  row: DocumentRows[K]
): ModelChangeMeta | undefined {
  const schemaVersion = kind.schemaVersion?.(row);
  if (request.editingInstance === undefined && schemaVersion === undefined) {
    return undefined;
  }
  return {
    ...(request.editingInstance !== undefined && {
      writerInstance: request.editingInstance
    }),
    ...(schemaVersion !== undefined && { schemaVersion })
  };
}
