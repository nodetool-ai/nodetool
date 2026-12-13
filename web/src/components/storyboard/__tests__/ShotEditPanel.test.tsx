/**
 * Criterion 14, against the real storyboard store: the panel edits every
 * field in § 7.7.2, `Save` is one undo step, closing dirty asks, `Regenerate`
 * renders from the saved values, dialogue is read-only on a linked board, and
 * the duration source chip toggles `duration_source`.
 *
 * The store is real because the undo assertion is the point: one `undo()` has
 * to put every edited field back, which a mocked `updateShot` cannot show.
 */
import React from "react";
import {
  act,
  render,
  screen,
  waitForElementToBeRemoved,
  within
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { Scene, Shot } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

const generateKeyframeMock = jest.fn(async () => undefined);
const generateClipMock = jest.fn(async () => undefined);
jest.mock("../../../hooks/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({
    generateKeyframe: generateKeyframeMock,
    generateClip: generateClipMock,
    generateRevisedClip: jest.fn(async () => undefined)
  })
}));

// The linked script: one line, voiced with a 3.4 s take plus 250 ms silence,
// so an unpinned duration reads 4 s from the takes.
let lineIsVoiced = true;
jest.mock("../../../trpc/client", () => ({
  trpc: {
    scripts: {
      get: {
        useQuery: (_input: { id: string }, options?: { enabled?: boolean }) =>
          options?.enabled
            ? {
                data: {
                  document: {
                    cast: [],
                    sections: [
                      {
                        id: "sec1",
                        lines: [
                          {
                            id: "line-1",
                            text: "We are closed.",
                            pauseAfterMs: 250,
                            currentTakeId: lineIsVoiced ? "take-1" : null,
                            takes: lineIsVoiced
                              ? [
                                  {
                                    id: "take-1",
                                    assetId: "audio-1",
                                    durationMs: 3400,
                                    words: [],
                                    textSnapshot: "We are closed.",
                                    voiceSnapshot: null,
                                    createdAt: "2026-01-01T00:00:00.000Z"
                                  }
                                ]
                              : []
                          }
                        ]
                      }
                    ]
                  }
                }
              }
            : { data: undefined }
      }
    }
  },
  trpcClient: {}
}));

const MARTA = {
  type: "entity",
  id: "e1",
  kind: "character",
  name: "Marta",
  descriptor: "detective"
};
jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [MARTA] })
}));
// The `@` picker lists the library's entity; its menu is a single button.
jest.mock(
  "../../node_types/editing/promptComposer/useAssetMentionSearch",
  () => ({
    useAssetMentionSearch: (query: string | null) => ({
      activeTab: "saved",
      setActiveTab: jest.fn(),
      entities: query === null ? [] : [MARTA],
      displayedAssets: [],
      hasMoreSaved: false,
      loadMoreSaved: jest.fn(),
      handleRename: jest.fn()
    })
  })
);
jest.mock("../../node_types/editing/promptComposer/AssetMentionMenu", () => ({
  AssetMentionMenu: ({ onSelect }: { onSelect: (index: number) => void }) => (
    <button type="button" data-testid="pick-entity" onClick={() => onSelect(0)}>
      Marta
    </button>
  )
}));

// Pricing reaches the provider catalogs; the cost line has no bearing here.
let mockCostShot: Shot | null = null;
jest.mock("../../../hooks/storyboard/useShotCostEstimate", () => ({
  __esModule: true,
  useShotCostEstimate: (_boardId: string, shot: Shot) => {
    mockCostShot = shot;
    return { source: "models", cost: 0, steps: [], notes: [] };
  },
  default: () => ({ source: "models", cost: 0, steps: [], notes: [] })
}));

// Each has its own suite; both reach for media and the script store.
const stub = (name: string) => ({
  __esModule: true,
  default: () => <div data-testid={name} />
});
jest.mock("../ShotRenderDialog", () => ({
  __esModule: true,
  default: ({ step, shot }: { step: string; shot: { action?: string } }) => (
    <div
      data-testid="shot-render-dialog"
      data-step={step}
      data-action={shot.action}
    />
  )
}));
jest.mock("../ShotEditViewer", () => stub("shot-edit-viewer"));
jest.mock("../ShotTakesGallery", () => stub("takes-gallery"));
jest.mock("../ShotScriptPanel", () => stub("script-panel"));
jest.mock("../ShotStillModifyPanel", () => stub("still-modify"));

import ShotEditPanel from "../ShotEditPanel";
import { useStoryboardStore } from "../../../stores/storyboard/StoryboardStore";

