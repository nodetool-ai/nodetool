import type { DocumentsPort } from "./ports.js";
import type { ExtraCoreModule, ExtraDocumentKindInput } from "@nodetool-ai/document-cores-wasm/extras";
import { EMPTY_DOCUMENT_HISTORY_SUMMARY, type DocumentChangeEvent, type DocumentCheckpointOutcome, type DocumentHistorySummary, type DocumentOperation, type DocumentUiHintEvent, type DocumentUiHintType, type ExtraDocumentDelta } from "@nodetool-ai/protocol";
import { DocumentValidationError, OptimisticDocumentSession, type CrossUserUndoPrompt, type OptimisticApplyResult, type OptimisticHandleApplyResult, type OptimisticConflictNotice, type OptimisticSessionStateSnapshot, type OptimisticUndoRedoResult } from "@nodetool-ai/document-client";
import type { DocumentBackend } from "@nodetool-ai/document-client";
import { createEditingInstance, subscribeSession } from "./liveSession.js";
import { isRecord, isString } from "./predicates.js";

import { loadExtraWasmModule, WasmExtraOptimisticHandle, normalizeExtraLiveKind, type ExtraLiveDocumentKind } from "./extrasCore.js";
import { applyCodeRangePatch, computeMinimalCodeRangePatch, mergeCodeThreeWay, enrichJsScriptDeltaWithOrder } from "./extrasCode.js";

export * from "./extrasCore.js";
export { computeMinimalCodeRangePatch, mergeCodeThreeWay, type CodeRangePatch } from "./extrasCode.js";

// ── ExtraDocumentLiveSession Controller ─────────────────────────────────────

export interface ExtraLiveOpOptions {
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
}

export interface RecoverableCodeConflict {
  readonly mutationId: string;
  readonly label: string;
  readonly baseCode: string;
  readonly localCode: string;
  readonly remoteCode: string;
  readonly restoreLocal: () => OptimisticApplyResult | null;
  readonly keepRemote: () => void;
}

export type ExtraLiveConflictNotice = OptimisticConflictNotice & {
  readonly recoverableCode?: RecoverableCodeConflict;
};

export interface ExtraDocumentLiveSessionOptions<
  TDoc = Record<string, unknown>
