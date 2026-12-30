import {
  DocumentConflictError,
  DocumentNotFoundError
} from "@nodetool-ai/document-client";
import {
  connectDraftWriter,
  connectOwnedDraft,
  createDocumentSyncController,
  createDraftMutationId,
  type DraftConnection,
  type DraftNotice,
  type DraftSyncOptions,
  type DraftWatcher,
  type DocumentSyncController
} from "@nodetool-ai/editor-kit/documentSync";
import type { CoreHost } from "@nodetool-ai/editor-kit/ports";
import {
  getErrorMessage,
  isPermanentSaveError
} from "@nodetool-ai/editor-kit/saveErrors";
import type { StoryboardResponse } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { attachStoryboardSession } from "./attach.js";
import type { Shot } from "@nodetool-ai/protocol";
import {
  mergeByUnits,
  type MergeConflict
} from "@nodetool-ai/editor-kit/documentMerge";
import type { StoryboardBoard, StoryboardInstance } from "./StoryboardStore.js";
import { storyboardMergeAdapter } from "./merge.js";
import {
  sanitizeOneTakeDirection,
  sanitizeSceneClipDirection,
  sanitizeScreenplayModelRefs,
  sanitizeShotsModelRefs
} from "./shotModelRef.js";

type StoryboardWireDocument = StoryboardResponse["document"];

