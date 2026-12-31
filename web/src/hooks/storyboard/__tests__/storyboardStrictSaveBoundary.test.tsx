/**
 * @jest-environment jsdom
 *
 * Boundary regression test: storyboard saves run through the real strict
 * `storyboards.update` schema validators (both the Zod `strictSchema` source
 * and the compiled `schema-checks` validator the tRPC router executes).
 *
 * Picker values (`ImageModelValue`, `VideoModelValue`) carry extra keys such
 * as `type`, `path`, `aspectRatios`, `resolutions`, and `supported_tasks` that
 * `shotModelRef` and `oneTakeDirection.model` reject under `strictSchema`.
 */
import { act, renderHook } from "@testing-library/react";
import type { Shot } from "@nodetool-ai/protocol";
import { storyboardUpdateInput } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { storyboardUpdateInput as compiledStoryboardUpdateInput } from "@nodetool-ai/protocol/schema-checks/storyboards.js";

const send = jest.fn();
jest.mock("../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    ensureConnection: jest.fn().mockResolvedValue(undefined),
    send: (...args: unknown[]) => send(...args),
    subscribe: jest.fn().mockReturnValue(() => {})
  }
}));

const mockVideoModels: Array<{
  id: string;
  provider: string;
  supported_tasks?: string[];
}> = [];
const mockImageModels: Array<{
  id: string;
  provider: string;
  supported_tasks?: string[];
}> = [];

jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [] })
}));
jest.mock("../../useModelsByProvider", () => ({
  useImageModelsByProvider: () => ({ models: mockImageModels }),
  useVideoModelsByProvider: () => ({ models: mockVideoModels })
}));
jest.mock("../../../trpc/client", () => ({
  trpc: { useUtils: jest.fn() },
  trpcClient: {
    scripts: { get: { query: jest.fn() } },
    storyboards: {
      get: { query: jest.fn() },
      create: { mutate: jest.fn() },
      update: { mutate: jest.fn() }
    }
  }
}));

import {
  __resetStartingShotsForTests,
  useGenerateShot
} from "../../../editor_host/storyboard/useGenerateShot";
import { boardToDocument } from "../../../editor_host/storyboard/useStoryboardServerSync";
import {
  blankStoryboardFields,
  useStoryboardStore,
  type StoryboardBoard
} from "../../../editor_host/storyboard/StoryboardStore";
import { useStoryboardGenerationStore } from "../../../editor_host/storyboard/StoryboardGenerationStore";
import type { ImageModelValue, VideoModelValue } from "../../../stores/ApiTypes";

const BOARD_ID = "board-strict-boundary";

const FULL_IMAGE_MODEL: ImageModelValue & { supportedTasks: string[] } = {
  type: "image_model",
  id: "fal-ai/flux-pro",
  provider: "fal_ai",
  name: "Flux Pro",
  path: "models/flux-pro",
  aspectRatios: ["16:9", "9:16"],
  resolutions: ["1024x576"],
  supportedTasks: ["text_to_image", "image_to_image"]
};

const FULL_VIDEO_MODEL: VideoModelValue & {
  path: string;
  supportedTasks: string[];
} = {
  type: "video_model",
  id: "fal-ai/kling-v2",
  provider: "fal_ai",
  name: "Kling v2",
  path: "models/kling-v2",
  supported_tasks: ["image_to_video", "text_to_video", "reference_to_video"],
  supportedTasks: ["image_to_video", "text_to_video", "reference_to_video"]
};

const UNNAMED_IMAGE_MODEL: ImageModelValue = {
  type: "image_model",
  id: "openai/gpt-image-1",
  provider: "openai",
  name: "",
  path: "models/gpt-image-1"
};

const makeShot = (overrides: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id: "shot-1",
  index: 0,
  action: "Wide view of a coastal lighthouse at dawn",
  status: "planned",
  render_mode: "keyframe",
  keyframe: { type: "image", asset_id: "still-asset-1" },
  ...overrides
});

const assertValidUpdatePayload = (board: StoryboardBoard): void => {
  const payload = {
    id: board.id,
    baseUpdatedAt: "2026-01-01T00:00:00.000Z",
    name: board.title || "Untitled storyboard",
    document: boardToDocument(board),
    timelineId: board.timelineId
  };
  const zodResult = storyboardUpdateInput.safeParse(payload);
  expect(zodResult.success).toBe(true);
  const compiledResult = compiledStoryboardUpdateInput.safeParse(payload);
  expect(compiledResult.success).toBe(true);
};

