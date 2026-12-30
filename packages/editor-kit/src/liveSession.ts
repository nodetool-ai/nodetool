import {
  OptimisticDocumentSession,
  type CrossUserUndoPrompt,
  type OptimisticApplyResult,
  type OptimisticConflictNotice,
  type OptimisticDocumentHandle,
  type OptimisticSessionStateSnapshot,
  type OptimisticUndoRedoResult,
  type ProjectScope
} from "@nodetool-ai/document-client";
import {
  EMPTY_DOCUMENT_HISTORY_SUMMARY,
  type DocumentChangeEvent,
  type DocumentCheckpointOutcome,
  type DocumentDelta,
  type DocumentHistorySummary,
  type DocumentOperation,
  type DocumentUiHintEvent,
  type DocumentUiHintType,
  type LiveDocumentKind
} from "@nodetool-ai/protocol";
import type { CoreHost, DocumentsPort } from "./ports.js";

export function createEditingInstance(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface LiveOpOptions {
  readonly label?: string;
  readonly groupId?: string;
  readonly allowIndependent?: boolean;
  readonly requiresMutationId?: string;
}

export type BufferedAction<Op> =
  | { readonly kind: "op"; readonly op: Op; readonly options?: LiveOpOptions }
  | { readonly kind: "batch"; readonly ops: readonly Op[]; readonly options?: LiveOpOptions }
  | { readonly kind: "undo"; readonly allowCrossUserUndo?: boolean }
  | { readonly kind: "redo" }
  | { readonly kind: "remote"; readonly event: DocumentChangeEvent };

export interface LiveSessionOptions<T, Op extends DocumentOperation, Delta extends DocumentDelta> {
  readonly initialDocument: T;
  readonly initialRevision?: number;
  readonly initialHistory?: DocumentHistorySummary;
  readonly userId?: string;
  readonly scope?: ProjectScope;
  readonly editingInstance?: string;
  readonly readOnly?: boolean;
  readonly onReadOnlyAttempt?: () => void;
  readonly fetchInitialSnapshot?: boolean;
  readonly now?: () => number;
  readonly onDelta?: (delta: Delta) => void;
  readonly onSnapshotReset?: (doc: T, revision: number) => void;
  readonly onHistoryChange?: (history: DocumentHistorySummary) => void;
  readonly onRevisionChange?: (revision: number) => void;
  readonly onConflict?: (notice: OptimisticConflictNotice) => void;
  readonly onCrossUserUndoRequired?: (prompt: CrossUserUndoPrompt) => void;
  readonly onUiHint?: (hint: DocumentUiHintEvent) => void;
  readonly onReconcileError?: (error: unknown) => void;
  readonly onInitError?: (error: unknown, actions: readonly BufferedAction<Op>[]) => void;
}

interface Adapter<T, Op extends DocumentOperation, Delta extends DocumentDelta>
  extends LiveSessionOptions<T, Op, Delta> {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly documents: DocumentsPort;
  readonly loadHandle: () => Promise<(doc: T) => OptimisticDocumentHandle<T>>;
  readonly mergeSnapshot?: (snapshot: T, initial: T) => T;
}

/** All subscriptions start before the first read, including specialized workflow and extras handles. */
export function subscribeSession(
  subscribe: DocumentsPort["subscribe"],
  kind: LiveDocumentKind,
  id: string,
  session: {
    isDisposed(): boolean;
    onRemoteEvent(event: DocumentChangeEvent): void;
    reconcile(): Promise<void>;
  },
  onError?: (error: unknown) => void
): () => void {
  let subscribing = true;
  const release = subscribe(kind, id, (event) => {
    if (session.isDisposed()) {
      return;
    }
    if (event) {
      session.onRemoteEvent(event);
    } else {
      // Only a synchronous subscription callback can run before ready is assigned.
      // Start later reconnects immediately so a following flush waits for catch-up.
      const pending = subscribing
        ? Promise.resolve().then(() => session.isDisposed() ? undefined : session.reconcile())
        : session.reconcile();
      void pending.catch((error: unknown) => {
        if (!session.isDisposed()) {
          onError?.(error);
        }
      });
    }
  });
  subscribing = false;
  return release;
}

/** Owns a single mount. The document client owns rebase, history, retries and mutation IDs. */
export class LiveSession<T, Op extends DocumentOperation, Delta extends DocumentDelta> {
  readonly editingInstance: string;
  readonly ready: Promise<void>;
  private readonly release: () => void;
  private replaying = false;
  private readonly userId: string;
  private readonly buffered: BufferedAction<Op>[] = [];
  private client: OptimisticDocumentSession<T> | null = null;
  private history: DocumentHistorySummary;
  private revision: number;
  private initError: unknown = null;
  private disposed = false;

  constructor(private readonly adapter: Adapter<T, Op, Delta>) {
    this.userId = adapter.userId ?? "current";
    this.editingInstance = adapter.editingInstance ?? createEditingInstance();
    this.revision = adapter.initialRevision ?? 0;
    this.history = { ...(adapter.initialHistory ?? EMPTY_DOCUMENT_HISTORY_SUMMARY) };
    this.release = subscribeSession(
      adapter.documents.subscribe.bind(adapter.documents), adapter.kind, adapter.id, this, adapter.onReconcileError
    );
    this.ready = this.initialize().catch((error: unknown) => {
      if (!this.disposed) {
        this.initError = error;
        const actions = this.buffered.splice(0);
        this.dispose();
        adapter.onInitError?.(error, actions);
        throw error;
      }
    });
  }

  private async initialize(): Promise<void> {
    const { initialDocument, kind, id, scope, documents, loadHandle, fetchInitialSnapshot } = this.adapter;
    const [createHandle, snapshot] = await Promise.all([
      loadHandle(),
      fetchInitialSnapshot
        ? documents.getSnapshot<T>({ userId: this.userId, kind, id, scope })
        : undefined
    ]);
    if (this.disposed) {
      return;
    }
    let base = initialDocument;
    if (snapshot && snapshot.revision >= this.revision) {
      base = this.adapter.mergeSnapshot?.(snapshot.document, initialDocument) ?? snapshot.document;
      this.revision = snapshot.revision;
      this.history = { ...(snapshot.history ?? EMPTY_DOCUMENT_HISTORY_SUMMARY) };
      this.adapter.onSnapshotReset?.(base, this.revision);
      this.adapter.onRevisionChange?.(this.revision);
      this.adapter.onHistoryChange?.(this.history);
    }
    if (this.disposed) {
      return;
    }
    const handle = createHandle(base);
    try {
      this.client = new OptimisticDocumentSession({
        backend: documents,
        handle, kind, id, scope,
        userId: this.userId,
        editingInstance: this.editingInstance,
        initialRevision: this.revision,
        initialHistory: this.history,
        now: this.adapter.now,
        onDelta: (delta) => {
          if (!this.disposed && delta.kind === kind) {
            this.updateRevision();
            this.adapter.onDelta?.(delta as Delta);
          }
        },
        onHistoryChange: (history) => {
          if (!this.disposed) {
            this.history = history;
            this.updateRevision();
            this.adapter.onHistoryChange?.(history);
          }
        },
        onConflict: (notice) => {
          if (!this.disposed) {
            this.adapter.onConflict?.(notice);
          }
        },
        onCrossUserUndoRequired: (prompt) => {
          if (!this.disposed) {
            this.adapter.onCrossUserUndoRequired?.(prompt);
          }
        },
        onUiHint: (hint) => {
          if (!this.disposed) {
            this.adapter.onUiHint?.(hint);
          }
        }
      });
    } catch (error) {
      handle.dispose();
      throw error;
    }
    // A replayed op can synchronously publish another event. Append it after
    // the already buffered actions and leave only unprocessed work on failure.
    this.replaying = true;
    let applied = 0;
    try {
      while (applied < this.buffered.length && !this.disposed) {
        const action = this.buffered[applied];
        switch (action.kind) {
          case "op":
            this.client.applyOp({ op: action.op, ...action.options });
            break;
          case "batch":
            this.client.applyBatch({ ops: action.ops, ...action.options });
            break;
          case "undo":
            this.client.undo({ allowCrossUserUndo: action.allowCrossUserUndo });
            break;
          case "redo":
            this.client.redo();
            break;
          case "remote":
            this.client.handleChangeEvent(action.event);
            this.updateRevision();
            break;
        }
        applied += 1;
      }
    } finally {
      this.buffered.splice(0, applied);
      this.replaying = false;
    }
  }

  private updateRevision(): void {
    const revision = this.getConfirmedRevision();
    if (!this.disposed && revision !== this.revision) {
      this.revision = revision;
      this.adapter.onRevisionChange?.(revision);
    }
  }

  isReady(): boolean {
    return this.client !== null && !this.disposed;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  getInitError(): unknown {
    return this.initError;
  }

  hasInitFailed(): boolean {
    return this.initError !== null;
  }

  hasPendingMutations(): boolean {
    const state = this.client?.getStateSnapshot();
    return state
      ? state.hasInFlight || state.pendingCount > 0
      : this.buffered.some((action) => action.kind !== "remote");
  }

  async reconcile(): Promise<void> {
    await this.ready;
    if (!this.client) {
      return;
    }
    if (this.client.getStateSnapshot().catchUpActive) {
      await this.client.flush();
    }
    if (this.client && !this.client.getStateSnapshot().catchUpActive) {
      const next = this.client.getConfirmedRevision() + 1;
      this.client.handleChangeEvent({
        kind: this.adapter.kind, id: this.adapter.id, revision: next, baseRevision: next, deltaOmitted: true
      });
    }
    await this.flush();
  }

  getConfirmedRevision(): number {
    return this.client?.getConfirmedRevision() ?? this.revision;
  }

  getHistorySummary(): DocumentHistorySummary {
    return this.client?.getHistorySummary() ?? this.history;
  }

  getStateSnapshot(): OptimisticSessionStateSnapshot | null {
    return this.client?.getStateSnapshot() ?? null;
  }

  getOptimisticDoc(): T | null {
    return this.client?.getOptimisticDoc() ?? null;
  }

  getConfirmedDoc(): T | null {
    return this.client?.getConfirmedDoc() ?? null;
  }

  private blockWrite(): boolean {
    if (this.disposed) {
      return true;
    }
    if (this.adapter.readOnly) {
      this.adapter.onReadOnlyAttempt?.();
      return true;
    }
    return false;
  }

  applyOp(op: Op, options?: LiveOpOptions): OptimisticApplyResult | null {
    if (this.blockWrite()) {
      return null;
    }
    if (!this.client || this.replaying) {
      this.buffered.push({ kind: "op", op, options });
      return null;
    }
    return this.client.applyOp({ op, ...options });
  }

  applyBatch(ops: readonly Op[], options?: LiveOpOptions): OptimisticApplyResult | null {
    if (this.blockWrite() || ops.length === 0) {
      return null;
    }
    if (!this.client || this.replaying) {
      this.buffered.push({ kind: "batch", ops: [...ops], options });
      return null;
    }
    return this.client.applyBatch({ ops, label: options?.label, groupId: options?.groupId });
  }

  undo(options: { readonly allowCrossUserUndo?: boolean } = {}): OptimisticUndoRedoResult | null {
    if (this.blockWrite()) {
      return null;
    }
    if (!this.client || this.replaying) {
      this.buffered.push({ kind: "undo", ...options });
      return null;
    }
    return this.client.undo(options);
  }

  redo(): OptimisticUndoRedoResult | null {
    if (this.blockWrite()) {
      return null;
    }
    if (!this.client || this.replaying) {
      this.buffered.push({ kind: "redo" });
      return null;
    }
    return this.client.redo();
  }

  onRemoteEvent(event: DocumentChangeEvent): void {
    if (this.disposed || event.kind !== this.adapter.kind || event.id !== this.adapter.id) {
      return;
    }
    if (!this.client || this.replaying) {
      this.buffered.push({ kind: "remote", event });
      return;
    }
    this.client.handleChangeEvent(event);
    this.updateRevision();
  }

  async checkpoint(options: {
    readonly name?: string;
    readonly saveType?: "autosave" | "manual" | "checkpoint";
  } = {}): Promise<DocumentCheckpointOutcome> {
    if (this.adapter.readOnly) {
      throw new Error("Cannot checkpoint a read-only document.");
    }
    await this.flush();
    if (this.disposed) {
      throw new Error("The document session has been disposed.");
    }
    const { documents, kind, id, scope } = this.adapter;
    return documents.checkpoint({
      userId: this.userId, kind, id, scope, expectedRevision: this.getConfirmedRevision(), ...options
    });
  }

  async emitUiHint(hintType: DocumentUiHintType, payload: Readonly<Record<string, unknown>>): Promise<void> {
    if (!this.disposed && !this.adapter.readOnly) {
      const { documents, kind, id, scope } = this.adapter;
      await documents.emitUiHint({
        userId: this.userId, kind, id, scope, hintType, payload, editingInstance: this.editingInstance
      });
    }
  }

  async flush(): Promise<void> {
    await this.ready;
    await this.client?.flush();
    this.updateRevision();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.release();
    this.buffered.length = 0;
    this.client?.dispose();
    this.client = null;
  }
}

export interface LiveDocumentStoreState<T, Delta, Session> {
  readonly liveSessions: Readonly<Record<string, Session | undefined>>;
  applyLiveDelta(id: string, delta: Delta): void;
  applyLiveSnapshot(id: string, doc: T, revision: number): void;
  setLiveHistory(id: string, history: DocumentHistorySummary): void;
  setLiveRevision(id: string, revision: number): void;
  attachLiveSession(id: string, session: Session): void;
  detachLiveSession(id: string): void;
}

export interface AttachLiveDocumentSessionOptions<T, Delta> {
  readonly documents: DocumentsPort;
  readonly userId: string | undefined;
  readonly editingInstance: string;
  readonly readOnly: boolean | undefined;
  readonly fetchInitialSnapshot: true;
  readonly initialDocument: T;
  readonly onDelta: (delta: Delta) => void;
  readonly onSnapshotReset: (doc: T, revision: number) => void;
  readonly onHistoryChange: (history: DocumentHistorySummary) => void;
  readonly onRevisionChange: (revision: number) => void;
  readonly onConflict: (notice: OptimisticConflictNotice) => void;
  readonly onReconcileError: (error: unknown) => void;
  readonly onInitError: () => void;
}

export interface AttachLiveDocumentParams<
  T,
  Delta,
  Session,
  State extends LiveDocumentStoreState<T, Delta, Session>
> {
  readonly store: { getState(): State };
  readonly host: CoreHost;
  readonly id: string;
  readonly editingInstance: string;
  readonly refreshLabel: string;
  readonly prepare: (state: State, id: string) => T;
  readonly createSession: (options: AttachLiveDocumentSessionOptions<T, Delta>) => Session;
}

/** Only this mount owns the optimistic handle. The document backend owns confirmed history. */
export function attachLiveDocument<
  T,
  Delta,
  Session,
  State extends LiveDocumentStoreState<T, Delta, Session>
>({
  store, host, id, editingInstance, refreshLabel, prepare, createSession
}: AttachLiveDocumentParams<T, Delta, Session, State>): Session {
  const initialDocument = prepare(store.getState(), id);
  const session = createSession({
    documents: host.documents,
    userId: host.userId,
    editingInstance,
    readOnly: host.readOnly,
    fetchInitialSnapshot: true,
    initialDocument,
    onDelta: (delta) => store.getState().applyLiveDelta(id, delta),
    onSnapshotReset: (doc, revision) => store.getState().applyLiveSnapshot(id, doc, revision),
    onHistoryChange: (history) => store.getState().setLiveHistory(id, history),
    onRevisionChange: (revision) => store.getState().setLiveRevision(id, revision),
    onConflict: (notice) => host.notify.notify({ severity: "warning", message: notice.message }),
    onReconcileError: (error) => host.notify.reportError(
      error instanceof Error ? error : new Error(String(error)), refreshLabel
    ),
    onInitError() {
      if (store.getState().liveSessions[id] === session) {
        store.getState().detachLiveSession(id);
      }
    }
  });
  store.getState().attachLiveSession(id, session);
  return session;
}
