import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { ClipEdit, Shot, TakeNote } from "@nodetool-ai/protocol";

import {
  createFallbackCreativeCanvasHost,
  registerCreativeCanvasHost
} from "../creativeCanvasHost";
import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import { resetImageUploadState } from "../imageUploadState";
import {
  ensureImageAssetId,
  placeInShot,
  StoryboardReconcileConflictError,
  trackInFlightImageUpload
} from "../placeInShot";
import { persistStoryboard } from "../StoryboardStripNode";
import type { ImageItem, StoryboardShotItem, StoryboardStripItem } from "../types";
import { getMedia } from "../mediaStore";
import { trpcClient } from "../../../trpc/client";
import { queryClient } from "../../../queryClient";
import {
  clearAllAcknowledgedStoryboardSnapshots,
  getAcknowledgedStoryboardSnapshot
} from "../../../serverState/storyboardAcknowledgedSnapshot";
import { blankStoryboardFields } from "@nodetool-ai/storyboard-editor/store";
import {
  useStoryboardStore,
  workspaceStoryboardStore
} from "../../../editor_host/storyboard/StoryboardStore";
import { registerStoryboardSaver } from "../../../editor_host/storyboard/storyboardSaveRegistry";
import { useAssetStore } from "../../../stores/AssetStore";
import { useNotificationStore } from "../../../stores/NotificationStore";
import { asMock } from "../../../test-utils/doubles";

jest.mock("../mediaStore", () => ({
  getMedia: jest.fn()
}));

jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    storyboards: {
      get: { query: jest.fn() },
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() }
    }
  }
}));

const getQuery = asMock(trpcClient.storyboards.get.query);
const updateMutate = asMock(trpcClient.storyboards.update.mutate);
const getMediaMock = asMock(getMedia);

const hex = (ch: string): string => ch.repeat(32);

const makeShot = (id: string, index: number, patch: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id,
  index,
  action: `Action ${index + 1}`,
  status: "planned",
  ...patch
});

const makeImage = (id: string, patch: Partial<ImageItem> = {}): ImageItem => ({
  id,
  type: "image",
  x: 40,
  y: 40,
  width: 320,
  height: 180,
  mediaKey: `media-${id}`,
  createdBy: "user",
  ...patch
});

