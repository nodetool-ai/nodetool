/**
 * The scene clip dialog picks a run of 2 to 5 shots in one scene, prices the
 * render on its confirm button, and on confirm saves the scene clip on the
 * board and starts it on the run's first shot.
 */
import React from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Entity, SceneClipDirection, Shot } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

let mockScript: unknown = undefined;
jest.mock("../../../trpc/client", () => ({
  trpc: { scripts: { get: { useQuery: () => ({ data: mockScript }) } } },
  trpcClient: { scripts: { get: { query: async () => mockScript } } }
}));
let mockEntities: Entity[] = [];
jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: mockEntities })
}));
const mockStartOneTakeClip = jest.fn(async () => undefined);
jest.mock("../../../editor_host/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({ startOneTakeClip: mockStartOneTakeClip })
}));
jest.mock("../../../hooks/useModelsByProvider", () => ({
  useVideoModelsByProvider: () => ({
    models: [
      {
        id: "seedance-2",
        provider: "dreamina",
        name: "Seedance",
        supported_tasks: ["reference_to_video"]
      }
    ]
  })
}));
jest.mock("../../properties/VideoModelSelect", () => ({
  __esModule: true,
  default: () => <div data-testid="video-model-select" />
}));

jest.mock("../../entities/EntityPicker", () => ({
  __esModule: true,
  default: ({ onSelect }: { onSelect: (entity: unknown) => void }) => (
    <button
      onClick={() =>
        onSelect({
          id: "lib-1",
          kind: "prop",
          name: "Sneaker",
          reference_images: [{ asset_id: "lib-image" }]
        })
      }
    >
      pick sneaker
    </button>
  )
}));

jest.mock("../../ui_primitives/VideoPlayer", () => ({
  __esModule: true,
  VideoPlayer: () => <div data-testid="video-player" />,
  default: () => <div data-testid="video-player" />
}));

const mockDownload = jest.fn(async () => undefined);
jest.mock("../../../editor_host/storyboard/shotMediaDownload", () => ({
  ...jest.requireActual("../../../editor_host/storyboard/shotMediaDownload"),
  // SAFETY: the mock forwards the arguments untouched to a jest.fn that resolves undefined.
  downloadResolvedMedia: (...args: unknown[]) =>
    (mockDownload as unknown as (...a: unknown[]) => Promise<void>)(...args)
}));
jest.mock("../../../hooks/useResolvedMediaUri", () => ({
  ...jest.requireActual("../../../hooks/useResolvedMediaUri"),
  useResolvedMediaUri: (locator: unknown) =>
    locator ? "/storage/clip-1.mp4" : undefined
}));

import SceneClipDialog from "../../../editor_host/storyboard/SceneClipDialog";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { useLastModelStore } from "../../../stores/lastModelStore";

const BOARD = "board-scene-clip-dialog";

const shots: Shot[] = [0, 1, 2, 3, 4, 5].map((index) => ({
  type: "shot",
  id: `s${index + 1}`,
  index,
  action: `beat ${index + 1}`,
  duration_seconds: 2,
  status: "planned",
  keyframe: {
    type: "image",
    uri: `/storage/still-${index + 1}.png`,
    asset_id: `still-${index + 1}`
  }
}));

const draft: SceneClipDirection = {
  id: "clip-new",
  prompt: "",
  shot_ids: ["s1", "s2", "s3", "s4", "s5"]
};

const seed = (): void => {
  const store = useStoryboardStore.getState();
  store.removeBoard(BOARD);
  store.ensureBoard(BOARD);
  store.setVideoModel(BOARD, {
    type: "video_model",
    id: "seedance-2",
    provider: "dreamina",
    name: "Seedance"
  });
  shots.forEach((shot) => store.upsertShot(BOARD, shot));
  // Most tests here pick stills; the entity default has its own test.
  store.setOneTake(BOARD, { prompt: "", reference_source: "stills" });
};

const renderDialog = (
  onClose = jest.fn(),
  props: Partial<React.ComponentProps<typeof SceneClipDialog>> = {}
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeProvider theme={mockTheme}>
        <SceneClipDialog
          boardId={BOARD}
          sceneShots={shots}
          clip={draft}
          saved={false}
          onClose={onClose}
          {...props}
        />
      </ThemeProvider>
    </QueryClientProvider>
  );

const pick = async (field: string, option: string): Promise<void> => {
  await userEvent.click(screen.getByRole("combobox", { name: field }));
  await userEvent.click(
    within(screen.getByRole("listbox")).getByRole("option", { name: option })
  );
};

beforeEach(() => {
  mockEntities = [];
  mockStartOneTakeClip.mockClear();
  useLastModelStore.setState({ byTask: {}, byKind: {} });
  seed();
});

