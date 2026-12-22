import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { Entity, Scene, Shot } from "@nodetool-ai/protocol";
import { isVersionStale } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";
import { useLastModelStore } from "../../../stores/lastModelStore";

jest.mock("../../../hooks/useResolvedMediaUri");

/** Whether the board renders at phone width. */
let mockCompact = false;
jest.mock("@mui/material", () => ({
  ...jest.requireActual("@mui/material"),
  useMediaQuery: () => mockCompact
}));

let mockShots: Shot[] = [];
/** The board's scene records; empty is a legacy board (PRD § 7.7.7). */
let mockScenes: Scene[] = [];
/** The board's stored genre label. */
let mockGenre = "";
/** The board's selected shot id, driving the inspector's presence. */
let activeShot: string | null = null;
let mockTimelineId: string | null = null;
let mockTimelineClips: Array<Record<string, unknown>> = [];
/** The board's render models. Null on both leaves the toolbar unpriced. */
let boardModels: {
  imageModel: unknown;
  videoModel: unknown;
  sceneClips?: unknown[];
} = {
  imageModel: null,
  videoModel: null
};

type PriceParams = { resolution?: string; seconds?: number };
const mockPrice = jest.fn(
  (_model: unknown, _params: PriceParams): unknown => null
);
jest.mock("../../../utils/modelUnitPricing", () => ({
  getModelUnitPrice: (model: unknown, params: PriceParams) =>
    mockPrice(model, params)
}));
const mockSelectShot = jest.fn();
const mockRemoveShots = jest.fn();
const mockAddShot = jest.fn();
const mockInsertShot = jest.fn();
const mockMoveShot = jest.fn();
const mockSetSetup = jest.fn();
const mockSetStylePreset = jest.fn();
const mockSetImageModel = jest.fn();
const mockSetSceneClip = jest.fn();
const mockSetVideoModel = jest.fn();
jest.mock("../../../stores/storyboard/StoryboardStore", () => ({
  useBoard: () => ({
    title: "My film",
    brief: "A brief",
    style: "",
    entityIds: [],
    aspectRatio: "16:9",
    setupStage: "done",
    genre: mockGenre,
    directorModel: { id: "model-1" },
    imageModel: boardModels.imageModel,
    videoModel: boardModels.videoModel,
    screenplay:
      mockScenes.length > 0
        ? { type: "screenplay", shots: mockShots, scenes: mockScenes }
        : null,
    shots: mockShots,
    activeShotId: activeShot,
    timelineId: mockTimelineId
  }),
  useStoryboardStore: Object.assign(<T,>(
    selector: (s: {
      // The toolbar's render estimates read the board's two models straight
      // off the store, so the mocked state carries the slice they select.
      boards: Record<string, unknown>;
      setTitle: jest.Mock;
      setBrief: jest.Mock;
      setStyle: jest.Mock;
      setAspectRatio: jest.Mock;
      setDirectorModel: jest.Mock;
      setImageModel: jest.Mock;
      setVideoModel: jest.Mock;
      undo: jest.Mock;
      redo: jest.Mock;
      selectShot: jest.Mock;
      removeShots: jest.Mock;
      addShot: jest.Mock;
      insertShot: jest.Mock;
      moveShot: jest.Mock;
      setSetup: jest.Mock;
      setStylePreset: jest.Mock;
    }) => T
  ) =>
    selector({
      boards: { "board-1": { ...boardModels, shots: mockShots } },
      setTitle: jest.fn(),
      setBrief: jest.fn(),
      setStyle: jest.fn(),
      setAspectRatio: jest.fn(),
      setDirectorModel: jest.fn(),
      setImageModel: mockSetImageModel,
      setVideoModel: mockSetVideoModel,
      undo: jest.fn(),
      redo: jest.fn(),
      selectShot: mockSelectShot,
      removeShots: mockRemoveShots,
      addShot: mockAddShot,
      insertShot: mockInsertShot,
      moveShot: mockMoveShot,
      setSetup: mockSetSetup,
      setStylePreset: mockSetStylePreset
    }),
    {
      // A batch render reads each shot as its turn comes.
      getState: () => ({
        getBoard: () => ({ shots: mockShots }),
        setSceneClip: mockSetSceneClip
      })
    }
  ),
  useStoryboardCanUndo: () => false,
  useStoryboardCanRedo: () => false
}));

// A clip's price moves with its shot's effective duration, which comes from
// the linked script's takes — so the toolbar's estimate reads the script the
// board links to. This suite mounts no query client.
jest.mock("../../../trpc/client", () => ({
  trpc: {
    scripts: {
      get: { useQuery: () => ({ data: undefined }) }
    },
    // The lineage chip reads the board and its template; with no data it
    // renders nothing, which is what an unrecast board shows
    // (BoardLineageChip.test.tsx covers the recast case).
    storyboards: {
      get: { useQuery: () => ({ data: undefined }) }
    },
    timeline: {
      get: {
        useQuery: () => ({
          data: mockTimelineId ? { clips: mockTimelineClips } : undefined
        })
      }
    }
  },
  trpcClient: {}
}));

// The script-link control reads the real store and a trpc query; it has its
// own suite (ScriptLinkControl.test.tsx).
jest.mock("../ScriptLinkControl", () => ({
  __esModule: true,
  default: () => null,
  ScriptLinkNotices: () => null,
  useScriptLinkAction: () => ({
    label: "Extract script",
    tooltip: "",
    onClick: () => undefined,
    disabled: false,
    notices: []
  })
}));

const mockGenerateKeyframe = jest.fn(
  async (
    _boardId?: string,
    _shot?: Shot,
    _model?: unknown,
    _batchId?: string
  ) => undefined
);
const mockGenerateClip = jest.fn(async () => undefined);
let mockImageSelection = {
  id: "fal-ai/flux/schnell",
  provider: "fal_ai"
};
jest.mock("../../../hooks/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({
    generateKeyframe: mockGenerateKeyframe,
    generateClip: mockGenerateClip
  })
}));

jest.mock("../../../hooks/useModelsByProvider", () => ({
  useImageModelsByProvider: () => ({
    models: [
      {
        id: "fal-ai/flux/schnell",
        provider: "fal_ai",
        name: "Flux Schnell"
      },
      {
        id: "fal-ai/flux/premium",
        provider: "fal_ai",
        name: "Flux Premium"
      }
    ]
  }),
  useVideoModelsByProvider: () => ({
    models: [
      {
        id: "pixverse/720p",
        provider: "fal_ai",
        supported_tasks: ["image_to_video"]
      },
      {
        id: "atlas/direct-v1",
        provider: "atlascloud",
        supported_tasks: ["text_to_video"]
      }
    ]
  })
}));

// The toolbar's summary line names the board's entities, and the style dialog
// reads their descriptors; the library itself resolves through React Query,
// which these tests do not mount.
let mockEntities: Entity[] = [];
jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: mockEntities })
}));

// The shipped style presets are a server query; the dialog only needs the
// tiles and the entity id each one applies.
let mockPresets: Array<{
  entityId: string;
  presetId: string;
  name: string;
  descriptor: string;
  thumbnail: string;
}> = [];
jest.mock("../../../serverState/useStylePresets", () => ({
  ...jest.requireActual("../../../serverState/useStylePresets"),
  useStylePresets: () => ({ data: mockPresets })
}));