const BOARD = "board-edit";

const baseShot = (overrides: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id: "shot-1",
  index: 0,
  slug: "Opening",
  action: "A lighthouse at dusk",
  status: "planned",
  scene_id: "sc1",
  ...overrides
});

const SCENES: Scene[] = [
  { type: "scene", id: "sc1", slugline: "EXT. HARBOUR — DUSK", lighting: "" },
  { type: "scene", id: "sc2", slugline: "INT. LAMP ROOM — NIGHT", lighting: "" }
];

/** Seed the board through the real store and return the shot it holds. */
const seed = (
  shots: Shot[],
  screenplay: { script_id?: string } = {}
): void => {
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.loadBoard(BOARD, {
    screenplay: {
      type: "screenplay",
      id: "screenplay-1",
      title: "Board",
      logline: "",
      shots,
      scenes: SCENES,
      ...screenplay
    },
    shots,
    title: "Board",
    brief: "",
    style: "",
    entityIds: [],
    aspectRatio: "9:16",
    setupStage: "done",
    genre: "",
    directorModel: null,
    imageModel: null,
    videoModel: null,
    activeShotId: null,
    timelineId: null
  });
};

const storedShot = (id = "shot-1"): Shot => {
  const found = useStoryboardStore
    .getState()
    .boards[BOARD]?.shots.find((s) => s.id === id);
  if (!found) {
    throw new Error(`shot ${id} is not on the board`);
  }
  return found;
};

const onClose = jest.fn();
const onShotChange = jest.fn();

const renderPanel = (
  props: Partial<React.ComponentProps<typeof ShotEditPanel>> = {}
) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ShotEditPanel
        boardId={BOARD}
        shotId="shot-1"
        onClose={onClose}
        onShotChange={onShotChange}
        {...props}
      />
    </ThemeProvider>
  );

/** Pick `option` out of the select whose accessible name is `label`. */
const choose = async (label: string, option: string) => {
  await userEvent.click(screen.getByLabelText(label));
  await userEvent.click(
    await within(await screen.findByRole("listbox")).findByRole("option", {
      name: option
    })
  );
};

// Pasting enters the whole value in one input event. Typing it one key at a
// time ran past the timeout on loaded CI runners.
const typeInto = async (label: string, text: string) => {
  const field = screen.getByLabelText(label);
  await userEvent.clear(field);
  await userEvent.click(field);
  await userEvent.paste(text);
};

beforeEach(() => {
  onClose.mockClear();
  onShotChange.mockClear();
  generateKeyframeMock.mockClear();
  generateClipMock.mockClear();
  mockCostShot = null;
  lineIsVoiced = true;
});

afterEach(() => {
  useStoryboardStore.getState().removeBoard(BOARD);
});

