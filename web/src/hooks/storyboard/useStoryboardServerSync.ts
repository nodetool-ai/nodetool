/**
 * useStoryboardServerSync
 *
 * Server persistence for one storyboard tab. The shared document-sync
 * controller owns debounce, ordering, CAS retry, and teardown flushing. This
 * hook supplies the Storyboard-specific wire conversion and shot merge
 * adapter, so external changes remain shot-level and never enter undo history.
 *
 * A read-only view (a mini app widget) only loads the board and reloads it on
 * external writes. It never saves, so a view cannot race the writer it shows.
 */

import { useEffect, useRef, useState } from "react";
import { trpc, trpcClient } from "../../trpc/client";
import {
  useStoryboardStore,
  type StoryboardBoard
} from "../../stores/storyboard/StoryboardStore";
import type { DocumentOp, Shot } from "@nodetool-ai/protocol";
import { getErrorMessage } from "../../utils/errorHandling";
import {
  createDocumentSyncController,
  registerDocumentSync,
  type DocumentLoadState,
  type DocumentSyncController
} from "../../stores/documentSync";
import { mergeByUnits, type MergeConflict } from "../../stores/documentMerge";
import { useConflictStore } from "../../stores/ConflictStore";
import { useNotificationStore } from "../../stores/NotificationStore";
import {
  createStoryboardLiveSession,
  storyboardBoardToLiveDocument,
  type StoryboardBufferedAction,
  type StoryboardLiveSession
} from "../../stores/storyboard/storyboardLiveSession";
import type { DocumentsLiveTrpcClient } from "../../stores/workflowLiveSession";
import { storyboardMergeAdapter } from "../../stores/storyboard/merge";

function getDocumentsLiveClient(): DocumentsLiveTrpcClient | undefined {
  return (
    trpcClient as unknown as { documents?: { live?: DocumentsLiveTrpcClient } }
  ).documents?.live;
}

const retainedStoryboardLiveSessions = new Map<
  string,
  { session: StoryboardLiveSession; refs: number }
>();

function retainStoryboardLiveSession(boardId: string): () => void {
  const existing = retainedStoryboardLiveSessions.get(boardId);
  if (existing && !existing.session.isDisposed()) {
    existing.refs += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseStoryboardLiveSession(boardId, existing.session);
    };
  }
  const liveClient = getDocumentsLiveClient();
  const initialBoard = useStoryboardStore.getState().boards[boardId];
  if (!liveClient || !initialBoard) {
    return () => {};
  }
  const session = createStoryboardLiveSession({
    storyboardId: boardId,
    initialDocument: storyboardBoardToLiveDocument(initialBoard),
    trpcLiveClient: liveClient,
    fetchInitialSnapshot: true,
    onDelta: (delta) => {
      useStoryboardStore.getState().applyLiveDelta(boardId, delta);
    },
    onSnapshotReset: (doc, revision) => {
      useStoryboardStore.getState().applyLiveSnapshot(boardId, doc, revision);
    },
    onHistoryChange: (history) => {
      useStoryboardStore.getState().setLiveHistory(boardId, history);
    },
    onRevisionChange: (revision) => {
      useStoryboardStore.getState().setLiveRevision(boardId, revision);
    },
    onConflict: (notice) => {
      useNotificationStore.getState().addNotification({
        type: "warning",
        alert: true,
        dismissable: true,
        dedupeKey: `storyboard-live-conflict:${boardId}`,
        replaceExisting: true,
        content: notice.message
      });
    },
    onInitError: (_error, buffered: readonly StoryboardBufferedAction[]) => {
      const entry = retainedStoryboardLiveSessions.get(boardId);
      if (entry?.session === session) {
        retainedStoryboardLiveSessions.delete(boardId);
      }
      if (useStoryboardStore.getState().liveSessions[boardId] === session) {
        useStoryboardStore.getState().detachLiveSession(boardId);
      }
      if (buffered.length > 0) {
        useStoryboardSaveStatusStore.getState().setStatus(boardId, "unsaved");
      }
    }
  });
  retainedStoryboardLiveSessions.set(boardId, { session, refs: 1 });
  useStoryboardStore.getState().attachLiveSession(boardId, session);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseStoryboardLiveSession(boardId, session);
  };
}

