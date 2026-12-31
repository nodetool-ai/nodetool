import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { Shot } from "@nodetool-ai/protocol";

import {
  createFallbackCreativeCanvasHost,
  registerCreativeCanvasHost
} from "../creativeCanvasHost";
import {
  createCreativeCanvasStore,
  emptyDocument,
  serializeDocument
} from "../CreativeCanvasStore";
import {
  INTERRUPTED_SLOT_ERROR,
  buildCanvasGenerationPrompt,
  cancelCanvasGenerations,
  isVisualGenerationInput,
  retrySlot,
  runImageGeneration
} from "../generation";
import { loadImage } from "../mediaStore";
import { ensureImageAssetId } from "../placeInShot";
import type {
  FrameItem,
  ImageItem,
  InkItem,
  NoteItem,
  SlotItem,
  StoryboardShotItem,
  TextItem
} from "../types";
import { rpcRequest } from "../../../lib/websocket/rpcRequest";
import { queryClient } from "../../../queryClient";
import { blankStoryboardFields } from "@nodetool-ai/storyboard-editor/store";
import {
  useStoryboardStore,
  workspaceStoryboardStore
} from "../../../editor_host/storyboard/StoryboardStore";
import { resolveMediaUri } from "../../../utils/resolveMediaUri";
import { asMock } from "../../../test-utils/doubles";

jest.mock("../../../lib/websocket/rpcRequest", () => ({
  rpcRequest: jest.fn()
}));

jest.mock("../placeInShot", () => ({
  ensureImageAssetId: jest.fn()
}));

jest.mock("../mediaStore", () => ({
  loadImage: jest.fn()
}));

jest.mock("../../../utils/resolveMediaUri", () => ({
  resolveMediaUri: jest.fn()
}));

const rpcRequestMock = asMock(rpcRequest);
const ensureImageAssetIdMock = asMock(ensureImageAssetId);
const loadImageMock = asMock(loadImage);
const resolveMediaUriMock = asMock(resolveMediaUri);

const hex = (ch: string): string => ch.repeat(32);

const flushAsync = async (turns = 6): Promise<void> => {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
};

const makeImage = (id: string, patch: Partial<ImageItem> = {}): ImageItem => ({
  id,
  type: "image",
  x: 100,
  y: 100,
  width: 240,
  height: 160,
  mediaKey: `media-${id}`,
  createdBy: "user",
  ...patch
});

const defaultModel = {
  provider: "fal",
  id: "fal-ai/flux-2-pro",
  name: "Flux 2 Pro"
};