const stub = (name: string) => ({
  __esModule: true,
  default: () => <div data-testid={name} />
});
jest.mock("../../properties/LanguageModelSelect", () => stub("lang-model"));
jest.mock("../../properties/ImageModelSelect", () => ({
  __esModule: true,
  default: ({ onChange }: { onChange: (value: unknown) => void }) => (
    <button
      aria-label="Still model"
      onClick={() => onChange(mockImageSelection)}
    >
      Still model
    </button>
  )
}));
jest.mock("../../properties/VideoModelSelect", () => ({
  __esModule: true,
  default: ({
    onChange,
    task
  }: {
    onChange: (value: unknown) => void;
    task: string;
  }) => (
    <button
      aria-label={`Clip model for ${task}`}
      onClick={() =>
        onChange({
          id: task === "text_to_video" ? "atlas/direct-v1" : "pixverse/720p",
          provider: task === "text_to_video" ? "atlascloud" : "fal_ai"
        })
      }
    >
      Clip model
    </button>
  )
}));
// The card's own behaviour has its own suite (ShotCard.test.tsx); this stub
// keeps the contract the board drives — the shot id hook the keyboard
// navigation focuses, selection on click, and the drag callbacks.
const mockIsVersionStale = isVersionStale;
jest.mock("../ShotCard", () => ({
  __esModule: true,
  default: ({
    shot,
    caption,
    inSceneClip,
    selected,
    onSelect,
    draggable,
    dropTarget,
    onDragStart,
    onDragEnter,
    onDrop,
    onEdit,
    renderContext
  }: {
    shot: Shot;
    caption?: string;
    inSceneClip?: boolean;
    renderContext?: import("@nodetool-ai/protocol").BoardRenderContext | null;
    selected?: boolean;
    onSelect?: (id: string, event?: React.MouseEvent) => void;
    draggable?: boolean;
    dropTarget?: boolean;
    onDragStart?: (id: string) => void;
    onDragEnter?: (id: string) => void;
    onDrop?: (id: string) => void;
    onEdit?: (id: string, focus: "fields" | "dialogue") => void;
  }) => (
    <div
      data-testid="shot-card"
      data-shot-id={shot.id}
      data-caption={caption}
      data-scene-clip={inSceneClip ? "yes" : undefined}
      // The board owns deriving this and handing it to every card; without it
      // a stale still shows no marker and nothing else would notice.
      data-stale={
        renderContext &&
        // `mock`-prefixed so the hoisted factory may close over it; the
        // factory only runs once the imports have evaluated.
        mockIsVersionStale(shot.keyframe, shot, renderContext)
          ? "true"
          : undefined
      }
      data-draggable={draggable ? "true" : undefined}
      data-drop-target={dropTarget ? "true" : undefined}
      role="button"
      tabIndex={0}
      aria-pressed={!!selected}
      aria-label={shot.id}
      onClick={(event) => onSelect?.(shot.id, event)}
      onDragStart={() => onDragStart?.(shot.id)}
      onDragEnter={() => onDragEnter?.(shot.id)}
      onDrop={() => onDrop?.(shot.id)}
    >
      {onEdit && (
        // The real card swallows its footer's clicks, so reaching for Edit
        // never also selects the card.
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onEdit(shot.id, "fields");
          }}
        >
          {`Edit ${shot.id}`}
        </button>
      )}
    </div>
  )
}));
// The editor has its own suite (ShotEditPanel.test.tsx); here only where the
// board puts it, and which shot it is given, matter.
jest.mock("../ShotEditPanel", () => ({
  __esModule: true,
  default: ({
    shotId,
    onClose,
    onShotChange
  }: {
    shotId: string;
    onClose: () => void;
    onShotChange?: (id: string) => void;
  }) => (
    <div data-testid="shot-edit-panel" data-shot-id={shotId}>
      <button type="button" onClick={onClose}>
        Close editor
      </button>
      <button type="button" onClick={() => onShotChange?.("s2")}>
        Step to s2
      </button>
    </div>
  )
}));
// The clip editor has its own suite; here only what the board hands it matters.
jest.mock("../clipEdit", () => ({
  ClipEditor: (props: {
    boardId: string;
    ownerShotId: string;
    atSeconds?: number;
    onClose: () => void;
  }) => (
    <div
      data-testid="clip-editor"
      data-opened={`${props.boardId} ${props.ownerShotId} ${props.atSeconds}`}
    >
      <button type="button" onClick={props.onClose}>
        Close clip
      </button>
    </div>
  )
}));
// The real preview mounts the timeline compositor — not viable under jsdom.
jest.mock("../StoryboardPreview", () => stub("storyboard-preview"));
jest.mock("../StoryboardSlideshow", () => ({
  __esModule: true,
  default: ({ startShotId }: { startShotId?: string | null }) => (
    <div data-testid="slideshow" data-start-shot-id={startShotId ?? ""} />
  )
}));
jest.mock("../StoryboardEntitiesField", () => stub("entities"));

const mockExportStoryboardZip = jest.fn(
  async (_boardId: string, _name: string) => undefined
);
jest.mock("../../../utils/storyboardZip", () => ({
  exportStoryboardZip: (boardId: string, name: string) =>
    mockExportStoryboardZip(boardId, name)
}));
const mockFlushStoryboardSave = jest.fn(async (_boardId: string) => ({
  ok: true as const,
  updatedAt: "saved-revision"
}));
jest.mock("../../../hooks/storyboard/storyboardSaveRegistry", () => ({
  flushStoryboardSave: (boardId: string) => mockFlushStoryboardSave(boardId)
}));

import StoryboardBoard from "../StoryboardBoard";
import { __resetRenderBatchQueueForTests } from "../../../hooks/storyboard/renderBatchQueue";
import { StudioProvider } from "../../../studio/StudioContext";
import { displayNumber } from "../../../lib/storyboard/sceneOrder";
import type { DocumentBarRender } from "../../ui_primitives";

let nextIndex = 0;
const makeShot = (id: string, sceneId?: string): Shot => {
  const shot: Shot = {
    type: "shot",
    id,
    index: nextIndex++,
    slug: "Shot",
    action: "",
    status: "planned"
  };
  // No `scene_id` at all is the legacy shape the implicit header covers.
  if (sceneId) {
    shot.scene_id = sceneId;
  }
  return shot;
};

beforeEach(() => {
  __resetRenderBatchQueueForTests();
  mockCompact = false;
  nextIndex = 0;
  mockScenes = [];
  mockGenre = "";
  mockEntities = [];
  mockPresets = [];
  boardModels = {
    imageModel: { id: "fal-ai/flux/schnell", provider: "fal_ai" },
    videoModel: { id: "pixverse/720p", provider: "fal_ai" }
  };
  mockSetImageModel.mockClear();
  mockSetVideoModel.mockClear();
  mockGenerateKeyframe.mockClear();
  mockGenerateClip.mockClear();
  mockImageSelection = {
    id: "fal-ai/flux/schnell",
    provider: "fal_ai"
  };
  mockTimelineId = null;
  mockTimelineClips = [];
  useLastModelStore.setState({ byKind: {}, byTask: {} });
});

const renderBoard = (onDirect: (n: number) => void) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <StoryboardBoard boardId="board-1" onDirect={onDirect} />
    </ThemeProvider>
  );

const renderBoardInStudio = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <StudioProvider>
        <StoryboardBoard boardId="board-1" onDirect={jest.fn()} />
      </StudioProvider>
    </ThemeProvider>
  );

// The board derives one `BoardRenderContext` and hands it to every card. It is
// what turns a version's stored render record into a stale marker, and removing
// the prop is silent everywhere else — the pill just stops appearing.
describe("stale marker plumbing", () => {
  it("hands each card a context that marks a version rendered under an old style", () => {
    const stale = makeShot("s-stale");
    stale.keyframe = {
      type: "image",
      asset_id: "old-still",
      render_inputs: {
        kind: "keyframe",
        prompt_hash: "a-hash-from-another-style",
        model: "old/model",
        aspect_ratio: "1:1",
        style_entity_id: "style-gone",
        recorded_at: "2026-01-01T00:00:00.000Z"
      }
    };
    mockShots = [stale];

    renderBoard(jest.fn());

    const card = screen.getAllByTestId("shot-card")[0];
    expect(card).toHaveAttribute("data-stale", "true");
  });
});

describe("StoryboardBoard direct guard", () => {
  it("directs immediately when the board has no shots", async () => {
    mockShots = [];
    const onDirect = jest.fn();
    const user = userEvent.setup();
    renderBoard(onDirect);

    await user.click(screen.getByRole("button", { name: "Direct" }));

    expect(onDirect).toHaveBeenCalledTimes(1);
  });

  it("confirms before re-directing over existing shots", async () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    const onDirect = jest.fn();
    const user = userEvent.setup();
    renderBoard(onDirect);

    // With shots on the board the form is folded behind the toolbar.
    await user.click(screen.getByRole("button", { name: /Brief & style/ }));
    // The button relabels once shots exist.
    await user.click(screen.getByRole("button", { name: "Direct again" }));

    // The run is held until the confirmation is accepted.
    expect(onDirect).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(
      within(dialog).getByText("Replace this storyboard?")
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Direct again" }));

    expect(onDirect).toHaveBeenCalledTimes(1);
  });
});

