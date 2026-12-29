/**
 * Document Sync
 *
 * An open editor holds one row of a document table (timeline sequence, image
 * document, storyboard, script, application, or the asset of a Markdown
 * document) and autosaves it back with a
 * compare-and-swap on `updated_at`. Anything else that writes the same row —
 * an agent running headless doc-ops, the CLI, another tab — used to be
 * invisible until the next save collided with it.
 *
 * The backend already broadcasts every DBModel write as a `resource_change`
 * carrying the row's new `updated_at` and, when the writer attached them, the
 * per-merge-unit ops (see `packages/websocket/src/websocket-client-session.ts`
 * `onModelChange`). This module routes those notices to whichever editor has
 * that row open:
 *
 *   - The token matches what the editor last saved → it is the editor's own
 *     write echoing back. Ignore it.
 *   - The editor is clean → pull the server copy in (`reload`).
 *   - The editor has unsaved edits → merge the external change per merge
 *     unit (`merge`). Where both sides touched the same unit the draft wins
 *     and the refused value lands in the conflict banner. A write with no ops
 *     counts as a whole-document replacement.
 *
 * This is the canonical editor synchronization seam. New editors compose this
 * controller and registry rather than implementing their own debounce,
 * serialization, flush, CAS-recovery, or external-change lifecycle. The
 * checked inventory is documented in `docs/document-sync.md`.
 */
import type { DocumentOp } from "@nodetool-ai/protocol";
import { ensureLiveWebSocketConnection } from "./liveWebSocketConnection";

/** Result returned by an adapter after the server accepts a snapshot. */
export interface DocumentSyncSaveResult {
  readonly updatedAt: string;
}

/** Surface-specific persistence and merge behavior used by the shared lifecycle. */
export interface DocumentSyncLifecycle<TDraft> {
  readonly debounceMs?: number;
  readonly retryDelayMs?: number;
  readonly maxRetries?: number;
  readonly getDraft: () => TDraft | null;
  readonly getRevision: () => string | null;
  readonly isDirty: () => boolean;
  readonly save: (draft: TDraft, revision: string) => Promise<DocumentSyncSaveResult>;
  readonly recoverCasConflict: () => Promise<void>;
  readonly onStatus?: (status: "saved" | "unsaved" | "saving" | "error" | "reloaded") => void;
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
  flush(): Promise<{ ok: true; updatedAt: string | null } | { ok: false; error: string }>;
  dispose(): void;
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
  let inFlight: Promise<{ ok: true; updatedAt: string | null } | { ok: false; error: string }> | null = null;
  let flushRequested = false;
  let followupRequested = false;
  let disposed = false;
  let retries = 0;

  const clearTimer = (): void => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const schedule = (delay = debounceMs): void => {
    clearTimer();
    if (disposed) return;
    timer = setTimeout(() => {
      timer = null;
      void save(false);
    }, delay);
  };

