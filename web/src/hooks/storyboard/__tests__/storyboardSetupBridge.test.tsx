/**
 * @jest-environment jsdom
 *
 * Headless parity during setup (PRD § 6.5).
 *
 * The editor surface is never mounted here — only the registration a setup host
 * makes. If the tools reached the board only through `StoryboardSurface`, a
 * creator who asked the agent to advance the flow would be told no storyboard
 * is open, which is the failure this suite exists to catch.
 */
import { renderHook, act } from "@testing-library/react";
import {
  currentRenderInputs,
  stampRenderInputs
} from "@nodetool-ai/protocol";
import type { Entity, Shot } from "@nodetool-ai/protocol";

let mockEntities: Entity[] = [];

jest.mock("../../../editor_host/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({
    generateKeyframe: jest.fn(),
    generateClip: jest.fn(),
    generateRevisedClip: jest.fn()
  })
}));
jest.mock("../../../editor_host/storyboard/useAssembleTimeline", () => ({
  useAssembleTimeline: () => ({ assemble: jest.fn() })
}));
jest.mock("../../../editor_host/storyboard/useExtractScriptFromBoard", () => ({
  useExtractScriptFromBoard: () => ({ extract: jest.fn() })
}));
jest.mock("../../../editor_host/storyboard/useReprojectShots", () => ({
  useReprojectShots: () => ({ reproject: jest.fn() })
}));
const mockDirect = jest.fn();
let mockDirectError: string | null = null;
jest.mock("../../../editor_host/storyboard/useDirectScreenplay", () => ({
  useDirectScreenplay: () => ({
    direct: mockDirect,
    get errorRef() {
      return { current: mockDirectError };
    }
  })
}));
jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: mockEntities })
}));
jest.mock("../../../serverState/useStylePresets", () => ({
  ...jest.requireActual("../../../serverState/useStylePresets"),
  useStylePresets: () => ({ data: [] })
}));

import { FrontendToolRegistry } from "../../../lib/tools/frontendTools";
import { makeFrontendToolState } from "../../../test-utils/frontendToolState";
import {
  getStoryboardAgentHandler,
  hasStoryboardAgentHandler
} from "../../../editor_host/storyboard/storyboardAgentBridge";
import {
  useStoryboardStore,
  type StoryboardBoard
} from "../../../editor_host/storyboard/StoryboardStore";
import { useStoryboardAgentBridge } from "../../../editor_host/storyboard/useStoryboardAgentBridge";
import "../../../lib/tools/builtin/storyboard";

const BOARD = "board-setup";
const ctx = { getState: () => makeFrontendToolState() };

const call = (name: string, args: Record<string, unknown>): Promise<unknown> =>
  FrontendToolRegistry.call(
    name,
    { storyboard_id: BOARD, ...args },
    `tc-${name}`,
    ctx
  );

const board = (): StoryboardBoard => {
  const found = useStoryboardStore.getState().getBoard(BOARD);
  if (!found) throw new Error("board vanished");
  return found;
};

/** A board mid-setup: directed, styled by the Director, not yet finished. */
const seed = (): void => {
  useStoryboardStore.getState().loadBoard(BOARD, {
    screenplay: null,
    shots: [],
    title: "Dark Water",
    brief: "A lighthouse keeper loses the light.",
    style: "grainy 16mm",
    entityIds: [],
    aspectRatio: "16:9",
    setupStage: "idea",
    genre: "",
    directorModel: null,
    imageModel: null,
    videoModel: null,
    activeShotId: null,
    timelineId: null
  });
};

beforeEach(() => {
  mockEntities = [];
  useStoryboardStore.setState({ boards: {}, history: {} });
  seed();
});

it("reports reference clips stale after a cast reference replacement", async () => {
  const entity: Entity = {
    type: "entity",
    id: "actor-1",
    kind: "character",
    name: "Mara",
    descriptor: "a runner",
    reference_images: [{ type: "image", asset_id: "ref-a", uri: "asset://ref-a" }]
  };
  mockEntities = [entity];
  const referenceShot: Shot = {
    type: "shot",
    id: "shot-1",
    index: 0,
    action: "runs",
    status: "rendered",
    render_mode: "reference",
    entity_ids: ["actor-1"]
  };
  referenceShot.clip = {
    type: "video",
    asset_id: "clip-1",
    uri: "asset://clip-1",
    render_inputs: stampRenderInputs(currentRenderInputs(referenceShot, {
      aspect_ratio: "16:9",
      image_model: "",
      video_model: "video-1",
      style_entity_id: null,
      style: "",
      scenes: null,
      reference_asset_ids: ["ref-a"]
    }, "clip"))
  };
  useStoryboardStore.getState().loadBoard(BOARD, {
    ...board(),
    entityIds: ["actor-1"],
    style: "",
    videoModel: { type: "video_model", id: "video-1", name: "Video", provider: "fal_ai" },
    shots: [referenceShot]
  });
  const bridge = renderHook(() => useStoryboardAgentBridge(BOARD));

  const fresh = getStoryboardAgentHandler(BOARD).getSnapshot();
  expect(fresh.shots[0]?.staleClip).toBe(false);

  mockEntities = [{ ...entity, reference_images: [{ type: "image", asset_id: "ref-b", uri: "asset://ref-b" }] }];
  bridge.rerender();
  const stale = getStoryboardAgentHandler(BOARD).getSnapshot();
  expect(stale.shots[0]?.staleClip).toBe(true);
});

