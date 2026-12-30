import {
  DocumentConflictError,
  DocumentValidationError,
  type DocumentDelta,
  type DocumentHistorySummary,
  type DocumentOperation,
  type DocumentRevisionDeltaEntry,
  type DocumentUndoRequest,
  type LiveDocumentKind
} from "@nodetool-ai/document-client";
import {
  DEFAULT_DOCUMENT_UNDO_LIMIT,
  DOCUMENT_COALESCE_WINDOW_MS,
  DOCUMENT_MAX_INLINE_DELTA_BYTES,
  DOCUMENT_MAX_PENDING_OPS,
  DOCUMENT_MAX_QUEUE_BYTES,
  SKETCH_DOCUMENT_UNDO_LIMIT
} from "@nodetool-ai/protocol";
import type { DocumentVersion, EditRequest, Transition } from "./wasm.js";

interface UndoEntry {
  readonly seq: number;
  readonly userId: string;
  readonly actorInstance?: string;
  readonly mutationId: string;
  readonly groupId?: string;
  readonly label: string;
  readonly time: number;
  readonly before: DocumentVersion;
  readonly after: DocumentVersion;
  readonly inverse?: DocumentDelta;
  readonly forward?: DocumentDelta;
}

export class History {
  private readonly undo: UndoEntry[] = [];
  private readonly redo: UndoEntry[] = [];
  private nextSeq = 1;

  summary(): DocumentHistorySummary {
    const undo = this.undo.at(-1);
    const redo = this.redo.at(-1);
    return {
      canUndo: Boolean(undo),
      canRedo: Boolean(redo),
      undoLabel: undo?.label ?? "",
      redoLabel: redo?.label ?? "",
      undoDepth: this.undo.length,
      redoDepth: this.redo.length,
      topUndoSeq: undo?.seq,
      topRedoSeq: redo?.seq,
      topUndoMutationId: undo?.mutationId,
      topRedoMutationId: redo?.mutationId
    };
  }

  clear(): void {
    this.undo.length = 0;
    this.redo.length = 0;
  }

  record(request: EditRequest, before: DocumentVersion, edit: Transition, time: number): void {
    const last = this.undo.at(-1);
    const grouped = last && request.groupId && last.groupId === request.groupId &&
      last.actorInstance === request.editingInstance && last.userId === request.userId &&
      !this.redo.length && time - last.time <= DOCUMENT_COALESCE_WINDOW_MS;
    this.redo.length = 0;
    if (grouped) {
      this.undo.pop();
    }
    this.undo.push({
      seq: grouped ? last.seq : this.nextSeq++,
      before: grouped ? last.before : before,
      after: edit.next,
      // A grouped edit spans several deltas. A single partial delta would leave siblings stale.
      forward: grouped ? undefined : edit.delta,
      inverse: grouped ? undefined : edit.inverseDelta,
      userId: request.userId,
      actorInstance: request.editingInstance,
      mutationId: request.mutationId,
      groupId: request.groupId,
      label: request.label || (grouped ? last.label : ""),
      time
    });
    const limit = request.kind === "image_document" ? SKETCH_DOCUMENT_UNDO_LIMIT : DEFAULT_DOCUMENT_UNDO_LIMIT;
    if (this.undo.length > limit) {
      this.undo.shift();
    }
  }

  move(direction: "undo" | "redo", request: DocumentUndoRequest, currentUpdatedAt: string): Transition {
    const isUndo = direction === "undo";
    const from = isUndo ? this.undo : this.redo;
    const target = from.at(-1);
    const conflict = { currentRevision: request.expectedRevision, currentUpdatedAt };
    if ((request.targetSeq !== undefined && request.targetSeq !== target?.seq) ||
        (request.targetMutationId !== undefined && request.targetMutationId !== target?.mutationId)) {
      throw new DocumentConflictError("undo_target_changed", `Top ${direction} entry changed`, conflict);
    }
    if (!target) {
      throw new DocumentValidationError(`Nothing to ${direction}`);
    }
    if (isUndo && request.userId !== target.userId && !request.allowCrossUserUndo) {
      throw new DocumentConflictError("cross_user_undo_confirmation_required", "Confirm undo of another user's edit", {
        ...conflict,
        details: { actorUserId: target.userId, topUndoSeq: target.seq, topUndoMutationId: target.mutationId }
      });
    }
    from.pop();
    (isUndo ? this.redo : this.undo).push(target);
    return {
      changed: true,
      next: isUndo ? target.before : target.after,
      delta: isUndo ? target.inverse : target.forward
    };
  }
}

export function inlineDelta(delta: DocumentDelta | undefined, limit = DOCUMENT_MAX_INLINE_DELTA_BYTES): DocumentDelta | undefined {
  if (delta && new TextEncoder().encode(JSON.stringify(delta)).byteLength <= limit) {
    return delta;
  }
  return undefined;
}

interface LoggedChange {
  readonly delta: DocumentRevisionDeltaEntry;
  readonly timelineOps?: readonly DocumentOperation[];
  readonly bytes: number;
}

/** An omitted delta or a pruned prefix forces a fresh snapshot. */
export class RevisionLog {
  private readonly changes: LoggedChange[] = [];
  private bytes = 0;

  append(kind: LiveDocumentKind, delta: DocumentRevisionDeltaEntry, edit?: EditRequest): void {
    const timelineOps = kind === "timeline" && edit
      ? "op" in edit ? [edit.op] : "ops" in edit ? edit.ops : undefined
      : undefined;
    const bytes = new TextEncoder().encode(JSON.stringify([delta, timelineOps])).byteLength;
    this.changes.push({ delta, timelineOps, bytes });
    this.bytes += bytes;
    while (this.changes.length > DOCUMENT_MAX_PENDING_OPS || this.bytes > DOCUMENT_MAX_QUEUE_BYTES) {
      this.bytes -= this.changes.shift()?.bytes ?? 0;
    }
  }

  since(from: number, current: number): readonly LoggedChange[] | null {
    const changes = this.entriesSince(from, current);
    return changes?.some((change) => !change.delta.delta) ? null : changes;
  }

  /** Conflict checks use the operations even when an oversized delta must be omitted. */
  entriesSince(from: number, current: number): readonly LoggedChange[] | null {
    const count = current - from;
    if (count < 0 || count > this.changes.length) {
      return null;
    }
    return this.changes.slice(this.changes.length - count);
  }
}