function releaseStoryboardLiveSession(
  boardId: string,
  session: StoryboardLiveSession
): void {
  const entry = retainedStoryboardLiveSessions.get(boardId);
  if (!entry || entry.session !== session) {
    return;
  }
  entry.refs -= 1;
  if (entry.refs > 0) {
    return;
  }
  retainedStoryboardLiveSessions.delete(boardId);
  if (useStoryboardStore.getState().liveSessions[boardId] === session) {
    useStoryboardStore.getState().detachLiveSession(boardId);
  } else {
    session.dispose();
  }
}

function hasActiveStoryboardLiveSession(boardId: string): boolean {
  const session = useStoryboardStore.getState().liveSessions[boardId];
  return Boolean(session && !session.isDisposed());
}
import { useStoryboardSaveStatusStore } from "../../stores/storyboard/StoryboardSaveStatusStore";
import { isPermanentSaveError } from "../../utils/saveErrors";
import {
  sanitizeOneTakeDirection,
  sanitizeSceneClipDirection,
  sanitizeScreenplayModelRefs,
  sanitizeShotsModelRefs
} from "../../lib/storyboard/shotModelRef";
import {
  registerStoryboardSaver,
  type StoryboardSaveResult
} from "./storyboardSaveRegistry";

const AUTOSAVE_DEBOUNCE_MS = 750;
const RETRY_DELAY_MS = 5_000;

type StoryboardResponse = Awaited<
  ReturnType<typeof trpcClient.storyboards.get.query>
>;
type StoryboardWireDocument = StoryboardResponse["document"];

/** The board as the document the server stores. The text view reads its Markdown from this. */
export const boardToDocument = (board: StoryboardBoard): StoryboardWireDocument => {
  // SAFETY: the wire document is the schema-validated form of the store
  // board. Its screenplay and shot objects are passthrough records with a
  // string `status`, so TypeScript cannot see that `Shot` satisfies them.
  const document = {
    screenplay: board.screenplay
      ? sanitizeScreenplayModelRefs(board.screenplay)
      : null,
    shots: sanitizeShotsModelRefs(board.shots),
    brief: board.brief,
    style: board.style,
    look_preset_ids: board.look_preset_ids ?? [],
    entityIds: board.entityIds,
    aspectRatio: board.aspectRatio,
    setupStage: board.setupStage,
    genre: board.genre,
    directorModel: board.directorModel,
    imageModel: board.imageModel,
    videoModel: board.videoModel,
    importSource: board.importSource ?? null,
    setupShotCount: board.setupShotCount,
    setupDirectedFrom: board.setupDirectedFrom ?? null
  } as StoryboardWireDocument;
  if (board.creativeContext) {
    document.creative_context = board.creativeContext;
  }
  if (board.beats && board.beats.length > 0) {
    document.beats = board.beats as StoryboardWireDocument["beats"];
  }
  if (board.oneTake) {
    document.one_take = sanitizeOneTakeDirection(board.oneTake);
  }
  if (board.sceneClips) {
    document.scene_clips = board.sceneClips.map(sanitizeSceneClipDirection);
  }
  return document;
};