describe("the agent bridge a setup host registers", () => {
  it("lets ui_storyboard_set_setup advance the stage while the flow is mounted", async () => {
    renderHook(() => useStoryboardAgentBridge(BOARD));

    expect(board().setupStage).toBe("idea");
    await act(async () => {
      await call("ui_storyboard_set_setup", { stage: "genre" });
    });

    expect(board().setupStage).toBe("genre");
  });

  it("writes brief and genre through the same call", async () => {
    renderHook(() => useStoryboardAgentBridge(BOARD));

    await act(async () => {
      await call("ui_storyboard_set_setup", {
        brief: "A ferry captain loses the tide.",
        genre: "Thriller",
        stage: "look"
      });
    });

    expect(board().brief).toBe("A ferry captain loses the tide.");
    expect(board().genre).toBe("Thriller");
    expect(board().setupStage).toBe("look");
  });

  // PRD § 6.5: the setup values the flow writes are document fields, so a
  // headless caller has to be able to write them the same way.
  it("writes the shot count and the import contract", async () => {
    renderHook(() => useStoryboardAgentBridge(BOARD));

    await act(async () => {
      await call("ui_storyboard_set_setup", {
        shotCount: 10,
        importSource: {
          kind: "fdx",
          fileName: "script.fdx",
          importedAt: "2026-01-01T00:00:00.000Z",
          preserveWords: true
        }
      });
    });

    expect(board().setupShotCount).toBe(10);
    expect(board().importSource?.fileName).toBe("script.fdx");
    expect(board().importSource?.preserveWords).toBe(true);
  });

  it("reports both back in the snapshot it returns", async () => {
    renderHook(() => useStoryboardAgentBridge(BOARD));

    let result: { setupShotCount: number; importSource: unknown } | undefined;
    await act(async () => {
      // SAFETY: `ui_storyboard_set_setup` returns the board snapshot, whose
      // `setupShotCount` and `importSource` the expectations below read.
      result = (await call("ui_storyboard_set_setup", { shotCount: 8 })) as {
        setupShotCount: number;
        importSource: unknown;
      };
    });

    expect(result?.setupShotCount).toBe(8);
    expect(result?.importSource).toBeNull();
  });

  // Replacing the screenplay makes the record of what the last one answered
  // untrue, so it goes with it.
  it("forgets what the screenplay was directed from when one is loaded", async () => {
    renderHook(() => useStoryboardAgentBridge(BOARD));

    await act(async () => {
      await call("ui_storyboard_set_setup", { directedFrom: "keeper|Drama|6" });
    });
    expect(board().setupDirectedFrom).toBe("keeper|Drama|6");

    await act(async () => {
      await call("ui_storyboard_set_screenplay", {
        screenplay: {
          type: "screenplay",
          title: "Dark Water",
          shots: [{ action: "The keeper climbs the stair" }]
        }
      });
    });

    expect(board().setupDirectedFrom).toBeNull();
  });

  it("clears the registration when the flow unmounts", () => {
    const { unmount } = renderHook(() => useStoryboardAgentBridge(BOARD));
    expect(hasStoryboardAgentHandler(BOARD)).toBe(true);

    unmount();
    expect(hasStoryboardAgentHandler(BOARD)).toBe(false);
  });

  it("registers nothing before the host has a board id", () => {
    renderHook(() => useStoryboardAgentBridge(""));
    expect(hasStoryboardAgentHandler("")).toBe(false);
  });
});

// The agent's run goes through the same hook as the flow's. A refusal or a
// cancel there must reach the agent as what it was, not as a provider fault.
describe("ui_storyboard_direct when the run does not land", () => {
  const directable = (): void => {
    useStoryboardStore.getState().loadBoard(BOARD, {
      ...board(),
      directorModel: {
        type: "language_model",
        id: "director-1",
        provider: "openai",
        name: "Director"
      }
    });
  };

  beforeEach(() => {
    mockDirect.mockReset();
    mockDirect.mockResolvedValue(false);
    mockDirectError = null;
  });

  it("passes on the hook's refusal while another run writes", async () => {
    directable();
    mockDirectError =
      "The Director is already writing this storyboard. Wait for it to finish, or cancel it.";
    renderHook(() => useStoryboardAgentBridge(BOARD));

    await expect(
      call("ui_storyboard_direct", { redirect: false })
    ).rejects.toThrow(/already writing this storyboard/);
  });

  it("says a canceled run was canceled", async () => {
    directable();
    renderHook(() => useStoryboardAgentBridge(BOARD));

    await expect(
      call("ui_storyboard_direct", { redirect: false })
    ).rejects.toThrow(/was canceled/);
  });
});
