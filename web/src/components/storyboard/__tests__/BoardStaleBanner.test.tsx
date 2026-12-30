/**
 * E1 criterion 7 and PRD D12.
 *
 * The banner must render *nothing* on a board with nothing stale — asserted as
 * a null root, not as "no text found", because an empty div would pass the
 * latter and still shift the toolbar. And a style change must never spend: the
 * only thing that enqueues a render here is the creator's click, and it
 * enqueues stills only.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type {
  ClipVersion,
  KeyframeVersion,
  RenderInputs,
  Shot
} from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

const mockGenerateKeyframe = jest.fn().mockResolvedValue(undefined);
const mockGenerateClip = jest.fn().mockResolvedValue(undefined);

jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [] })
}));

// The confirmation prices clips at each shot's effective duration, which
// reads the linked script. This suite mounts no query client.
jest.mock("../../../trpc/client", () => ({
  trpc: {
    scripts: {
      get: { useQuery: () => ({ data: undefined }) }
    }
  },
  trpcClient: {}
}));

jest.mock("../../../editor_host/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({
    generateKeyframe: mockGenerateKeyframe,
    generateClip: mockGenerateClip,
    generateRevisedClip: jest.fn()
  })
}));

import BoardStaleBanner, { staleBannerMessage } from "../../../editor_host/storyboard/BoardStaleBanner";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";

const BOARD = "board-stale";

/** A record that cannot match what the shot would compose now. */
const outdated = (kind: RenderInputs["kind"]): RenderInputs => ({
  kind,
  prompt_hash: "hash-from-the-old-style",
  model: "",
  aspect_ratio: "16:9",
  style_entity_id: null,
  recorded_at: "2026-01-01T00:00:00.000Z"
});

/** A still that was rendered from inputs the shot no longer has. */
const staleKeyframe = (assetId: string): KeyframeVersion => ({
  type: "image",
  uri: `asset://${assetId}`,
  asset_id: assetId,
  render_inputs: outdated("keyframe")
});

/** A clip in the same position. */
const staleClip = (assetId: string): ClipVersion => ({
  type: "video",
  uri: `asset://${assetId}`,
  asset_id: assetId,
  render_inputs: outdated("clip")
});

const shot = (id: string, index: number): Shot => ({
  type: "shot",
  id,
  index,
  action: `shot ${index}`,
  render_mode: "direct",
  status: "keyframe_ready"
});

const seedBoard = (): void => {
  useStoryboardStore.setState({ boards: {}, history: {}, serverRevisions: {} });
  useStoryboardStore.getState().ensureBoard(BOARD);
};

const addShot = (id: string, index: number): void => {
  useStoryboardStore.getState().upsertShot(BOARD, shot(id, index));
};

const renderBanner = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <BoardStaleBanner boardId={BOARD} />
    </ThemeProvider>
  );

beforeEach(() => {
  mockGenerateKeyframe.mockClear();
  mockGenerateClip.mockClear();
  seedBoard();
});

describe("staleBannerMessage", () => {
  it("is null with nothing stale", () => {
    expect(staleBannerMessage(0, 0)).toBeNull();
  });

  it("counts stills and clips separately and names the changed input", () => {
    expect(staleBannerMessage(1, 0, ["action or prompt"])).toBe(
      "Inputs changed (action or prompt). 1 still is stale."
    );
    expect(staleBannerMessage(0, 2, ["model"])).toBe(
      "Inputs changed (model). 2 clips are stale."
    );
    expect(staleBannerMessage(3, 1, ["style", "aspect ratio"])).toBe(
      "Inputs changed (style and aspect ratio). 3 stills and 1 clip are stale."
    );
  });
});