export const responseToBoard = (
  res: Pick<StoryboardResponse, "name" | "document" | "timelineId">
): Omit<StoryboardBoard, "id" | "updatedAt"> => {
  const doc = res.document;
  // SAFETY: the server validated the document against the storyboard schema.
  // Its passthrough screenplay, shots and model refs hold the same fields the
  // store types name, and the wire `status` string is a `ShotStatus`.
  const board = {
    screenplay: doc.screenplay,
    shots: doc.shots,
    title: res.name === "Untitled storyboard" ? "" : res.name,
    brief: doc.brief,
    style: doc.style,
    look_preset_ids: doc.look_preset_ids ?? [],
    entityIds: doc.entityIds ?? [],
    aspectRatio: doc.aspectRatio,
    setupStage: doc.setupStage,
    genre: doc.genre,
    directorModel: doc.directorModel,
    imageModel: doc.imageModel,
    videoModel: doc.videoModel,
    importSource: doc.importSource ?? null,
    setupShotCount: doc.setupShotCount,
    setupDirectedFrom: doc.setupDirectedFrom ?? null,
    activeShotId: null,
    timelineId: res.timelineId ?? null
  } as Omit<StoryboardBoard, "id" | "updatedAt">;
  if (doc.creative_context) {
    board.creativeContext = doc.creative_context;
  }
  if (doc.beats) {
    board.beats = doc.beats;
  }
  if (doc.one_take) {
    board.oneTake = doc.one_take;
  }
  if (doc.scene_clips) {
    board.sceneClips = doc.scene_clips;
  }
  return board;
};

const isNotFound = (error: unknown): boolean =>
  /not found/i.test(getErrorMessage(error));

const isConflict = (error: unknown): boolean =>
  /modified since last read/i.test(getErrorMessage(error));

/** Selection is transient UI state, so a board that differs only in it is clean. */
const UI_ONLY_FIELDS = new Set<string>(["activeShotId", "updatedAt"]);

const sameContent = (
  a: StoryboardBoard | null | undefined,
  b: StoryboardBoard | null | undefined
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  const aFields = new Map(Object.entries(a));
  const bFields = new Map(Object.entries(b));
  const keys = new Set([...aFields.keys(), ...bFields.keys()]);
  for (const key of keys) {
    if (UI_ONLY_FIELDS.has(key)) continue;
    if (aFields.get(key) !== bFields.get(key)) {
      return false;
    }
  }
  return true;
};

interface StoryboardServerSyncOptions {
  /** Load and follow the board without ever writing it. */
  readOnly?: boolean;
}

interface ExternalNotice {
  updatedAt: string | null;
  ops?: DocumentOp[];
}

