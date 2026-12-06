/**
 * The Game flow's build: one game, then one paid image per visual slot.
 *
 * What is asserted is what the build is allowed to spend and where it puts
 * it: the game id is recorded before the first generation, the document is
 * the generated adventure, sound effects are not generated, music is drawn
 * after the art and may fail, every image prompt carries the reviewed
 * subject, the style and the slot's cast member, the art is bound into the
 * draft once drawn, a slot that fails keeps its placeholder, and a second
 * start while one runs joins it instead of paying twice.
 */

const gameCreate = jest.fn();
const generateAsset = jest.fn();
const getDraft = jest.fn();
const saveDraftDocument = jest.fn();
const renameGame = jest.fn();
jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    games: {
      create: { mutate: (...args: unknown[]) => gameCreate(...args) },
      generateAsset: { mutate: (...args: unknown[]) => generateAsset(...args) },
      getDraft: { query: (...args: unknown[]) => getDraft(...args) },
      saveDraftDocument: { mutate: (...args: unknown[]) => saveDraftDocument(...args) },
      rename: { mutate: (...args: unknown[]) => renameGame(...args) }
    }
  }
}));

import { act, renderHook, waitFor } from "@testing-library/react";
import { createAdventureGame } from "@nodetool-ai/game-runtime";
import {
  NATIVE_GAME_INSPIRATION_CHIPS,
  findNativeGameTemplate,
  gameSlotSpec
} from "@nodetool-ai/protocol";
import { useGameAssistantKickoffStore } from "../../../stores/game/GameAssistantKickoffStore";
import {
  useBuildGame,
  cancelGameBuild,
  gameImageSlots,
  gameSlotsToDraw,
  imageSlotSource,
  isGameBuildLive,
  startGameBuild,
  type BuildGameInput
} from "../useBuildGame";
import { createAppI18n } from "../../../i18n/i18n";

const design = NATIVE_GAME_INSPIRATION_CHIPS[0]!.design;

const input = (overrides: Partial<BuildGameInput> = {}): BuildGameInput => ({
  projectId: "p1",
  name: "Last Acorn",
  template: "topdown",
  design,
  style: { name: "8-bit", descriptor: "8-bit pixel art, three colours" },
  imageModel: { provider: "fal_ai", id: "fal-ai/flux/schnell" },
  setGame: jest.fn(async () => {}),
  t: createAppI18n("en").t,
  ...overrides
});

beforeEach(() => {
  jest.clearAllMocks();
  useGameAssistantKickoffStore.setState({ kickoffs: {} });
  gameCreate.mockResolvedValue({ game: { id: "game-1", name: "Last Acorn" } });
  generateAsset.mockResolvedValue({});
  getDraft.mockImplementation(async () => ({
    game: { id: "game-1", draftUpdatedAt: "draft-1" },
    document: createAdventureGame("a".repeat(32), { title: design.title })
  }));
  saveDraftDocument.mockResolvedValue({});
});