describe("StoryboardBoard preview", () => {
  it("stays disabled until a shot has a still or a clip", () => {
    mockShots = [makeShot("s1")];
    renderBoard(jest.fn());

    expect(screen.getByRole("button", { name: "Preview" })).toBeDisabled();
  });

  // Study 11: an installed example board's stills are shipped files with no
  // asset id, and the button stayed disabled on a board full of pictures.
  it("enables on an example board whose stills are shipped files", () => {
    mockShots = [
      {
        ...makeShot("s1"),
        keyframe: {
          type: "image",
          asset_id: null,
          uri: "package://nodetool-base/storyboards/cold-brew-pour/ice-drop.jpg"
        }
      }
    ];
    renderBoard(jest.fn());

    expect(screen.getByRole("button", { name: "Preview" })).toBeEnabled();
  });

  it("toggles the preview panel", async () => {
    mockShots = [
      {
        ...makeShot("s1"),
        keyframe: { type: "image", asset_id: "still-1", uri: "asset://s1" }
      }
    ];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    expect(screen.queryByTestId("storyboard-preview")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Preview" }));
    expect(await screen.findByTestId("storyboard-preview")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Hide preview" }));
    expect(screen.queryByTestId("storyboard-preview")).not.toBeInTheDocument();
  });
});

describe("StoryboardBoard model fields", () => {
  it("keeps all model pickers out of settings in Studio", () => {
    mockShots = [];
    renderBoardInStudio();

    expect(
      screen.queryByRole("button", { name: "Still model" })
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Clip model")).not.toBeInTheDocument();
    expect(screen.queryByTestId("lang-model")).not.toBeInTheDocument();
  });

  it("keeps the screenplay model in the workspace editor", () => {
    mockShots = [];
    renderBoard(jest.fn());

    expect(screen.getByTestId("lang-model")).toBeInTheDocument();
  });
});

describe("StoryboardBoard download", () => {
  it("stays disabled with no shots to pack", async () => {
    mockShots = [];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(
      screen.getByRole("button", { name: "More board actions" })
    );

    expect(
      screen.getByRole("menuitem", { name: "Download ZIP" })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("downloads the board archive by id", async () => {
    mockShots = [makeShot("s1")];
    mockExportStoryboardZip.mockClear();
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(
      screen.getByRole("button", { name: "More board actions" })
    );
    await user.click(screen.getByRole("menuitem", { name: "Download ZIP" }));

    expect(mockFlushStoryboardSave).toHaveBeenCalledWith("board-1");
    expect(mockFlushStoryboardSave.mock.invocationCallOrder[0]).toBeLessThan(
      mockExportStoryboardZip.mock.invocationCallOrder[0]
    );
    expect(mockExportStoryboardZip).toHaveBeenCalledWith("board-1", "My film");
  });
});

describe("StoryboardBoard toolbar", () => {
  it("folds Brief & style away once the board has shots and omits the long summary line", async () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    expect(screen.getByText("My film")).toBeInTheDocument();
    expect(screen.queryByText("2 shots")).not.toBeInTheDocument();
    // Folded: the screenplay fields are out of the DOM until asked for.
    expect(screen.queryByTestId("lang-model")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Brief & style/ }));
    expect(await screen.findByTestId("lang-model")).toBeInTheDocument();
  });

  it("keeps the form open while the board has no shots", () => {
    mockShots = [];
    renderBoard(jest.fn());

    expect(screen.getByTestId("lang-model")).toBeInTheDocument();
  });

  it("closes Brief & style from the settings panel", async () => {
    mockShots = [makeShot("s1")];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(screen.getByRole("button", { name: /Brief & style/ }));
    await user.click(
      screen.getByRole("button", { name: "Close brief & style" })
    );

    expect(
      screen.queryByRole("combobox", { name: "Still model" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Brief & style" })
    ).toHaveAttribute("aria-expanded", "false");
  });

  it("does not put render model pickers in Brief & style", async () => {
    boardModels = { imageModel: null, videoModel: null };
    mockShots = [makeShot("s1")];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(screen.getByRole("button", { name: /Brief & style/ }));

    expect(
      screen.queryByRole("button", { name: "Still model" })
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Clip model")).not.toBeInTheDocument();
  });

  it("renders the render actions on the toolbar using natural counts", () => {
    mockShots = [makeShot("s1")];
    renderBoard(jest.fn());

    expect(
      screen.getByRole("button", { name: "Render 1 still" })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Render 1 still" })
    ).toHaveAttribute("aria-current", "step");
    // A clip renders from references, so it does not wait for the still.
    expect(
      screen.getByRole("button", { name: "Render 1 clip" })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Create timeline" })
    ).toBeDisabled();
  });

  it("folds the board tools into one icon row on a phone", async () => {
    mockCompact = true;
    mockShots = [makeShot("s1")];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    // One column fills the width without a card-size slider.
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add shot" })[0]).toBeEnabled();
    expect(screen.getByRole("button", { name: "Slideshow" })).toBeEnabled();
    const settings = screen.getByRole("button", { name: "Brief & style" });
    expect(settings).toHaveAttribute("aria-expanded", "false");
    // The buttons that spend money keep their labels.
    expect(
      screen.getByRole("button", { name: "Render 1 still" })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Render 1 clip" })
    ).toBeEnabled();

    await user.click(settings);
    expect(settings).toHaveAttribute("aria-expanded", "true");
  });

  it("highlights clip rendering after every shot has a still", () => {
    mockShots = [
      {
        ...makeShot("s1"),
        status: "keyframe_ready",
        keyframe: { type: "image", asset_id: "still-1" }
      }
    ];
    renderBoard(jest.fn());

    expect(
      screen.getByRole("button", { name: "Render 1 clip" })
    ).toHaveAttribute("aria-current", "step");
    expect(
      screen.getByRole("button", { name: "Render stills" })
    ).not.toHaveAttribute("aria-current");
  });

  it("does not count a shot another shot's clip covers as a clip to render", () => {
    mockShots = [
      {
        ...makeShot("s1"),
        status: "keyframe_ready",
        keyframe: { type: "image", asset_id: "still-1" }
      },
      {
        ...makeShot("s2"),
        status: "keyframe_ready",
        keyframe: { type: "image", asset_id: "still-2" },
        // SAFETY: a partial coverage record: the board reads only shot_id and start_seconds.
        covered_by: { shot_id: "s1", start_seconds: 2 } as Shot["covered_by"]
      }
    ];
    renderBoard(jest.fn());

    expect(
      screen.getByRole("button", { name: "Render 1 clip" })
    ).toBeInTheDocument();
  });

  it("treats a URI-backed legacy keyframe as a completed still", () => {
    mockShots = [
      {
        ...makeShot("s1"),
        status: "keyframe_ready",
        keyframe: { type: "image", uri: "asset://still-1.png" }
      }
    ];
    renderBoard(jest.fn());

    expect(
      screen.getByRole("button", { name: "Render 1 clip" })
    ).toHaveAttribute("aria-current", "step");
  });

  it("highlights clip rendering for a direct-render shot", () => {
    mockShots = [{ ...makeShot("s1"), render_mode: "direct" }];
    renderBoard(jest.fn());

    expect(
      screen.getByRole("button", { name: "Render 1 clip" })
    ).toHaveAttribute("aria-current", "step");
    expect(
      screen.getByRole("button", { name: "Render stills" })
    ).toBeDisabled();
  });

  it("does not advance to clips while another still is rendering", () => {
    mockShots = [
      { ...makeShot("s1"), status: "keyframe_generating" },
      {
        ...makeShot("s2"),
        status: "keyframe_ready",
        keyframe: { type: "image", asset_id: "still-2" }
      }
    ];
    renderBoard(jest.fn());

    expect(
      screen.getByRole("button", { name: "Render 1 clip" })
    ).not.toHaveAttribute("aria-current");
  });

  it("asks for a still model when rendering, then renders with that choice", async () => {
    boardModels = { imageModel: null, videoModel: null };
    mockShots = [makeShot("s1")];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    expect(
      screen.queryByRole("button", { name: "Still model" })
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Render 1 still" }));
    expect(
      screen.getByRole("dialog", { name: /Render stills/ })
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Still model" }));
    await user.click(screen.getByRole("button", { name: "Render stills" }));

    expect(mockGenerateKeyframe).toHaveBeenCalledWith(
      "board-1",
      mockShots[0],
      expect.objectContaining({ id: "fal-ai/flux/schnell" }),
      undefined
    );
  });

  it("prefills the last still model so a repeat batch only needs confirmation", async () => {
    mockShots = [makeShot("s1")];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(screen.getByRole("button", { name: "Render 1 still" }));
    await user.click(screen.getByRole("button", { name: "Render stills" }));

    expect(mockGenerateKeyframe).toHaveBeenCalledWith(
      "board-1",
      mockShots[0],
      expect.objectContaining(
        // SAFETY: the model object is passed to objectContaining as a plain record.
        boardModels.imageModel as Record<string, unknown>
      ),
      undefined
    );
  });

  it("asks for separate clip models when pending shots need different tasks", async () => {
    boardModels = {
      imageModel: { id: "fal-ai/flux/schnell", provider: "fal_ai" },
      videoModel: null
    };
    mockShots = [
      {
        ...makeShot("s1"),
        render_mode: "keyframe",
        status: "keyframe_ready",
        keyframe: { type: "image", asset_id: "still-1" }
      },
      { ...makeShot("s2"), render_mode: "direct" }
    ];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(screen.getByRole("button", { name: "Render 2 clips" }));
    expect(
      screen.getByRole("dialog", { name: /Render clips/ })
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Clip model for image_to_video" })
    );
    await user.click(
      screen.getByRole("button", { name: "Clip model for text_to_video" })
    );
    await user.click(screen.getByRole("button", { name: "Render clips" }));

    expect(mockGenerateClip).toHaveBeenNthCalledWith(
      1,
      "board-1",
      mockShots[0],
      expect.objectContaining({ id: "pixverse/720p" }),
      expect.any(String)
    );
    expect(mockGenerateClip).toHaveBeenNthCalledWith(
      2,
      "board-1",
      mockShots[1],
      expect.objectContaining({ id: "atlas/direct-v1" }),
      expect.any(String)
    );
  });

  it("does not prefill a remembered clip model after the shot mode changes", async () => {
    boardModels = { imageModel: null, videoModel: null };
    mockShots = [
      {
        ...makeShot("s1"),
        render_mode: "direct",
        clip_model: { id: "pixverse/720p", provider: "fal_ai" }
      }
    ];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(screen.getByRole("button", { name: "Render 1 clip" }));

    expect(screen.getByRole("button", { name: "Render clips" })).toBeDisabled();
  });

  it("remembers separate model choices for each clip task", async () => {
    boardModels = { imageModel: null, videoModel: null };
    mockShots = [
      {
        ...makeShot("s1"),
        render_mode: "keyframe",
        status: "keyframe_ready",
        keyframe: { type: "image", asset_id: "still-1" }
      },
      { ...makeShot("s2"), render_mode: "direct" }
    ];
    useLastModelStore.getState().rememberForTask("video", "image_to_video", {
      provider: "fal_ai",
      model: "pixverse/720p"
    });
    useLastModelStore.getState().rememberForTask("video", "text_to_video", {
      provider: "atlascloud",
      model: "atlas/direct-v1"
    });
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(screen.getByRole("button", { name: "Render 2 clips" }));
    await user.click(screen.getByRole("button", { name: "Render clips" }));

    expect(mockGenerateClip).toHaveBeenNthCalledWith(
      1,
      "board-1",
      mockShots[0],
      expect.objectContaining({ id: "pixverse/720p" }),
      expect.any(String)
    );
    expect(mockGenerateClip).toHaveBeenNthCalledWith(
      2,
      "board-1",
      mockShots[1],
      expect.objectContaining({ id: "atlas/direct-v1" }),
      expect.any(String)
    );
  });

  it("updates the confirmation price when the batch model changes while keeping the button label clean", async () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    mockImageSelection = {
      id: "fal-ai/flux/premium",
      provider: "fal_ai"
    };
    mockPrice.mockImplementation((model: unknown) => ({
      unit_price:
        // SAFETY: the price lookup receives a model object that carries an id.
        (model as { id?: string }).id === "fal-ai/flux/premium" ? 1 : 0.01,
      billing_unit: "images",
      currency: "USD",
      source: "bundle"
    }));
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(screen.getByRole("button", { name: "Render 2 stills" }));
    await user.click(screen.getByRole("button", { name: "Still model" }));

    expect(
      screen.getByRole("button", { name: "Render stills · ~$2.00" })
    ).toBeEnabled();
  });

  it("keeps inline cost off the toolbar buttons while pricing each batch in the confirm dialog", async () => {
    mockShots = [
      { ...makeShot("s1"), render_mode: "keyframe" },
      { ...makeShot("s2"), render_mode: "keyframe" },
      {
        ...makeShot("s3"),
        render_mode: "keyframe",
        status: "keyframe_ready",
        keyframe: { type: "image", asset_id: "asset-1" },
        duration_seconds: 4
      }
    ];
    boardModels = {
      imageModel: { id: "fal-ai/flux/schnell", provider: "fal_ai" },
      videoModel: { id: "pixverse/720p", provider: "fal_ai" }
    };
    mockPrice.mockImplementation((_model, params) => ({
      unit_price: params.resolution === "1K" ? 0.01 : 0.5,
      billing_unit: "images",
      currency: "USD",
      source: "bundle"
    }));

    const user = userEvent.setup();
    renderBoard(jest.fn());

    const stillsBtn = screen.getByRole("button", { name: "Render 2 stills" });
    const clipsBtn = screen.getByRole("button", { name: "Render 1 clip" });
    expect(stillsBtn).toBeEnabled();
    expect(clipsBtn).toBeEnabled();
    expect(stillsBtn.textContent).not.toContain("$");
    expect(clipsBtn.textContent).not.toContain("$");

    await user.click(stillsBtn);
    expect(
      screen.getByRole("button", { name: "Render stills · ~$0.02" })
    ).toBeEnabled();

    boardModels = { imageModel: null, videoModel: null };
    mockPrice.mockReset();
    mockPrice.mockReturnValue(null);
  });
});

describe("StoryboardBoard add shot", () => {
  it("appends a shot through the store", async () => {
    mockShots = [makeShot("s1")];
    mockAddShot.mockClear();
    renderBoard(jest.fn());
    await userEvent.click(screen.getByRole("button", { name: "Add shot" }));
    expect(mockAddShot).toHaveBeenCalledWith("board-1");
  });

  it("is hidden on a read-only board", () => {
    mockShots = [makeShot("s1")];
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" readOnly />
      </ThemeProvider>
    );
    expect(
      screen.queryByRole("button", { name: "Add shot" })
    ).not.toBeInTheDocument();
  });
});

describe("StoryboardBoard keyboard navigation", () => {
  beforeEach(() => {
    mockShots = [makeShot("s1"), makeShot("s2"), makeShot("s3")];
    mockSelectShot.mockClear();
  });
  afterEach(() => {
    activeShot = null;
  });

  it("moves the selection to the next shot and focuses its card", () => {
    activeShot = "s1";
    renderBoard(jest.fn());
    const grid = screen.getByRole("group", { name: "Storyboard shots" });
    screen.getByRole("button", { name: "s1" }).focus();

    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(mockSelectShot).toHaveBeenCalledWith("board-1", "s2");
    expect(screen.getByRole("button", { name: "s2" })).toHaveFocus();
  });

  it("stops at the last shot rather than wrapping", () => {
    activeShot = "s3";
    renderBoard(jest.fn());
    fireEvent.keyDown(screen.getByRole("group", { name: "Storyboard shots" }), {
      key: "ArrowRight"
    });
    expect(mockSelectShot).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "s3" })).toHaveFocus();
  });

  it("jumps to the ends with Home and End", () => {
    activeShot = "s2";
    renderBoard(jest.fn());
    const grid = screen.getByRole("group", { name: "Storyboard shots" });
    fireEvent.keyDown(grid, { key: "End" });
    expect(mockSelectShot).toHaveBeenLastCalledWith("board-1", "s3");
    fireEvent.keyDown(grid, { key: "Home" });
    expect(mockSelectShot).toHaveBeenLastCalledWith("board-1", "s1");
  });

  it("selects a clicked card without launching fullscreen slideshow, plays on Space, and opens edit on Enter", async () => {
    activeShot = "s1";
    renderBoard(jest.fn());
    expect(screen.queryByTestId("slideshow")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "s2" }));
    expect(mockSelectShot).toHaveBeenCalledWith("board-1", "s2");
    expect(screen.queryByTestId("slideshow")).not.toBeInTheDocument();

    const grid = screen.getByRole("group", { name: "Storyboard shots" });
    fireEvent.keyDown(grid, { key: " " });
    expect(screen.getByTestId("slideshow")).toHaveAttribute(
      "data-start-shot-id",
      "s1"
    );

    fireEvent.keyDown(grid, { key: "Enter" });
    expect(screen.getByTestId("shot-edit-panel")).toHaveAttribute(
      "data-shot-id",
      "s1"
    );
  });

  it("does not open the slideshow when an arrow key moves the selection", () => {
    activeShot = "s1";
    renderBoard(jest.fn());
    screen.getByRole("button", { name: "s1" }).focus();
    fireEvent.keyDown(screen.getByRole("group", { name: "Storyboard shots" }), {
      key: "ArrowRight"
    });
    expect(screen.queryByTestId("slideshow")).not.toBeInTheDocument();
  });

  it("clears the selection on Escape", () => {
    activeShot = "s2";
    renderBoard(jest.fn());
    fireEvent.keyDown(screen.getByRole("group", { name: "Storyboard shots" }), {
      key: "Escape"
    });
    expect(mockSelectShot).toHaveBeenCalledWith("board-1", null);
  });
});

describe("StoryboardBoard drag to reorder", () => {
  beforeEach(() => {
    mockShots = [makeShot("s1"), makeShot("s2"), makeShot("s3")];
    mockMoveShot.mockClear();
  });

  it("drops the dragged shot into the target's slot", () => {
    renderBoard(jest.fn());
    const first = screen.getByRole("button", { name: "s1" });
    const third = screen.getByRole("button", { name: "s3" });
    expect(first).toHaveAttribute("data-draggable", "true");

    fireEvent.dragStart(first);
    fireEvent.dragEnter(third);
    expect(third).toHaveAttribute("data-drop-target", "true");
    fireEvent.drop(third);

    // A legacy board is one implicit scene, so the move names it as null and
    // the store reindexes; the board never writes an order itself.
    expect(mockMoveShot).toHaveBeenCalledWith("board-1", "s1", null, 2);
    expect(third).not.toHaveAttribute("data-drop-target");
  });

  it("ignores a drop on the dragged card itself", () => {
    renderBoard(jest.fn());
    const first = screen.getByRole("button", { name: "s1" });
    fireEvent.dragStart(first);
    fireEvent.dragEnter(first);
    expect(first).not.toHaveAttribute("data-drop-target");
    fireEvent.drop(first);
    expect(mockMoveShot).not.toHaveBeenCalled();
  });

  it("names the target scene when the drop crosses a header", () => {
    // Two scenes, two shots each. Dragging the first card of scene A onto the
    // first card of scene B is a scene change, not a reorder (criterion 9).
    mockScenes = [
      { type: "scene", id: "sc-a", slugline: "INT. FLAT — DAY" },
      { type: "scene", id: "sc-b", slugline: "EXT. STREET — NIGHT" }
    ];
    mockShots = [
      makeShot("a1", "sc-a"),
      makeShot("a2", "sc-a"),
      makeShot("b1", "sc-b"),
      makeShot("b2", "sc-b")
    ];
    renderBoard(jest.fn());

    fireEvent.dragStart(screen.getByRole("button", { name: "a1" }));
    fireEvent.drop(screen.getByRole("button", { name: "b1" }));

    expect(mockMoveShot).toHaveBeenCalledWith("board-1", "a1", "sc-b", 1);
  });

  it("does not make cards draggable on a read-only board", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" readOnly />
      </ThemeProvider>
    );
    expect(screen.getByRole("button", { name: "s1" })).not.toHaveAttribute(
      "data-draggable"
    );
  });
});