describe("ShotEditPanel takes and still changes", () => {
  it("switches the side column between the takes and the still changes", async () => {
    seed([baseShot()]);
    renderPanel();

    expect(screen.getByTestId("takes-gallery")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Change still" }));
    expect(screen.getByTestId("still-modify")).toBeInTheDocument();
    expect(screen.queryByTestId("takes-gallery")).not.toBeInTheDocument();
  });

  it("offers only the takes on a read-only board", () => {
    seed([baseShot()]);
    renderPanel({ readOnly: true });

    expect(screen.getByTestId("takes-gallery")).toBeInTheDocument();
    expect(
      screen.queryByRole("tab", { name: "Change still" })
    ).not.toBeInTheDocument();
  });
});

describe("ShotEditPanel fields (criterion 14)", () => {
  it("shows the derived numbering in the header", () => {
    seed([baseShot(), baseShot({ id: "shot-2", index: 1, scene_id: "sc2" })]);
    renderPanel();

    // Scene 1, Shot 1 — both derived from `shot.index`, neither editable.
    expect(screen.getByTestId("shot-edit-title")).toHaveTextContent(
      "Scene 1, Shot 1"
    );
  });

  it("prices the unsaved draft duration before rendering", async () => {
    seed([baseShot({ duration_seconds: 3 })]);
    renderPanel();

    await typeInto("Shot duration in seconds", "9");

    expect(mockCostShot?.duration_seconds).toBe(9);
  });

  it("numbers a shot by its scene, not by its position on the board", () => {
    seed([baseShot(), baseShot({ id: "shot-2", index: 1, scene_id: "sc2" })]);
    renderPanel({ shotId: "shot-2" });
    expect(screen.getByTestId("shot-edit-title")).toHaveTextContent(
      "Scene 2, Shot 1"
    );
  });

  // Eleven fields typed one key at a time exceed Jest's default on CI runners.
  it("edits every § 7.7.2 field and saves them in one write", async () => {
    seed([baseShot()]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    await typeInto("Shot motion", "Slow push-in");
    await typeInto("End state", "The lamp fills the frame");
    await typeInto("Sound", "Gulls and surf");
    await typeInto("Dialogue", "We are open.");
    await typeInto("Shot duration in seconds", "7");
    await choose("Shot size", "Wide");
    await choose("Camera angle", "Low angle");
    await typeInto("Camera movement", "pan left");
    await choose("Camera equipment", "Steadicam");
    await choose("Focal length", "35mm");
    await userEvent.click(screen.getByText("Advanced"));
    await typeInto("Notes", "Keep the gulls");
    await typeInto("Shot title", "Dawn");

    // Nothing has reached the board yet — the rows are a draft (D11).
    expect(storedShot().action).toBe("A lighthouse at dusk");

    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(storedShot()).toMatchObject({
      slug: "Dawn",
      action: "A lighthouse at dawn",
      motion: "Slow push-in",
      end_state: "The lamp fills the frame",
      sound: "Gulls and surf",
      dialogue: "We are open.",
      notes: "Keep the gulls",
      duration_seconds: 7,
      camera: {
        framing: "wide",
        angle: "low angle",
        movement: "pan left",
        equipment: "steadicam",
        lens: "35mm"
      }
    });
  }, 30_000);

  it("opens a pre-preset board with its movement card selected and unsaved", async () => {
    seed([baseShot({ camera: { movement: "slow push in" } })]);
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: "Browse presets" })
    );
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("option", { name: "dolly in" })
    ).toHaveAttribute("aria-selected", "true");
    // Looking at the card is not an edit: nothing to save, nothing written.
    expect(
      screen.getByRole("button", { name: "Save", hidden: true })
    ).toBeDisabled();
    expect(storedShot().camera).toEqual({ movement: "slow push in" });
  });

  it("saves two stacked presets as preset_ids and the joined names", async () => {
    seed([baseShot()]);
    renderPanel();

    await userEvent.click(
      screen.getByRole("button", { name: "Browse presets" })
    );
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("option", { name: "dolly in" })
    );
    await userEvent.click(
      within(dialog).getByRole("option", { name: "handheld" })
    );
    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    await waitForElementToBeRemoved(() => screen.queryByRole("dialog"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(storedShot().camera).toEqual({
      movement: "dolly in, handheld",
      preset_ids: ["camera.dolly-in", "camera.handheld"]
    });
    // The picker lists every camera preset, and role queries over its cards
    // take most of the 10 s default on CI.
  }, 30_000);

  it("puts every edited field back with a single undo", async () => {
    seed([baseShot()]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    await choose("Shot size", "Wide");
    await typeInto("Shot duration in seconds", "7");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(storedShot().camera?.framing).toBe("wide");

    useStoryboardStore.getState().undo(BOARD);

    expect(storedShot().action).toBe("A lighthouse at dusk");
    expect(storedShot().duration_seconds).toBeUndefined();
    expect(storedShot().camera).toBeUndefined();
  });

});

describe("ShotEditPanel overflow actions", () => {
  const openOverflow = async () => {
    await userEvent.click(
      screen.getByRole("button", { name: "More shot actions" })
    );
  };

  it("reorders inside the scene, which the board only offers by drag", async () => {
    seed([
      baseShot(),
      baseShot({ id: "shot-2", index: 1, slug: "Second", action: "The lamp" })
    ]);
    renderPanel({ shotId: "shot-2" });

    await openOverflow();
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Move shot earlier" })
    );

    expect(storedShot("shot-2").index).toBe(0);
    expect(storedShot("shot-1").index).toBe(1);
  });

  it("saves before rendering a clip, so the render reads the saved fields", async () => {
    seed([
      baseShot({
        status: "keyframe_ready",
        keyframe: { type: "image", uri: "asset://still-1", asset_id: "still-1" }
      })
    ]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    await openOverflow();
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Render clip" })
    );

    expect(storedShot().action).toBe("A lighthouse at dawn");
    expect(generateClipMock).toHaveBeenCalledWith(
      BOARD,
      expect.objectContaining({ action: "A lighthouse at dawn" })
    );
  });
});

