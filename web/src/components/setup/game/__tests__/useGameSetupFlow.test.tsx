/**
 * The game flow's Look step: Build waits for the art styles, a rebuild is
 * priced for the art it draws, and a failed design's reason leaves with the
 * step that showed it.
 */
import { renderHook } from "@testing-library/react";
import {
  NATIVE_GAME_INSPIRATION_CHIPS,
  findNativeGameTemplate
} from "@nodetool-ai/protocol";

import type { StylePresetEntity } from "../../../../serverState/useStylePresets";

let game: Record<string, unknown> | null = null;
let heldArt: ReadonlySet<string> | undefined;
const setGameQuietly = jest.fn();
jest.mock("../../../../hooks/game/useGameSetup", () => ({
  useGameSetupStage: () => "look",
  useGameSetupDocument: () => game,
  useGameSetupWriter: () => ({
    setGame: jest.fn(),
    setGameQuietly,
    editGame: jest.fn()
  })
}));
const clearError = jest.fn();
jest.mock("../../../../hooks/game/useDesignGame", () => ({
  GAME_DESIGNER_MAX_OUTPUT_TOKENS: 1000,
  useDesignGame: () => ({
    designGame: jest.fn(),
    cancelDesign: jest.fn(),
    designing: false,
    filled: [],
    error: null,
    clearError
  })
}));
jest.mock("../../../../hooks/game/useBuildGame", () => ({
  ...jest.requireActual("../../../../hooks/game/useBuildGame"),
  useGameHeldArt: () => heldArt,
  useBuildGame: () => ({
    buildGame: jest.fn(),
    cancelBuild: jest.fn(),
    building: false,
    progress: null,
    joinedError: null,
    dismissJoinedError: jest.fn()
  })
}));
jest.mock("../../../../editor_host/storyboard/shotCostPricing", () => ({
  priceRenderStep: () => ({ cost: 0.01 })
}));

import {
  gameImageSlots,
  imageSlotSource
} from "../../../../hooks/game/useBuildGame";
import { gameStyleChoice } from "../gameSetupModel";
import { useGameSetupFlow } from "../useGameSetupFlow";

const design = NATIVE_GAME_INSPIRATION_CHIPS[0]!.design;
const model = { provider: "fal_ai", id: "fal-ai/flux/schnell" };
const preset = {
  entityId: "style-1",
  name: "8-bit",
  descriptor: "8-bit pixel art"
} as unknown as StylePresetEntity;
const images = gameImageSlots(findNativeGameTemplate("topdown")!.manifest.slots);

const renderFlow = (
  options: {
    stylePresets?: readonly StylePresetEntity[];
    stylePresetsLoading?: boolean;
  } = {}
) =>
  renderHook(() =>
    useGameSetupFlow({
      workflowId: "w1",
      projectId: "p1",
      defaultDesignerModel: null,
      defaultImageModel: model,
      stylePresets: options.stylePresets ?? [preset],
      stylePresetsLoading: options.stylePresetsLoading ?? false,
      onStartAlternative: async () => {},
      onFinish: jest.fn()
    })
  );

const lookStep = (result: { current: ReturnType<typeof useGameSetupFlow> }) =>
  result.current.steps.find((step) => step.stage === "look")!;

/** What each image was drawn from under the one style and model. */
const drawnSources = (): Record<string, string> => {
  const style = gameStyleChoice([preset], "style-1");
  return Object.fromEntries(
    images.map((slot) => [
      slot.id,
      imageSlotSource(slot, design, style, model).source
    ])
  );
};

beforeEach(() => {
  jest.clearAllMocks();
  heldArt = undefined;
  game = {
    stage: "look",
    brief: "A squirrel saves the last acorn",
    template: "topdown",
    design,
    project_name: "Last Acorn"
  };
});

describe("useGameSetupFlow look step", () => {
  // A build started without the styles drew plain art, and the next build
  // then paid to draw every piece again with the style.
  it("holds Build while the art styles load", () => {
    const { result } = renderFlow({
      stylePresets: [],
      stylePresetsLoading: true
    });
    expect(lookStep(result).canAdvance).toBe(false);
    expect(lookStep(result).blockedReason).toBeTruthy();
  });

  it("offers Build once the styles are read", () => {
    const { result } = renderFlow();
    expect(lookStep(result).canAdvance).toBe(true);
  });

  it("prices a first build for every image", () => {
    const { result } = renderFlow();
    expect(lookStep(result).primaryDetail).toContain(
      "Draws " + images.length + " images, about "
    );
  });

  it("says a rebuild with unchanged art keeps it", () => {
    game = {
      ...game,
      game_id: "g1",
      style_entity_id: "style-1",
      drawn_slots: drawnSources()
    };
    const { result } = renderFlow();
    expect(lookStep(result).primaryDetail).toBe(
      "Keeps the art already drawn and rebuilds the level. The assistant then tunes it in the editor."
    );
  });

  it("prices a rebuild for the one image whose prompt changed", () => {
    const drawn = drawnSources();
    drawn[images[0]!.id] = "an older prompt";
    game = {
      ...game,
      game_id: "g1",
      style_entity_id: "style-1",
      drawn_slots: drawn
    };
    const { result } = renderFlow();
    expect(lookStep(result).primaryDetail).toContain(
      "Draws 1 image for what changed, about $0.01, keeps the rest"
    );
  });

  // Art unbound in the editor is drawn again by the build, so it is priced.
  it("prices a rebuild for art the game no longer holds", () => {
    game = {
      ...game,
      game_id: "g1",
      style_entity_id: "style-1",
      drawn_slots: drawnSources()
    };
    heldArt = new Set(images.slice(1).map((slot) => slot.id));
    const { result } = renderFlow();
    expect(lookStep(result).primaryDetail).toContain(
      "Draws 1 image for what changed, about $0.01, keeps the rest"
    );
  });

  it("clears a failed design's reason when the stage changes", () => {
    const { result } = renderFlow();
    result.current.onStageChange("review");
    expect(clearError).toHaveBeenCalledTimes(1);
    expect(setGameQuietly).toHaveBeenCalledWith({ stage: "review" });
  });
});
