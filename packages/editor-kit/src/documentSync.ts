import type { DocumentOp, LiveDocumentKind } from "@nodetool-ai/protocol";
import type { StoreApi } from "zustand";
import { createEditingInstance } from "./liveSession.js";
import type { CoreHost } from "./ports.js";
import { getErrorMessage } from "./saveErrors.js";

/** Result returned by an adapter after the server accepts a snapshot. */
export interface DocumentSyncSaveResult {
  readonly updatedAt: string;
}

type FlushResult =
  | { ok: true; updatedAt: string | null }
  | { ok: false; error: string };
export type DocumentSyncStatus =
  | "saved"
  | "unsaved"
  | "saving"
  | "error"
  | "reloaded";

/** Surface-specific persistence and merge behavior used by the shared lifecycle. */
export interface DocumentSyncLifecycle<TDraft> {
  readonly debounceMs?: number;
  readonly retryDelayMs?: number;
  readonly maxRetries?: number;
  readonly getDraft: () => TDraft | null;
  readonly getRevision: () => string | null;
  readonly isDirty: () => boolean;
  readonly save: (
    draft: TDraft,
    revision: string
  ) => Promise<DocumentSyncSaveResult>;
  readonly recoverCasConflict: () => Promise<void>;
  readonly onStatus?: (status: DocumentSyncStatus) => void;
  readonly isCasConflict?: (error: unknown) => boolean;
  readonly isRetryableError?: (error: unknown) => boolean;
  /** Whether a pending save may start now, for editors batching gestures. */
  readonly canSave?: (flush: boolean) => boolean;
}

/**
 * Owns the timing and ordering of one document's writes. The adapter supplies
 * snapshots, persistence, and merge behavior, while this controller ensures
 * edits are debounced, writes never overlap, flushes wait for the active write,
 * and a CAS rejection re-reads before retrying the unchanged draft.
 */
export interface DocumentSyncController {
  markDirty(): void;
  isSaving(): boolean;
  flush(): Promise<FlushResult>;
  /** Keep a pending retry when another view takes over this same draft. */
  handover(): void;
  /** Drain an existing write without starting another when ownership changed. */
  dispose(options?: { flush?: boolean }): void;
}