describe("startGameBuild", () => {
  it("creates the game, records it, then draws every visual slot", async () => {
    const order: string[] = [];
    const setGame = jest.fn(async (patch: Record<string, unknown>) => {
      // Each drawn slot records its source; the order asserts the rest.
      if (Object.keys(patch).join(",") !== "drawn_slots") {
        order.push(`set:${Object.keys(patch).join(",")}`);
      }
    });
    generateAsset.mockImplementation(async (args: { slot: string }) => {
      order.push(`draw:${args.slot}`);
      return {};
    });

    const result = await startGameBuild("w1", input({ setGame }));

    expect(gameCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "p1",
        name: "Last Acorn",
        dimension: "2d",
        document: expect.objectContaining({ schemaVersion: 4, entrySceneId: "level" })
      }),
      expect.anything()
    );
    // The design's layout picks the level: the acorn chip is small.
    const document = gameCreate.mock.calls[0]![0].document;
    expect(document.scenes[0].entities.filter((entity: { id: string }) => entity.id.startsWith("gem"))).toHaveLength(5);
    expect(order).toEqual([
      "set:game_id,project_name,drawn_slots",
      "draw:player",
      "draw:enemy",
      "draw:gem",
      "draw:hazard",
      "draw:exit",
      "draw:floor",
      "draw:wall",
      "draw:music.level",
      "set:stage"
    ]);
    expect(saveDraftDocument).toHaveBeenCalledWith(
      expect.objectContaining({ id: "game-1", baseUpdatedAt: "draft-1" }),
      expect.anything()
    );
    expect(setGame).toHaveBeenLastCalledWith({ stage: "done" });
    expect(result).toEqual({
      gameId: "game-1",
      name: "Last Acorn",
      projectId: "p1",
      failures: [],
      skipped: []
    });
  });

  it("draws music after the art and keeps going without it", async () => {
    generateAsset.mockImplementation(async (args: { slot: string }) => {
      if (args.slot === "music.level") {
        throw new Error("No text_to_music model is available");
      }
      return {};
    });

    const result = await startGameBuild("w1", input());

    const music = generateAsset.mock.calls.find(([args]) => args.slot === "music.level")![0];
    expect(music).toMatchObject({ kind: "music" });
    expect(music.prompt).toContain(design.slot_prompts.find((entry) => entry.slot_id === "music.level")!.prompt);
    expect(result.failures).toEqual([]);
    expect(result.skipped).toEqual([
      { slot: "music.level", reason: "No text_to_music model is available" }
    ]);
  });

  it("reports the music as music, counted after the art", async () => {
    let release: () => void = () => {};
    generateAsset.mockImplementation(async (args: { slot: string }) => {
      if (args.slot === "music.level") {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return {};
    });
    const { result } = renderHook(() => useBuildGame("w1"));
    let build: Promise<unknown> = Promise.resolve();
    act(() => {
      build = result.current.buildGame(input());
    });

    await waitFor(() => expect(result.current.progress?.kind).toBe("music"));
    const progress = result.current.progress;
    await act(async () => {
      release();
      await build;
    });
    const images = generateAsset.mock.calls.filter(
      ([args]) => args.slot !== "music.level"
    ).length;
    expect(progress).toMatchObject({ done: images, total: images + 1 });
  });

  it("tells a remounted step why the build it joined failed", async () => {
    let fail: (cause: Error) => void = () => {};
    generateAsset.mockImplementationOnce(
      () => new Promise((_, reject) => (fail = reject))
    );
    generateAsset.mockRejectedValue(new Error("No key for fal_ai"));
    const started = startGameBuild("w1", input());
    started.catch(() => {});
    const { result } = renderHook(() => useBuildGame("w1"));
    await waitFor(() => expect(result.current.building).toBe(true));

    await act(async () => {
      fail(new Error("No key for fal_ai"));
      await started.catch(() => {});
    });

    expect(result.current.joinedError).toMatch(/No key for fal_ai/);
    act(() => result.current.dismissJoinedError());
    expect(result.current.joinedError).toBeNull();
  });

  it("hands the polish to the editor's assistant", async () => {
    generateAsset.mockImplementation(async (args: { slot: string }) => {
      if (args.slot === "wall") {
        throw new Error("Provider refused the prompt");
      }
      return {};
    });

    await startGameBuild("w1", input());

    const prompt = useGameAssistantKickoffStore.getState().claim("game-1");
    expect(prompt).toContain(`Title: ${design.title}`);
    expect(prompt).toContain(`Win: ${design.win}`);
    expect(prompt).toContain("wall: Provider refused the prompt");
  });

  it("prompts each slot with its subject, the style and its own cast member", async () => {
    await startGameBuild("w1", input());

    const player = generateAsset.mock.calls.find(
      ([args]) => args.slot === "player"
    )![0];
    expect(player).toMatchObject({
      id: "game-1",
      kind: "image",
      provider: "fal_ai",
      model: "fal-ai/flux/schnell",
      preparation: { sheet: { cols: 4, rows: 2 } }
    });
    expect(player.prompt).toContain("8-bit pixel art, three colours");
    expect(player.prompt).toContain("rust-orange back");
    // The acorn's look belongs to the gem, not to the fox's sheet.
    expect(player.prompt).not.toContain("glossy chestnut");
    const wall = generateAsset.mock.calls.find(
      ([args]) => args.slot === "wall"
    )![0];
    expect(wall.preparation).toEqual({ tileset: { tileWidth: 32, tileHeight: 32, edges: 3 } });
    const floor = generateAsset.mock.calls.find(
      ([args]) => args.slot === "floor"
    )![0];
    expect(floor.preparation).toMatchObject({ cropPolicy: "cover" });
  });

  it("reuses the game an earlier build of this workflow made", async () => {
    await startGameBuild("w1", input({ gameId: "game-0" }));

    expect(gameCreate).not.toHaveBeenCalled();
    expect(generateAsset).toHaveBeenCalledWith(
      expect.objectContaining({ id: "game-0" }),
      expect.anything()
    );
  });

  it("lays a reused game out from the current design and renames it", async () => {
    const order: string[] = [];
    getDraft.mockImplementationOnce(async () => {
      order.push("read");
      return {
        game: { id: "game-0", name: "Old name", draftUpdatedAt: "draft-0" },
        document: createAdventureGame("b".repeat(32), { title: "Old title", size: "small" })
      };
    });
    renameGame.mockImplementation(async () => order.push("rename"));
    saveDraftDocument.mockImplementationOnce(async () => order.push("relay"));
    generateAsset.mockImplementation(async () => order.push("draw"));
    const large = { ...design, layout: { size: "large" as const } };

    await startGameBuild("w1", input({ gameId: "game-0", design: large }));

    expect(order.slice(0, 4)).toEqual(["read", "rename", "relay", "draw"]);
    expect(renameGame).toHaveBeenCalledWith(
      { id: "game-0", name: "Last Acorn" },
      expect.anything()
    );
    const relaid = saveDraftDocument.mock.calls[0]![0];
    expect(relaid).toMatchObject({ id: "game-0", baseUpdatedAt: "draft-0" });
    expect(relaid.document.id).toBe("b".repeat(32));
    expect(relaid.document).toEqual(
      expect.objectContaining({
        scenes: createAdventureGame("b".repeat(32), {
          title: design.title,
          size: "large"
        }).scenes
      })
    );
  });

  it("skips art a rebuild already drew from the same model and prompt", async () => {
    const recorded: Record<string, string>[] = [];
    const setGame = jest.fn(async (patch: Record<string, unknown>) => {
      if (patch.drawn_slots) {
        recorded.push(patch.drawn_slots as Record<string, string>);
      }
    });
    await startGameBuild("w1", input({ setGame }));
    const drawnSlots = recorded[recorded.length - 1]!;
    expect(Object.keys(drawnSlots)).toEqual(
      expect.arrayContaining(["player", "wall", "music.level"])
    );

    // The player's art is still bound in the game; the other slots are not.
    const document = createAdventureGame("a".repeat(32), { title: design.title });
    document.assets["player"] = { ...document.assets["player"]!, assetId: "asset-player" };
    getDraft.mockImplementation(async () => ({
      game: { id: "game-1", name: "Last Acorn", draftUpdatedAt: "draft-1" },
      document
    }));
    generateAsset.mockClear();
    await startGameBuild("w1", input({ gameId: "game-1", drawnSlots }));
    const slotsDrawn = generateAsset.mock.calls.map(([args]) => args.slot);
    expect(slotsDrawn).not.toContain("player");
    expect(slotsDrawn).toContain("enemy");

    // A changed style changes the prompt, so the player is drawn again.
    generateAsset.mockClear();
    await startGameBuild(
      "w1",
      input({
        gameId: "game-1",
        drawnSlots,
        style: { name: "Ink", descriptor: "ink wash" }
      })
    );
    expect(generateAsset.mock.calls.map(([args]) => args.slot)).toContain("player");
  });

  it("keeps the placeholder for a slot that fails and reports it", async () => {
    generateAsset.mockImplementation(async (args: { slot: string }) => {
      if (args.slot === "wall") {
        throw new Error("Provider refused the prompt");
      }
      return {};
    });

    const result = await startGameBuild("w1", input());

    expect(result.failures).toEqual([
      { slot: "wall", reason: "Provider refused the prompt" }
    ]);
  });

  it("fails when no image was drawn, and leaves the stage where it was", async () => {
    generateAsset.mockRejectedValue(new Error("No key for fal_ai"));
    const setGame = jest.fn(async () => {});

    await expect(startGameBuild("w1", input({ setGame }))).rejects.toThrow(
      "No art was generated: No key for fal_ai"
    );
    expect(setGame).not.toHaveBeenCalledWith({ stage: "done" });
    expect(isGameBuildLive("w1")).toBe(false);
    expect(useGameAssistantKickoffStore.getState().kickoffs).toEqual({});
  });

  it("joins the build already running instead of starting a second", async () => {
    let release: () => void = () => undefined;
    generateAsset.mockImplementationOnce(
      () => new Promise<void>((resolve) => (release = resolve))
    );

    const first = startGameBuild("w1", input());
    const second = startGameBuild("w1", input());
    expect(second).toBe(first);
    expect(isGameBuildLive("w1")).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    release();
    await first;

    expect(gameCreate).toHaveBeenCalledTimes(1);
    expect(isGameBuildLive("w1")).toBe(false);
  });

  it("stops spending at the next slot once canceled", async () => {
    generateAsset.mockImplementationOnce(async () => {
      cancelGameBuild("w1");
      return {};
    });

    await expect(startGameBuild("w1", input())).rejects.toMatchObject({
      name: "AbortError"
    });
    expect(generateAsset).toHaveBeenCalledTimes(1);
  });
});