describe("canvas direct image generation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    registerCreativeCanvasHost(
      createFallbackCreativeCanvasHost({ storyboardStore: workspaceStoryboardStore })
    );
    useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
    resolveMediaUriMock.mockResolvedValue("https://assets.example/generated.png");
    loadImageMock.mockResolvedValue({ width: 1408, height: 768 } as HTMLImageElement);
    ensureImageAssetIdMock.mockImplementation(async (image: ImageItem) =>
      image.assetId ?? hex("9")
    );
  });

  it("reserves aspect-matched slots and fills each via generate_media for text-to-image", async () => {
    const invalidateSpy = jest
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue(undefined);
    const assetIds = [hex("a"), hex("b"), hex("c")];
    let callIndex = 0;
    rpcRequestMock.mockImplementation(async () => ({
      asset_ids: [assetIds[callIndex++]]
    }));

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-1"),
      projectId: "proj-1"
    });

    const request = runImageGeneration(store, {
      prompt: "Lonely laundromat at 3am",
      inputs: [],
      count: 3,
      model: defaultModel,
      aspectRatio: "16:9",
      resolution: "1K"
    });

    expect(request.kind).toBe("image");
    expect(request.model).toEqual(defaultModel);
    expect(request.aspectRatio).toBe("16:9");
    expect(request.resolution).toBe("1K");
    expect(request.slotIds).toHaveLength(3);

    // Slots appear immediately with landscape (16:9) geometry inside a new frame.
    const reservedSlots = store
      .getState()
      .items.filter((item): item is SlotItem => item.type === "slot");
    expect(reservedSlots).toHaveLength(3);
    for (const slot of reservedSlots) {
      expect(slot.width).toBeGreaterThan(slot.height);
    }

    await flushAsync();

    expect(rpcRequestMock).toHaveBeenCalledTimes(3);
    const seeds = new Set<number>();
    for (const call of rpcRequestMock.mock.calls) {
      const [command, payload] = call as [string, Record<string, unknown>];
      expect(command).toBe("generate_media");
      expect(payload.mode).toBe("image");
      expect(payload.provider).toBe("fal");
      expect(payload.model).toBe("fal-ai/flux-2-pro");
      expect(payload.prompt).toBe("Lonely laundromat at 3am");
      expect(payload.aspect_ratio).toBe("16:9");
      expect(payload.resolution).toBe("1K");
      expect(payload.variations).toBe(1);
      expect(payload.project_id).toBe("proj-1");
      expect(payload.source_asset_id).toBeUndefined();
      expect(typeof payload.seed).toBe("number");
      seeds.add(payload.seed as number);
    }
    expect(seeds.size).toBe(3);

    const images = store
      .getState()
      .items.filter((item): item is ImageItem => item.type === "image");
    expect(images).toHaveLength(3);
    expect(images.map((image) => image.assetId)).toEqual(assetIds);
    for (const image of images) {
      expect(image.mediaKey).toBe("");
      expect(image.status).toBe("candidate");
      expect(image.requestId).toBe(request.id);
      expect(image.createdBy).toBe("user");
      expect(image.width).toBeGreaterThan(image.height);
    }
    expect(invalidateSpy).toHaveBeenCalled();
    invalidateSpy.mockRestore();
  });

  it("uploads local references once, orders visual inputs by role, and folds notes and remarks into the prompt", async () => {
    const uploadedSubjectId = hex("1");
    const styleAssetId = hex("2");
    const lightingAssetId = hex("3");
    const generatedAssetId = hex("4");

    ensureImageAssetIdMock.mockImplementation(async (image: ImageItem) =>
      image.assetId ?? uploadedSubjectId
    );
    rpcRequestMock.mockResolvedValue({ asset_ids: [generatedAssetId] });

    const styleImg = makeImage("img-style", { assetId: styleAssetId, x: 40, y: 40 });
    const subjectImg = makeImage("img-subject", { x: 320, y: 40 });
    const lightingImg = makeImage("img-lighting", { assetId: lightingAssetId, x: 600, y: 40 });
    const beatNote: NoteItem = {
      id: "note-beat",
      type: "note",
      x: 40,
      y: 260,
      width: 220,
      height: 100,
      content: "Fluorescent flicker overhead",
      createdBy: "user"
    };
    const pinnedNote: NoteItem = {
      id: "note-pin",
      type: "note",
      x: 180,
      y: 20,
      width: 180,
      height: 80,
      parentId: "img-subject",
      pin: { x: 0.5, y: 0.5 },
      content: "calm for too long",
      createdBy: "user"
    };
    const inkStroke: InkItem = {
      id: "ink-1",
      type: "ink",
      x: 20,
      y: 20,
      width: 80,
      height: 80,
      parentId: "img-subject",
      points: [
        [0, 0],
        [60, 60]
      ],
      text: "this washer is the villain",
      createdBy: "user"
    };
    const arrowNote: TextItem = {
      id: "text-arrow",
      type: "text",
      x: 320,
      y: 260,
      width: 220,
      height: 40,
      content: "Keep the puddle reflection",
      createdBy: "user"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-2"),
      items: [
        styleImg,
        subjectImg,
        lightingImg,
        beatNote,
        pinnedNote,
        inkStroke,
        arrowNote
      ],
      relationships: [
        {
          id: "rel-arrow",
          source: "text-arrow",
          target: "img-subject",
          type: "annotation"
        }
      ]
    });

    runImageGeneration(store, {
      prompt: "Make the door swing open by itself",
      inputs: [
        { itemId: "img-style", role: "style" },
        { itemId: "img-lighting", role: "lighting" },
        { itemId: "img-subject", role: "subject" },
        { itemId: "note-beat", role: "reference" }
      ],
      count: 2,
      model: defaultModel,
      aspectRatio: "16:9",
      resolution: "1K"
    });

    await flushAsync();

    // The local subject image was uploaded once and shared across both slots.
    const subjectUploads = ensureImageAssetIdMock.mock.calls.filter(
      (call) => (call[0] as ImageItem).id === "img-subject"
    );
    expect(subjectUploads).toHaveLength(1);
    const updatedSubject = store
      .getState()
      .items.find((item) => item.id === "img-subject") as ImageItem;
    expect(updatedSubject.assetId).toBe(uploadedSubjectId);

    expect(rpcRequestMock).toHaveBeenCalledTimes(2);
    const [, payload] = rpcRequestMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.mode).toBe("image_edit");
    expect(payload.source_asset_id).toBe(uploadedSubjectId);
    expect(payload.reference_images).toEqual([
      { type: "image", asset_id: styleAssetId },
      { type: "image", asset_id: lightingAssetId }
    ]);

    const sentPrompt = payload.prompt as string;
    expect(sentPrompt).toContain("Make the door swing open by itself");
    expect(sentPrompt).toContain("Fluorescent flicker overhead");
    expect(sentPrompt).toContain("calm for too long");
    expect(sentPrompt).toContain("this washer is the villain");
    expect(sentPrompt).toContain("Keep the puddle reflection");
    expect(sentPrompt).toContain(
      "Reference roles: image 1 = subject, image 2 = style, image 3 = lighting."
    );
  });

  it("extracts keyframe asset_id from a storyboard-shot input for image_edit", async () => {
    const boardId = hex("d");
    const shotAssetId = hex("e");
    const outAssetId = hex("f");
    const shot: Shot = {
      type: "shot",
      id: "shot-1",
      index: 0,
      action: "Washer opens",
      status: "keyframe_ready",
      keyframe: {
        type: "image",
        uri: `asset://${shotAssetId}`,
        asset_id: shotAssetId
      }
    };
    useStoryboardStore.getState().loadBoard(boardId, {
      ...blankStoryboardFields(),
      title: "Laundry",
      shots: [shot]
    });

    rpcRequestMock.mockResolvedValue({ asset_ids: [outAssetId] });

    const shotNode: StoryboardShotItem = {
      id: "sbshot:strip-1:shot-1",
      type: "storyboard-shot",
      storyboardId: boardId,
      shotId: "shot-1",
      stripId: "strip-1",
      x: 100,
      y: 100,
      width: 240,
      height: 150,
      createdBy: "user"
    };
    expect(isVisualGenerationInput(shotNode)).toBe(true);

    const store = createCreativeCanvasStore({
      ...emptyDocument("board-3"),
      items: [shotNode]
    });

    runImageGeneration(store, {
      prompt: "Push in closer on the open door",
      inputs: [{ itemId: shotNode.id, role: "subject" }],
      count: 1,
      model: defaultModel,
      aspectRatio: "16:9",
      resolution: "1K"
    });

    await flushAsync();

    expect(rpcRequestMock).toHaveBeenCalledTimes(1);
    const [, payload] = rpcRequestMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(payload.mode).toBe("image_edit");
    expect(payload.source_asset_id).toBe(shotAssetId);
  });

  it("puts a follow-up in its own frame with its own words, after the first", async () => {
    rpcRequestMock.mockResolvedValue({ asset_ids: [hex("5")] });

    const store = createCreativeCanvasStore(emptyDocument("board-4"));
    const first = runImageGeneration(store, {
      prompt: "First pass",
      inputs: [],
      count: 2,
      model: defaultModel,
      aspectRatio: "16:9",
      resolution: "1K"
    });
    await flushAsync();

    const frameBefore = store
      .getState()
      .items.find((item): item is FrameItem => item.id === first.frameId);
    expect(frameBefore).toBeDefined();
    const firstImageId = first.slotIds[0];

    const second = runImageGeneration(store, {
      prompt: "Warmer shadows",
      inputs: [{ itemId: firstImageId, role: "subject" }],
      count: 2,
      model: defaultModel,
      aspectRatio: "16:9",
      resolution: "1K"
    });

    const frameOf = (id: string): FrameItem | undefined =>
      store
        .getState()
        .items.find((item): item is FrameItem => item.id === id);
    const frameAfter = frameOf(second.frameId)!;
    expect(frameOf(first.frameId)).toEqual(frameBefore);
    expect(frameAfter.title).toBe("Warmer shadows");
    expect(frameAfter.x).toBeGreaterThan(frameBefore!.x + frameBefore!.width);
    expect(frameAfter.y).toBe(frameBefore!.y);
  });

  it("isolates per-slot errors, redacts secrets, and retries only the failed slot", async () => {
    const goodAsset = hex("6");
    const retryAsset = hex("7");
    let call = 0;
    rpcRequestMock.mockImplementation(async () => {
      call += 1;
      if (call === 1) {
        return { asset_ids: [goodAsset] };
      }
      if (call === 2) {
        throw new Error("Unauthorized with key sk-1234567890abcdefghijklmnop");
      }
      return { asset_ids: [retryAsset] };
    });

    const store = createCreativeCanvasStore(emptyDocument("board-5"));
    const request = runImageGeneration(store, {
      prompt: "Rainy neon alley",
      inputs: [],
      count: 2,
      model: defaultModel,
      aspectRatio: "16:9",
      resolution: "1K"
    });

    await flushAsync();

    const firstItem = store.getState().items.find((item) => item.id === request.slotIds[0]);
    const secondItem = store.getState().items.find((item) => item.id === request.slotIds[1]);
    expect(firstItem?.type).toBe("image");
    expect((firstItem as ImageItem).assetId).toBe(goodAsset);
    expect(secondItem?.type).toBe("slot");
    expect((secondItem as SlotItem).error).toBeDefined();
    expect((secondItem as SlotItem).error).not.toContain("sk-1234567890abcdefghijklmnop");

    retrySlot(store, request.slotIds[1]);
    // Error clears immediately when retry begins.
    const retryingSlot = store
      .getState()
      .items.find((item) => item.id === request.slotIds[1]) as SlotItem;
    expect(retryingSlot.error).toBeUndefined();

    await flushAsync();

    expect(rpcRequestMock).toHaveBeenCalledTimes(3);
    const filledSecond = store
      .getState()
      .items.find((item) => item.id === request.slotIds[1]) as ImageItem;
    expect(filledSecond.type).toBe("image");
    expect(filledSecond.assetId).toBe(retryAsset);
  });

  it("aborts the RPC signal on cancelSlotGeneration without recording an error", async () => {
    let capturedSignal: AbortSignal | undefined;
    let rejectRpc: ((reason: unknown) => void) | undefined;

    rpcRequestMock.mockImplementation(
      (_command: string, _payload: unknown, _timeout?: number, signal?: AbortSignal) => {
        capturedSignal = signal;
        return new Promise((_resolve, reject) => {
          rejectRpc = reject;
          signal?.addEventListener("abort", () => {
            reject(new DOMException("Request cancelled", "AbortError"));
          });
        });
      }
    );

    const store = createCreativeCanvasStore(emptyDocument("board-6"));
    const request = runImageGeneration(store, {
      prompt: "Long render",
      inputs: [],
      count: 1,
      model: defaultModel,
      aspectRatio: "16:9",
      resolution: "1K"
    });

    await flushAsync(2);
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    store.getState().slotJobs.cancel(request.slotIds[0]);
    expect(capturedSignal?.aborted).toBe(true);
    expect(rejectRpc).toBeDefined();

    await flushAsync();

    const slot = store.getState().items.find((item) => item.id === request.slotIds[0]) as SlotItem;
    expect(slot.type).toBe("slot");
    expect(slot.error).toBeUndefined();
  });

  it("builds a fallback prompt when only visual references are supplied", () => {
    const store = createCreativeCanvasStore({
      ...emptyDocument("board-7"),
      items: [makeImage("img-1", { assetId: hex("a") })]
    });
    const prompt = buildCanvasGenerationPrompt(
      "   ",
      store.getState(),
      [{ itemId: "img-1", role: "subject" }],
      [{ role: "subject" }]
    );
    expect(prompt).toBe("Generate an image");
  });

  describe("F17: paid slot completions survive undo/redo", () => {
    it("reconciles a paid completion into redo history when the request was undone while running", async () => {
      const invalidateSpy = jest
        .spyOn(queryClient, "invalidateQueries")
        .mockResolvedValue(undefined);
      const paidAssetId = hex("d");
      let resolveRpc!: (value: { asset_ids: string[] }) => void;

      rpcRequestMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRpc = resolve;
          })
      );

      const store = createCreativeCanvasStore(emptyDocument("board-undo-paid"));
      const request = runImageGeneration(store, {
        prompt: "Neon diner in rain",
        inputs: [],
        count: 1,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      const slotId = request.slotIds[0];

      await flushAsync(2);

      // User undoes the generation request while provider is still rendering.
      store.getState().undo();
      expect(store.getState().itemsById[slotId]).toBeUndefined();
      expect(store.getState().future).toHaveLength(1);

      // Paid generation completes while undone.
      resolveRpc({ asset_ids: [paidAssetId] });
      await flushAsync(8);

      expect(invalidateSpy).toHaveBeenCalled();

      // User redoes: must restore the finished ImageItem, not an orphaned pending SlotItem!
      store.getState().redo();
      const restored = store.getState().itemsById[slotId];
      expect(restored?.type).toBe("image");
      expect((restored as ImageItem).assetId).toBe(paidAssetId);
      expect((restored as ImageItem).requestId).toBe(request.id);
      expect(store.getState().items.find((item) => item.id === slotId)).toBe(restored);

      invalidateSpy.mockRestore();
    });

    it("reconciles slot failure into redo history so redoing shows retryable error instead of hanging", async () => {
      let rejectRpc!: (err: Error) => void;
      rpcRequestMock.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectRpc = reject;
          })
      );

      const store = createCreativeCanvasStore(emptyDocument("board-undo-err"));
      const request = runImageGeneration(store, {
        prompt: "Stormy harbor",
        inputs: [],
        count: 1,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      const slotId = request.slotIds[0];

      await flushAsync(2);
      store.getState().undo();

      rejectRpc(new Error("Provider overloaded"));
      await flushAsync(8);

      store.getState().redo();
      const restored = store.getState().itemsById[slotId] as SlotItem;
      expect(restored?.type).toBe("slot");
      expect(restored?.error).toMatch(/overloaded/i);

      // Retrying clears the recorded completion error and fills cleanly.
      rpcRequestMock.mockResolvedValueOnce({ asset_ids: [hex("e")] });
      retrySlot(store, slotId);
      expect(store.getState().completedSlots[slotId]).toBeUndefined();
      await flushAsync(8);
      const filled = store.getState().itemsById[slotId] as ImageItem;
      expect(filled.type).toBe("image");
      expect(filled.assetId).toBe(hex("e"));
    });

    it("retains paid completions in completedSlots even if future history was cleared and excludes them from serialized docs", async () => {
      const paidAssetId = hex("c");
      let resolveRpc!: (value: { asset_ids: string[] }) => void;
      rpcRequestMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRpc = resolve;
          })
      );

      const store = createCreativeCanvasStore(emptyDocument("board-undo-branch"));
      const request = runImageGeneration(store, {
        prompt: "Desert highway",
        inputs: [],
        count: 1,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      const slotId = request.slotIds[0];

      await flushAsync(2);
      store.getState().undo();
      // Branching with a new edit clears `future`, removing the slot from history.
      store.getState().addItems([
        {
          id: "note-new",
          type: "text",
          x: 0,
          y: 0,
          width: 120,
          height: 30,
          content: "New direction",
          createdBy: "user"
        }
      ]);
      expect(store.getState().future).toHaveLength(0);

      const svBefore = store.getState().structureVersion;
      const itemsBefore = store.getState().items;
      resolveRpc({ asset_ids: [paidAssetId] });
      await flushAsync(8);

      // Paid asset is preserved in completedSlots without churning unrelated items/structureVersion.
      const recorded = store.getState().completedSlots[slotId];
      expect(recorded?.kind).toBe("image");
      if (recorded?.kind === "image") {
        expect((recorded.result as ImageItem).assetId).toBe(paidAssetId);
      }
      expect(store.getState().structureVersion).toBe(svBefore);
      expect(store.getState().items).toBe(itemsBefore);

      const serialized = serializeDocument(store.getState()) as unknown as Record<
        string,
        unknown
      >;
      expect(serialized.completedSlots).toBeUndefined();
    });

    it("exposes orphaned paid completions for user recovery, places on canvas undoably, and supports dismiss", async () => {
      const paidAssetA = hex("a");
      const paidAssetB = hex("b");
      const resolvers: Array<(value: { asset_ids: string[] }) => void> = [];
      rpcRequestMock.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvers.push(resolve);
          })
      );

      const store = createCreativeCanvasStore(emptyDocument("board-recover"));
      const request = runImageGeneration(store, {
        prompt: "Midnight diner in rain",
        inputs: [],
        count: 2,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      const [slotA, slotB] = request.slotIds;

      await flushAsync(2);
      // Undo generation and branch with an unrelated edit, clearing `future`.
      store.getState().undo();
      store.getState().addItems([
        {
          id: "unrelated-text",
          type: "text",
          x: 20,
          y: 20,
          width: 200,
          height: 32,
          content: "Different direction",
          createdBy: "user"
        }
      ]);
      expect(store.getState().future).toHaveLength(0);

      // Both paid completions arrive after the branch cleared `future`.
      resolvers[0]({ asset_ids: [paidAssetA] });
      resolvers[1]({ asset_ids: [paidAssetB] });
      await flushAsync(8);

      // Must NOT force undone items back onto the canvas automatically.
      expect(store.getState().itemsById[slotA]).toBeUndefined();
      expect(store.getState().itemsById[slotB]).toBeUndefined();

      // Both paid results are exposed in recoverableCompletions with metadata.
      const recoverable = store.getState().recoverableCompletions;
      expect(recoverable).toHaveLength(2);
      expect(recoverable[0]).toMatchObject({
        slotId: slotA,
        requestId: request.id,
        assetId: paidAssetA,
        mediaKey: "",
        kind: "image",
        prompt: "Midnight diner in rain"
      });
      expect(recoverable[0].width).toBeGreaterThan(0);
      expect(recoverable[0].height).toBeGreaterThan(0);
      expect(typeof recoverable[0].completedAt).toBe("number");

      // Serialized document carries recoverableCompletions so reload preserves recovery.
      const serialized = serializeDocument(store.getState());
      expect(serialized.recoverableCompletions).toHaveLength(2);

      // User places the first completion onto the canvas in a clean undoable step.
      const placed = store.getState().placeRecoverableCompletion(slotA);
      expect(placed).not.toBeNull();
      expect(placed?.assetId).toBe(paidAssetA);
      expect(store.getState().itemsById[placed!.id]).toEqual(placed);
      expect(store.getState().recoverableCompletions.map((c) => c.slotId)).toEqual([
        slotB
      ]);

      // Placing is cleanly undoable and redoable.
      store.getState().undo();
      expect(store.getState().itemsById[placed!.id]).toBeUndefined();
      store.getState().redo();
      expect(store.getState().itemsById[placed!.id]).toEqual(placed);

      // User dismisses the second completion; notice clears without touching canvas items.
      const itemCountBeforeDismiss = store.getState().items.length;
      store.getState().dismissRecoverableCompletion(slotB);
      expect(store.getState().recoverableCompletions).toHaveLength(0);
      expect(store.getState().items).toHaveLength(itemCountBeforeDismiss);
      expect(serializeDocument(store.getState()).recoverableCompletions).toBeUndefined();
    });

    it("promotes a completion to recoverableCompletions if it arrived on canvas, was undone, and future was cleared", async () => {
      const paidAsset = hex("8");
      rpcRequestMock.mockResolvedValueOnce({ asset_ids: [paidAsset] });

      const store = createCreativeCanvasStore(emptyDocument("board-undo-after-fill"));
      const request = runImageGeneration(store, {
        prompt: "Foggy pier",
        inputs: [],
        count: 1,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      const slotId = request.slotIds[0];

      await flushAsync(8);
      expect(store.getState().itemsById[slotId]?.type).toBe("image");
      expect(store.getState().recoverableCompletions).toHaveLength(0);

      // Undo removes it to `future` (still reachable by redo).
      store.getState().undo();
      expect(store.getState().recoverableCompletions).toHaveLength(0);

      // Branching clears `future` -> paid completion becomes recoverable.
      store.getState().addItems([
        {
          id: "branch-note",
          type: "note",
          x: 0,
          y: 0,
          width: 180,
          height: 80,
          content: "New branch",
          createdBy: "user"
        }
      ]);
      expect(store.getState().recoverableCompletions).toHaveLength(1);
      expect(store.getState().recoverableCompletions[0]).toMatchObject({
        slotId,
        assetId: paidAsset,
        prompt: "Foggy pier"
      });
    });
  });

  describe("O-FE-3: orphaned generating slots reconcile to retryable error", () => {
    it("reconciles a persisted generating slot on reload so the user gets a Retry button", async () => {
      const persistedSlot: SlotItem = {
        id: "slot-reloaded",
        type: "slot",
        requestId: "req-reloaded",
        index: 0,
        x: 40,
        y: 40,
        width: 260,
        height: 150,
        createdBy: "user"
      };
      const store = createCreativeCanvasStore({
        ...emptyDocument("board-reload-slot"),
        items: [persistedSlot],
        requests: [
          {
            id: "req-reloaded",
            prompt: "Foggy pier",
            inputs: [],
            count: 1,
            frameId: "frame-reloaded",
            slotIds: [persistedSlot.id],
            createdAt: 1700000000000,
            kind: "image",
            model: defaultModel,
            aspectRatio: "16:9",
            resolution: "1K"
          }
        ]
      });

      expect(store.getState().slotJobs.isActive(persistedSlot.id)).toBe(false);
      const reloaded = store.getState().itemsById[persistedSlot.id] as SlotItem;
      expect(reloaded.type).toBe("slot");
      expect(reloaded.error).toBe(INTERRUPTED_SLOT_ERROR);

      // Clicking Retry clears the error, tracks active state, and completes cleanly.
      const retryAsset = hex("a");
      rpcRequestMock.mockResolvedValueOnce({ asset_ids: [retryAsset] });
      retrySlot(store, persistedSlot.id);
      expect(store.getState().slotJobs.isActive(persistedSlot.id)).toBe(true);
      await flushAsync(8);
      expect(store.getState().slotJobs.isActive(persistedSlot.id)).toBe(false);

      const filled = store.getState().itemsById[persistedSlot.id] as ImageItem;
      expect(filled.type).toBe("image");
      expect(filled.assetId).toBe(retryAsset);
    });

    it("isolates retries and cancellation for the same slot in two views", async () => {
      const signals: AbortSignal[] = [];
      rpcRequestMock.mockImplementation(
        (_command: string, _payload: unknown, _timeout?: number, signal?: AbortSignal) =>
          new Promise((_resolve, reject) => {
            if (signal) {
              signals.push(signal);
              signal.addEventListener("abort", () => reject(new DOMException("Cancelled", "AbortError")));
            }
          })
      );
      const first = createCreativeCanvasStore(emptyDocument("shared"));
      const request = runImageGeneration(first, {
        prompt: "Shared board", inputs: [], count: 1, model: defaultModel,
        aspectRatio: "16:9", resolution: "1K"
      });
      await flushAsync(2);
      const id = request.slotIds[0];
      const second = createCreativeCanvasStore(serializeDocument(first.getState()));
      expect(second.getState().itemsById[id]).toMatchObject({ error: INTERRUPTED_SLOT_ERROR });
      retrySlot(second, id);
      retrySlot(second, id);
      await flushAsync(2);
      expect(signals).toHaveLength(2);
      cancelCanvasGenerations(first);
      expect(signals[0].aborted).toBe(true);
      expect(signals[1].aborted).toBe(false);
      expect(second.getState().itemsById[id]).toMatchObject({ error: undefined });
      cancelCanvasGenerations(second);
      expect(signals[1].aborted).toBe(true);
    });

    it("marks active generating slots interrupted on unmount cancelCanvasGenerations", async () => {
      let capturedSignal: AbortSignal | undefined;
      rpcRequestMock.mockImplementationOnce(
        (_command: string, _payload: unknown, _timeout?: number, signal?: AbortSignal) => {
          capturedSignal = signal;
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              reject(new DOMException("Cancelled", "AbortError"));
            });
          });
        }
      );

      const store = createCreativeCanvasStore(emptyDocument("board-unmount-slot"));
      const request = runImageGeneration(store, {
        prompt: "Mid-render tab close",
        inputs: [],
        count: 1,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      const slotId = request.slotIds[0];
      expect(store.getState().slotJobs.isActive(slotId)).toBe(true);

      await flushAsync(2);
      cancelCanvasGenerations(store);

      expect(capturedSignal?.aborted).toBe(true);
      expect(store.getState().slotJobs.isActive(slotId)).toBe(false);
      const slot = store.getState().itemsById[slotId] as SlotItem;
      expect(slot.type).toBe("slot");
      expect(slot.error).toBe(INTERRUPTED_SLOT_ERROR);
    });

    it("reconciles a cancelled and deleted slot to retryable error when restored by undo", async () => {
      rpcRequestMock.mockImplementationOnce(
        (_command: string, _payload: unknown, _timeout?: number, signal?: AbortSignal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => {
              reject(new DOMException("Cancelled", "AbortError"));
            });
          })
      );

      const store = createCreativeCanvasStore(emptyDocument("board-undo-cancel"));
      const request = runImageGeneration(store, {
        prompt: "Cancelled then undone",
        inputs: [],
        count: 1,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      const slotId = request.slotIds[0];
      await flushAsync(2);

      // User cancels and removes the slot.
      store.getState().slotJobs.cancel(slotId);
      store.getState().removeItems([slotId]);
      await flushAsync(4);

      expect(store.getState().slotJobs.isActive(slotId)).toBe(false);
      expect(store.getState().itemsById[slotId]).toBeUndefined();

      // Undoing restores the slot into a retryable error state instead of an eternal spinner.
      store.getState().undo();
      const restored = store.getState().itemsById[slotId] as SlotItem;
      expect(restored?.type).toBe("slot");
      expect(restored.error).toBe(INTERRUPTED_SLOT_ERROR);
    });

    it("preserves an actively generating slot across live undo and redo without false interruption", async () => {
      let resolveRpc!: (value: { asset_ids: string[] }) => void;
      rpcRequestMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRpc = resolve;
          })
      );

      const store = createCreativeCanvasStore(emptyDocument("board-live-undo-redo"));
      const request = runImageGeneration(store, {
        prompt: "Still running",
        inputs: [],
        count: 1,
        model: defaultModel,
        aspectRatio: "16:9",
        resolution: "1K"
      });
      const slotId = request.slotIds[0];
      await flushAsync(2);

      store.getState().undo();
      expect(store.getState().slotJobs.isActive(slotId)).toBe(true);
      store.getState().redo();

      const restored = store.getState().itemsById[slotId] as SlotItem;
      expect(restored.type).toBe("slot");
      expect(restored.error).toBeUndefined();

      resolveRpc({ asset_ids: [hex("b")] });
      await flushAsync(8);
      expect((store.getState().itemsById[slotId] as ImageItem).assetId).toBe(hex("b"));
    });
  });
});