describe("ShotEditPanel save semantics", () => {
  it("preserves an external scene move when saving an unrelated field", async () => {
    seed([baseShot(), baseShot({ id: "shot-2", index: 1, scene_id: "sc1" })]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    act(() => {
      useStoryboardStore.getState().moveShot(BOARD, "shot-1", "sc2", 0);
    });
    expect(storedShot().scene_id).toBe("sc2");

    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(storedShot()).toMatchObject({
      scene_id: "sc2",
      action: "A lighthouse at dawn"
    });

    act(() => {
      useStoryboardStore.getState().undo(BOARD);
    });
    expect(storedShot().scene_id).toBe("sc2");
    expect(storedShot().action).toBe("A lighthouse at dusk");
  });

  it("asks before closing with unsaved edits, and discards on Discard", async () => {
    seed([baseShot()]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    await userEvent.click(screen.getByRole("button", { name: "Back to storyboard" }));

    expect(onClose).not.toHaveBeenCalled();
    const confirm = await screen.findByText("Discard your changes?");
    await userEvent.click(
      // SAFETY: the confirm button sits inside the rendered dialog.
      within(confirm.closest("[role='dialog']") as HTMLElement).getByRole(
        "button",
        { name: "Discard changes" }
      )
    );

    expect(onClose).toHaveBeenCalled();
    expect(storedShot().action).toBe("A lighthouse at dusk");
  });

  it("saves and closes when the confirm's Save is taken", async () => {
    seed([baseShot()]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    await userEvent.click(screen.getByRole("button", { name: "Back to storyboard" }));
    const confirm = await screen.findByText("Discard your changes?");
    await userEvent.click(
      // SAFETY: the confirm button sits inside the rendered dialog.
      within(confirm.closest("[role='dialog']") as HTMLElement).getByRole(
        "button",
        { name: "Save" }
      )
    );

    expect(storedShot().action).toBe("A lighthouse at dawn");
    expect(onClose).toHaveBeenCalled();
  });

  it("closes without asking when nothing was edited", async () => {
    seed([baseShot()]);
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: "Back to storyboard" }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.queryByText("Discard your changes?")).not.toBeInTheDocument();
  });

  it("asks for the still model with the saved values, not the ones on screen before Save", async () => {
    seed([baseShot()]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    await userEvent.click(screen.getByRole("button", { name: "Regenerate still" }));

    expect(storedShot().action).toBe("A lighthouse at dawn");
    expect(screen.getByTestId("shot-render-dialog")).toHaveAttribute(
      "data-action",
      "A lighthouse at dawn"
    );
    expect(generateKeyframeMock).not.toHaveBeenCalled();
  });
});

describe("ShotEditPanel keyboard", () => {
  it("saves on Cmd/Ctrl+S", async () => {
    seed([baseShot()]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    await userEvent.keyboard("{Control>}s{/Control}");

    expect(storedShot().action).toBe("A lighthouse at dawn");
  });

  // PRD § 7.5 gives the arrows to the version pager, which lives in the viewer
  // (stubbed here). The shell must not also claim them: it used to step shots,
  // which silently swapped the shot under an open draft.
  it("leaves the arrow keys to the viewer's pager", async () => {
    seed([
      baseShot(),
      baseShot({
        id: "shot-2",
        index: 1,
        slug: "Second",
        action: "The lamp turns"
      })
    ]);
    renderPanel();

    expect(screen.getByLabelText("Description")).toHaveValue(
      "A lighthouse at dusk"
    );
    // SAFETY: a focused element is an HTMLElement.
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByLabelText("Description")).toHaveValue(
      "A lighthouse at dusk"
    );

    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByLabelText("Description")).toHaveValue(
      "A lighthouse at dusk"
    );
  });

  it("closes on Esc, asking when dirty", async () => {
    seed([baseShot()]);
    renderPanel();

    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();

    onClose.mockClear();
    await typeInto("Description", "A lighthouse at dawn");
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByText("Discard your changes?")).toBeInTheDocument();
  });
});