  const save = (flush: boolean): Promise<{ ok: true; updatedAt: string | null } | { ok: false; error: string }> => {
    if (inFlight) {
      if (flush) flushRequested = true;
      return inFlight;
    }
    const draft = adapter.getDraft();
    const revision = adapter.getRevision();
    if ((!flush && disposed) || !draft || !revision || !adapter.isDirty()) {
      return Promise.resolve({ ok: true, updatedAt: revision });
    }
    if (adapter.canSave && !adapter.canSave(flush)) {
      if (!disposed) schedule();
      return Promise.resolve({ ok: true, updatedAt: revision });
    }

    adapter.onStatus?.("saving");
    const pending = (async () => {
      let nextDraft = draft;
      let nextRevision = revision;
      let casRecoveries = 0;
      try {
        while (true) {
          try {
            const result = await adapter.save(nextDraft, nextRevision);
            retries = 0;
            adapter.onStatus?.(adapter.isDirty() ? "unsaved" : "saved");
            return { ok: true as const, updatedAt: result.updatedAt };
          } catch (error) {
            if (!adapter.isCasConflict?.(error)) {
              adapter.onStatus?.("error");
              if (!disposed && adapter.isRetryableError?.(error) !== false && retries < maxRetries) {
                retries += 1;
                schedule(retryDelayMs);
              } else {
                retries = 0;
              }
              return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
            }

            try {
              await adapter.recoverCasConflict();
            } catch (recoveryError) {
              adapter.onStatus?.("error");
              return {
                ok: false as const,
                error: recoveryError instanceof Error ? recoveryError.message : String(recoveryError)
              };
            }
            if (!adapter.isDirty()) {
              return { ok: true as const, updatedAt: adapter.getRevision() };
            }
            if (!flush) {
              if (!disposed) {
                adapter.onStatus?.("unsaved");
                schedule();
              }
              return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
            }
            const recoveredDraft = adapter.getDraft();
            const recoveredRevision = adapter.getRevision();
            if (!recoveredDraft || !recoveredRevision || !adapter.isDirty()) {
              return { ok: true as const, updatedAt: recoveredRevision };
            }
            casRecoveries += 1;
            if (recoveredRevision === nextRevision || casRecoveries >= maxCasRecoveries) {
              adapter.onStatus?.("error");
              return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
            }
            nextDraft = recoveredDraft;
            nextRevision = recoveredRevision;
          }
        }
      } finally {
        inFlight = null;
        if (flushRequested) {
          flushRequested = false;
          followupRequested = false;
          void save(true);
        } else if (followupRequested) {
          followupRequested = false;
          schedule(0);
        }
      }
    })();
    inFlight = pending;
    return pending;
  };

  return {
    isSaving: () => inFlight !== null,
    markDirty: () => {
      if (disposed) return;
      retries = 0;
      adapter.onStatus?.("unsaved");
      if (inFlight) {
        followupRequested = true;
      }
      schedule();
    },
    flush: async () => {
      clearTimer();
      // A flush takes ownership of the current write boundary. A save may
      // have captured an older draft while the user continued editing, so
      // wait for its result and then explicitly save the newest dirty draft.
      // Keep the follow-up flags out of the way while doing that to avoid a
      // second timer-driven save racing the flush.
      if (inFlight) {
        followupRequested = false;
        const result = await inFlight;
        if (!result.ok) return result;
        // A failed active save may have armed the bounded retry timer. Keep
        // that retry intact when flush reports the failure to its caller.
        clearTimer();
        followupRequested = false;
        if (!adapter.isDirty()) return result;
      }
      // One explicit follow-up is enough to cover edits made during the
      // active save. Adapters report their own dirty state, but a malformed
      // adapter that leaves it true must not make flush spin forever.
      return save(true);
    },
    dispose: () => {
      disposed = true;
      clearTimer();
      if (inFlight) flushRequested = true;
      else void save(true);
    }
  };
}

/**
 * Where a document editor is in its initial server load. A surface that renders
 * an empty document while `"loading"` looks like an empty document, so surfaces
 * show a spinner until the first load settles.
 */
export type DocumentLoadState = "loading" | "ready" | "error";

/** `resource_type` as the backend spells it: the lowercased model class name. */
export type SyncedDocumentType =
  | "asset"
  | "timelinesequence"
  | "imagedocument"
  | "storyboard"
  | "script"
  | "jsscript"
  | "game"
  | "application";

interface DocumentChangeNotice {
  event: "created" | "updated" | "deleted";
  id: string;
  /** The row's `updated_at` after the write, when the backend forwarded it. */
  updatedAt: string | null;
  /** The per-merge-unit ops the external write was made with, when attached. */
  ops?: DocumentOp[];
}