describe("BoardStaleBanner", () => {
  it("renders nothing at all when no version is stale (criterion 7)", () => {
    addShot("s-fresh", 0);
    useStoryboardStore
      .getState()
      .setShotKeyframe(BOARD, "s-fresh", {
        type: "image",
        uri: "asset://a-fresh",
        asset_id: "a-fresh"
      });

    const { container } = renderBanner();

    expect(container.firstChild).toBeNull();
  });

  it("counts the stale stills and clips", () => {
    addShot("s-stale-still", 0);
    addShot("s-stale-clip", 1);
    const store = useStoryboardStore.getState();
    store.setShotKeyframe(BOARD, "s-stale-still", staleKeyframe("a-1"));
    store.setShotClip(BOARD, "s-stale-clip", staleClip("a-2"));

    renderBanner();

    expect(
      screen.getByText(
        "Inputs changed (action or prompt). 1 still and 1 clip are stale."
      )
    ).toBeInTheDocument();
  });

  it("enqueues nothing until the creator clicks, then only stale stills (D12)", async () => {
    addShot("s-stale-still", 0);
    addShot("s-fresh-still", 1);
    addShot("s-stale-clip", 2);
    const store = useStoryboardStore.getState();
    store.setShotKeyframe(BOARD, "s-stale-still", staleKeyframe("a-1"));
    store.setShotKeyframe(BOARD, "s-fresh-still", {
      type: "image",
      uri: "asset://a-2",
      asset_id: "a-2"
    });
    store.setShotClip(BOARD, "s-stale-clip", staleClip("a-3"));

    renderBanner();
    // Mounting the banner is what a style change does. It must not spend.
    expect(mockGenerateKeyframe).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "Regenerate stale stills" })
    );
    // The click asks first: the re-render spends, so it shows what it costs.
    expect(mockGenerateKeyframe).not.toHaveBeenCalled();
    expect(
      screen.getByText("Regenerate 1 stale still?")
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Regenerate" }));

    expect(mockGenerateKeyframe).toHaveBeenCalledTimes(1);
    expect(mockGenerateKeyframe).toHaveBeenCalledWith(
      BOARD,
      expect.objectContaining({ id: "s-stale-still" })
    );
    // Clips stay stale until `Render clips`.
    expect(mockGenerateClip).not.toHaveBeenCalled();
  });

  it("regenerates only stale clips with a separate action", async () => {
    addShot("s-stale-clip", 0);
    useStoryboardStore
      .getState()
      .setShotClip(BOARD, "s-stale-clip", staleClip("a-1"));

    renderBanner();

    expect(
      screen.getByText(
        "Inputs changed (action or prompt). 1 clip is stale."
      )
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Regenerate stale clips" })
    );
    await userEvent.click(screen.getByRole("button", { name: "Regenerate" }));
    expect(mockGenerateClip).toHaveBeenCalledTimes(1);
    expect(mockGenerateClip).toHaveBeenCalledWith(
      BOARD,
      expect.objectContaining({ id: "s-stale-clip" })
    );
    expect(mockGenerateKeyframe).not.toHaveBeenCalled();
  });

  it("spends nothing when the confirmation is cancelled", async () => {
    addShot("s-stale-still", 0);
    useStoryboardStore
      .getState()
      .setShotKeyframe(BOARD, "s-stale-still", staleKeyframe("a-1"));

    renderBanner();
    await userEvent.click(
      screen.getByRole("button", { name: "Regenerate stale stills" })
    );
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(mockGenerateKeyframe).not.toHaveBeenCalled();
  });

  it("hides on dismiss until what is stale changes", async () => {
    addShot("s-stale-still", 0);
    addShot("s-stale-clip", 1);
    const store = useStoryboardStore.getState();
    store.setShotKeyframe(BOARD, "s-stale-still", staleKeyframe("a-1"));

    const { container } = renderBanner();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(container.firstChild).toBeNull();

    act(() => {
      store.setShotClip(BOARD, "s-stale-clip", staleClip("a-2"));
    });
    expect(
      screen.getByText(
        "Inputs changed (action or prompt). 1 still and 1 clip are stale."
      )
    ).toBeInTheDocument();
  });
});