describe("ShotEditPanel in a background tab", () => {
  it("ignores Esc and Cmd/Ctrl+S while its tab is inert", async () => {
    seed([baseShot()]);
    const { container } = renderPanel();
    container.setAttribute("inert", "");

    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Control>}s{/Control}");

    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("ShotEditPanel render guards", () => {
  const openOverflow = async () => {
    await userEvent.click(
      screen.getByRole("button", { name: "More shot actions" })
    );
  };

  it("does not offer a clip render for a keyframe shot with no still", async () => {
    seed([baseShot()]);
    renderPanel();

    await openOverflow();

    expect(
      await screen.findByRole("menuitem", { name: /Render clip/ })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText("Render a still before rendering a clip.")
    ).toBeInTheDocument();
  });

  it("does not offer moving the last shot in a scene later", async () => {
    seed([baseShot()]);
    renderPanel();

    await openOverflow();

    expect(
      await screen.findByRole("menuitem", { name: "Move shot later" })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("disables Regenerate while the shot is rendering", () => {
    seed([baseShot()]);
    useStoryboardStore
      .getState()
      .setShotStatus(BOARD, "shot-1", "keyframe_generating");
    renderPanel();

    expect(screen.getByRole("button", { name: "Regenerate still" })).toBeDisabled();
  });
});

describe("ShotEditPanel on a linked board (PRD D9)", () => {
  const linked = () =>
    seed(
      [baseShot({ script_line_ids: ["line-1"], dialogue: "We are closed." })],
      { script_id: "script-1" }
    );

  it("shows the dialogue read-only with a way into the script", () => {
    linked();
    renderPanel();

    expect(screen.queryByLabelText("Dialogue")).not.toBeInTheDocument();
    expect(screen.getByTestId("shot-dialogue-readonly")).toHaveTextContent(
      "We are closed."
    );
    expect(
      screen.getByRole("button", { name: "Edit dialogue in script" })
    ).toBeEnabled();
  });

  it("pins the length when one is typed, and unpins from the chip", async () => {
    linked();
    renderPanel();

    // 3400 ms + 250 ms of silence, rounded up — the takes' own duration.
    expect(
      screen.getByLabelText("Shot duration in seconds")
    ).toHaveAttribute("placeholder", "4");
    expect(screen.getByText("From voice takes")).toBeInTheDocument();

    await typeInto("Shot duration in seconds", "9");
    expect(screen.getByText("Manual")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(storedShot()).toMatchObject({
      duration_seconds: 9,
      duration_source: "manual"
    });

    // The chip hands timing back to the takes; the typed value stays put so
    // it can be pinned again.
    await userEvent.click(screen.getByText("Manual"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(storedShot().duration_source).toBe("audio");
    expect(
      screen.getByLabelText("Shot duration in seconds")
    ).toHaveValue(9);
  });
});

describe("ShotEditPanel placement (it is a row of the board, not a dialog)", () => {
  it("asks the board to move it rather than swapping the shot under itself", async () => {
    seed([
      baseShot(),
      baseShot({ id: "shot-2", index: 1, slug: "Second", action: "The lamp" })
    ]);
    renderPanel();

    await userEvent.click(screen.getByRole("button", { name: "Next shot" }));

    expect(onShotChange).toHaveBeenCalledWith("shot-2");
    // Still on shot-1: where the panel sits is the board's call.
    expect(screen.getByLabelText("Description")).toHaveValue(
      "A lighthouse at dusk"
    );
  });

  it("asks about an unsaved draft before stepping away", async () => {
    seed([baseShot(), baseShot({ id: "shot-2", index: 1, slug: "Second" })]);
    renderPanel();

    await typeInto("Description", "A lighthouse at dawn");
    await userEvent.click(screen.getByRole("button", { name: "Next shot" }));

    expect(onShotChange).not.toHaveBeenCalled();
    const confirm = await screen.findByText("Discard your changes?");
    await userEvent.click(
      // SAFETY: the confirm button sits inside the rendered dialog.
      within(confirm.closest("[role='dialog']") as HTMLElement).getByRole(
        "button",
        { name: "Discard changes" }
      )
    );
    expect(onShotChange).toHaveBeenCalledWith("shot-2");
    expect(storedShot().action).toBe("A lighthouse at dusk");
  });

  it("offers no stepping when the board cannot move it", () => {
    seed([baseShot(), baseShot({ id: "shot-2", index: 1, slug: "Second" })]);
    renderPanel({ onShotChange: undefined });
    expect(
      screen.queryByRole("button", { name: "Next shot" })
    ).not.toBeInTheDocument();
  });

  it("attaches an entity picked with @ in the description to the shot", async () => {
    seed([baseShot()]);
    useStoryboardStore.getState().setEntityIds(BOARD, []);
    renderPanel();

    const description = screen.getByLabelText("Description");
    await userEvent.clear(description);
    await userEvent.type(description, "Close on @mar");
    await userEvent.click(await screen.findByTestId("pick-entity"));

    // The name reads in the draft. The entity joins the board and the shot.
    expect(description).toHaveValue("Close on Marta ");
    expect(storedShot().entity_ids).toEqual(["e1"]);
    expect(
      useStoryboardStore.getState().boards[BOARD]?.entityIds
    ).toEqual(["e1"]);
    // The text is still a draft until Save.
    expect(storedShot().action).toBe("A lighthouse at dusk");
  });
});
