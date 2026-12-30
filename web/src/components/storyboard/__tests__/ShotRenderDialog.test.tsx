/**
 * Rendering one shot from its hover menu with a picked model: the dialog opens
 * on the model the shot already remembers, a different pick is the one the
 * render uses, and a clip that has no still to animate cannot start.
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { Shot } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

jest.mock("../../../hooks/useResolvedMediaUri");
jest.mock("../../../hooks/assets/useAssetsForLocators");

jest.mock("../../assets/AssetViewer", () => ({
  __esModule: true,
  default: () => <div data-testid="asset-viewer" />
}));

jest.mock("../../../trpc/client", () => ({
  trpc: { scripts: { get: { useQuery: () => ({ data: undefined }) } } },
  trpcClient: {}
}));

let mockEntities: Array<{
  id: string;
  name: string;
  reference_images?: Array<{ type: "image"; asset_id?: string; uri?: string }>;
}> = [];
jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: mockEntities })
}));

jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: (selector: (state: unknown) => unknown) =>
    selector({ uploadAsset: jest.fn() })
}));

const mockGenerateKeyframe = jest.fn(async () => undefined);
const mockGenerateClip = jest.fn(async () => undefined);
jest.mock("../../../editor_host/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({
    generateKeyframe: mockGenerateKeyframe,
    generateClip: mockGenerateClip,
    generateRevisedClip: jest.fn(async () => undefined),
    retryFailedRequest: jest.fn(async () => undefined)
  })
}));

const mockMediaOptions: { durations?: number[] } = {};

jest.mock("../../../hooks/useModelsByProvider", () => ({
  useMediaOptions: (query: { model?: string | null }) => ({
    data: query.model ? mockMediaOptions : undefined
  }),
  useImageModelsByProvider: () => ({
    models: [
      { id: "flux", provider: "fal", name: "Flux" },
      { id: "imagen", provider: "gemini", name: "Imagen" }
    ]
  }),
  useVideoModelsByProvider: () => ({
    models: [
      {
        id: "kling",
        provider: "fal",
        name: "Kling",
        supported_tasks: ["image_to_video"],
        resolutions: ["720p", "1080p"]
      },
      {
        id: "veo",
        provider: "gemini",
        name: "Veo",
        supported_tasks: ["image_to_video", "text_to_video"]
      },
      {
        id: "refvid",
        provider: "fal",
        name: "RefVid",
        supported_tasks: ["image_to_video", "reference_to_video"]
      }
    ]
  })
}));

// The real pickers load catalogs over tRPC; a button per model stands in.
jest.mock("../../properties/ImageModelSelect", () => ({
  __esModule: true,
  default: ({
    value,
    onChange
  }: {
    value: string;
    onChange: (model: unknown) => void;
  }) => (
    <div data-testid="image-model-select" data-value={value}>
      <button
        type="button"
        onClick={() =>
          onChange({
            type: "image_model",
            id: "imagen",
            provider: "gemini",
            name: "Imagen"
          })
        }
      >
        Pick Imagen
      </button>
    </div>
  )
}));

jest.mock("../../properties/VideoModelSelect", () => ({
  __esModule: true,
  default: ({ value, task }: { value: string; task: string }) => (
    <div data-testid="video-model-select" data-value={value} data-task={task} />
  )
}));

import ShotCard from "../../../editor_host/storyboard/ShotCard";
import { ShotRenderDialog } from "../../../editor_host/storyboard/ShotRenderDialog";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import useModelPreferencesStore from "../../../stores/ModelPreferencesStore";
import { useStoryboardRenderPrefsStore } from "../../../editor_host/storyboard/StoryboardRenderPrefsStore";

const BOARD = "board-render-dialog";

const seedShot = (overrides: Partial<Shot> = {}): Shot => {
  const shot: Shot = {
    type: "shot",
    id: "shot-1",
    index: 0,
    slug: "Opening",
    action: "A lighthouse at dusk",
    status: "planned",
    ...overrides
  };
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.upsertShot(BOARD, shot);
  return shot;
};

const renderCard = (shot: Shot) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ShotCard boardId={BOARD} shot={shot} />
    </ThemeProvider>
  );

const openMenuItem = async (name: string): Promise<void> => {
  await userEvent.click(screen.getByRole("button", { name: "Shot actions" }));
  await userEvent.click(screen.getByRole("menuitem", { name }));
};

beforeEach(() => {
  mockEntities = [];
  mockGenerateKeyframe.mockClear();
  mockGenerateClip.mockClear();
});

afterEach(() => {
  delete mockMediaOptions.durations;
  useStoryboardStore.getState().removeBoard(BOARD);
  useStoryboardRenderPrefsStore.setState({ clipResolution: "1080p" });
});

describe("ShotCard render dialog", () => {
  it("renders a still with the model picked in the dialog", async () => {
    const shot = seedShot({
      still_model: { id: "flux", provider: "fal", name: "Flux" }
    });
    renderCard(shot);

    await userEvent.click(
      screen.getByRole("button", { name: "Generate still" })
    );
    expect(screen.getByTestId("image-model-select")).toHaveAttribute(
      "data-value",
      "flux"
    );

    await userEvent.click(screen.getByRole("button", { name: "Pick Imagen" }));
    expect(screen.getByTestId("image-model-select")).toHaveAttribute(
      "data-value",
      "imagen"
    );
    await userEvent.click(
      screen.getByRole("button", { name: /^Render still/ })
    );

    expect(mockGenerateKeyframe).toHaveBeenCalledWith(
      BOARD,
      shot,
      expect.objectContaining({ id: "imagen", provider: "gemini" })
    );
    expect(mockGenerateClip).not.toHaveBeenCalled();
  });

  // Study 11: on an installed example board the dialog opened with no model,
  // and three of three people had to pick one before the button woke up.
  it("opens on the saved image default when the shot and board have none", async () => {
    useModelPreferencesStore.setState((state) => ({
      defaults: {
        ...state.defaults,
        image_model: { id: "imagen", provider: "gemini", name: "Imagen" }
      }
    }));
    renderCard(seedShot());

    await userEvent.click(
      screen.getByRole("button", { name: "Generate still" })
    );
    expect(screen.getByTestId("image-model-select")).toHaveAttribute(
      "data-value",
      "imagen"
    );
    useModelPreferencesStore.setState((state) => {
      const { image_model: _removed, ...rest } = state.defaults;
      return { defaults: rest };
    });
  });

  it("renders a clip with the shot's remembered clip model", async () => {
    const shot = seedShot({
      status: "keyframe_ready",
      render_mode: "keyframe",
      keyframe: { type: "image", uri: "asset://img-1", asset_id: "img-1" },
      clip_model: { id: "kling", provider: "fal", name: "Kling" }
    });
    renderCard(shot);

    await userEvent.click(screen.getByRole("button", { name: "Render clip" }));
    const picker = screen.getByTestId("video-model-select");
    expect(picker).toHaveAttribute("data-value", "kling");
    expect(picker).toHaveAttribute("data-task", "image_to_video");

    await userEvent.click(screen.getByRole("button", { name: /^Render clip/ }));

    expect(mockGenerateClip).toHaveBeenCalledWith(
      BOARD,
      shot,
      expect.objectContaining({ id: "kling", provider: "fal" }),
      undefined,
      { resolution: "1080p" }
    );
  });

  it("renders a clip at the resolution picked in the dialog", async () => {
    const shot = seedShot({
      status: "keyframe_ready",
      render_mode: "keyframe",
      keyframe: { type: "image", uri: "asset://img-1", asset_id: "img-1" },
      clip_model: { id: "kling", provider: "fal", name: "Kling" }
    });
    renderCard(shot);

    await userEvent.click(screen.getByRole("button", { name: "Render clip" }));
    await userEvent.click(screen.getByRole("combobox", { name: "Resolution" }));
    const offered = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    // Kling declares 720p and 1080p, so nothing else is offered.
    expect(offered).toEqual(["720p", "1080p"]);
    await userEvent.click(screen.getByRole("option", { name: "720p" }));
    await userEvent.click(screen.getByRole("button", { name: /^Render clip/ }));

    expect(mockGenerateClip).toHaveBeenCalledWith(
      BOARD,
      shot,
      expect.objectContaining({ id: "kling" }),
      undefined,
      { resolution: "720p" }
    );
  });

  it("opens the next clip dialog on the last rendered resolution", async () => {
    const shot = seedShot({
      status: "keyframe_ready",
      render_mode: "keyframe",
      keyframe: { type: "image", uri: "asset://img-1", asset_id: "img-1" },
      clip_model: { id: "kling", provider: "fal", name: "Kling" }
    });
    const { unmount } = renderCard(shot);

    await userEvent.click(screen.getByRole("button", { name: "Render clip" }));
    await userEvent.click(screen.getByRole("combobox", { name: "Resolution" }));
    await userEvent.click(screen.getByRole("option", { name: "720p" }));
    await userEvent.click(screen.getByRole("button", { name: /^Render clip/ }));
    unmount();

    renderCard(shot);
    await userEvent.click(screen.getByRole("button", { name: "Render clip" }));
    expect(
      screen.getByRole("combobox", { name: "Resolution" })
    ).toHaveTextContent("720p");
    await userEvent.click(screen.getByRole("button", { name: /^Render clip/ }));

    expect(mockGenerateClip).toHaveBeenLastCalledWith(
      BOARD,
      shot,
      expect.objectContaining({ id: "kling" }),
      undefined,
      { resolution: "720p" }
    );
  });

  it("offers only a model that fits a direct shot's task", async () => {
    const shot = seedShot({
      render_mode: "direct",
      clip_model: { id: "kling", provider: "fal", name: "Kling" }
    });
    useStoryboardStore.getState().setVideoModel(BOARD, {
      type: "video_model",
      id: "veo",
      provider: "gemini",
      name: "Veo"
    });
    renderCard(shot);

    await userEvent.click(screen.getByRole("button", { name: "Render clip" }));
    const picker = screen.getByTestId("video-model-select");
    // Kling cannot render from a prompt alone, so the board's Veo is offered.
    expect(picker).toHaveAttribute("data-task", "text_to_video");
    expect(picker).toHaveAttribute("data-value", "veo");
  });

  it("asks a shot with no mode for a reference model, with no still needed", async () => {
    const shot = seedShot({
      clip_model: { id: "kling", provider: "fal", name: "Kling" }
    });
    renderCard(shot);

    await openMenuItem("Render clip…");

    expect(screen.getByTestId("video-model-select")).toHaveAttribute(
      "data-task",
      "reference_to_video"
    );
    expect(screen.queryByText(/Render a still first/)).toBeNull();
  });

  it("cannot start a clip for a keyframe-mode shot with no still to animate", async () => {
    const shot = seedShot({
      render_mode: "keyframe",
      clip_model: { id: "kling", provider: "fal", name: "Kling" }
    });
    renderCard(shot);

    await userEvent.click(screen.getByRole("button", { name: "Shot actions" }));
    expect(
      screen.getByRole("menuitem", { name: "Render clip…" })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("shows Stop generation and disables clip render in the menu while rendering", async () => {
    const shot = seedShot({ status: "clip_generating" });
    renderCard(shot);

    expect(
      screen.getByRole("button", { name: "Stop generation" })
    ).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Shot actions" }));

    expect(
      screen.getByRole("menuitem", { name: "Render clip…" })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("lets the creator toggle still and entity references when rendering a clip", async () => {
    mockEntities = [
      {
        id: "ent-1",
        name: "Marta",
        reference_images: [{ type: "image", asset_id: "ent-asset-1" }]
      }
    ];
    const shot = seedShot({
      status: "keyframe_ready",
      render_mode: "keyframe",
      keyframe: { type: "image", uri: "asset://img-1", asset_id: "img-1" },
      clip_model: { id: "refvid", provider: "fal", name: "RefVid" }
    });
    useStoryboardStore.getState().setEntityIds(BOARD, ["ent-1"]);
    renderCard(shot);

    await userEvent.click(screen.getByRole("button", { name: "Render clip" }));
    // Starts in image_to_video with the still selected.
    expect(screen.getByTestId("video-model-select")).toHaveAttribute(
      "data-task",
      "image_to_video"
    );
    expect(screen.getByTestId("shot-render-still")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByTestId("shot-render-entity-ent-1")).toHaveAttribute(
      "aria-pressed",
      "false"
    );

    // Turning on the entity switches to reference_to_video with still + entity.
    await userEvent.click(screen.getByTestId("shot-render-entity-ent-1"));
    expect(screen.getByTestId("video-model-select")).toHaveAttribute(
      "data-task",
      "reference_to_video"
    );
    await userEvent.click(screen.getByRole("button", { name: /^Render clip/ }));

    expect(mockGenerateClip).toHaveBeenCalledWith(
      BOARD,
      shot,
      expect.objectContaining({ id: "refvid", provider: "fal" }),
      undefined,
      {
        resolution: "1080p",
        inputOverride: {
          mode: "references",
          assetIds: ["img-1", "ent-asset-1"]
        }
      }
    );
  });

  it("switches to text_to_video when the still and all references are turned off", async () => {
    const shot = seedShot({
      status: "keyframe_ready",
      render_mode: "keyframe",
      keyframe: { type: "image", uri: "asset://img-1", asset_id: "img-1" },
      clip_model: { id: "veo", provider: "gemini", name: "Veo" }
    });
    renderCard(shot);

    await userEvent.click(screen.getByRole("button", { name: "Render clip" }));
    await userEvent.click(screen.getByTestId("shot-render-still"));

    expect(screen.getByTestId("video-model-select")).toHaveAttribute(
      "data-task",
      "text_to_video"
    );
    await userEvent.click(screen.getByRole("button", { name: /^Render clip/ }));

    expect(mockGenerateClip).toHaveBeenCalledWith(
      BOARD,
      shot,
      expect.objectContaining({ id: "veo", provider: "gemini" }),
      undefined,
      {
        resolution: "1080p",
        inputOverride: { mode: "none" }
      }
    );
  });
});

describe("ShotRenderDialog with a linked blockout", () => {
  const renderBlockout = (durationMs: number) => {
    const shot = seedShot({
      clip_model: { id: "refvid", provider: "fal", name: "RefVid" }
    });
    render(
      <ThemeProvider theme={mockTheme}>
        <ShotRenderDialog
          boardId={BOARD}
          shot={shot}
          step="clip"
          onClose={() => undefined}
          blockout={{
            cameraMove: "The camera pushes in.",
            durationMs,
            // SAFETY: the dialog reads only kind and cameraMove from the prepared blockout.
            prepare: async () => ({ kind: "prompt", cameraMove: "The camera pushes in." }) as never
          }}
        />
      </ThemeProvider>
    );
  };

  it("warns when the reference runs longer than the model's longest take", () => {
    mockMediaOptions.durations = [5, 8];
    renderBlockout(12000);
    expect(screen.getByTestId("shot-render-blockout-too-long")).toHaveTextContent("12.0");
  });

  it("stays quiet when the reference fits", () => {
    mockMediaOptions.durations = [5, 8];
    renderBlockout(6000);
    expect(screen.queryByTestId("shot-render-blockout-too-long")).toBeNull();
  });
});