export const useStoryboardServerSync = (
  boardId: string,
  retryToken = 0,
  { readOnly = false }: StoryboardServerSyncOptions = {}
): DocumentLoadState => {
  const utils = trpc.useUtils();
  const [loadState, setLoadState] = useState<DocumentLoadState>("loading");
  const syncedRef = useRef<StoryboardBoard | null>(null);
  const revisionRef = useRef<string | null>(null);
  const loadPromiseRef = useRef<Promise<void> | null>(null);
  const utilsRef = useRef(utils);
  utilsRef.current = utils;

  useEffect(() => {
    let disposed = false;
    let initialLoadReady = false;
    const store = useStoryboardStore;
    setLoadState("loading");
    const pendingNotices: ExternalNotice[] = [];
    let controller: DocumentSyncController | null = null;

    const isDirty = (): boolean =>
      !sameContent(store.getState().boards[boardId], syncedRef.current);

    const applyResponse = (res: StoryboardResponse): void => {
      if (disposed) return;
      // SAFETY: the server validated the document, and the wire `status`
      // string is a `ShotStatus` (see `responseToBoard`).
      const serverShots = res.document.shots as Shot[];
      const restoredClip =
        res.document.setupStage === "done" &&
        serverShots.some(
          (shot) =>
            !shot.clip &&
            shot.clip_versions?.length === 1 &&
            !!shot.clip_versions[0]?.asset_id
        );
      // Keep the selection across a reload when its shot survived.
      const activeShotId = store.getState().boards[boardId]?.activeShotId ?? null;
      const rawServerBoard = responseToBoard(res);
      store.getState().loadBoard(boardId, {
        ...rawServerBoard,
        activeShotId: serverShots.some((shot) => shot.id === activeShotId)
          ? activeShotId
          : null
      });
      revisionRef.current = res.updatedAt;
      const loaded = store.getState().boards[boardId] ?? null;
      const syncedBoard = restoredClip && loaded
        ? { ...loaded, shots: serverShots }
        : loaded;
      store.getState().setServerRevision(boardId, res.updatedAt, {
        ...rawServerBoard,
        id: boardId,
        updatedAt: 0
      });
      syncedRef.current = syncedBoard;
      if (restoredClip) {
        controller?.markDirty();
      }
    };

    const reportDeleted = (): void => {
      const title = store.getState().boards[boardId]?.title;
      useNotificationStore.getState().addNotification({
        type: "warning",
        alert: true,
        dismissable: true,
        dedupeKey: `storyboard-deleted:${boardId}`,
        replaceExisting: true,
        content: `Storyboard ${title ? `"${title}"` : boardId} was deleted and can no longer be saved.`
      });
    };

    const load = async (): Promise<boolean> => {
      try {
        applyResponse(await trpcClient.storyboards.get.query({ id: boardId }));
        initialLoadReady = true;
        return true;
      } catch (error) {
        if (!isNotFound(error)) {
          console.error("Failed to load storyboard", error);
          return false;
        }
        // A board this client already synced has a server revision. Its row
        // being gone means it was deleted elsewhere (another tab, an agent),
        // and creating it again from the local copy would undo that delete.
        if (store.getState().serverRevisions[boardId]) {
          reportDeleted();
          return false;
        }
        const local = store.getState().boards[boardId];
        try {
          const created = await trpcClient.storyboards.create.mutate({
            id: boardId,
            name: local?.title || "Untitled storyboard",
            document: local ? boardToDocument(local) : undefined
          });
          if (disposed) return false;
          revisionRef.current = created.updatedAt;
          store.getState().setServerRevision(boardId, created.updatedAt, local);
          syncedRef.current = local ?? store.getState().boards[boardId] ?? null;
          initialLoadReady = true;
          void utilsRef.current.storyboards.list.invalidate();
          return true;
        } catch (createError) {
          console.error("Failed to create storyboard", createError);
          return false;
        }
      }
    };

    const reportFailure = (message: string): void => {
      const title = store.getState().boards[boardId]?.title;
      useNotificationStore.getState().addNotification({
        type: "error",
        alert: true,
        dismissable: true,
        dedupeKey: `storyboard-save-failed:${boardId}`,
        replaceExisting: true,
        content:
          `Storyboard ${title ? `"${title}"` : boardId} could not be saved. ` +
          `Your edits are still open here but are not on the server. ${message}`
      });
    };

    const acceptConflict = (
      conflict: MergeConflict,
      serverBoard: StoryboardBoard | null
    ): void => {
      const s = store.getState();
      if (conflict.reason === "replaced") {
        if (serverBoard) s.loadBoard(boardId, serverBoard, { checkpoint: true });
        return;
      }
      if (conflict.reason === "deleted" && conflict.external === null) {
        s.removeShot(boardId, conflict.unit.id);
        return;
      }
      if (conflict.unit.kind === "shot" && conflict.external != null) {
        // SAFETY: a "shot" unit conflict carries the server's shot, which the
        // storyboard merge adapter reads from the validated document.
        const shot = conflict.external as Shot;
        if (s.boards[boardId]?.shots.some((candidate) => candidate.id === shot.id)) {
          s.updateShot(boardId, shot.id, shot);
        } else {
          s.upsertShot(boardId, shot);
        }
        return;
      }
      if (conflict.unit.kind !== "field" || !serverBoard) return;
      switch (conflict.unit.id) {
        case "brief":
          s.setBrief(boardId, serverBoard.brief);
          break;
        case "look_preset_ids":
          if (serverBoard.look_preset_ids) {
            s.setLookPresetIds(boardId, serverBoard.look_preset_ids);
          }
          break;
        case "style":
          s.setStyle(boardId, serverBoard.style);
          break;
        case "creativeContext":
          s.setCreativeContext(boardId, serverBoard.creativeContext);
          break;
        case "aspectRatio":
          s.setAspectRatio(boardId, serverBoard.aspectRatio);
          break;
        case "oneTake":
          if (serverBoard.oneTake) s.setOneTake(boardId, serverBoard.oneTake);
          break;
        case "sceneClips":
          s.setSceneClips(boardId, serverBoard.sceneClips ?? []);
          break;
        case "entityIds":
          s.setEntityIds(boardId, serverBoard.entityIds);
          break;
        case "directorModel":
          s.setDirectorModel(boardId, serverBoard.directorModel);
          break;
        case "imageModel":
          s.setImageModel(boardId, serverBoard.imageModel);
          break;
        case "videoModel":
          s.setVideoModel(boardId, serverBoard.videoModel);
          break;
        case "timelineId":
          s.setTimelineLink(boardId, serverBoard.timelineId);
          break;
        case "screenplay":
          if (serverBoard.screenplay) s.setScreenplay(boardId, serverBoard.screenplay);
          break;
        default:
          break;
      }
    };

    const mergeExternal = async (
      notice: ExternalNotice,
      prefetched?: StoryboardResponse
    ): Promise<void> => {
      let res: StoryboardResponse;
      if (prefetched) {
        res = prefetched;
      } else {
        try {
          res = await trpcClient.storyboards.get.query({ id: boardId });
        } catch (error) {
          console.error("Failed to fetch storyboard for merge", error);
          return;
        }
      }
      // After unmount this still runs for the teardown flush: its CAS
      // recovery must advance the revision, or the final save cannot land.
      const base = syncedRef.current;
      const draft = store.getState().boards[boardId];
      if (!base || !draft || sameContent(base, draft)) return;

      const serverBoard: StoryboardBoard = {
        ...responseToBoard(res),
        id: boardId,
        updatedAt: Date.now()
      };
      const { doc: merged, conflicts, nextBase } = mergeByUnits(
        base,
        draft,
        serverBoard,
        storyboardMergeAdapter,
        { ops: notice.ops }
      );
      store.getState().applyMerged(boardId, merged);
      revisionRef.current = res.updatedAt;
      const syncedBase = { ...nextBase, id: boardId, updatedAt: Date.now() };
      store.getState().setServerRevision(boardId, res.updatedAt, {
        ...serverBoard,
        id: boardId,
        updatedAt: 0
      });
      syncedRef.current = syncedBase;
      if (disposed) return;

      const listed = conflicts.map((conflict) =>
        conflict.unit.id
          ? conflict
          : { ...conflict, unit: { ...conflict.unit, id: conflict.unit.kind } }
      );
      useConflictStore.getState().addConflicts(`storyboard:${boardId}`, listed, {
        onAccept: (unitId) => {
          const entry = useConflictStore.getState().byKey[`storyboard:${boardId}`];
          const conflict = entry?.conflicts.find((item) => item.unit.id === unitId);
          if (conflict) acceptConflict(conflict, serverBoard);
        },
        onDiscard: () => {}
      });
    };

    const currentRevision = (): string | null =>
      initialLoadReady
        ? (store.getState().serverRevisions[boardId] ?? null)
        : null;
    let releaseLiveSession: (() => void) | null = null;
    const ensureLiveSession = (): void => {
      if (disposed || readOnly || releaseLiveSession) return;
      if (!getDocumentsLiveClient()) return;
      if (!store.getState().serverRevisions[boardId]) return;
      if (!store.getState().boards[boardId]) return;
      releaseLiveSession = retainStoryboardLiveSession(boardId);
      syncedRef.current = store.getState().boards[boardId] ?? null;
    };

    const flushNow = async (): Promise<StoryboardSaveResult> => {
      await loadPromiseRef.current;
      const live = store.getState().liveSessions[boardId];
      if (live && !live.isDisposed()) {
        await live.flush();
        return { ok: true, updatedAt: currentRevision() };
      }
      return controller
        ? controller.flush()
        : { ok: true, updatedAt: currentRevision() };
    };

    const unsubscribe = readOnly
      ? () => {}
      : store.subscribe((state, prev) => {
          if (sameContent(state.boards[boardId], prev.boards[boardId])) return;
          if (hasActiveStoryboardLiveSession(boardId)) {
            syncedRef.current = state.boards[boardId] ?? null;
            return;
          }
          if (sameContent(state.boards[boardId], syncedRef.current)) return;
          if (!state.serverRevisions[boardId]) return;
          controller?.markDirty();
        });

    const unwatch = registerDocumentSync("storyboard", boardId, {
      localRevision: currentRevision,
      isDirty: () => !hasActiveStoryboardLiveSession(boardId) && isDirty(),
      reload: () => {
        const live = store.getState().liveSessions[boardId];
        if (live && !live.isDisposed()) {
          void live.reconcile();
          return;
        }
        void load();
      },
      // A read-only view that sees a dirty board is sharing the store with an
      // editor; that editor's own sync merges the change.
      merge: readOnly
        ? undefined
        : (notice) => {
            const live = store.getState().liveSessions[boardId];
            if (live && !live.isDisposed()) {
              void live.reconcile();
              return;
            }
            if (controller?.isSaving()) {
              pendingNotices.push(notice);
              return;
            }
            void mergeExternal(notice);
          }
    });

    if (!readOnly) controller = createDocumentSyncController<StoryboardBoard>({
      debounceMs: AUTOSAVE_DEBOUNCE_MS,
      retryDelayMs: RETRY_DELAY_MS,
      getDraft: () => store.getState().boards[boardId] ?? null,
      getRevision: currentRevision,
      isDirty: () => !hasActiveStoryboardLiveSession(boardId) && isDirty(),
      save: async (board, revision) => {
        if (hasActiveStoryboardLiveSession(boardId)) {
          return { updatedAt: revision };
        }
        const updated = await trpcClient.storyboards.update.mutate({
          id: boardId,
          baseUpdatedAt: revision,
          name: board.title || "Untitled storyboard",
          document: boardToDocument(board),
          timelineId: board.timelineId
        });
        revisionRef.current = updated.updatedAt;
        store.getState().setServerRevision(boardId, updated.updatedAt, board);
        void utilsRef.current.storyboards.list.invalidate();
        const notices = pendingNotices.splice(0, pendingNotices.length);
        for (const notice of notices) {
          if (notice.updatedAt === updated.updatedAt) continue;
          await mergeExternal(notice);
        }
        const current = store.getState().boards[boardId];
        if (sameContent(current, board)) {
          syncedRef.current = current ?? board;
        } else {
          controller?.markDirty();
        }
        return { updatedAt: updated.updatedAt };
      },
      recoverCasConflict: async () => {
        const notices = pendingNotices.splice(0, pendingNotices.length);
        for (const notice of notices) {
          await mergeExternal(notice);
        }
        if (!isDirty()) {
          await load();
          return;
        }
        const res = await trpcClient.storyboards.get.query({ id: boardId });
        if (res.updatedAt !== revisionRef.current) {
          await mergeExternal({ updatedAt: res.updatedAt }, res);
        }
      },
      isCasConflict: isConflict,
      isRetryableError: (error) => !isPermanentSaveError(error),
      onStatus: (status) => {
        useStoryboardSaveStatusStore.getState().setStatus(boardId, status);
        if (status === "error") reportFailure("The server rejected the save.");
      }
    });

    if (!readOnly) registerStoryboardSaver(boardId, flushNow);
    loadPromiseRef.current = load().then((loaded) => {
      if (disposed) return;
      if (loaded) {
        ensureLiveSession();
      }
      setLoadState(loaded ? "ready" : "error");
    });
    void loadPromiseRef.current;

    return () => {
      disposed = true;
      if (!readOnly) registerStoryboardSaver(boardId, null, flushNow);
      unwatch();
      unsubscribe();
      useConflictStore.getState().clear(`storyboard:${boardId}`);
      controller?.dispose();
      const release = releaseLiveSession;
      releaseLiveSession = null;
      if (release) {
        release();
      }
    };
  }, [boardId, retryToken, readOnly]);

  return loadState;
};

export default useStoryboardServerSync;