describe("gameImageSlots", () => {
  it("leaves sounds to the template", () => {
    expect(
      gameImageSlots(
        [
          { id: "gem", kind: "spritesheet", cell: [32, 32], animations: { idle: 1 } },
          { id: "sfx.collect", kind: "sfx", seconds: 0.4 }
        ].map((slot) => gameSlotSpec.parse(slot))
      ).map((slot) => slot.id)
    ).toEqual(["gem"]);
  });
});

describe("gameSlotsToDraw", () => {
  const style = { name: "8-bit", descriptor: "8-bit pixel art" };
  const model = { provider: "fal_ai", id: "fal-ai/flux/schnell" };
  const slots = findNativeGameTemplate("topdown")!.manifest.slots;
  const images = gameImageSlots(slots);
  const drawn = Object.fromEntries(
    images.map((slot) => [
      slot.id,
      imageSlotSource(slot, design, style, model).source
    ])
  );

  it("draws every image on a first build", () => {
    expect(gameSlotsToDraw(slots, design, style, model, undefined)).toEqual(
      images
    );
  });

  it("draws nothing when the design, style and model are unchanged", () => {
    expect(gameSlotsToDraw(slots, design, style, model, drawn)).toEqual([]);
  });

  it("draws only the slot whose prompt changed", () => {
    const changed = images[0]!;
    const edited = {
      ...design,
      slot_prompts: [
        ...design.slot_prompts.filter((entry) => entry.slot_id !== changed.id),
        { slot_id: changed.id, prompt: "a brand new subject" }
      ]
    };
    expect(
      gameSlotsToDraw(slots, edited, style, model, drawn).map((slot) => slot.id)
    ).toEqual([changed.id]);
  });

  it("draws a slot whose art the game no longer holds", () => {
    const held = new Set(images.slice(1).map((slot) => slot.id));
    expect(
      gameSlotsToDraw(slots, design, style, model, drawn, held).map(
        (slot) => slot.id
      )
    ).toEqual([images[0]!.id]);
  });

  it("draws every image again under another style", () => {
    expect(
      gameSlotsToDraw(slots, design, { name: "Ink", descriptor: "ink" }, model, drawn)
    ).toEqual(images);
  });
});