/** Create the lifecycle controller for one open document. */
export function createDocumentSyncController<TDraft>(
  adapter: DocumentSyncLifecycle<TDraft>
): DocumentSyncController {
  const debounceMs = adapter.debounceMs ?? 750;
  const retryDelayMs = adapter.retryDelayMs ?? 5_000;
  const maxRetries = adapter.maxRetries ?? 3;
  // A flush retries a CAS rejection after each recovery. A recovery that does
  // not advance the revision, or a writer that keeps winning the race, would
  // otherwise turn the retry into an unbounded request loop.
  const maxCasRecoveries = 5;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<FlushResult> | null = null;
  let closing: Promise<FlushResult> | null = null;
  let retryableFailure = false;
  let joinedFlush = false;
  let followupRequested = false;
  let disposed: "flush" | "drain" | undefined;
  let retries = 0;
  const canWrite = (): boolean => disposed !== "drain";

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer);
    }
    timer = null;
  };

  const schedule = (delay = debounceMs): void => {
    clearTimer();
    if (disposed) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void save(false);
    }, delay);
  };

  const failed = (error: unknown): { ok: false; error: string } => {
    adapter.onStatus?.("error");
    retryableFailure =
      adapter.isRetryableError?.(error) !== false && retries < maxRetries;
    if (!disposed && retryableFailure) {
      retries += 1;
      schedule(retryDelayMs);
    } else {
      retries = 0;
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
  };

  const save = (flush: boolean): Promise<FlushResult> => {
    if (inFlight) {
      if (flush) {
        joinedFlush = true;
      }
      return inFlight;
    }
    const draft = adapter.getDraft();
    const revision = adapter.getRevision();
    if ((!flush && disposed) || !draft || !revision || !adapter.isDirty()) {
      return Promise.resolve({ ok: true, updatedAt: revision });
    }
    if (adapter.canSave && !adapter.canSave(flush)) {
      if (!disposed) {
        schedule();
      }
      return Promise.resolve({ ok: true, updatedAt: revision });
    }

    retryableFailure = false;
    const write = async (): Promise<FlushResult> => {
      let nextDraft = draft;
      let nextRevision = revision;
      let casRecoveries = 0;
      try {
        adapter.onStatus?.("saving");
        while (true) {
          try {
            const result = await adapter.save(nextDraft, nextRevision);
            retries = 0;
            adapter.onStatus?.(adapter.isDirty() ? "unsaved" : "saved");
            return { ok: true as const, updatedAt: result.updatedAt };
          } catch (error) {
            if (!canWrite() || !adapter.isCasConflict?.(error)) {
              return failed(error);
            }

            try {
              await adapter.recoverCasConflict();
            } catch (recoveryError) {
              return failed(recoveryError);
            }
            if (!adapter.isDirty()) {
              return { ok: true as const, updatedAt: adapter.getRevision() };
            }
            if (!canWrite() || (!flush && !joinedFlush)) {
              if (!disposed) {
                adapter.onStatus?.("unsaved");
                schedule();
              }
              return {
                ok: false as const,
                error: error instanceof Error ? error.message : String(error)
              };
            }
            const recoveredDraft = adapter.getDraft();
            const recoveredRevision = adapter.getRevision();
            if (!recoveredDraft || !recoveredRevision || !adapter.isDirty()) {
              return { ok: true as const, updatedAt: recoveredRevision };
            }
            casRecoveries += 1;
            if (
              recoveredRevision === nextRevision ||
              casRecoveries >= maxCasRecoveries
            ) {
              adapter.onStatus?.("error");
              return {
                ok: false as const,
                error: error instanceof Error ? error.message : String(error)
              };
            }
            nextDraft = recoveredDraft;
            nextRevision = recoveredRevision;
          }
        }
      } finally {
        inFlight = null;
        joinedFlush = false;
        if (followupRequested) {
          followupRequested = false;
          schedule(0);
        }
      }
    };
    // Install the promise before invoking host code. A status subscriber can
    // flush synchronously, and save can throw before returning its promise.
    let start!: () => void;
    const pending = new Promise<FlushResult>((resolve) => {
      start = () => resolve(write());
    });
    inFlight = pending;
    start();
    return pending;
  };

  return {
    isSaving: () => inFlight !== null,
    markDirty: () => {
      if (disposed) {
        return;
      }
      retries = 0;
      adapter.onStatus?.("unsaved");
      if (inFlight) {
        followupRequested = true;
      }
      schedule();
    },
    handover: () => {
      // The next view keeps the same writer. Resume its debounce only when a
      // transient failure already scheduled a retry. Preserve the retry cap.
      if (timer && retries > 0) {
        schedule(Math.min(debounceMs, retryDelayMs));
      }
    },
    flush: async () => {
      if (closing) {
        return closing;
      }
      clearTimer();
      // A flush takes ownership of the current write boundary. A save may
      // have captured an older draft while the user continued editing, so
      // wait for its result and then explicitly save the newest dirty draft.
      // Leave the newer-edit flag intact until the write settles. Teardown
      // may join this flush and still needs to save a corrected draft even
      // if the one already in flight is permanently rejected.
      if (inFlight) {
        // A caller waiting on an autosave also waits for its CAS retry.
        // Promote the running operation instead of starting another save.
        joinedFlush = true;
        const result = await inFlight;
        if (closing) {
          return closing;
        }
        if (!result.ok) {
          return result;
        }
        // A failed active save may have armed the bounded retry timer. Keep
        // that retry intact when flush reports the failure to its caller.
        clearTimer();
        if (!adapter.isDirty()) {
          return result;
        }
      }
      // One explicit follow-up is enough to cover edits made during the
      // active save. Adapters report their own dirty state, but a malformed
      // adapter that leaves it true must not make flush spin forever.
      return save(true);
    },
    dispose: ({ flush = true } = {}) => {
      if (disposed) {
        return;
      }
      disposed = flush ? "flush" : "drain";
      clearTimer();
      if (!flush) {
        followupRequested = false;
        closing = inFlight ?? Promise.resolve({ ok: true, updatedAt: adapter.getRevision() });
        return;
      }
      if (!inFlight) {
        closing = save(true);
        return;
      }
      // Teardown owns the active save and one final write of a newer draft.
      // Joining flushes must await both, including a transient failure retry.
      joinedFlush = true;
      const newerDraft = followupRequested;
      followupRequested = false;
      closing = inFlight.then((result) =>
        adapter.isDirty() && (result.ok || retryableFailure || newerDraft)
          ? save(true)
          : result
      );
    }
  };
}

/**
 * Where a document editor is in its initial server load. A surface that renders
 * an empty document while `"loading"` looks like an empty document, so surfaces
 * show a spinner until the first load settles.
 */
export type DocumentLoadState = "loading" | "ready" | "error";

/** Retrying an immutable draft on the same base must replay the original write. */
export function createDraftMutationId(): <Draft extends object>(
  draft: Draft,
  revision: string
) => string {
  let last: { draft: object; revision: string; id: string } | undefined;
  return (draft, revision) => {
    if (last?.draft !== draft || last.revision !== revision) {
      last = { draft, revision, id: createEditingInstance() };
    }
    return last.id;
  };
}

