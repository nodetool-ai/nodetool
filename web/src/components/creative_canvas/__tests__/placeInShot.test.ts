import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Shot } from "@nodetool-ai/protocol";

import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import { placeInShot } from "../placeInShot";
import type { ImageItem, StoryboardShotItem, StoryboardStripItem } from "../types";
import { getMedia } from "../mediaStore";
import { trpcClient } from "../../../trpc/client";
import { queryClient } from "../../../queryClient";
import {
  blankStoryboardFields,
  useStoryboardStore
} from "../../../stores/storyboard/StoryboardStore";
import { registerStoryboardSaver } from "../../../hooks/storyboard/storyboardSaveRegistry";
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
    useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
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
    useStoryboardStore.getState().setServerRevision(boardId, "rev-1");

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
      useStoryboardStore.getState().setServerRevision(boardId, "rev-1");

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
      useStoryboardStore.getState().setServerRevision(boardId, "rev-1");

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
      useStoryboardStore.getState().setServerRevision(boardId, "rev-1");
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
      useStoryboardStore.getState().setServerRevision(boardId, "rev-1");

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
  });
});