interface DocumentSyncSubscriber {
  /** The `updated_at` token the editor last read or wrote. */
  localRevision: () => string | null;
  /** Whether the editor holds edits the server has not accepted yet. */
  isDirty: () => boolean;
  /** Pull the server copy into the editor. Only called when it is clean. */
  reload: () => void;
  /**
   * Merge an external change into the dirty draft. Called instead of `reload`
   * when the editor is dirty. The implementation fetches the server copy,
   * runs the merge engine with the surface's adapter, applies the result
   * without touching undo history, and registers conflicts.
   */
  merge?: (notice: DocumentChangeNotice) => void;
  /**
   * Called for notices no other field handled — today, a delete of the open
   * row. Defaults to nothing; surfaces surface deletions themselves.
   */
  onExternalChange?: (notice: DocumentChangeNotice) => void;
  /**
   * Save the draft now. A workflow run started from the app calls it first,
   * so the run reads what the user sees (document editor PRD R12).
   */
  flush?: () => Promise<void>;
}

const subscribers = new Map<string, Map<string, DocumentSyncSubscriber>>();

const keyOf = (type: SyncedDocumentType, id: string): string => `${type}:${id}`;

let nextSubscriberId = 0;

/**
 * Register an open editor for `id`. Returns the unsubscribe function; call it
 * on unmount. Several editors may watch the same row (a list panel and the
 * editor itself) — each gets its own notice.
 */
export function registerDocumentSync(
  type: SyncedDocumentType,
  id: string,
  subscriber: DocumentSyncSubscriber
): () => void {
  ensureLiveWebSocketConnection();
  const key = keyOf(type, id);
  const entry = subscribers.get(key) ?? new Map<string, DocumentSyncSubscriber>();
  const subscriberId = `s${++nextSubscriberId}`;
  entry.set(subscriberId, subscriber);
  subscribers.set(key, entry);
  return () => {
    const current = subscribers.get(key);
    if (!current) return;
    current.delete(subscriberId);
    if (current.size === 0) subscribers.delete(key);
  };
}

/**
 * Route one `resource_change` notice to the editors holding that row.
 *
 * Called from `handleResourceChange`; exported for tests.
 */
export function handleDocumentResourceChange(
  type: SyncedDocumentType,
  notice: DocumentChangeNotice
): void {
  const entry = subscribers.get(keyOf(type, notice.id));
  if (!entry || entry.size === 0) return;

  for (const subscriber of [...entry.values()]) {
    if (notice.event === "created") continue;
    if (notice.event === "updated") {
      // Our own write coming back around. Without the token we cannot tell,
      // so fall through — the merge and reload branches below are both
      // non-destructive.
      if (notice.updatedAt && notice.updatedAt === subscriber.localRevision()) {
        continue;
      }
      if (!subscriber.isDirty()) {
        subscriber.reload();
        continue;
      }
      if (subscriber.merge) {
        subscriber.merge(notice);
        continue;
      }
    }
    if (subscriber.onExternalChange) subscriber.onExternalChange(notice);
  }
}

/**
 * Save every open editor's unsaved draft. A failed save is logged and does
 * not stop the others: the caller goes ahead with what is stored. Returns
 * null, without waiting, when no editor holds a draft.
 */
export function flushDocumentDrafts(): Promise<void> | null {
  const pending: Promise<void>[] = [];
  for (const entry of subscribers.values()) {
    for (const subscriber of entry.values()) {
      if (subscriber.flush && subscriber.isDirty()) {
        pending.push(
          subscriber.flush().catch((error: unknown) => {
            console.error("Failed to save a document draft before a run", error);
          })
        );
      }
    }
  }
  return pending.length > 0 ? Promise.all(pending).then(() => undefined) : null;
}

/** Whether an open editor holds edits the server has not accepted yet. */
export function hasUnsavedDocumentDrafts(): boolean {
  return [...subscribers.values()].some((entry) =>
    [...entry.values()].some((subscriber) => subscriber.isDirty())
  );
}

/** Test seam: drop every registration. */
export function clearDocumentSyncSubscribers(): void {
  subscribers.clear();
}