export interface DraftNotice {
  readonly updatedAt: string | null;
  readonly ops?: DocumentOp[];
}

export interface DraftWatcher {
  localRevision(): string | null;
  isDirty(): boolean;
  reload(): void;
  merge(notice: DraftNotice): void;
}

export interface DraftSyncOptions {
  readonly live?: boolean;
  readonly invalidateList?: () => void;
  readonly watchDraft?: (id: string, handler: DraftWatcher) => () => void;
}

export interface DraftConnection {
  readonly ready: Promise<DocumentLoadState>;
  handover(): void;
  dispose(): Promise<void>;
}

type DraftStore = Pick<StoreApi<unknown>, "getState">;
type DraftPort = NonNullable<CoreHost["jsScripts" | "scripts" | "storyboards"]>;

interface DraftOwner {
  readonly documents: WeakRef<CoreHost["documents"]>;
  readonly drafts?: WeakRef<DraftPort>;
  readonly userId?: string;
  readonly projectId?: string | null;
}

interface DraftSlot {
  owner?: DraftOwner;
  active: Set<{ owner: DraftOwner; dispose(): Promise<void> }>;
  closing: Set<Promise<void>>;
}

// Several workspace views may wrap the same store. Only the store and ID
// identify its draft, and a closed draft must not retain a host or its ports.
const draftSlots = new WeakMap<DraftStore, Map<string, DraftSlot>>();

function sameDraftOwner(
  owner: DraftOwner,
  host: CoreHost,
  drafts?: DraftPort
): boolean {
  return (
    owner.documents.deref() === host.documents &&
    (drafts ? owner.drafts?.deref() === drafts : !owner.drafts) &&
    owner.userId === host.userId &&
    owner.projectId === host.projectId
  );
}

/** Before the first effect (and on the server), keep layouts from reading a
 * previous host's document while the new owner waits for the store. */
export function isForeignDraft(
  store: DraftStore,
  host: CoreHost,
  id: string,
  drafts?: DraftPort
): boolean {
  const owner = draftSlots.get(store)?.get(id)?.owner;
  return owner !== undefined && !sameDraftOwner(owner, host, drafts);
}

/** Drain old writes before a new owner can read or replace the same draft.
 * The first owner may adopt a locally seeded document. A later host must
 * start without the previous host's history, content or revision token. */
export function connectOwnedDraft({
  store,
  host,
  id,
  drafts,
  reset,
  open
}: {
  store: DraftStore;
  host: CoreHost;
  id: string;
  drafts?: DraftPort;
  reset(): void;
  open(): DraftConnection;
}): DraftConnection {
  const slots = draftSlots.get(store) ?? new Map<string, DraftSlot>();
  draftSlots.set(store, slots);
  const slot: DraftSlot = slots.get(id) ?? {
    active: new Set(),
    closing: new Set()
  };
  slots.set(id, slot);
  const owner: DraftOwner = {
    documents: new WeakRef(host.documents),
    drafts: drafts && new WeakRef(drafts),
    userId: host.userId,
    projectId: host.projectId
  };
  let connection: DraftConnection | undefined;
  let closing: Promise<void> | undefined;
  const start = (): Promise<DocumentLoadState> => {
    if (closing) {
      return Promise.resolve("error");
    }
    const changed = isForeignDraft(store, host, id, drafts);
    slot.owner = owner;
    if (changed) {
      reset();
    }
    if (closing) {
      return Promise.resolve("error");
    }
    connection = open();
    return closing ? Promise.resolve("error") : connection.ready;
  };
  const stop = async (): Promise<void> => {
    // A synchronous subscriber inside open() can request another host
    // before open() has returned its writer. Drain it as soon as it returns.
    if (!connection) {
      await Promise.resolve();
    }
    await connection?.dispose();
  };
  const lease = {
    owner,
    dispose(): Promise<void> {
      if (closing) {
        return closing;
      }
      slot.active.delete(lease);
      // Disposing may publish "saving" synchronously. A subscriber opening
      // another editor must already see the pending write at that point.
      let finish!: (result: Promise<void>) => void;
      const drain = new Promise<void>((resolve) => {
        finish = resolve;
      });
      closing = drain;
      slot.closing.add(drain);
      const clear = (): void => {
        slot.closing.delete(drain);
      };
      void drain.then(clear, clear);
      finish(stop());
      return drain;
    }
  };
  // Claim the slot before calling a predecessor. A nested request must
  // supersede this one and must not be retired by the outer loop.
  const previous = [...slot.active];
  slot.active.add(lease);
  for (const active of previous) {
    if (!sameDraftOwner(active.owner, host, drafts)) {
      void active.dispose();
    }
  }
  return {
    ready: slot.closing.size
      ? Promise.all(slot.closing).then(start, () => "error")
      : start(),
    handover: () => connection?.handover(),
    dispose: lease.dispose
  };
}