describe("SceneClipDialog", () => {
  it("offers at most five shots and narrows the run", async () => {
    renderDialog();
    expect(screen.getByTestId("scene-clip-summary")).toHaveTextContent(
      "10s · 16:9 · 1080p · 5 of 9 images"
    );
    await pick("From", "Shot 4");
    // Three shots remain from shot 4, so the run shrinks to fit.
    expect(screen.getByRole("combobox", { name: "Length" })).toHaveTextContent(
      "3 shots"
    );
    await pick("Length", "2 shots");
    expect(screen.getByTestId("scene-clip-summary")).toHaveTextContent(
      "4s · 16:9 · 1080p · 2 of 9 images"
    );
  });

  it("saves the scene clip and starts it on the run's first shot", async () => {
    const onClose = jest.fn();
    renderDialog(onClose);
    await pick("From", "Shot 2");
    await pick("Length", "2 shots");
    await userEvent.click(
      screen.getByRole("button", { name: /render scene clip/i })
    );

    expect(useStoryboardStore.getState().getBoard(BOARD)?.sceneClips).toEqual([
      { ...draft, shot_ids: ["s2", "s3"] }
    ]);
    expect(mockStartOneTakeClip).toHaveBeenCalledTimes(1);
    // SAFETY: mock.calls holds the arguments startOneTakeClip is called with, which the next lines assert one by one.
    const [boardId, firstShot, data, completion] = mockStartOneTakeClip.mock
      .calls[0] as unknown as [
      string,
      Shot,
      Record<string, unknown>,
      { steps: unknown[] }
    ];
    expect(boardId).toBe(BOARD);
    expect(firstShot.id).toBe("s2");
    expect(data).toMatchObject({ duration: 4, model: "seedance-2" });
    expect(completion.steps).toHaveLength(2);
    expect(onClose).toHaveBeenCalled();
  });

  it("shows the entity images it sends when the board sends entities", () => {
    mockEntities = [
      // SAFETY: the dialog reads only the entity's id, kind, name and reference_images.
      {
        id: "loc-1",
        kind: "location",
        name: "Rooftop",
        reference_images: [{ asset_id: "loc-image" }]
      } as unknown as Entity
    ];
    useStoryboardStore.getState().setEntityIds(BOARD, ["loc-1"]);
    useStoryboardStore
      .getState()
      .setOneTake(BOARD, { prompt: "", reference_source: "entities" });
    renderDialog();

    expect(screen.getByTestId("scene-clip-entity-loc-1")).toHaveTextContent(
      "[Image 1]"
    );
    expect(screen.getByTestId("scene-clip-summary")).toHaveTextContent(
      "1 of 9 images"
    );
  });

  it("sends no stills by default when the cast has an image", () => {
    mockEntities = [
      // SAFETY: the dialog reads only the entity's id, kind, name and reference_images.
      {
        id: "loc-1",
        kind: "location",
        name: "Rooftop",
        reference_images: [{ asset_id: "loc-image" }]
      } as unknown as Entity
    ];
    useStoryboardStore.getState().setEntityIds(BOARD, ["loc-1"]);
    useStoryboardStore.getState().setOneTake(BOARD, { prompt: "" });
    renderDialog();
    expect(screen.getByTestId("scene-clip-still-s2")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("shows the stills as chosen when nothing is set and no entity has an image", () => {
    useStoryboardStore.getState().setOneTake(BOARD, { prompt: "" });
    renderDialog();
    expect(screen.getByTestId("scene-clip-still-s2")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: /^Render/ })).toBeEnabled();
  });

  it("renders audio-timed shots at their takes' length", async () => {
    const take = {
      id: "t",
      assetId: "audio",
      durationMs: 4000,
      words: [],
      textSnapshot: "",
      voiceSnapshot: null,
      createdAt: ""
    };
    mockScript = {
      document: {
        cast: [],
        sections: [
          {
            id: "sec",
            title: "",
            lines: [
              {
                id: "l1",
                speakerId: "sp",
                text: "",
                currentTakeId: "t",
                takes: [take]
              }
            ]
          }
        ]
      }
    };
    const store = useStoryboardStore.getState();
    store.setScreenplay(BOARD, {
      type: "screenplay",
      id: "sp",
      title: "",
      script_id: "script-1",
      shots: [...shots]
    });
    store.updateShot(BOARD, "s1", { script_line_ids: ["l1"] });
    renderDialog(jest.fn(), { clip: { ...draft, shot_ids: ["s1", "s2"] } });

    await userEvent.click(screen.getByRole("button", { name: /^Render/ }));

    const [, , data] = mockStartOneTakeClip.mock.calls.at(-1) as unknown as [
      string,
      Shot,
      { duration: number }
    ];
    expect(data.duration).toBe(6);
    mockScript = undefined;
  });

  it("offers no prompt field", () => {
    renderDialog();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("stores the chosen stills and entities on the board and sends only them", async () => {
    mockEntities = [
      // SAFETY: the dialog reads only the entity's id, kind, name and reference_images.
      {
        id: "loc-1",
        kind: "location",
        name: "Rooftop",
        reference_images: [{ asset_id: "loc-image" }]
      } as unknown as Entity
    ];
    useStoryboardStore.getState().setEntityIds(BOARD, ["loc-1"]);
    renderDialog();

    const still = screen.getByTestId("scene-clip-still-s2");
    expect(still).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(still);
    expect(still).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(screen.getByTestId("scene-clip-entity-loc-1"));
    expect(screen.getByTestId("scene-clip-summary")).toHaveTextContent(
      "5 of 9 images"
    );
    await userEvent.click(
      screen.getByRole("button", { name: /render scene clip/i })
    );

    const saved = useStoryboardStore.getState().getBoard(BOARD)?.sceneClips?.[0];
    expect(saved?.reference_shot_ids).toEqual(["s1", "s3", "s4", "s5"]);
    expect(saved?.reference_entity_ids).toEqual(["loc-1"]);
    // SAFETY: the data argument is the clip request the dialog builds, whose fields the next lines assert.
    const data = (mockStartOneTakeClip.mock.calls[0] as unknown as unknown[])[2] as {
      reference_images: { asset_id: string }[];
      prompt: string;
    };
    expect(data.reference_images.map((image) => image.asset_id)).toEqual([
      "still-1",
      "still-3",
      "still-4",
      "still-5",
      "loc-image"
    ]);
    expect(data.prompt.startsWith("REFS:")).toBe(true);
  });

  it("reopens with the stored choice and turns on a shot that joins the run", async () => {
    renderDialog(jest.fn(), {
      clip: {
        ...draft,
        shot_ids: ["s1", "s2"],
        reference_shot_ids: ["s1"]
      },
      saved: true
    });
    expect(screen.getByTestId("scene-clip-still-s2")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await pick("Length", "3 shots");
    expect(screen.getByTestId("scene-clip-still-s2")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    expect(screen.getByTestId("scene-clip-still-s3")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("adds a library entity without changing the board's cast", async () => {
    mockEntities = [
      // SAFETY: the dialog reads only the entity's id, kind, name and reference_images.
      {
        id: "lib-1",
        kind: "prop",
        name: "Sneaker",
        reference_images: [{ asset_id: "lib-image" }]
      } as unknown as Entity
    ];
    renderDialog();
    await userEvent.click(
      screen.getByRole("button", { name: "Add from library" })
    );
    await userEvent.click(screen.getByText("pick sneaker"));
    expect(screen.getByTestId("scene-clip-entity-lib-1")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(useStoryboardStore.getState().getBoard(BOARD)?.entityIds).toEqual([]);
  });

  describe("rendered clip", () => {
    const saved: SceneClipDirection = {
      id: "clip-saved",
      prompt: "",
      shot_ids: ["s1", "s2", "s3"]
    };
    const rendered: Shot[] = shots.map((shot, index) => {
      if (index === 0) {
        return {
          ...shot,
          clip: { type: "video", uri: "asset://clip-1", asset_id: "clip-1" }
        };
      }
      return index < 3
        ? { ...shot, covered_by: { shot_id: "s1", start_seconds: index * 2, end_seconds: index * 2 + 2 } }
        : shot;
    });

    it("plays the clip of a saved run that has rendered", () => {
      renderDialog(jest.fn(), { sceneShots: rendered, clip: saved, saved: true });
      expect(screen.getByTestId("scene-clip-player")).toBeInTheDocument();
    });

    it("downloads the clip under a name from the run's place in the scene", async () => {
      renderDialog(jest.fn(), { sceneShots: rendered, clip: saved, saved: true });
      await userEvent.click(
        screen.getByRole("button", { name: "Download clip" })
      );
      expect(mockDownload).toHaveBeenCalledWith(
        "/storage/clip-1.mp4",
        "scene-clip-shots-01-03.mp4"
      );
    });

    it("shows no player for a new draft", () => {
      renderDialog(jest.fn(), { sceneShots: rendered });
      expect(screen.queryByTestId("scene-clip-player")).not.toBeInTheDocument();
    });

    it("shows no player before the run has a clip", () => {
      renderDialog(jest.fn(), { clip: saved, saved: true });
      expect(screen.queryByTestId("scene-clip-player")).not.toBeInTheDocument();
    });

    it("hides the player once the run changes", async () => {
      renderDialog(jest.fn(), { sceneShots: rendered, clip: saved, saved: true });
      await pick("Length", "2 shots");
      expect(screen.queryByTestId("scene-clip-player")).not.toBeInTheDocument();
    });
  });
});