describe("StoryboardBoard scene headers", () => {
  it("gives a legacy board one implicit header and no slugline", () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    renderBoard(jest.fn());

    const headings = screen.getAllByRole("heading", { level: 3 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent("Scene 1");
    expect(screen.queryByText(/INT\.|EXT\./)).not.toBeInTheDocument();
  });

  it("groups the cards under one header per scene, in derived order", () => {
    mockScenes = [
      { type: "scene", id: "sc-a", slugline: "INT. FLAT — DAY" },
      { type: "scene", id: "sc-b", slugline: "EXT. STREET — NIGHT" }
    ];
    mockShots = [
      makeShot("a1", "sc-a"),
      makeShot("b1", "sc-b"),
      makeShot("b2", "sc-b")
    ];
    renderBoard(jest.fn());

    expect(
      screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)
    ).toEqual(["Scene 1", "Scene 2"]);
    expect(screen.getByText("INT. FLAT — DAY")).toBeInTheDocument();
    expect(screen.getByText("EXT. STREET — NIGHT")).toBeInTheDocument();
  });

  it("captions every card with Shot N (without repeating the Scene header)", () => {
    mockScenes = [
      { type: "scene", id: "sc-a", slugline: "INT. FLAT — DAY" },
      { type: "scene", id: "sc-b", slugline: "EXT. STREET — NIGHT" }
    ];
    mockShots = [
      makeShot("a1", "sc-a"),
      makeShot("b1", "sc-b"),
      makeShot("b2", "sc-b")
    ];
    renderBoard(jest.fn());

    for (const shot of mockShots) {
      const { shot: n } = displayNumber(shot, mockShots);
      expect(screen.getByRole("button", { name: shot.id })).toHaveAttribute(
        "data-caption",
        `Shot ${n}`
      );
    }
  });
});