describe("placeInShot", () => {
  const boardId = hex("b");
  const shotId = "shot-2";
  const oldAssetId = hex("1");
  const newAssetId = hex("2");
  const thirdAssetId = hex("3");

  beforeEach(() => {
    jest.clearAllMocks();
    registerCreativeCanvasHost(
      createFallbackCreativeCanvasHost({ storyboardStore: workspaceStoryboardStore })
    );
    resetImageUploadState();
    clearAllAcknowledgedStoryboardSnapshots();
    useStoryboardStore.setState({
      boards: {},
      serverRevisions: {},
      history: {}
    });
    useNotificationStore.setState({ notifications: [] });
    registerStoryboardSaver(boardId, null);

    updateMutate.mockResolvedValue({
      id: boardId,
      name: "Laundry",
      document: {},
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "rev-2"
    });
  });

  it("preserves prior stills as versions, accepts the new still, saves, and links canvas provenance", async () => {
    const oldStill = {
      type: "image" as const,
      uri: `asset://${oldAssetId}`,
      asset_id: oldAssetId
    };
    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Laundry",
      shots: [
        makeShot("shot-1", 0),
        makeShot(shotId, 1, {
          slug: "The door",
          keyframe: oldStill,
          keyframe_versions: [oldStill],
          status: "keyframe_ready",
          scene_id: "scene-1"
        })
      ]
    });
    useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

    const strip: StoryboardStripItem = {
      id: "strip-1",
      type: "storyboard-strip",
      storyboardId: boardId,
      x: 400,
      y: 200,
      width: 600,
      height: 300,
      createdBy: "user"
    };
    const shotNode: StoryboardShotItem = {
      id: `sbshot:strip-1:${shotId}`,
      type: "storyboard-shot",
      storyboardId: boardId,
      shotId,
      stripId: "strip-1",
      parentId: "strip-1",
      x: 228,
      y: 96,
      width: 196,
      height: 156,
      createdBy: "user"
    };
    const img1 = makeImage("img-1", { assetId: newAssetId });
    const img2 = makeImage("img-2", { assetId: thirdAssetId, x: 400 });
    const canvasStore = createCreativeCanvasStore({
      ...emptyDocument("canvas-1", "proj-1"),
      items: [img1, img2, strip, shotNode]
    });
    const invalidateSpy = jest
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue(undefined);

    const result = await placeInShot({
      storyboardId: boardId,
      shotId,
      source: { kind: "image-item", item: img1 },
      projectId: "proj-1",
      canvasStore,
      shotNodeId: shotNode.id
    });

    expect(result.assetId).toBe(newAssetId);
    const updatedShot = useStoryboardStore
      .getState()
      .getBoard(boardId)
      ?.shots.find((s) => s.id === shotId);
    expect(updatedShot?.keyframe?.asset_id).toBe(newAssetId);
    expect(updatedShot?.keyframe_versions?.map((v) => v.asset_id)).toEqual([
      oldAssetId,
      newAssetId
    ]);
    expect(updatedShot?.status).toBe("keyframe_ready");

    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: boardId,
        baseUpdatedAt: "rev-1",
        name: "Laundry"
      })
    );
    expect(useStoryboardStore.getState().serverRevisions[boardId]).toBe("rev-2");
    expect(invalidateSpy).toHaveBeenCalled();

    const updatedImage = canvasStore
      .getState()
      .items.find((it) => it.id === "img-1") as ImageItem;
    expect(updatedImage.status).toBe("approved");
    expect(updatedImage.usedInShot).toEqual({
      storyboardId: boardId,
      shotId,
      sceneId: "scene-1"
    });
    expect(
      canvasStore
        .getState()
        .relationships.filter(
          (rel) =>
            rel.type === "derived_from" &&
            rel.source === "img-1" &&
            rel.target === shotNode.id &&
            rel.label === "still"
        )
    ).toHaveLength(1);

    // Placing a second canvas picture replaces the "still" link while keeping all versions.
    await placeInShot({
      storyboardId: boardId,
      shotId,
      source: { kind: "image-item", item: img2 },
      projectId: "proj-1",
      canvasStore,
      shotNodeId: shotNode.id
    });

    const shotAfterSecond = useStoryboardStore
      .getState()
      .getBoard(boardId)
      ?.shots.find((s) => s.id === shotId);
    expect(shotAfterSecond?.keyframe?.asset_id).toBe(thirdAssetId);
    expect(shotAfterSecond?.keyframe_versions?.map((v) => v.asset_id)).toEqual([
      oldAssetId,
      newAssetId,
      thirdAssetId
    ]);
    const stillLinks = canvasStore
      .getState()
      .relationships.filter(
        (rel) =>
          rel.type === "derived_from" &&
          rel.target === shotNode.id &&
          rel.label === "still"
      );
    expect(stillLinks).toHaveLength(1);
    expect(stillLinks[0].source).toBe("img-2");

    invalidateSpy.mockRestore();
  });

  it("uploads a local-only canvas image before placing it in a shot", async () => {
    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Laundry",
      shots: [makeShot(shotId, 0)]
    });
    const uploadedId = hex("9");
    getMediaMock.mockResolvedValue(new Blob(["pixels"], { type: "image/jpeg" }));
    const createAssetSpy = jest
      .spyOn(useAssetStore.getState(), "createAsset")
      .mockResolvedValue({ id: uploadedId } as Awaited<
        ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
      >);

    const localImg = makeImage("local-1");
    const canvasStore = createCreativeCanvasStore({
      ...emptyDocument("canvas-2", "proj-2"),
      items: [localImg]
    });

    const result = await placeInShot({
      storyboardId: boardId,
      shotId,
      source: { kind: "image-item", item: localImg },
      projectId: "proj-2",
      canvasStore
    });

    expect(createAssetSpy).toHaveBeenCalledTimes(1);
    expect(result.assetId).toBe(uploadedId);
    expect(
      (canvasStore.getState().items[0] as ImageItem).assetId
    ).toBe(uploadedId);
    expect(
      useStoryboardStore.getState().getBoard(boardId)?.shots[0].keyframe?.asset_id
    ).toBe(uploadedId);

    createAssetSpy.mockRestore();
  });

  it("uses the registered storyboard saver when an editor tab owns the board", async () => {
    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Laundry",
      shots: [makeShot(shotId, 0)]
    });
    const flushMock = jest
      .fn<() => Promise<{ ok: true; updatedAt: string }>>()
      .mockResolvedValue({ ok: true, updatedAt: "rev-tab" });
    registerStoryboardSaver(boardId, flushMock);

    await placeInShot({
      storyboardId: boardId,
      shotId,
      source: { kind: "asset", assetId: newAssetId },
      notify: false
    });

    expect(flushMock).toHaveBeenCalledTimes(1);
    expect(updateMutate).not.toHaveBeenCalled();
    registerStoryboardSaver(boardId, null, flushMock);
  });

  it("hydrates an unloaded storyboard before placing an asset library drop", async () => {
    getQuery.mockResolvedValue({
      id: boardId,
      name: "Remote Board",
      document: {
        screenplay: null,
        shots: [makeShot(shotId, 0)],
        brief: "",
        style: "",
        entityIds: [],
        aspectRatio: "16:9",
        setupStage: "done",
        genre: "",
        directorModel: null,
        imageModel: null,
        videoModel: null
      },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "rev-remote"
    });

    const result = await placeInShot({
      storyboardId: boardId,
      shotId,
      source: { kind: "asset", assetId: newAssetId }
    });

    expect(getQuery).toHaveBeenCalledWith({ id: boardId });
    expect(result.shot.keyframe?.asset_id).toBe(newAssetId);
    expect(result.shot.status).toBe("keyframe_ready");
  });

  it("rejects when the target shot does not exist", async () => {
    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Laundry",
      shots: [makeShot("other-shot", 0)]
    });

    await expect(
      placeInShot({
        storyboardId: boardId,
        shotId: "missing-shot",
        source: { kind: "asset", assetId: newAssetId }
      })
    ).rejects.toThrow("Target shot was not found");
  });

  describe("CAS concurrency and stale-revision recovery (F1 & F2)", () => {
    interface FakeServerState {
      revision: number;
      name: string;
      shots: Shot[];
    }

    const createCasServer = (initialShots: Shot[]) => {
      const server: FakeServerState = {
        revision: 1,
        name: "Laundry",
        shots: initialShots.map((shot) => ({ ...shot }))
      };
      const baseUpdatedAtCalls: Array<string | undefined> = [];

      const toResponse = () => ({
        id: boardId,
        name: server.name,
        document: {
          screenplay: null,
          shots: server.shots.map((shot) => ({ ...shot })),
          brief: "",
          style: "",
          entityIds: [],
          aspectRatio: "16:9",
          setupStage: "done",
          genre: "",
          directorModel: null,
          imageModel: null,
          videoModel: null
        },
        timelineId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: `rev-${server.revision}`
      });

      const wireMocks = (onBeforeAccept?: (callIndex: number) => Promise<void> | void) => {
        let callIndex = 0;
        getQuery.mockImplementation(async () => toResponse());
        updateMutate.mockImplementation(
          async (input: {
            baseUpdatedAt?: string;
            name?: string;
            document?: { shots?: Shot[] };
          }) => {
            const currentCall = ++callIndex;
            baseUpdatedAtCalls.push(input.baseUpdatedAt);
            if (onBeforeAccept) {
              await onBeforeAccept(currentCall);
            }
            const expected = `rev-${server.revision}`;
            if (input.baseUpdatedAt && input.baseUpdatedAt !== expected) {
              throw new Error(
                "Storyboard was modified since last read (optimistic concurrency conflict)"
              );
            }
            server.revision += 1;
            if (input.name) {
              server.name = input.name;
            }
            if (input.document?.shots) {
              server.shots = input.document.shots.map((shot) => ({ ...shot }));
            }
            return toResponse();
          }
        );
      };

      return { server, baseUpdatedAtCalls, wireMocks };
    };

    it("serializes two rapid drops on the same board so both stills persist without CAS loss (F1)", async () => {
      const initialShots = [makeShot("shot-1", 0), makeShot("shot-2", 1)];
      const { server, baseUpdatedAtCalls, wireMocks } = createCasServer(initialShots);

      let releaseFirstSave!: () => void;
      const firstSaveStarted = new Promise<void>((resolve) => {
        wireMocks(async (call) => {
          if (call === 1) {
            resolve();
            await new Promise<void>((done) => {
              releaseFirstSave = done;
            });
          }
        });
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      const firstDrop = placeInShot({
        storyboardId: boardId,
        shotId: "shot-1",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });

      await firstSaveStarted;

      const secondDrop = placeInShot({
        storyboardId: boardId,
        shotId: "shot-2",
        source: { kind: "asset", assetId: thirdAssetId },
        notify: false
      });

      releaseFirstSave();
      await Promise.all([firstDrop, secondDrop]);

      expect(baseUpdatedAtCalls).toEqual(["rev-1", "rev-2"]);
      expect(server.revision).toBe(3);
      expect(server.shots.find((s) => s.id === "shot-1")?.keyframe?.asset_id).toBe(
        newAssetId
      );
      expect(server.shots.find((s) => s.id === "shot-2")?.keyframe?.asset_id).toBe(
        thirdAssetId
      );
      const clientBoard = useStoryboardStore.getState().getBoard(boardId);
      expect(clientBoard?.shots.find((s) => s.id === "shot-1")?.keyframe?.asset_id).toBe(
        newAssetId
      );
      expect(clientBoard?.shots.find((s) => s.id === "shot-2")?.keyframe?.asset_id).toBe(
        thirdAssetId
      );
      expect(useStoryboardStore.getState().serverRevisions[boardId]).toBe("rev-3");
    });

    it("reloads and retries cleanly after an external agent edit causes a CAS conflict (F2)", async () => {
      const initialShots = [makeShot("shot-1", 0), makeShot("shot-2", 1)];
      const { server, baseUpdatedAtCalls, wireMocks } = createCasServer(initialShots);
      wireMocks();

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      // Agent edits the storyboard on the server while no storyboard tab is open.
      server.revision = 2;
      server.shots = [
        makeShot("shot-1", 0, { action: "Agent revised opening action" }),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2, { action: "Agent added closing shot" })
      ];

      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-2",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });

      // First attempt saw rev-1 conflict, reloaded rev-2, and saved cleanly as rev-3.
      expect(baseUpdatedAtCalls).toEqual(["rev-1", "rev-2"]);
      expect(server.revision).toBe(3);
      expect(server.shots).toHaveLength(3);
      expect(server.shots[0].action).toBe("Agent revised opening action");
      expect(server.shots[1].keyframe?.asset_id).toBe(newAssetId);
      expect(useStoryboardStore.getState().serverRevisions[boardId]).toBe("rev-3");

      // A subsequent drop succeeds on the first try.
      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-1",
        source: { kind: "asset", assetId: thirdAssetId },
        notify: false
      });

      expect(baseUpdatedAtCalls).toEqual(["rev-1", "rev-2", "rev-3"]);
      expect(server.shots[0].keyframe?.asset_id).toBe(thirdAssetId);
      expect(server.shots[1].keyframe?.asset_id).toBe(newAssetId);
    });

    it("rolls back local state on non-CAS save errors so the screen does not diverge from the server", async () => {
      const initialShots = [makeShot("shot-1", 0)];
      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );
      updateMutate.mockRejectedValueOnce(new Error("Internal server error"));

      await expect(
        placeInShot({
          storyboardId: boardId,
          shotId: "shot-1",
          source: { kind: "asset", assetId: newAssetId },
          notify: false
        })
      ).rejects.toThrow("Internal server error");

      const shot = useStoryboardStore
        .getState()
        .getBoard(boardId)
        ?.shots.find((s) => s.id === "shot-1");
      expect(shot?.keyframe).toBeUndefined();
      expect(useStoryboardStore.getState().serverRevisions[boardId]).toBe("rev-1");
    });

    it("leaves store synced to latest server revision when CAS retries are exhausted (F2)", async () => {
      const initialShots = [makeShot("shot-1", 0)];
      const { server, wireMocks } = createCasServer(initialShots);
      wireMocks();

      // Advance server before every single update call to force persistent conflict.
      const baseUpdateImpl = updateMutate.getMockImplementation();
      updateMutate.mockImplementation(async (input) => {
        server.revision += 1;
        return baseUpdateImpl!(input);
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      await expect(
        placeInShot({
          storyboardId: boardId,
          shotId: "shot-1",
          source: { kind: "asset", assetId: newAssetId },
          notify: false
        })
      ).rejects.toThrow("modified since last read");

      // Store holds the reloaded server revision (no unsaved still) so a later drop works.
      const latestRevision = `rev-${server.revision}`;
      expect(useStoryboardStore.getState().serverRevisions[boardId]).toBe(latestRevision);
      expect(
        useStoryboardStore.getState().getBoard(boardId)?.shots[0].keyframe
      ).toBeUndefined();

      // Restore normal server behavior; next drop succeeds immediately.
      wireMocks();
      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-1",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });
      expect(server.shots[0].keyframe?.asset_id).toBe(newAssetId);
    });

    it("rolls back only placement fields on non-CAS error so concurrent clip results and take notes survive (F23)", async () => {
      const initialShots = [makeShot("shot-1", 0), makeShot("shot-2", 1)];
      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      const concurrentClip = {
        type: "video" as const,
        uri: `asset://${hex("8")}`,
        asset_id: hex("8")
      };
      const concurrentNote: TakeNote = {
        id: "note-1",
        take_asset_id: hex("8"),
        seconds: 1.5,
        text: "Great camera pan",
        marks: [],
        created_by: "user"
      };

      updateMutate.mockImplementationOnce(async () => {
        // While placement save is in flight, a clip render lands on shot-1,
        // a take note is added on shot-1, and shot-2's action is edited.
        const sb = useStoryboardStore.getState();
        sb.setShotClip(boardId, "shot-1", concurrentClip);
        sb.setShotStatus(boardId, "shot-1", "rendered");
        sb.setShotTakeNotes(boardId, "shot-1", () => [concurrentNote]);
        sb.updateShot(boardId, "shot-2", { action: "Concurrent local shot-2 edit" });
        throw new Error("Temporary network failure");
      });

      await expect(
        placeInShot({
          storyboardId: boardId,
          shotId: "shot-1",
          source: { kind: "asset", assetId: newAssetId },
          notify: false
        })
      ).rejects.toThrow("Temporary network failure");

      const board = useStoryboardStore.getState().getBoard(boardId)!;
      const shot1 = board.shots.find((s) => s.id === "shot-1")!;
      const shot2 = board.shots.find((s) => s.id === "shot-2")!;

      // Placement fields on shot-1 were rolled back cleanly.
      expect(shot1.keyframe).toBeUndefined();
      expect(shot1.keyframe_versions ?? []).toHaveLength(0);
      // Concurrent clip result, take note, and shot-2 edit ALL survived!
      expect(shot1.clip?.asset_id).toBe(hex("8"));
      expect(shot1.status).toBe("rendered");
      expect(shot1.take_notes).toEqual([concurrentNote]);
      expect(shot2.action).toBe("Concurrent local shot-2 edit");
    });

    it("preserves concurrent local generation results and take notes across CAS conflict retry (F23)", async () => {
      const initialShots = [makeShot("shot-1", 0), makeShot("shot-2", 1)];
      const { server, wireMocks } = createCasServer(initialShots);
      const concurrentClip = {
        type: "video" as const,
        uri: `asset://${hex("7")}`,
        asset_id: hex("7")
      };
      const concurrentNote: TakeNote = {
        id: "note-cas",
        take_asset_id: hex("7"),
        seconds: 2.0,
        text: "Keep this take",
        marks: [],
        created_by: "user"
      };

      // Server has an external edit on shot-1.
      server.revision = 2;
      server.shots = [
        makeShot("shot-1", 0, { action: "Agent revised shot 1" }),
        makeShot("shot-2", 1)
      ];

      wireMocks((callIndex) => {
        if (callIndex === 1) {
          // While attempt 1 is in flight (which will CAS-conflict), a clip render
          // and take note land locally on shot-2!
          const sb = useStoryboardStore.getState();
          sb.setShotClip(boardId, "shot-2", concurrentClip);
          sb.setShotTakeNotes(boardId, "shot-2", () => [concurrentNote]);
        }
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-2",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });

      const board = useStoryboardStore.getState().getBoard(boardId)!;
      const shot1 = board.shots.find((s) => s.id === "shot-1")!;
      const shot2 = board.shots.find((s) => s.id === "shot-2")!;

      // Server external edit survived.
      expect(shot1.action).toBe("Agent revised shot 1");
      // Placement succeeded on shot-2.
      expect(shot2.keyframe?.asset_id).toBe(newAssetId);
      // Concurrent local clip render & take note ALSO survived!
      expect(shot2.clip?.asset_id).toBe(hex("7"));
      expect(shot2.take_notes).toEqual([concurrentNote]);
      // And were saved to the server too!
      expect(server.shots.find((s) => s.id === "shot-2")?.clip?.asset_id).toBe(
        hex("7")
      );
      expect(server.shots.find((s) => s.id === "shot-2")?.take_notes).toEqual([
        concurrentNote
      ]);
    });

    it("preserves concurrent local edits when CAS retries are exhausted (F23)", async () => {
      const initialShots = [makeShot("shot-1", 0), makeShot("shot-2", 1)];
      const { server, wireMocks } = createCasServer(initialShots);
      wireMocks();

      const concurrentNote: TakeNote = {
        id: "note-exhausted",
        take_asset_id: hex("6"),
        seconds: 0.5,
        text: "Do not drop this note on conflict exhaustion",
        marks: [],
        created_by: "user"
      };
      let calls = 0;
      const baseUpdateImpl = updateMutate.getMockImplementation();
      updateMutate.mockImplementation(async (input) => {
        calls += 1;
        if (calls === 1) {
          useStoryboardStore
            .getState()
            .setShotTakeNotes(boardId, "shot-1", () => [concurrentNote]);
        }
        server.revision += 1;
        return baseUpdateImpl!(input);
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      await expect(
        placeInShot({
          storyboardId: boardId,
          shotId: "shot-1",
          source: { kind: "asset", assetId: newAssetId },
          notify: false
        })
      ).rejects.toThrow("modified since last read");

      const shot1 = useStoryboardStore
        .getState()
        .getBoard(boardId)
        ?.shots.find((s) => s.id === "shot-1");
      expect(shot1?.keyframe).toBeUndefined();
      expect(shot1?.take_notes).toEqual([concurrentNote]);
    });

    it("preserves local edits to existing take_notes and clip_edits across a server conflict (F23)", async () => {
      const baseNote: TakeNote = {
        id: "note-1",
        take_asset_id: hex("5"),
        seconds: 1.0,
        text: "Original note",
        marks: [],
        created_by: "user"
      };
      const baseEdit: ClipEdit = {
        id: "edit-1",
        base_asset_id: hex("5"),
        start_seconds: 0,
        end_seconds: 2,
        frame_seconds: 1,
        comment: "Original comment",
        marks: [],
        instruction: "Original edit",
        status: "open",
        created_by: "user"
      };
      const serverAddedNote: TakeNote = {
        id: "note-server",
        take_asset_id: hex("5"),
        seconds: 3.0,
        text: "Agent note",
        marks: [],
        created_by: "agent"
      };

      const initialShots = [
        makeShot("shot-1", 0, {
          take_notes: [baseNote],
          clip_edits: [baseEdit]
        }),
        makeShot("shot-2", 1)
      ];
      const { server, wireMocks } = createCasServer(initialShots);

      // Server adds a second take note on shot-1 while leaving note-1 and edit-1 unchanged.
      server.revision = 2;
      server.shots = [
        makeShot("shot-1", 0, {
          take_notes: [baseNote, serverAddedNote],
          clip_edits: [baseEdit]
        }),
        makeShot("shot-2", 1)
      ];

      const editedNote: TakeNote = { ...baseNote, text: "User refined note" };
      const editedClipEdit: ClipEdit = {
        ...baseEdit,
        instruction: "User refined clip edit"
      };

      wireMocks((callIndex) => {
        if (callIndex === 1) {
          const sb = useStoryboardStore.getState();
          sb.setShotTakeNotes(boardId, "shot-1", () => [editedNote]);
          sb.updateShot(boardId, "shot-1", { clip_edits: [editedClipEdit] });
        }
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-2",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });

      const mergedShot1 = server.shots.find((s) => s.id === "shot-1")!;
      expect(mergedShot1.take_notes).toEqual([editedNote, serverAddedNote]);
      expect(mergedShot1.clip_edits).toEqual([editedClipEdit]);
      expect(server.shots.find((s) => s.id === "shot-2")?.keyframe?.asset_id).toBe(
        newAssetId
      );
    });

    it("preserves local shot deletion when the server did not modify the deleted shot (F23)", async () => {
      const initialShots = [
        makeShot("shot-1", 0),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2, { action: "Remove me" })
      ];
      const { server, wireMocks } = createCasServer(initialShots);

      // Server modifies shot-1 only; shot-3 is untouched.
      server.revision = 2;
      server.shots = [
        makeShot("shot-1", 0, { action: "Server refined shot 1" }),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2, { action: "Remove me" })
      ];

      wireMocks((callIndex) => {
        if (callIndex === 1) {
          useStoryboardStore.getState().removeShot(boardId, "shot-3");
        }
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-2",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });

      expect(server.shots.map((s) => s.id)).toEqual(["shot-1", "shot-2"]);
      expect(server.shots[0].action).toBe("Server refined shot 1");
      expect(server.shots[1].keyframe?.asset_id).toBe(newAssetId);
      expect(
        useStoryboardStore.getState().getBoard(boardId)?.shots.map((s) => s.id)
      ).toEqual(["shot-1", "shot-2"]);
    });

    it("preserves local shot reorder when the server did not reorder shots (F23)", async () => {
      const initialShots = [
        makeShot("shot-1", 0),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2)
      ];
      const { server, wireMocks } = createCasServer(initialShots);

      // Server updates shot-1 action and appends shot-4 without reordering existing shots.
      server.revision = 2;
      server.shots = [
        makeShot("shot-1", 0, { action: "Server edited shot 1" }),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2),
        makeShot("shot-4", 3, { action: "Server appended shot 4" })
      ];

      wireMocks((callIndex) => {
        if (callIndex === 1) {
          useStoryboardStore
            .getState()
            .reorderShots(boardId, ["shot-3", "shot-1", "shot-2"]);
        }
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-2",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });

      expect(server.shots.map((s) => s.id)).toEqual([
        "shot-3",
        "shot-1",
        "shot-2",
        "shot-4"
      ]);
      expect(server.shots.map((s) => s.index)).toEqual([0, 1, 2, 3]);
      expect(server.shots[1].action).toBe("Server edited shot 1");
      expect(server.shots[2].keyframe?.asset_id).toBe(newAssetId);
    });

    it("reports an explicit conflict when both local and server edit the same take_note or clip_edit (F23)", async () => {
      const baseNote: TakeNote = {
        id: "note-shared",
        take_asset_id: hex("5"),
        seconds: 1.0,
        text: "Base text",
        marks: [],
        created_by: "user"
      };
      const baseEdit: ClipEdit = {
        id: "edit-shared",
        base_asset_id: hex("5"),
        start_seconds: 0,
        end_seconds: 2,
        frame_seconds: 1,
        comment: "Base comment",
        marks: [],
        instruction: "Base instruction",
        status: "open",
        created_by: "user"
      };
      const initialShots = [
        makeShot("shot-1", 0, {
          take_notes: [baseNote],
          clip_edits: [baseEdit]
        }),
        makeShot("shot-2", 1)
      ];
      const { server, wireMocks } = createCasServer(initialShots);

      // Server edits BOTH note-shared and edit-shared.
      server.revision = 2;
      server.shots = [
        makeShot("shot-1", 0, {
          take_notes: [{ ...baseNote, text: "Server text" }],
          clip_edits: [{ ...baseEdit, instruction: "Server instruction" }]
        }),
        makeShot("shot-2", 1)
      ];

      wireMocks((callIndex) => {
        if (callIndex === 1) {
          const sb = useStoryboardStore.getState();
          sb.setShotTakeNotes(boardId, "shot-1", () => [
            { ...baseNote, text: "Local conflicting text" }
          ]);
          sb.updateShot(boardId, "shot-1", {
            clip_edits: [{ ...baseEdit, instruction: "Local conflicting instruction" }]
          });
        }
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      let caught: unknown;
      try {
        await placeInShot({
          storyboardId: boardId,
          shotId: "shot-2",
          source: { kind: "asset", assetId: newAssetId },
          notify: false
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(StoryboardReconcileConflictError);
      const conflictError = caught as StoryboardReconcileConflictError;
      expect(conflictError.conflicts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "take_note", id: "note-shared" }),
          expect.objectContaining({ kind: "clip_edit", id: "edit-shared" })
        ])
      );

      // Local edits were NOT silently overwritten, and the failed placement was rolled back.
      const board = useStoryboardStore.getState().getBoard(boardId)!;
      expect(board.shots[0].take_notes?.[0].text).toBe("Local conflicting text");
      expect(board.shots[0].clip_edits?.[0].instruction).toBe(
        "Local conflicting instruction"
      );
      expect(board.shots[1].keyframe).toBeUndefined();
      // Server was NOT overwritten with a conflicting retry.
      expect(server.shots[0].take_notes?.[0].text).toBe("Server text");
    });

    it("reports an explicit conflict on server-delete vs local-edit and incompatible shot reorders (F23)", async () => {
      const initialShots = [
        makeShot("shot-1", 0),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2)
      ];
      const { server, wireMocks } = createCasServer(initialShots);

      // Server deletes shot-3 while local edits shot-3.
      server.revision = 2;
      server.shots = [makeShot("shot-1", 0), makeShot("shot-2", 1)];

      wireMocks((callIndex) => {
        if (callIndex === 1) {
          useStoryboardStore
            .getState()
            .updateShot(boardId, "shot-3", { action: "Local edit on deleted shot" });
        }
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      await expect(
        placeInShot({
          storyboardId: boardId,
          shotId: "shot-2",
          source: { kind: "asset", assetId: newAssetId },
          notify: false
        })
      ).rejects.toThrow(StoryboardReconcileConflictError);
      expect(
        useStoryboardStore
          .getState()
          .getBoard(boardId)
          ?.shots.find((s) => s.id === "shot-3")?.action
      ).toBe("Local edit on deleted shot");

      // Now test incompatible shot reorders on both sides.
      const reorderShots = [
        makeShot("shot-1", 0),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2)
      ];
      const reorderServer = createCasServer(reorderShots);
      reorderServer.server.revision = 2;
      reorderServer.server.shots = [
        makeShot("shot-2", 0),
        makeShot("shot-3", 1),
        makeShot("shot-1", 2)
      ];
      reorderServer.wireMocks((callIndex) => {
        if (callIndex === 1) {
          useStoryboardStore
            .getState()
            .reorderShots(boardId, ["shot-3", "shot-1", "shot-2"]);
        }
      });

      useStoryboardStore.getState().loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: reorderShots
      });
      useStoryboardStore
      .getState()
      .setServerRevision(
        boardId,
        "rev-1",
        useStoryboardStore.getState().getBoard(boardId)
      );

      let caught: unknown;
      try {
        await placeInShot({
          storyboardId: boardId,
          shotId: "shot-2",
          source: { kind: "asset", assetId: newAssetId },
          notify: false
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(StoryboardReconcileConflictError);
      expect((caught as StoryboardReconcileConflictError).conflicts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "shot_order" })
        ])
      );
    });

    it("preserves unsaved pre-placement local edits (order, note edit, shot deletion) using the acknowledged server baseline (F23)", async () => {
      const baseNote: TakeNote = {
        id: "note-pre",
        take_asset_id: hex("5"),
        seconds: 1.5,
        text: "Original note",
        marks: [],
        created_by: "user"
      };
      const initialShots = [
        makeShot("shot-1", 0, { take_notes: [baseNote] }),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2)
      ];
      const { server, wireMocks } = createCasServer(initialShots);

      // Server makes an unrelated edit (adds shot-4) while keeping shots 1-3 and baseNote.
      server.revision = 2;
      server.shots = [
        makeShot("shot-1", 0, { take_notes: [baseNote] }),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2),
        makeShot("shot-4", 3, { action: "Server added shot 4" })
      ];
      wireMocks();

      // Hydrate at rev-1 (recording the acknowledged server baseline), then make
      // unsaved local edits BEFORE direct canvas placement starts.
      const sb = useStoryboardStore.getState();
      sb.loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      sb.setServerRevision(boardId, "rev-1", sb.getBoard(boardId));

      sb.reorderShots(boardId, ["shot-2", "shot-1", "shot-3"]);
      sb.removeShot(boardId, "shot-3");
      sb.setShotTakeNotes(boardId, "shot-1", () => [
        { ...baseNote, text: "Unsaved local note edit" }
      ]);

      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-1",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });

      expect(server.shots.map((s) => s.id)).toEqual([
        "shot-2",
        "shot-1",
        "shot-4"
      ]);
      const savedShot1 = server.shots.find((s) => s.id === "shot-1");
      expect(savedShot1?.take_notes).toEqual([
        expect.objectContaining({ id: "note-pre", text: "Unsaved local note edit" })
      ]);
      expect(savedShot1?.keyframe?.asset_id).toBe(newAssetId);
    });

    it("surfaces a conflict and preserves dirty edits when no acknowledged server baseline is available (F23)", async () => {
      const baseNote: TakeNote = {
        id: "note-dirty",
        take_asset_id: hex("5"),
        seconds: 1.0,
        text: "Original note",
        marks: [],
        created_by: "user"
      };
      const initialShots = [
        makeShot("shot-1", 0, { take_notes: [baseNote] }),
        makeShot("shot-2", 1)
      ];
      const { server, wireMocks } = createCasServer(initialShots);
      server.revision = 2;
      wireMocks();

      // Populate dirty state and a server revision WITHOUT an explicit
      // acknowledged snapshot: omitting the snapshot must invalidate any cached
      // baseline rather than implicitly capturing the dirty live draft.
      const sb = useStoryboardStore.getState();
      sb.loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: [
          makeShot("shot-2", 0),
          makeShot("shot-1", 1, {
            take_notes: [{ ...baseNote, text: "Unsaved local note" }]
          })
        ]
      });
      sb.setServerRevision(boardId, "rev-1");
      expect(getAcknowledgedStoryboardSnapshot(boardId, "rev-1")).toBeNull();
      expect("serverSnapshots" in useStoryboardStore.getState()).toBe(false);

      let caught: unknown;
      try {
        await placeInShot({
          storyboardId: boardId,
          shotId: "shot-1",
          source: { kind: "asset", assetId: newAssetId },
          notify: false
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(StoryboardReconcileConflictError);
      const liveBoard = useStoryboardStore.getState().getBoard(boardId);
      expect(liveBoard?.shots.map((s) => s.id)).toEqual(["shot-2", "shot-1"]);
      const liveShot1 = liveBoard?.shots.find((s) => s.id === "shot-1");
      expect(liveShot1?.take_notes?.[0]?.text).toBe("Unsaved local note");
      expect(liveShot1?.keyframe?.asset_id).not.toBe(newAssetId);
    });

    it("records the submitted snapshot rather than the live draft across a deferred strip save (F23/F33)", async () => {
      const baseNote: TakeNote = {
        id: "note-deferred",
        take_asset_id: hex("5"),
        seconds: 1.0,
        text: "old",
        marks: [],
        created_by: "user"
      };
      const initialShots = [
        makeShot("shot-1", 0, { take_notes: [baseNote] }),
        makeShot("shot-2", 1)
      ];
      const { server, wireMocks } = createCasServer(initialShots);
      wireMocks();

      const sb = useStoryboardStore.getState();
      sb.loadBoard(boardId, {
        ...blankStoryboardFields(),
        title: "Laundry",
        shots: initialShots
      });
      sb.setServerRevision(boardId, "rev-1", sb.getBoard(boardId));

      // 1. Strip starts persisting the board containing "old".
      let resolveStripSave!: (value: {
        id: string;
        name: string;
        document: Record<string, unknown>;
        createdAt: string;
        updatedAt: string;
      }) => void;
      updateMutate.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveStripSave = resolve;
          })
      );
      const stripSavePromise = persistStoryboard(boardId);

      // 2. While the strip save is pending, the user edits the note to "dirty".
      sb.setShotTakeNotes(boardId, "shot-1", () => [
        { ...baseNote, text: "dirty" }
      ]);

      // 3. The strip save finishes at rev-2. The acknowledged snapshot in
      // TanStack Query must retain "old", NOT the newer unsaved "dirty" note.
      server.revision = 2;
      resolveStripSave({
        id: boardId,
        name: "Laundry",
        document: {},
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "rev-2"
      });
      await stripSavePromise;

      const acked = getAcknowledgedStoryboardSnapshot(boardId, "rev-2");
      expect(acked?.shots[0]?.take_notes?.[0]?.text).toBe("old");

      // 4. Another client adds an unrelated shot at rev-3 (server still has "old").
      server.revision = 3;
      server.shots = [
        makeShot("shot-1", 0, { take_notes: [baseNote] }),
        makeShot("shot-2", 1),
        makeShot("shot-3", 2, { action: "Other client added shot 3" })
      ];

      // 5. Direct canvas placement encounters CAS conflict on rev-2 -> rev-3
      // and must preserve the unsaved "dirty" note plus the server's new shot.
      await placeInShot({
        storyboardId: boardId,
        shotId: "shot-2",
        source: { kind: "asset", assetId: newAssetId },
        notify: false
      });

      expect(server.shots.map((s) => s.id)).toEqual([
        "shot-1",
        "shot-2",
        "shot-3"
      ]);
      expect(server.shots[0].take_notes?.[0]?.text).toBe("dirty");
      expect(server.shots[1].keyframe?.asset_id).toBe(newAssetId);
    });
  });

  describe("O-FE-16: deduplicate concurrent uploads for the same mediaKey", () => {
    it("awaits an active in-flight upload for mediaKey instead of creating a duplicate asset", async () => {
      const sharedAssetId = hex("7");
      let resolveUpload!: (assetId: string) => void;
      const inFlight = new Promise<string>((resolve) => {
        resolveUpload = resolve;
      });
      trackInFlightImageUpload("shared-media-key", inFlight);

      const createAssetSpy = jest
        .spyOn(useAssetStore.getState(), "createAsset")
        .mockResolvedValue({ id: hex("8") } as Awaited<
          ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
        >);

      const localImg: ImageItem = {
        id: "img-in-flight",
        type: "image",
        x: 0,
        y: 0,
        width: 240,
        height: 160,
        mediaKey: "shared-media-key",
        uploadStatus: "pending",
        createdBy: "user"
      };

      const pendingEnsure = ensureImageAssetId(localImg, "proj-1");
      resolveUpload(sharedAssetId);
      const resolvedId = await pendingEnsure;

      expect(resolvedId).toBe(sharedAssetId);
      expect(createAssetSpy).not.toHaveBeenCalled();

      createAssetSpy.mockRestore();
    });

    it("shares one upload across concurrent ensureImageAssetId calls for the same mediaKey", async () => {
      const sharedAssetId = hex("6");
      let resolveCreate!: (value: { id: string }) => void;
      getMediaMock.mockResolvedValue(new Blob(["pixels"], { type: "image/png" }));
      const createAssetSpy = jest
        .spyOn(useAssetStore.getState(), "createAsset")
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveCreate = resolve as (value: { id: string }) => void;
            }) as ReturnType<ReturnType<typeof useAssetStore.getState>["createAsset"]>
        );

      const imgA: ImageItem = {
        id: "img-dup-a",
        type: "image",
        x: 0,
        y: 0,
        width: 200,
        height: 150,
        mediaKey: "concurrent-media-key",
        createdBy: "user"
      };
      const imgB: ImageItem = { ...imgA, id: "img-dup-b" };

      const p1 = ensureImageAssetId(imgA, "proj-1");
      const p2 = ensureImageAssetId(imgB, "proj-1");

      // Wait for getMedia microtask before resolving createAsset.
      await Promise.resolve();
      await Promise.resolve();
      resolveCreate({ id: sharedAssetId });

      const [id1, id2] = await Promise.all([p1, p2]);
      expect(id1).toBe(sharedAssetId);
      expect(id2).toBe(sharedAssetId);
      expect(createAssetSpy).toHaveBeenCalledTimes(1);

      createAssetSpy.mockRestore();
    });
  });
});