> {
  readonly documents: DocumentsPort;
  readonly readOnly?: boolean;
  readonly onReconcileError?: (error: unknown) => void;
  readonly kind: ExtraDocumentKindInput;
  readonly documentId: string;
  readonly initialDocument: TDoc;
  readonly initialRevision?: number;
  readonly initialHistory?: DocumentHistorySummary;
  readonly userId?: string;
  readonly editingInstance?: string;
  readonly loadExtraCore?: () => Promise<ExtraCoreModule>;
  readonly fetchInitialSnapshot?: boolean;
  readonly now?: () => number;
  readonly onDelta?: (delta: ExtraDocumentDelta, doc: TDoc) => void;
  readonly onSnapshotReset?: (doc: TDoc, revision: number) => void;
  readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  readonly onRevisionChange?: (revision: number) => void;
  readonly onConflict?: (notice: ExtraLiveConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  readonly onInitError?: (
    error: unknown,
    bufferedActions: readonly BufferedExtraAction[]
  ) => void;
}

interface BufferedCodeContext {
  readonly baseCode: string;
  readonly localCode: string;
}

const OVERLAP = "Overlapping JS script code conflict with remote changes";

function isCodeEdit(op: DocumentOperation): boolean {
  return op.op === "patchCodeRange" || op.op === "setCode";
}

function codeEdit(op: DocumentOperation, baseCode: string): BufferedCodeContext {
  const localCode = op.op === "patchCodeRange"
    ? applyCodeRangePatch(baseCode, {
        startOffset: typeof op["startOffset"] === "number" ? op["startOffset"] : 0,
        endOffset: typeof op["endOffset"] === "number" ? op["endOffset"] : 0,
        insertText: isString(op["insertText"]) ? op["insertText"] : ""
      })
    : isString(op["code"]) ? op["code"] : baseCode;
  return { baseCode, localCode };
}

// A caller can use the same object for two independent edits.
function copyCodeOp(op: DocumentOperation): DocumentOperation {
  return isCodeEdit(op) ? { ...op } : op;
}

/** The queue keeps operation objects through retry, replay and typing-burst
 * coalescing. A weak key also releases cancelled edits that never reach RPC. */
class JsScriptHandle<TDoc> extends WasmExtraOptimisticHandle<TDoc> {
  private readonly edits = new WeakMap<DocumentOperation, BufferedCodeContext>();

  rebase(ops: readonly DocumentOperation[], doc: unknown): readonly DocumentOperation[] | null {
    if (!isRecord(doc) || !isString(doc["code"])) return ops;
    let code = doc["code"];
    const result: DocumentOperation[] = [];
    for (const op of ops) {
      if (!isCodeEdit(op)) {
        if (op.op === "replaceJsScript" && isRecord(op["document"]) && isString(op["document"]["code"])) {
          code = op["document"]["code"];
        }
        result.push(op);
        continue;
      }
      let edit = this.edits.get(op);
      if (!edit) {
        edit = codeEdit(op, code);
        this.edits.set(op, edit);
      }
      if (code === edit.baseCode) {
        result.push(op);
        code = edit.localCode;
        continue;
      }
      const merged = mergeCodeThreeWay(edit.baseCode, edit.localCode, code);
      if (!merged.ok) return null;
      // Preserve the request's identity and revision check even if a peer
      // already made this edit. Sending the old splice would insert twice.
      const patch = computeMinimalCodeRangePatch(code, merged.merged);
      result.push({
        op: "patchCodeRange",
        ...(patch ?? { startOffset: 0, endOffset: 0, insertText: "" })
      });
      code = merged.merged;
    }
    return result;
  }

  override applyOptimisticMutation(
    input: Parameters<WasmExtraOptimisticHandle<TDoc>["applyOptimisticMutation"]>[0]
  ): OptimisticHandleApplyResult {
    const ops = input.op ? [input.op] : input.ops;
    if (!ops?.some(isCodeEdit)) return super.applyOptimisticMutation(input);
    const rebased = this.rebase(ops, this.getOptimisticDoc());
    if (!rebased) return { ok: false, code: "revision_conflict", message: OVERLAP };
    return super.applyOptimisticMutation(input.op
      ? { ...input, op: rebased[0] }
      : { ...input, ops: rebased });
  }
}

export type BufferedExtraAction =
  | {
      readonly kind: "op";
      readonly op: DocumentOperation;
      readonly options?: ExtraLiveOpOptions;
      readonly codeContext?: BufferedCodeContext;
    }
  | {
      readonly kind: "batch";
      readonly ops: readonly DocumentOperation[];
      readonly options?: ExtraLiveOpOptions;
      readonly codeContexts?: readonly (BufferedCodeContext | null)[];
    }
  | {
      readonly kind: "undo";
      readonly allowCrossUserUndo?: boolean;
    }
  | {
      readonly kind: "redo";
    }
  | {
      readonly kind: "remote";
      readonly event: DocumentChangeEvent;
    };

export class ExtraDocumentLiveSession<TDoc = Record<string, unknown>> {
  readonly kind: ExtraLiveDocumentKind;
  readonly documentId: string;
  readonly editingInstance: string;
  readonly ready: Promise<void>;

  private readonly userId: string;
  private readonly backend: DocumentBackend;
  private readonly now?: () => number;
  private readonly onDelta?: (delta: ExtraDocumentDelta, doc: TDoc) => void;
  private readonly onSnapshotReset?: (doc: TDoc, revision: number) => void;
  private readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  private readonly onRevisionChange?: (revision: number) => void;
  private readonly onConflict?: (notice: ExtraLiveConflictNotice) => void;
  private readonly onCrossUserUndoRequired?: (
    prompt: CrossUserUndoPrompt
  ) => void;
  private readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  private readonly onInitError?: (
    error: unknown,
    bufferedActions: readonly BufferedExtraAction[]
  ) => void;

  private handle: WasmExtraOptimisticHandle<TDoc> | null = null;
  private session: OptimisticDocumentSession<TDoc> | null = null;
  private bufferedActions: BufferedExtraAction[] = [];
  private latestHistory: DocumentHistorySummary;
  private latestRevision: number;
  private release: (() => void) | null = null;
  private initError: unknown = null;
  private bufferedCode: string | null = null;
  private recoverableCodeConflict: RecoverableCodeConflict | null = null;
  private disposed = false;
  private readonly readOnly: boolean;

  constructor(options: ExtraDocumentLiveSessionOptions<TDoc>) {
    this.kind = normalizeExtraLiveKind(options.kind);
    this.documentId = options.documentId;
    this.userId = options.userId ?? "current";
    this.editingInstance =
      options.editingInstance ??
      createEditingInstance();
    this.readOnly = options.readOnly ?? false;
    const { documents } = options;
    this.backend = documents;
    this.now = options.now;
    this.onDelta = options.onDelta;
    this.onSnapshotReset = options.onSnapshotReset;
    this.onHistoryChange = options.onHistoryChange;
    this.onRevisionChange = options.onRevisionChange;
    this.onConflict = options.onConflict;
    this.onCrossUserUndoRequired = options.onCrossUserUndoRequired;
    this.onUiHint = options.onUiHint;
    this.onInitError = options.onInitError;

    this.latestRevision = options.initialRevision ?? 0;
    this.latestHistory = options.initialHistory
      ? { ...options.initialHistory }
      : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };
    if (
      this.kind === "jsscript" &&
      isRecord(options.initialDocument) &&
      isString(options.initialDocument["code"])
    ) {
      this.bufferedCode = options.initialDocument["code"];
    }

    this.release = subscribeSession(
      documents.subscribe.bind(documents), this.kind, this.documentId, this, options.onReconcileError
    );

    const loadCore = options.loadExtraCore ?? loadExtraWasmModule;
    this.ready = this.initialize(
      loadCore,
      options.initialDocument,
      options.fetchInitialSnapshot ?? false
    ).catch((error: unknown) => {
      if (this.disposed) {
        return;
      }
      this.initError = error;
      const buffered = this.bufferedActions.splice(
        0,
        this.bufferedActions.length
      );
      this.dispose();
      this.onInitError?.(error, buffered);
      throw error;
    });
  }

  private wrapBackendForJsScript(inner: DocumentBackend, handle: WasmExtraOptimisticHandle<TDoc>): DocumentBackend {
    if (!(handle instanceof JsScriptHandle)) {
      return inner;
    }
    const rebase = (ops: readonly DocumentOperation[], doc: unknown): readonly DocumentOperation[] => {
      const rebased = handle.rebase(ops, doc);
      if (!rebased) {
        throw new DocumentValidationError(OVERLAP, { details: { code: "revision_conflict" } });
      }
      return rebased;
    };
    return {
      getSnapshot: (req) => inner.getSnapshot(req),
      getDeltasSince: (req) => inner.getDeltasSince(req),
      checkpoint: (req) => inner.checkpoint(req),
      undo: (req) => inner.undo(req),
      redo: (req) => inner.redo(req),
      commitPatch: (req) => inner.commitPatch(req),
      emitUiHint: (req) => inner.emitUiHint(req),
      applyOp: async (req) => {
        const preConfirmed =
          this.handle && !this.handle.disposed
            ? (this.handle.getConfirmedDoc() as unknown as Record<
                string,
                unknown
              >)
            : null;
        const [op] = rebase([req.op], preConfirmed);
        const outcome = await inner.applyOp({ ...req, op });
        if (preConfirmed && outcome.delta) {
          const enriched = enrichJsScriptDeltaWithOrder(preConfirmed, [op], outcome.delta);
          if (enriched !== outcome.delta) {
            return { ...outcome, delta: enriched };
          }
        }
        return outcome;
      },
      applyBatch: async (req) => {
        const preConfirmed =
          this.handle && !this.handle.disposed
            ? (this.handle.getConfirmedDoc() as unknown as Record<
                string,
                unknown
              >)
            : null;
        const ops = rebase(req.ops, preConfirmed);
        const outcome = await inner.applyBatch({ ...req, ops });
        if (preConfirmed && outcome.delta) {
          const enriched = enrichJsScriptDeltaWithOrder(
            preConfirmed,
            ops,
            outcome.delta
          );
          if (enriched !== outcome.delta) {
            return { ...outcome, delta: enriched };
          }
        }
        return outcome;
      }
    };
  }

  private async initialize(
    loadCore: () => Promise<ExtraCoreModule>,
    initialDocument: TDoc,
    fetchInitialSnapshot: boolean
  ): Promise<void> {

    let baseDoc = initialDocument;
    let baseRevision = this.latestRevision;
    let baseHistory = this.latestHistory;

    const [core, snapshot] = await Promise.all([
      loadCore(),
      fetchInitialSnapshot
        ? this.backend
            .getSnapshot<TDoc>({
              userId: this.userId,
              kind: this.kind,
              id: this.documentId
            })

        : Promise.resolve(null)
    ]);

    if (this.disposed) {
      return;
    }

    let hasFetchedSnapshot = false;
    if (
      snapshot &&
      isRecord(snapshot.document) &&
      typeof snapshot.revision === "number"
    ) {
      let nextBase: Record<string, unknown> = snapshot.document;
      if (
        this.kind === "jsscript" &&
        isRecord(initialDocument) &&
        !("name" in nextBase) &&
        isString(initialDocument["name"]) &&
        initialDocument["name"].length > 0
      ) {
        nextBase = { ...nextBase, name: initialDocument["name"] };
      }
      baseDoc = nextBase as unknown as TDoc;
      baseRevision = snapshot.revision;
      baseHistory = snapshot.history
        ? { ...snapshot.history }
        : { ...EMPTY_DOCUMENT_HISTORY_SUMMARY };
      hasFetchedSnapshot = true;
    }

    const handle = this.kind === "jsscript"
      ? new JsScriptHandle<TDoc>(this.kind, core, baseDoc)
      : new WasmExtraOptimisticHandle<TDoc>(this.kind, core, baseDoc);
    if (this.disposed) {
      handle.dispose();
      return;
    }

    const initialBaseCode =
      this.kind === "jsscript" &&
      isRecord(initialDocument) &&
      isString(initialDocument["code"])
        ? initialDocument["code"]
        : "";
    const bufferedFinalLocalCode =
      this.kind === "jsscript" && this.bufferedCode !== null
        ? this.bufferedCode
        : initialBaseCode;

    if (hasFetchedSnapshot) {
      this.latestRevision = baseRevision;
      this.latestHistory = baseHistory;
      this.onSnapshotReset?.(baseDoc, baseRevision);
      this.onRevisionChange?.(baseRevision);
      this.onHistoryChange?.(baseHistory);
    }

    const sessionBackend = this.wrapBackendForJsScript(this.backend, handle);
    const session = new OptimisticDocumentSession<TDoc>({
      backend: sessionBackend,
      handle,
      kind: this.kind,
      id: this.documentId,
      userId: this.userId,
      editingInstance: this.editingInstance,
      initialRevision: baseRevision,
      initialHistory: baseHistory,
      ...(this.now !== undefined && { now: this.now }),
      onDelta: (delta) => {
        if (this.disposed) return;
        const rev = session.getConfirmedRevision();
        if (rev !== this.latestRevision) {
          this.latestRevision = rev;
          this.onRevisionChange?.(rev);
        }
        if (delta.kind === this.kind) {
          this.onDelta?.(
            delta as ExtraDocumentDelta,
            session.getOptimisticDoc()
          );
        }
      },
      onHistoryChange: (history) => {
        if (this.disposed) return;
        this.latestHistory = history;
        const rev = session.getConfirmedRevision();
        if (rev !== this.latestRevision) {
          this.latestRevision = rev;
          this.onRevisionChange?.(rev);
        }
        this.onHistoryChange?.(history);
      },
      onConflict: (notice) => {
        if (!this.disposed) {
          this.onConflict?.(notice);
        }
      },
      onCrossUserUndoRequired: (prompt) => {
        if (!this.disposed) {
          this.onCrossUserUndoRequired?.(prompt);
        }
      },
      onUiHint: (hint) => {
        if (!this.disposed) {
          this.onUiHint?.(hint);
        }
      }
    });

    this.handle = handle;
    this.session = session;

    const queued = this.bufferedActions.splice(0, this.bufferedActions.length);
    let initCodeConflict = false;
    const readOptimisticCode = (): string => {
      const optDoc = session.getOptimisticDoc() as unknown as Record<
        string,
        unknown
      >;
      return isString(optDoc["code"]) ? optDoc["code"] : "";
    };
    const rebaseBufferedCodeOp = (
      op: DocumentOperation,
      codeContext: BufferedCodeContext | null | undefined,
      label?: string,
      workingCodeOverride?: string
    ): {
      readonly skip: boolean;
      readonly op: DocumentOperation;
      readonly nextCode: string;
    } => {
      const currentCode =
        workingCodeOverride !== undefined
          ? workingCodeOverride
          : readOptimisticCode();
      if (this.kind !== "jsscript" || !codeContext) {
        return { skip: false, op, nextCode: currentCode };
      }
      if (initCodeConflict) {
        return { skip: true, op, nextCode: currentCode };
      }
      if (currentCode === codeContext.baseCode) {
        return { skip: false, op, nextCode: codeContext.localCode };
      }
      const merged = mergeCodeThreeWay(
        codeContext.baseCode,
        codeContext.localCode,
        currentCode
      );
      if (!merged.ok) {
        initCodeConflict = true;
        const mutationId = `init-code-conflict:${this.documentId}`;
        const conflictLabel = label ?? "Edit code";
        const remoteCodeSnapshot = readOptimisticCode();
        const recoverable: RecoverableCodeConflict = {
          mutationId,
          label: conflictLabel,
          baseCode: initialBaseCode,
          localCode: bufferedFinalLocalCode,
          remoteCode: remoteCodeSnapshot,
          restoreLocal: () => {
            if (this.recoverableCodeConflict === recoverable) {
              this.recoverableCodeConflict = null;
            }
            if (this.disposed || !this.session) {
              return null;
            }
            const latestDoc =
              this.session.getOptimisticDoc() as unknown as Record<
                string,
                unknown
              >;
            const latestCode = isString(latestDoc["code"])
              ? latestDoc["code"]
              : "";
            const patch = computeMinimalCodeRangePatch(
              latestCode,
              bufferedFinalLocalCode
            );
            if (!patch) {
              return null;
            }
            return this.applyOp(
              {
                op: "patchCodeRange",
                ...patch
              } as DocumentOperation,
              { label: "Restore local code edits" }
            );
          },
          keepRemote: () => {
            if (this.recoverableCodeConflict === recoverable) {
              this.recoverableCodeConflict = null;
            }
          }
        };
        this.recoverableCodeConflict = recoverable;
        this.onConflict?.({
          mutationId,
          label: conflictLabel,
          reason: "revision_conflict",
          message:
            "Overlapping JS script code conflict with remote changes during initialization",
          recoverableCode: recoverable
        });
        return { skip: true, op, nextCode: currentCode };
      }
      const rebasedPatch = computeMinimalCodeRangePatch(
        currentCode,
        merged.merged
      );
      if (!rebasedPatch) {
        return { skip: true, op, nextCode: merged.merged };
      }
      return {
        skip: false,
        op: {
          op: "patchCodeRange",
          ...rebasedPatch
        } as DocumentOperation,
        nextCode: merged.merged
      };
    };

    for (const action of queued) {
      if (this.disposed) break;
      switch (action.kind) {
        case "op": {
          const rebased = rebaseBufferedCodeOp(
            action.op,
            action.codeContext,
            action.options?.label
          );
          if (!rebased.skip) {
            this.applyOp(rebased.op, action.options);
          }
          break;
        }
        case "batch": {
          if (
            this.kind === "jsscript" &&
            action.codeContexts &&
            action.codeContexts.some((ctx) => ctx !== null)
          ) {
            const rebasedOps: DocumentOperation[] = [];
            let workingCode = readOptimisticCode();
            let batchConflicted = false;
            for (let idx = 0; idx < action.ops.length; idx += 1) {
              const itemOp = action.ops[idx]!;
              const ctx = action.codeContexts[idx] ?? null;
              const rebased = rebaseBufferedCodeOp(
                itemOp,
                ctx,
                action.options?.label,
                workingCode
              );
              workingCode = rebased.nextCode;
              if (initCodeConflict && ctx !== null) {
                batchConflicted = true;
                break;
              }
              if (!rebased.skip) {
                rebasedOps.push(rebased.op);
              }
            }
            if (!batchConflicted && rebasedOps.length > 0) {
              this.applyBatch(rebasedOps, action.options);
            }
          } else {
            this.applyBatch(action.ops, action.options);
          }
          break;
        }
        case "undo":
          this.undo({ allowCrossUserUndo: action.allowCrossUserUndo });
          break;
        case "redo":
          this.redo();
          break;
        case "remote":
          this.onRemoteEvent(action.event);
          break;
      }
    }
  }

  isReady(): boolean {
    return this.session !== null && !this.disposed;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  getInitError(): unknown {
    return this.initError;
  }

  getRecoverableCodeConflict(): RecoverableCodeConflict | null {
    return this.recoverableCodeConflict;
  }

  /** Reconcile confirmed and optimistic handles against the backend snapshot/deltas. */
  async reconcile(): Promise<void> {
    await this.ready;
    if (this.disposed || !this.session) {
      return;
    }
    const nextRev = this.session.getConfirmedRevision() + 1;
    this.session.handleChangeEvent({
      kind: this.kind,
      id: this.documentId,
      revision: nextRev,
      baseRevision: nextRev,
      deltaOmitted: true
    });
    await this.session.flush();
    const rev = this.session.getConfirmedRevision();
    if (rev !== this.latestRevision) {
      this.latestRevision = rev;
      this.onRevisionChange?.(rev);
    }
  }

  getConfirmedRevision(): number {
    return this.session?.getConfirmedRevision() ?? this.latestRevision;
  }

  getHistorySummary(): DocumentHistorySummary {
    return this.session?.getHistorySummary() ?? this.latestHistory;
  }

  /** A tab can close while the WASM handle is loading or a write is in flight. */
  hasPendingMutations(): boolean {
    const state = this.getStateSnapshot();
    return this.bufferedActions.some((action) => action.kind !== "remote") ||
      Boolean(state && (state.hasInFlight || state.pendingCount > 0));
  }

  getStateSnapshot(): OptimisticSessionStateSnapshot | null {
    return this.session?.getStateSnapshot() ?? null;
  }

  getOptimisticDoc(): TDoc | null {
    return this.session ? this.session.getOptimisticDoc() : null;
  }

  getConfirmedDoc(): TDoc | null {
    return this.session ? this.session.getConfirmedDoc() : null;
  }

  /** Apply a single canonical op optimistically in 0 ms inside `extras.wasm`. */
  applyOp(
    op: DocumentOperation,
    options?: ExtraLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.readOnly || this.disposed) {
      return null;
    }
    if (!this.session) {
      let codeContext: BufferedCodeContext | undefined;
      if (this.kind === "jsscript" && isCodeEdit(op)) {
        codeContext = codeEdit(op, this.bufferedCode ?? "");
        this.bufferedCode = codeContext.localCode;
      }
      this.bufferedActions.push({
        kind: "op",
        op,
        options,
        ...(codeContext && { codeContext })
      });
      return null;
    }
    return this.session.applyOp({
      op: this.kind === "jsscript" ? copyCodeOp(op) : op,
      label: options?.label,
      groupId: options?.groupId,
      allowIndependent: options?.allowIndependent,
      requiresMutationId: options?.requiresMutationId
    });
  }

  /** Apply an atomic batch of canonical ops optimistically in 0 ms inside `extras.wasm`. */
  applyBatch(
    ops: readonly DocumentOperation[],
    options?: ExtraLiveOpOptions
  ): OptimisticApplyResult | null {
    if (this.readOnly || this.disposed || ops.length === 0) {
      return null;
    }
    if (!this.session) {
      let codeContexts: Array<BufferedCodeContext | null> | undefined;
      if (this.kind === "jsscript" && ops.some(isCodeEdit)) {
        codeContexts = ops.map((op) => {
          if (!isCodeEdit(op)) return null;
          const edit = codeEdit(op, this.bufferedCode ?? "");
          this.bufferedCode = edit.localCode;
          return edit;
        });
      }
      this.bufferedActions.push({
        kind: "batch",
        ops: [...ops],
        options,
        ...(codeContexts && { codeContexts })
      });
      return null;
    }
    return this.session.applyBatch({
      ops: this.kind === "jsscript" ? ops.map(copyCodeOp) : ops,
      label: options?.label,
      groupId: options?.groupId
    });
  }

  /** Optimistic Cmd+Z undo routed through `OptimisticDocumentSession`. */
  undo(
    options: { readonly allowCrossUserUndo?: boolean } = {}
  ): OptimisticUndoRedoResult | null {
    if (this.readOnly || this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({
        kind: "undo",
        allowCrossUserUndo: options.allowCrossUserUndo
      });
      return null;
    }
    return this.session.undo(options);
  }

  /** Optimistic Cmd+Shift+Z redo routed through `OptimisticDocumentSession`. */
  redo(): OptimisticUndoRedoResult | null {
    if (this.readOnly || this.disposed) {
      return null;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "redo" });
      return null;
    }
    return this.session.redo();
  }

  /** Route a remote `DocumentChangeEvent` into `OptimisticDocumentSession`. */
  onRemoteEvent(event: DocumentChangeEvent): void {
    if (this.disposed) {
      return;
    }
    if (!this.session) {
      this.bufferedActions.push({ kind: "remote", event });
      return;
    }
    this.session.handleChangeEvent(event);
    const rev = this.session.getConfirmedRevision();
    if (rev !== this.latestRevision) {
      this.latestRevision = rev;
      this.onRevisionChange?.(rev);
    }
  }

  /** Flush queued edits and create a server checkpoint via `documents.live.checkpoint`. */
  async checkpoint(
    options: {
      readonly name?: string;
      readonly saveType?: "autosave" | "manual" | "checkpoint";
    } = {}
  ): Promise<DocumentCheckpointOutcome> {
    if (this.readOnly) {
      throw new Error("Cannot checkpoint a read-only document.");
    }
    await this.flush();
    if (this.disposed) {
      throw new Error(
        `ExtraDocumentLiveSession(${this.kind}) has been disposed`
      );
    }
    return this.backend.checkpoint({
      userId: this.userId,
      kind: this.kind,
      id: this.documentId,
      expectedRevision: this.getConfirmedRevision(),
      name: options.name,
      saveType: options.saveType
    });
  }

  /** Emit an ephemeral advisory `uiHint` (never persisted or buffered in Feed). */
  async emitUiHint(
    hintType: DocumentUiHintType,
    payload: Readonly<Record<string, unknown>>
  ): Promise<void> {
    if (this.disposed) {
      return;
    }
    await this.backend.emitUiHint({
      userId: this.userId,
      kind: this.kind,
      id: this.documentId,
      hintType,
      payload,
      editingInstance: this.editingInstance
    });
  }

  /** Wait until initialization and all queued RPCs / catch-up requests settle. */
  async flush(): Promise<void> {
    await this.ready;
    if (this.disposed || !this.session) {
      return;
    }
    await this.session.flush();
  }

  /** Idempotent disposal safe across React StrictMode mount/unmount cycles. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.bufferedActions.length = 0;
    this.release?.();
    this.release = null;
    if (this.session) {
      this.session.dispose();
    } else {
      this.handle?.dispose();
    }
    this.session = null;
    this.handle = null;
  }
}

export function createExtraDocumentLiveSession<TDoc = Record<string, unknown>>(
  options: ExtraDocumentLiveSessionOptions<TDoc>
): ExtraDocumentLiveSession<TDoc> {
  return new ExtraDocumentLiveSession<TDoc>(options);
}