describe("StoryboardBoard scene clips", () => {
  it("offers a scene clip only on a scene with two or more shots", () => {
    mockScenes = [
      { type: "scene", id: "sc-a", slugline: "INT. FLAT — DAY" },
      { type: "scene", id: "sc-b", slugline: "EXT. STREET — NIGHT" }
    ];
    mockShots = [
      makeShot("a1", "sc-a"),
      makeShot("b1", "sc-b"),
      makeShot("b2", "sc-b")
    ];
    renderBoard(jest.fn());
    const headers = screen.getAllByRole("group", { name: /^Scene \d$/ });
    expect(
      within(headers[0]).queryByRole("button", { name: "Scene clip…" })
    ).not.toBeInTheDocument();
    expect(
      within(headers[1]).getByRole("button", { name: "Scene clip…" })
    ).toBeInTheDocument();
  });

  it("brackets a saved scene clip's cards in place of a header chip", () => {
    mockShots = [makeShot("s1"), makeShot("s2"), makeShot("s3")];
    boardModels = {
      ...boardModels,
      sceneClips: [{ id: "clip-1", prompt: "", shot_ids: ["s2", "s3"] }]
    };
    renderBoard(jest.fn());
    // The bracket says what the header chip said.
    expect(screen.queryByTestId("scene-clip-button")).not.toBeInTheDocument();
    const tags = screen
      .getAllByTestId("shot-card")
      .map((card) => card.getAttribute("data-scene-clip"));
    expect(tags).toEqual([null, "yes", "yes"]);
    expect(screen.getAllByTestId("scene-clip-bracket")).toHaveLength(2);
  });

  const renderedSceneClip = (): void => {
    mockShots = [
      {
        ...makeShot("s1"),
        status: "rendered",
        clip: { type: "video", uri: "asset://clip", asset_id: "clip", duration: 6 }
      },
      {
        ...makeShot("s2"),
        status: "rendered",
        covered_by: { shot_id: "s1", start_seconds: 3, end_seconds: 6 }
      }
    ];
    boardModels = {
      ...boardModels,
      sceneClips: [{ id: "clip-1", prompt: "", shot_ids: ["s1", "s2"] }]
    };
  };

  it("opens the range editor on the owner's clip at the pressed shot", async () => {
    renderedSceneClip();
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(
      screen.getByRole("button", { name: "Open clip at shot 2" })
    );
    expect(await screen.findByTestId("clip-editor")).toHaveAttribute(
      "data-opened",
      "board-1 s1 3"
    );

    await user.click(screen.getByRole("button", { name: "Close clip" }));
    expect(screen.queryByTestId("clip-editor")).not.toBeInTheDocument();
  });

  it("does not offer the range editor on a read-only board", async () => {
    renderedSceneClip();
    const user = userEvent.setup();
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" readOnly />
      </ThemeProvider>
    );

    await user.click(
      screen.getByRole("button", { name: "Open clip at shot 2" })
    );
    expect(screen.queryByTestId("clip-editor")).not.toBeInTheDocument();
  });
});