interface LiveWriter {
  readonly ready: Promise<void>;
  isDisposed(): boolean;
  hasPendingMutations(): boolean;
  flush(): Promise<void>;
}

interface DraftWriter {
  readonly kind: LiveDocumentKind;
  readonly id: string;
  readonly host: CoreHost;
  readonly options: DraftSyncOptions;
  readonly controller: DocumentSyncController;
  readonly watcher: DraftWatcher;
  load(): Promise<boolean>;
  connect(flush: DocumentSyncController["flush"]): () => void;
  attach(): LiveWriter;
  detach(writer: LiveWriter): void;
  unsubscribe(): void;
}

/** Drain the draft queue before attaching the live writer. Keep exactly one
 * feed active and keep the live handle alive through its final queued edit. */
export function connectDraftWriter(writer: DraftWriter): DraftConnection {
  const { host, kind, id, options, watcher, controller } = writer;
  let live: LiveWriter | undefined;
  let attaching = false;
  let unwatch: (() => void) | undefined;
  let closed = false;
  const open = async (): Promise<DocumentLoadState> => {
    if (!(await writer.load()) || closed) {
      return "error";
    }
    let attach = options.live !== false;
    if (attach) {
      if (!host.readOnly && (watcher.isDirty() || controller.isSaving())) {
        const result = await controller.flush();
        if (closed) {
          return "error";
        }
        attach = result.ok && !watcher.isDirty();
      }
    }
    if (attach) {
      try {
        attaching = true;
        try {
          live = writer.attach();
        } finally {
          attaching = false;
        }
        await live.ready;
        return closed || live.isDisposed() ? "error" : "ready";
      } catch (error) {
        if (closed) {
          return "error";
        }
        if (live) {
          writer.detach(live);
          live = undefined;
        }
        host.notify.reportError(
          new Error(getErrorMessage(error)),
          `Open ${kind}`
        );
        // A live-only host has no loaded draft or compare-and-swap revision.
        if (!watcher.localRevision()) {
          return "error";
        }
        // Edits made while the live handle initialized were buffered locally.
        // Their change notifications ran while the draft writer was paused.
        if (!host.readOnly && watcher.isDirty()) {
          controller.markDirty();
        }
      }
    }
    unwatch =
      options.watchDraft?.(id, watcher) ??
      host.documents.subscribe(kind, id, () => {
        if (host.readOnly || !watcher.isDirty()) {
          watcher.reload();
        } else {
          watcher.merge({ updatedAt: null });
        }
      });
    return "ready";
  };
  const ready: Promise<DocumentLoadState> = open().catch((error: unknown) => {
    if (!closed) {
      host.notify.reportError(
        new Error(getErrorMessage(error)),
        `Open ${kind}`
      );
    }
    return "error";
  });
  const disconnect = writer.connect(async () => {
    if ((await ready) !== "ready" || closed) {
      return { ok: false, error: `The ${kind} is not open.` };
    }
    if (live && !host.readOnly) {
      if (live.isDisposed()) {
        return { ok: false, error: `The ${kind} session has closed.` };
      }
      try {
        await live.flush();
      } catch (error) {
        return { ok: false, error: getErrorMessage(error) };
      }
    } else if (!host.readOnly) {
      return controller.flush();
    }
    return { ok: true, updatedAt: watcher.localRevision() };
  });
  return {
    ready,
    handover: controller.handover,
    async dispose() {
      if (closed) {
        return;
      }
      closed = true;
      // Publishing the handle may synchronously unmount this view from
      // inside attach(). Let it return the handle before choosing a writer.
      if (attaching) {
        await Promise.resolve();
      }
      // One broken host cleanup must not strand the other listeners or
      // skip the final write. Report it only after that write has drained.
      let cleanupError: Error | undefined;
      for (const release of [disconnect, unwatch, () => writer.unsubscribe()]) {
        try {
          release?.();
        } catch (error) {
          cleanupError ??=
            error instanceof Error ? error : new Error(getErrorMessage(error));
        }
      }
      // Only a writable detached draft owns a final save. A live session
      // already owns its buffered edits, including while ready is pending.
      const ownsDraft = !live && !host.readOnly;
      controller.dispose({ flush: ownsDraft });
      if (ownsDraft || controller.isSaving()) {
        await controller.flush();
      }
      if (live) {
        try {
          if (!host.readOnly && live.hasPendingMutations()) {
            await live.flush();
          }
        } catch (error) {
          host.notify.reportError(
            new Error(getErrorMessage(error)),
            `Save ${kind}`
          );
        } finally {
          writer.detach(live);
        }
      }
      if (cleanupError) {
        throw cleanupError;
      }
    }
  };
}