/** The board as the document the server stores. The text view reads its Markdown from this. */
export const boardToDocument = (
  board: StoryboardBoard
): StoryboardWireDocument => {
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
  error instanceof DocumentNotFoundError ||
  /not found/i.test(getErrorMessage(error));

const isConflict = (error: unknown): boolean =>
  error instanceof DocumentConflictError ||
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

/** Connect one storyboard mount. The draft and live writers never run concurrently. */
export function connectStoryboard(
  instance: StoryboardInstance,
  host: CoreHost,
  boardId: string,
  options: DraftSyncOptions = {}
): DraftConnection {
  return connectOwnedDraft({
    store: instance.store, host, id: boardId, drafts: host.storyboards,
    reset: () => {
      instance.store.getState().removeBoard(boardId);
      instance.conflicts.getState().clear(`storyboard:${boardId}`);
      instance.saveStatus.getState().setStatus(boardId, "saved");
      if (instance.playback.getState().playback?.boardId === boardId) {
        instance.playback.getState().stop();
      }
    },
    open: () => openStoryboard(instance, host, boardId, options)
  });
}

function openStoryboard(
  instance: StoryboardInstance,
  host: CoreHost,
  boardId: string,
  options: DraftSyncOptions
): DraftConnection {
  const { store } = instance;
  const readOnly = host.readOnly === true;
  const drafts = host.storyboards;
  const draftPort = () => {
    if (!drafts) {
      throw new Error("The host does not support detached storyboard drafts.");
    }
    return drafts;
  };
  let disposed = false;
  let attached = false;
  let applyingResponse = false;
  let initialLoadReady = false;
  let synced: StoryboardBoard | null = null;
  let revision: string | null = null;
  const mutationId = createDraftMutationId();
  const pendingNotices: DraftNotice[] = [];
  const currentRevision = (): string | null =>
    initialLoadReady ? revision : null;
  const isDirty = (): boolean =>
    !sameContent(store.getState().boards[boardId], synced);
  const canWrite = (): boolean => Boolean(drafts) && !readOnly && !attached && initialLoadReady;

  const applyResponse = (res: StoryboardResponse): void => {
    if (disposed) {
      return;
    }
    applyingResponse = true;
    try {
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
      const activeShotId =
        store.getState().boards[boardId]?.activeShotId ?? null;
      const rawServerBoard = responseToBoard(res);
      store.getState().loadBoard(boardId, {
        ...rawServerBoard,
        activeShotId: serverShots.some((shot) => shot.id === activeShotId)
          ? activeShotId
          : null
      });
      revision = res.updatedAt;
      const loaded = store.getState().boards[boardId] ?? null;
      const syncedBoard =
        restoredClip && loaded ? { ...loaded, shots: serverShots } : loaded;
      store.getState().setServerRevision(boardId, res.updatedAt, {
        ...rawServerBoard,
        id: boardId,
        updatedAt: 0
      });
      synced = syncedBoard;
      if (restoredClip && !readOnly) {
        controller.markDirty();
      }
    } finally {
      applyingResponse = false;
    }
  };

  const reportDeleted = (): void => {
    const title = store.getState().boards[boardId]?.title;
    host.notify.notify({
      severity: "warning",

      dedupeKey: `storyboard-deleted:${boardId}`,
      replaceExisting: true,
      message: `Storyboard ${title ? `"${title}"` : boardId} was deleted and can no longer be saved.`
    });
  };

  const reportFailure = (message: string): void => {
    const title = store.getState().boards[boardId]?.title;
    host.notify.notify({
      severity: "error",

      dedupeKey: `storyboard-save-failed:${boardId}`,
      replaceExisting: true,
      message:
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
      if (
        s.boards[boardId]?.shots.some((candidate) => candidate.id === shot.id)
      ) {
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
        if (serverBoard.screenplay)
          s.setScreenplay(boardId, serverBoard.screenplay);
        break;
      default:
        break;
    }
  };

  const mergeExternal = async (
    notice: DraftNotice,
    prefetched?: StoryboardResponse
  ): Promise<void> => {
    const beforeFetch = revision;
    let res: StoryboardResponse;
    if (prefetched) {
      res = prefetched;
    } else {
      try {
        res = await draftPort().get(boardId);
      } catch (error) {
        host.notify.reportError(
          new Error(getErrorMessage(error)),
          "Merge storyboard"
        );
        return;
      }
    }
    // A teardown save can still need CAS recovery. A slower feed read
    // must not merge into the next owner's document once that save ends.
    if (disposed && !controller.isSaving()) return;
    if (attached || revision !== beforeFetch || res.updatedAt === revision) {
      return;
    }
    const base = synced;
    const draft = store.getState().boards[boardId];
    if (!base || !draft || sameContent(base, draft)) return;

    const serverBoard: StoryboardBoard = {
      ...responseToBoard(res),
      id: boardId,
      updatedAt: Date.now()
    };
    const {
      doc: merged,
      conflicts,
      nextBase
    } = mergeByUnits(base, draft, serverBoard, storyboardMergeAdapter, {
      ops: notice.ops
    });
    store.getState().applyMerged(boardId, merged);
    revision = res.updatedAt;
    const syncedBase = { ...nextBase, id: boardId, updatedAt: Date.now() };
    store.getState().setServerRevision(boardId, res.updatedAt, {
      ...serverBoard,
      id: boardId,
      updatedAt: 0
    });
    synced = syncedBase;
    if (disposed) return;

    const listed = conflicts.map((conflict) =>
      conflict.unit.id
        ? conflict
        : { ...conflict, unit: { ...conflict.unit, id: conflict.unit.kind } }
    );
    instance.conflicts
      .getState()
      .addConflicts(`storyboard:${boardId}`, listed, {
        onAccept: (_, conflict) => acceptConflict(conflict, serverBoard),
        onDiscard: () => {}
      });
  };

  const load = async (reloading = false): Promise<boolean> => {
    if (!drafts && options.live !== false) {
      return true;
    }
    const beforeFetch = revision;
    try {
      const response = await draftPort().get(boardId);
      if (disposed || beforeFetch !== revision) {
        return false;
      }
      if (reloading && !readOnly && isDirty()) {
        await mergeExternal({ updatedAt: response.updatedAt }, response);
      } else {
        applyResponse(response);
      }
      return true;
    } catch (error) {
      if (disposed) {
        return false;
      }
      if (!isNotFound(error) || readOnly || !drafts) {
        host.notify.reportError(
          new Error(getErrorMessage(error)),
          "Load storyboard"
        );

        return false;
      }
      if (reloading || store.getState().serverRevisions[boardId]) {
        reportDeleted();
        return false;
      }
      const local = store.getState().boards[boardId];
      try {
        const created = await drafts.create({
          id: boardId,
          projectId: host.projectId ?? "default",
          name: local?.title || "Untitled storyboard",
          document: local ? boardToDocument(local) : undefined
        });
        if (disposed) {
          return false;
        }
        if (local) {
          revision = created.updatedAt;
          synced = local;
          store.getState().setServerRevision(boardId, created.updatedAt, local);
        } else {
          applyResponse(created);
        }
        options.invalidateList?.();
        return true;
      } catch (createError) {
        if (disposed) return false;
        host.notify.reportError(
          new Error(getErrorMessage(createError)),
          "Create storyboard"
        );

        return false;
      }
    }
  };

  const watcher: DraftWatcher = {
    localRevision: currentRevision,
    isDirty: () => canWrite() && isDirty(),
    reload: () => {
      if (!disposed && !attached) {
        void load(true);
      }
    },
    merge: (notice) => {
      if (!canWrite() || disposed) {
        return;
      }
      if (controller.isSaving()) {
        pendingNotices.push(notice);
      } else {
        void mergeExternal(notice);
      }
    }
  };

  const controller: DocumentSyncController = createDocumentSyncController<StoryboardBoard>({
    getDraft: () => store.getState().boards[boardId] ?? null,
    getRevision: currentRevision,
    isDirty: watcher.isDirty,
    save: async (board, baseUpdatedAt) => {
      const updated = await draftPort().update({
        id: boardId,
        editingInstance: instance.editingInstance,
        mutationId: mutationId(board, baseUpdatedAt),
        baseUpdatedAt,
        name: board.title || "Untitled storyboard",
        document: boardToDocument(board),
        timelineId: board.timelineId
      });
      // Any later remote write is based on the version the server just
      // acknowledged, even when the response arrived after its change event.
      synced = board;
      revision = updated.updatedAt;
      store.getState().setServerRevision(boardId, revision, board);
      options.invalidateList?.();
      while (pendingNotices.length > 0) {
        const notices = pendingNotices
          .splice(0)
          .filter((notice) => notice.updatedAt !== revision);
        if (!notices.length) {
          break;
        }
        const response = await draftPort().get(boardId);
        if (response.updatedAt === revision) {
          continue;
        }
        if (isDirty()) {
          const ops = notices.every((notice) => notice.ops)
            ? notices.flatMap((notice) => notice.ops ?? [])
            : undefined;
          await mergeExternal({ updatedAt: response.updatedAt, ops }, response);
        } else {
          applyResponse(response);
        }
      }
      if (isDirty()) {
        controller.markDirty();
      }
      return { updatedAt: revision };
    },
    recoverCasConflict: async () => {
      for (const notice of pendingNotices.splice(0)) {
        await mergeExternal(notice);
      }
      const response = await draftPort().get(boardId);
      if (!isDirty()) {
        applyResponse(response);
      } else if (response.updatedAt !== revision) {
        await mergeExternal({ updatedAt: response.updatedAt }, response);
      }
    },
    isCasConflict: isConflict,
    isRetryableError: (error) => !isPermanentSaveError(error),
    onStatus: (status) => {
      instance.saveStatus.getState().setStatus(boardId, status);
      if (status === "error") {
        reportFailure("The server rejected the save.");
      }
    }
  });

  const stop = store.subscribe((state, previous) => {
    if (
      applyingResponse ||
      !canWrite() ||
      sameContent(state.boards[boardId], previous.boards[boardId])
    ) {
      return;
    }
    if (isDirty()) {
      controller.markDirty();
    }
  });

  return connectDraftWriter({
    host,
    id: boardId,
    kind: "storyboard",
    options,
    controller,
    watcher,
    connect: instance.connect,
    load: async () => {
      initialLoadReady = await load();
      if (initialLoadReady && drafts && watcher.isDirty()) {
        controller.markDirty();
      }
      return initialLoadReady;
    },
    attach: () => {
      const session = attachStoryboardSession(instance, host, boardId);
      attached = true;
      return session;
    },
    detach: (session) => {
      attached = false;
      if (store.getState().liveSessions[boardId] === session) {
        store.getState().detachLiveSession(boardId);
      }
    },
    unsubscribe: () => {
      disposed = true;
      stop();
      instance.conflicts.getState().clear(`storyboard:${boardId}`);
    }
  });
}