describe("StoryboardBoard insert point", () => {
  it("inserts after the card it follows", async () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    mockInsertShot.mockClear();
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(
      screen.getByRole("button", {
        name: "Insert a shot after Scene 1 | Shot 1"
      })
    );

    expect(mockInsertShot).toHaveBeenCalledWith("board-1", "s1");
  });

  it("is absent on a read-only board", () => {
    mockShots = [makeShot("s1")];
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" readOnly />
      </ThemeProvider>
    );

    expect(
      screen.queryByRole("button", { name: /^Insert a shot/ })
    ).not.toBeInTheDocument();
  });
});

describe("StoryboardBoard genre chip", () => {
  it("writes the picked genre to the board", async () => {
    mockShots = [makeShot("s1")];
    mockSetSetup.mockClear();
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(screen.getByRole("button", { name: "Choose a genre" }));
    const grid = await screen.findByRole("radiogroup", { name: "Genre" });
    await user.click(within(grid).getByRole("radio", { name: /Thriller/ }));

    expect(mockSetSetup).toHaveBeenCalledWith("board-1", { genre: "Thriller" });
  });

  it("shows the stored genre on the chip", () => {
    mockShots = [makeShot("s1")];
    mockGenre = "Noir";
    renderBoard(jest.fn());

    expect(screen.getByRole("button", { name: "Genre: Noir" })).toBeInTheDocument();
  });
});

describe("StoryboardBoard Change Style", () => {
  it("applies the preset and renders nothing (D12)", async () => {
    mockShots = [makeShot("s1")];
    mockEntities = [
      {
        type: "entity",
        id: "ent-noir",
        kind: "style",
        name: "Noir",
        descriptor: "high contrast black and white"
      }
    ];
    mockPresets = [
      {
        entityId: "ent-noir",
        presetId: "noir",
        name: "Noir",
        descriptor: "high contrast black and white",
        thumbnail: "package://nodetool-base/styles/noir.jpg"
      }
    ];
    mockSetStylePreset.mockClear();
    mockGenerateKeyframe.mockClear();
    mockGenerateClip.mockClear();
    const user = userEvent.setup();
    renderBoard(jest.fn());

    await user.click(
      screen.getByRole("button", { name: "More board actions" })
    );
    await user.click(screen.getByRole("menuitem", { name: "Change style…" }));
    const grid = await screen.findByRole("radiogroup", { name: "Art style" });
    await user.click(within(grid).getByRole("radio", { name: /Noir/ }));

    expect(mockSetStylePreset).toHaveBeenCalledWith(
      "board-1",
      "ent-noir",
      mockEntities
    );
    // D12: a style change marks stale. It never enqueues a render.
    expect(mockGenerateKeyframe).not.toHaveBeenCalled();
    expect(mockGenerateClip).not.toHaveBeenCalled();
  });
});

describe("StoryboardBoard next steps", () => {
  it("offers timeline creation for a still-only board", () => {
    mockShots = [
      {
        ...makeShot("s1"),
        keyframe: { type: "image", asset_id: "still-1" }
      }
    ];
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" onAssemble={jest.fn()} />
      </ThemeProvider>
    );

    expect(
      screen.getByRole("button", { name: "Create timeline" })
    ).toBeEnabled();
  });

  it("offers Create timeline once a shot has a clip", () => {
    mockShots = [
      {
        ...makeShot("s1"),
        status: "rendered",
        clip: { type: "video", asset_id: "clip-1" }
      }
    ];
    const onAssemble = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" onAssemble={onAssemble} />
      </ThemeProvider>
    );

    expect(
      screen.getByRole("button", { name: "Create timeline" })
    ).toBeEnabled();
  });

  it("enables assembly for an accepted clip even when lifecycle status is stale", () => {
    mockShots = [
      {
        ...makeShot("s1"),
        status: "keyframe_ready",
        clip: { type: "video", asset_id: "clip-1" }
      }
    ];
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" onAssemble={jest.fn()} />
      </ThemeProvider>
    );

    expect(
      screen.getByRole("button", { name: "Create timeline" })
    ).toBeEnabled();
  });

  it("previews every owned clip the rebuild will replace", async () => {
    mockShots = [
      {
        ...makeShot("current-shot"),
        status: "rendered",
        clip: { type: "video", asset_id: "current-clip" }
      }
    ];
    mockTimelineId = "timeline-1";
    mockTimelineClips = [
      { storyboardBoardId: "board-1" },
      { storyboardBoardId: "board-1", storyboardShotId: "deleted-shot" },
      { storyboardBoardId: "another-board" }
    ];
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" onAssemble={jest.fn()} />
      </ThemeProvider>
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Rebuild linked timeline" })
    );

    expect(
      screen.getByText(
        "2 clips owned by this storyboard will be replaced."
      )
    ).toBeInTheDocument();
  });
});

describe("StoryboardBoard linked timeline", () => {
  it("offers no Open timeline button without a linked timeline", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" onAssemble={jest.fn()} />
      </ThemeProvider>
    );
    expect(
      screen.queryByRole("button", { name: "Open timeline" })
    ).not.toBeInTheDocument();
  });

  it("opens the linked timeline next to the rebuild button", async () => {
    mockTimelineId = "timeline-1";
    const onOpenTimeline = jest.fn();
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard
          boardId="board-1"
          onAssemble={jest.fn()}
          onOpenTimeline={onOpenTimeline}
        />
      </ThemeProvider>
    );

    await userEvent.click(screen.getByRole("button", { name: "Open timeline" }));

    expect(onOpenTimeline).toHaveBeenCalledWith("timeline-1");
  });
});

// The editor is a row of the shot grid, placed right after the card it edits.
// Nothing else enforces that: as a dialog it worked from anywhere, so a
// regression would only show as the panel drifting away from its shot.
describe("StoryboardBoard shot editing placement", () => {
  const editCard = async (shotId: string) => {
    await userEvent.click(
      screen.getByRole("button", { name: `Edit ${shotId}` })
    );
  };

  it("opens the editor in an overlay over the board, which goes inert", async () => {
    mockShots = [makeShot("s1"), makeShot("s2"), makeShot("s3")];
    const view = renderBoard(jest.fn());
    expect(screen.queryByTestId("shot-edit-panel")).not.toBeInTheDocument();

    await editCard("s2");

    expect(mockSelectShot).toHaveBeenCalledWith("board-1", "s2");

    const panel = screen.getByTestId("shot-edit-panel");
    expect(panel).toHaveAttribute("data-shot-id", "s2");
    const board = view.container.querySelector(".storyboard-board");
    // A layer beside the board, not a row inside its grid.
    expect(board).not.toContainElement(panel);
    expect(board).toHaveAttribute("inert");

    await userEvent.click(screen.getByRole("button", { name: "Close editor" }));
    expect(board).not.toHaveAttribute("inert");
  });

  it("opens the requested shot editor when the queue has an unreviewed take", () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard
          boardId="board-1"
          reviewRequest={{ shotId: "s2", requestId: "request-s2" }}
        />
      </ThemeProvider>
    );

    expect(screen.getByTestId("shot-edit-panel")).toHaveAttribute(
      "data-shot-id",
      "s2"
    );
    expect(mockSelectShot).toHaveBeenCalledWith("board-1", "s2");
  });

  it("lets another card open the editor after the edited shot is deleted", async () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    const view = renderBoard(jest.fn());

    await editCard("s1");
    mockShots = [makeShot("s2")];
    view.rerender(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" onDirect={jest.fn()} />
      </ThemeProvider>
    );
    await editCard("s2");

    expect(screen.getByTestId("shot-edit-panel")).toHaveAttribute(
      "data-shot-id",
      "s2"
    );
  });

  it("closes the editor without touching the selection", async () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    mockSelectShot.mockClear();
    renderBoard(jest.fn());

    await editCard("s1");
    mockSelectShot.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Close editor" }));

    expect(screen.queryByTestId("shot-edit-panel")).not.toBeInTheDocument();
    expect(mockSelectShot).not.toHaveBeenCalled();
  });

  it("moves the editor to the shot it steps to", async () => {
    mockShots = [makeShot("s1"), makeShot("s2")];
    renderBoard(jest.fn());

    await editCard("s1");
    await userEvent.click(screen.getByRole("button", { name: "Step to s2" }));

    expect(screen.getByTestId("shot-edit-panel")).toHaveAttribute(
      "data-shot-id",
      "s2"
    );
  });

  it("offers no editor on a read-only board", () => {
    mockShots = [makeShot("s1")];
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard boardId="board-1" readOnly />
      </ThemeProvider>
    );
    expect(
      screen.queryByRole("button", { name: "Edit s1" })
    ).not.toBeInTheDocument();
  });
});