beforeEach(() => {
  send.mockReset();
  send.mockResolvedValue(undefined);
  mockImageModels.length = 0;
  mockVideoModels.length = 0;
  mockImageModels.push({
    id: FULL_IMAGE_MODEL.id,
    provider: FULL_IMAGE_MODEL.provider,
    supported_tasks: ["text_to_image", "image_to_image"]
  });
  mockImageModels.push({
    id: UNNAMED_IMAGE_MODEL.id,
    provider: UNNAMED_IMAGE_MODEL.provider,
    supported_tasks: ["text_to_image"]
  });
  mockVideoModels.push({
    id: FULL_VIDEO_MODEL.id,
    provider: FULL_VIDEO_MODEL.provider,
    supported_tasks: FULL_VIDEO_MODEL.supported_tasks
  });
  __resetStartingShotsForTests();
  useStoryboardGenerationStore.setState({ shotJobs: {}, requestRecords: {} });
  useStoryboardStore.setState({ boards: {}, serverRevisions: {}, history: {} });
});

describe("storyboard strictSchema save boundary", () => {
  it("confirms real storyboards.update validators reject raw picker keys on still_model", () => {
    const rawPayload = {
      id: BOARD_ID,
      document: {
        screenplay: null,
        shots: [
          {
            ...makeShot(),
            still_model: FULL_IMAGE_MODEL
          }
        ],
        brief: "",
        style: "",
        entityIds: [],
        aspectRatio: "16:9",
        setupStage: "done",
        genre: "",
        directorModel: null,
        imageModel: FULL_IMAGE_MODEL,
        videoModel: FULL_VIDEO_MODEL
      }
    };
    expect(storyboardUpdateInput.safeParse(rawPayload).success).toBe(false);
    expect(compiledStoryboardUpdateInput.safeParse(rawPayload).success).toBe(
      false
    );
  });

  it("produces a strict-valid save payload after generateKeyframe and generateClip with full picker model values", async () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD_ID);
    store.setImageModel(BOARD_ID, FULL_IMAGE_MODEL);
    store.setVideoModel(BOARD_ID, FULL_VIDEO_MODEL);
    const shot1 = makeShot({ id: "shot-1", index: 0 });
    const shot2 = makeShot({ id: "shot-2", index: 1 });
    store.upsertShot(BOARD_ID, shot1);
    store.upsertShot(BOARD_ID, shot2);

    const { result } = renderHook(() => useGenerateShot());
    await act(async () => {
      // Fallback to board.imageModel (full ImageModelValue with type/path/etc.)
      await result.current.generateKeyframe(BOARD_ID, shot1);
      // Explicit modelOverride as full ImageModelValue with empty name
      await result.current.generateKeyframe(
        BOARD_ID,
        shot2,
        UNNAMED_IMAGE_MODEL
      );
    });
    useStoryboardGenerationStore.getState().clear(shot1.id);
    useStoryboardGenerationStore.getState().clear(shot2.id);

    await act(async () => {
      // Fallback to board.videoModel (full VideoModelValue with type/path/supported_tasks)
      await result.current.generateClip(BOARD_ID, shot1);
      // Explicit modelOverride as full VideoModelValue
      await result.current.generateClip(BOARD_ID, shot2, FULL_VIDEO_MODEL);
    });

    const board = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    expect(board.shots[0].still_model).toEqual({
      id: FULL_IMAGE_MODEL.id,
      provider: FULL_IMAGE_MODEL.provider,
      name: FULL_IMAGE_MODEL.name
    });
    expect(Object.keys(board.shots[0].still_model!)).toEqual([
      "id",
      "provider",
      "name"
    ]);
    expect(board.shots[1].still_model).toEqual({
      id: UNNAMED_IMAGE_MODEL.id,
      provider: UNNAMED_IMAGE_MODEL.provider
    });
    expect("name" in board.shots[1].still_model!).toBe(false);
    expect(board.shots[0].clip_model).toEqual({
      id: FULL_VIDEO_MODEL.id,
      provider: FULL_VIDEO_MODEL.provider,
      name: FULL_VIDEO_MODEL.name
    });
    expect(board.shots[1].clip_model).toEqual({
      id: FULL_VIDEO_MODEL.id,
      provider: FULL_VIDEO_MODEL.provider,
      name: FULL_VIDEO_MODEL.name
    });

    assertValidUpdatePayload(board);
  });

  it("sanitizes updateShot, upsertShot, setOneTake, and setSceneClip with full picker objects", () => {
    const store = useStoryboardStore.getState();
    store.ensureBoard(BOARD_ID);
    store.upsertShot(
      BOARD_ID,
      makeShot({
        id: "shot-a",
        index: 0,
        still_model: FULL_IMAGE_MODEL,
        clip_model: FULL_VIDEO_MODEL
      })
    );
    store.upsertShot(BOARD_ID, makeShot({ id: "shot-b", index: 1 }));
    store.updateShot(BOARD_ID, "shot-b", {
      still_model: FULL_IMAGE_MODEL,
      clip_model: FULL_VIDEO_MODEL
    });
    store.setOneTake(BOARD_ID, {
      prompt: "One continuous shot",
      model: FULL_VIDEO_MODEL,
      reference_shot_ids: ["shot-a"],
      reference_entity_ids: ["ent-1"]
    });
    store.setSceneClip(BOARD_ID, {
      id: "sc-1",
      prompt: "",
      shot_ids: ["shot-a", "shot-b"],
      model: FULL_VIDEO_MODEL,
      reference_shot_ids: ["shot-a"],
      reference_entity_ids: ["ent-1"]
    });

    const board = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    expect(board.shots[0].still_model).toEqual({
      id: FULL_IMAGE_MODEL.id,
      provider: FULL_IMAGE_MODEL.provider,
      name: FULL_IMAGE_MODEL.name
    });
    expect(board.shots[1].clip_model).toEqual({
      id: FULL_VIDEO_MODEL.id,
      provider: FULL_VIDEO_MODEL.provider,
      name: FULL_VIDEO_MODEL.name
    });
    expect(board.oneTake?.model).toEqual({
      id: FULL_VIDEO_MODEL.id,
      provider: FULL_VIDEO_MODEL.provider,
      name: FULL_VIDEO_MODEL.name
    });
    expect("reference_shot_ids" in (board.oneTake ?? {})).toBe(false);
    expect("reference_entity_ids" in (board.oneTake ?? {})).toBe(false);
    expect(board.sceneClips?.[0]?.model).toEqual({
      id: FULL_VIDEO_MODEL.id,
      provider: FULL_VIDEO_MODEL.provider,
      name: FULL_VIDEO_MODEL.name
    });
    expect(board.sceneClips?.[0]?.reference_shot_ids).toEqual(["shot-a"]);
    expect(board.sceneClips?.[0]?.reference_entity_ids).toEqual(["ent-1"]);

    assertValidUpdatePayload(board);

    // Repeating updateShot or upsertShot with an equal clean shot is a no-op
    // and preserves both board identity and redo history.
    store.setTitle(BOARD_ID, "Redo target");
    store.undo(BOARD_ID);
    const beforeBoard = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    const beforeRedoLength =
      useStoryboardStore.getState().history[BOARD_ID]?.future.length ?? 0;
    expect(beforeRedoLength).toBeGreaterThan(0);
    store.updateShot(BOARD_ID, "shot-b", {
      clip_model: {
        id: FULL_VIDEO_MODEL.id,
        provider: FULL_VIDEO_MODEL.provider,
        name: FULL_VIDEO_MODEL.name
      }
    });
    expect(useStoryboardStore.getState().getBoard(BOARD_ID)).toBe(beforeBoard);
    store.upsertShot(BOARD_ID, { ...beforeBoard.shots[1] });
    expect(useStoryboardStore.getState().getBoard(BOARD_ID)).toBe(beforeBoard);
    expect(
      useStoryboardStore.getState().history[BOARD_ID]?.future.length
    ).toBe(beforeRedoLength);
  });

  it("self-heals pre-existing dirty in-memory boards on save serialization", () => {
    const dirtyShot: Shot = makeShot({
      id: "dirty-1",
      index: 0,
      still_model: FULL_IMAGE_MODEL,
      clip_model: FULL_VIDEO_MODEL
    });
    const dirtyShot2: Shot = makeShot({
      id: "dirty-2",
      index: 1,
      still_model: UNNAMED_IMAGE_MODEL
    });
    const dirtyBoard: StoryboardBoard = {
      ...blankStoryboardFields(),
      id: BOARD_ID,
      title: "Dirty Board",
      imageModel: FULL_IMAGE_MODEL,
      videoModel: FULL_VIDEO_MODEL,
      shots: [dirtyShot, dirtyShot2],
      screenplay: {
        type: "screenplay",
        id: "sp-1",
        title: "Dirty Board",
        shots: [dirtyShot, dirtyShot2]
      },
      oneTake: {
        prompt: "Continuous take",
        model: FULL_VIDEO_MODEL,
        reference_shot_ids: ["dirty-1"],
        reference_entity_ids: ["ent-1"]
      },
      sceneClips: [
        {
          id: "clip-1",
          prompt: "",
          shot_ids: ["dirty-1", "dirty-2"],
          model: FULL_VIDEO_MODEL
        }
      ],
      updatedAt: Date.now()
    };

    // Simulate a board already polluted in store state before our fix ran.
    useStoryboardStore.setState({
      boards: { [BOARD_ID]: dirtyBoard }
    });

    assertValidUpdatePayload(useStoryboardStore.getState().getBoard(BOARD_ID)!);

    // Updating the dirty shot with the same model self-heals the store copy too.
    useStoryboardStore.getState().updateShot(BOARD_ID, "dirty-1", {
      still_model: FULL_IMAGE_MODEL
    });
    const healed = useStoryboardStore.getState().getBoard(BOARD_ID)!;
    expect(Object.keys(healed.shots[0].still_model!)).toEqual([
      "id",
      "provider",
      "name"
    ]);
    expect(Object.keys(healed.shots[0].clip_model!)).toEqual([
      "id",
      "provider",
      "name"
    ]);
  });
});