describe("StoryboardBoard quick search", () => {
  const seedShots = (): void => {
    const kettle = makeShot("s-kettle");
    kettle.action = "A kettle boils on the stove";
    const door = makeShot("s-door");
    door.action = "The front door opens";
    door.dialogue = "Anyone home?";
    mockShots = [kettle, door];
  };

  const expandSearch = async () => {
    await userEvent.click(
      screen.getByRole("button", { name: "Search shots by title or description" })
    );
  };

  it("collapses search to an icon below 12 shots and auto-expands from 12 shots up", () => {
    seedShots();
    const { unmount } = renderBoard(jest.fn());
    expect(
      screen.queryByRole("textbox", { name: "Search shots by title or description" })
    ).not.toBeInTheDocument();
    unmount();

    mockShots = Array.from({ length: 12 }, (_, idx) => makeShot(`s-${idx + 1}`));
    renderBoard(jest.fn());
    expect(
      screen.getByRole("textbox", { name: "Search shots by title or description" })
    ).toBeInTheDocument();
  });

  it("shows only the shots that match and turns off reordering", async () => {
    seedShots();
    renderBoard(jest.fn());
    await expandSearch();

    await userEvent.type(
      screen.getByRole("textbox", { name: "Search shots by title or description" }),
      "anyone"
    );

    const cards = screen.getAllByTestId("shot-card");
    expect(cards.map((card) => card.getAttribute("data-shot-id"))).toEqual([
      "s-door"
    ]);
    expect(cards[0]).not.toHaveAttribute("data-draggable");
    expect(screen.getByRole("status")).toHaveTextContent("1 of 2 shots");
  });

  it("says so when nothing matches", async () => {
    seedShots();
    renderBoard(jest.fn());
    await expandSearch();

    await userEvent.type(
      screen.getByRole("textbox", { name: "Search shots by title or description" }),
      "spaceship"
    );

    expect(screen.queryAllByTestId("shot-card")).toHaveLength(0);
    expect(screen.getByText("No matching shots")).toBeInTheDocument();
  });

  it("selects and focuses the first match on Enter", async () => {
    seedShots();
    mockSelectShot.mockClear();
    renderBoard(jest.fn());
    await expandSearch();

    await userEvent.type(
      screen.getByRole("textbox", { name: "Search shots by title or description" }),
      "door{Enter}"
    );

    expect(mockSelectShot).toHaveBeenCalledWith("board-1", "s-door");
    expect(screen.getByRole("button", { name: "s-door" })).toHaveFocus();
  });
});

describe("StoryboardBoard in the document bar", () => {
  const bar: DocumentBarRender = ({ status, history, mode, view, actions }) => (
    <div role="toolbar" aria-label="document bar">
      {status}
      {history}
      {mode}
      {view}
      {actions}
    </div>
  );
  const renderInBar = () =>
    render(
      <ThemeProvider theme={mockTheme}>
        <StoryboardBoard
          boardId="board-1"
          onDirect={jest.fn()}
          onAssemble={jest.fn()}
          documentBar={bar}
        />
      </ThemeProvider>
    );

  it("moves the header into the bar, hides Clips|Stills without clips, and drops duplicate Title in Brief & style", async () => {
    mockShots = [makeShot("s1")];
    const user = userEvent.setup();
    renderInBar();
    const toolbar = screen.getByRole("toolbar", { name: "document bar" });

    expect(toolbar).toHaveTextContent("Saved");
    expect(
      within(toolbar).getByRole("button", { name: "Render 1 still" })
    ).toBeInTheDocument();
    expect(
      within(toolbar).getByRole("button", { name: "Render options" })
    ).toBeInTheDocument();
    expect(
      within(toolbar).getByRole("button", { name: "Brief & style" })
    ).toBeInTheDocument();
    expect(
      within(toolbar).queryByRole("button", { name: "Clips" })
    ).not.toBeInTheDocument();
    // No persistent canvas timeline hint or duplicate second toolbar row.
    expect(
      screen.queryByText("Render media for shots before adding them to the timeline.")
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Slideshow" })).toBeNull();
    expect(screen.getByTestId("add-shot-card")).toBeInTheDocument();

    await user.click(within(toolbar).getByRole("button", { name: "Brief & style" }));
    expect(screen.queryByLabelText("Title")).not.toBeInTheDocument();
  });

  it("promotes the primary CTA to Create timeline or Open timeline once all shots are rendered", () => {
    mockShots = [
      {
        ...makeShot("s1"),
        status: "rendered",
        keyframe: { type: "image", asset_id: "still-1" },
        clip: { type: "video", asset_id: "clip-1" }
      }
    ];
    const first = renderInBar();
    const toolbar = screen.getByRole("toolbar", { name: "document bar" });
    expect(
      within(toolbar).getByRole("button", { name: "Create timeline" })
    ).toBeEnabled();
    expect(
      within(toolbar).getByRole("button", { name: "Clips" })
    ).toBeInTheDocument();
    first.unmount();

    mockTimelineId = "timeline-1";
    renderInBar();
    const toolbarLinked = screen.getByRole("toolbar", { name: "document bar" });
    expect(
      within(toolbarLinked).getByRole("button", { name: "Open timeline" })
    ).toBeEnabled();
  });

  it("swaps the grid for the preview in Cut mode", async () => {
    mockShots = [
      {
        ...makeShot("s1"),
        keyframe: { type: "image", asset_id: "still-1", uri: "asset://s1" }
      }
    ];
    const user = userEvent.setup();
    renderInBar();
    const grid = screen.getByRole("group", { name: /shots/i });
    expect(grid).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cut" }));

    expect(await screen.findByTestId("storyboard-preview")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /shots/i })).toBeNull();
  });

  it("offers the board's other steps in the ⋮ menu", async () => {
    mockShots = [makeShot("s1")];
    const user = userEvent.setup();
    renderInBar();

    await user.click(screen.getByRole("button", { name: /more board actions/i }));

    expect(screen.getByRole("menuitem", { name: /slideshow/i })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: /one take/i })).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: /create timeline/i })
    ).toBeInTheDocument();
  });
});

describe("StoryboardBoard multi-select and stop generation", () => {
  beforeEach(() => {
    mockShots = [makeShot("s1"), makeShot("s2"), makeShot("s3"), makeShot("s4")];
    mockScenes = [];
    activeShot = null;
    mockSelectShot.mockClear();
    mockRemoveShots.mockClear();
    mockGenerateKeyframe.mockClear();
    boardModels = {
      imageModel: { id: "fal-ai/flux/schnell", provider: "fal_ai" },
      videoModel: null
    };
  });

  afterEach(() => {
    boardModels = { imageModel: null, videoModel: null };
  });

  it("supports Ctrl/Cmd toggle and Shift range selection for bulk delete", async () => {
    renderBoard(jest.fn());

    fireEvent.click(screen.getByRole("button", { name: "s1" }));
    fireEvent.click(screen.getByRole("button", { name: "s3" }), {
      shiftKey: true
    });

    const bar = screen.getByTestId("shot-selection-bar");
    expect(bar).toHaveTextContent("3 shots selected");
    expect(screen.getByRole("button", { name: "s1" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "s2" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "s3" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: "s4" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );

    // Ctrl-click toggles s2 out of the selection.
    fireEvent.click(screen.getByRole("button", { name: "s2" }), {
      ctrlKey: true
    });
    expect(screen.getByTestId("shot-selection-bar")).toHaveTextContent(
      "2 shots selected"
    );

    // Bulk delete removes only the selected shots in one atomic call.
    await userEvent.click(within(bar).getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: /Delete 2 shots/ });
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Delete" })
    );
    expect(mockRemoveShots).toHaveBeenCalledWith("board-1", ["s1", "s3"]);
  });

  it("renders stills only for the selected shots from the selection bar", async () => {
    const user = userEvent.setup();
    renderBoard(jest.fn());

    fireEvent.click(screen.getByRole("button", { name: "s2" }));
    fireEvent.click(screen.getByRole("button", { name: "s4" }), {
      ctrlKey: true
    });

    const bar = screen.getByTestId("shot-selection-bar");
    await user.click(within(bar).getByRole("button", { name: "Render 2 stills" }));

    const dialog = screen.getByRole("dialog", {
      name: /Render 2 selected stills/
    });
    await user.click(within(dialog).getByRole("button", { name: "Render stills" }));

    expect(mockGenerateKeyframe).toHaveBeenCalledTimes(2);
    expect(mockGenerateKeyframe).toHaveBeenNthCalledWith(
      1,
      "board-1",
      expect.objectContaining({ id: "s2" }),
      expect.anything(),
      expect.any(String)
    );
    expect(mockGenerateKeyframe).toHaveBeenNthCalledWith(
      2,
      "board-1",
      expect.objectContaining({ id: "s4" }),
      expect.anything(),
      expect.any(String)
    );
    expect(mockGenerateKeyframe.mock.calls[0][3]).toBe(
      mockGenerateKeyframe.mock.calls[1][3]
    );
  });

  it("omits batchId when only 1 selected shot is eligible for still rendering", async () => {
    mockShots = [
      { ...makeShot("s1"), render_mode: "direct" },
      makeShot("s2"),
      makeShot("s3")
    ];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    fireEvent.click(screen.getByRole("button", { name: "s1" }));
    fireEvent.click(screen.getByRole("button", { name: "s2" }), {
      ctrlKey: true
    });

    const bar = screen.getByTestId("shot-selection-bar");
    await user.click(within(bar).getByRole("button", { name: "Render 1 still" }));

    const dialog = screen.getByRole("dialog", {
      name: /Render 1 selected still/
    });
    await user.click(within(dialog).getByRole("button", { name: "Render stills" }));

    expect(mockGenerateKeyframe).toHaveBeenCalledTimes(1);
    expect(mockGenerateKeyframe).toHaveBeenCalledWith(
      "board-1",
      expect.objectContaining({ id: "s2" }),
      expect.anything(),
      undefined
    );
  });

  it("omits batchId when an overlapping batch leaves only a single remaining still target (F16)", async () => {
    mockShots = [makeShot("s1"), makeShot("s2"), makeShot("s3")];
    const user = userEvent.setup();
    let releaseFirstBatch: () => void = () => {};
    const firstBatchHeld = new Promise<void>((resolve) => {
      releaseFirstBatch = resolve;
    });
    mockGenerateKeyframe.mockImplementation(async (_boardId, shot) => {
      if (shot?.id === "s1" || shot?.id === "s2") {
        await firstBatchHeld;
      }
      return undefined;
    });

    try {
      renderBoard(jest.fn());

      // First batch selects s1 and s2 -> both enter runRenderBatch and stay reserved.
      fireEvent.click(screen.getByRole("button", { name: "s1" }));
      fireEvent.click(screen.getByRole("button", { name: "s2" }), {
        ctrlKey: true
      });
      await user.click(
        within(screen.getByTestId("shot-selection-bar")).getByRole("button", {
          name: "Render 2 stills"
        })
      );
      await user.click(
        within(
          screen.getByRole("dialog", { name: /Render 2 selected stills/ })
        ).getByRole("button", { name: "Render stills" })
      );
      await waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      );

      expect(mockGenerateKeyframe).toHaveBeenCalledTimes(2);
      const firstBatchId = mockGenerateKeyframe.mock.calls[0][3];
      expect(typeof firstBatchId).toBe("string");
      expect(mockGenerateKeyframe.mock.calls[1][3]).toBe(firstBatchId);

      // Second overlapping batch selects s2 (already reserved) and s3 -> only s3 remains -> unscoped!
      fireEvent.click(screen.getByRole("button", { name: "s2" }));
      fireEvent.click(screen.getByRole("button", { name: "s3" }), {
        ctrlKey: true
      });
      await user.click(
        within(screen.getByTestId("shot-selection-bar")).getByRole("button", {
          name: "Render 2 stills"
        })
      );
      await user.click(
        within(
          screen.getByRole("dialog", { name: /Render 2 selected stills/ })
        ).getByRole("button", { name: "Render stills" })
      );

      expect(mockGenerateKeyframe).toHaveBeenCalledTimes(3);
      expect(mockGenerateKeyframe).toHaveBeenNthCalledWith(
        3,
        "board-1",
        expect.objectContaining({ id: "s3" }),
        expect.anything(),
        undefined
      );
    } finally {
      releaseFirstBatch();
      mockGenerateKeyframe.mockImplementation(async () => undefined);
      await Promise.resolve();
      __resetRenderBatchQueueForTests();
    }
  });

  it("clears multi-selection and resets the selection anchor when submitting quick search (F26)", async () => {
    const s1 = { ...makeShot("s1"), action: "Kettle boils on the stove" };
    const s2 = { ...makeShot("s2"), action: "Rain falls outside" };
    const s3 = { ...makeShot("s3"), action: "Front door opens slowly" };
    mockShots = [s1, s2, s3];
    const user = userEvent.setup();
    renderBoard(jest.fn());

    // Multi-select s1 and s2 -> bulk selection bar is shown for those 2 shots.
    fireEvent.click(screen.getByRole("button", { name: "s1" }));
    fireEvent.click(screen.getByRole("button", { name: "s2" }), {
      ctrlKey: true
    });
    expect(screen.getByTestId("shot-selection-bar")).toHaveTextContent(
      "2 shots selected"
    );

    // Search for s3 and press Enter -> selects s3 as single selection and clears s1/s2 multi-selection.
    await user.click(
      screen.getByRole("button", {
        name: "Search shots by title or description"
      })
    );
    await user.type(
      screen.getByRole("textbox", {
        name: "Search shots by title or description"
      }),
      "door{Enter}"
    );

    expect(mockSelectShot).toHaveBeenCalledWith("board-1", "s3");
    expect(screen.getByRole("button", { name: "s3" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "s3" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.queryByTestId("shot-selection-bar")).not.toBeInTheDocument();

    // Pressing Delete must not open bulk delete for previously selected s1/s2.
    fireEvent.keyDown(screen.getByRole("button", { name: "s3" }), {
      key: "Delete"
    });
    expect(
      screen.queryByRole("dialog", { name: /Delete \d+ shots/ })
    ).not.toBeInTheDocument();
    expect(mockRemoveShots).not.toHaveBeenCalled();

    // Clear search and Shift-click s2 -> anchor is s3 (not stale s1/s2), so selection is [s2, s3].
    await user.clear(
      screen.getByRole("textbox", {
        name: "Search shots by title or description"
      })
    );
    expect(screen.getByRole("button", { name: "s1" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(screen.getByRole("button", { name: "s2" })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(screen.getByRole("button", { name: "s3" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    fireEvent.click(screen.getByRole("button", { name: "s2" }), {
      shiftKey: true
    });
    const bar = screen.getByTestId("shot-selection-bar");
    expect(bar).toHaveTextContent("2 shots selected");
    await user.click(within(bar).getByRole("button", { name: "Delete" }));
    const confirmDialog = screen.getByRole("dialog", { name: /Delete 2 shots/ });
    await user.click(within(confirmDialog).getByRole("button", { name: "Delete" }));
    expect(mockRemoveShots).toHaveBeenCalledWith("board-1", ["s2", "s3"]);
  });

  it("shows a Stop generation button while any shot on the board is generating", () => {
    mockShots = [
      { ...makeShot("s1"), status: "keyframe_generating" },
      makeShot("s2")
    ];
    renderBoard(jest.fn());

    expect(screen.getByTestId("stop-board-generation")).toBeInTheDocument();
  });
});
