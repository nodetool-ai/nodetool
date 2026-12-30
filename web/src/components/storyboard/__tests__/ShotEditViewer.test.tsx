/**
 * Criterion 15 for the two edits the dialog's viewer offers: flipping a still
 * and handing one to the image editor each *add* a take. Neither may replace
 * the version it started from — a mirrored frame the creator does not like has
 * to leave the original there to go back to.
 *
 * The canvas work itself is `shotImageEdits`, mocked here: what matters is
 * which store write the result lands through.
 */
import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import type { ImageRef, Shot } from "@nodetool-ai/protocol";
import mockTheme from "../../../__mocks__/themeMock";

jest.mock("../../../hooks/useResolvedMediaUri");

const flippedFile = new File(["flipped"], "flipped.png", {
  type: "image/png"
});
const copiedFile = new File(["copy"], "copy.png", { type: "image/png" });
const flippedStillMock = jest.fn(
  async (_url: string, _name: string) => flippedFile
);
const copiedStillMock = jest.fn(
  async (_url: string, _name: string) => copiedFile
);
jest.mock("../../../editor_host/storyboard/shotImageEdits", () => ({
  flippedStill: (url: string, name: string) => flippedStillMock(url, name),
  copiedStill: (url: string, name: string) => copiedStillMock(url, name)
}));

type UploadCall = {
  file: File;
  onCompleted?: (asset: { id: string }) => void;
  onFailed?: (error: string) => void;
};
const uploadAssetMock = jest.fn<void, [UploadCall]>();
jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: (selector: (state: unknown) => unknown) =>
    selector({ uploadAsset: uploadAssetMock })
}));

import ShotEditViewer from "../../../editor_host/storyboard/ShotEditViewer";
import { useStoryboardStore } from "../../../editor_host/storyboard/StoryboardStore";
import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { useStoryboardGenerationStore } from "../../../editor_host/storyboard/StoryboardGenerationStore";

const BOARD = "board-viewer";

const image = (id: string): ImageRef => ({
  type: "image",
  uri: `asset://${id}`,
  asset_id: id
});

const seedShot = (overrides: Partial<Shot> = {}): Shot => {
  const shot: Shot = {
    type: "shot",
    id: "shot-1",
    index: 0,
    action: "A lighthouse at dusk",
    status: "keyframe_ready",
    keyframe: image("still-1"),
    keyframe_versions: [image("still-1")],
    ...overrides
  };
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.upsertShot(BOARD, shot);
  return shot;
};

const storedShot = (): Shot => {
  const found = useStoryboardStore
    .getState()
    .boards[BOARD]?.shots.find((s) => s.id === "shot-1");
  if (!found) {
    throw new Error("the shot is not on the board");
  }
  return found;
};

/** Re-render with whatever the store now holds, as the dialog does. */
const renderViewer = (shot: Shot) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <ShotEditViewer boardId={BOARD} shot={shot} />
    </ThemeProvider>
  );

beforeEach(() => {
  uploadAssetMock.mockReset();
  flippedStillMock.mockClear();
  copiedStillMock.mockClear();
  useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
});

afterEach(() => {
  useStoryboardStore.getState().removeBoard(BOARD);
  useStoryboardGenerationStore.setState({ shotJobs: {}, jobToShot: {} });
});

describe("ShotEditViewer keyboard", () => {
  // PRD § 7.5: `←`/`→` step versions. They live here, not in the dialog shell,
  // because the pager index and the still/clip toggle are this component's
  // state — a copy in the shell would be a second source of truth.
  it("previews with arrows only when the viewer stage owns the interaction", async () => {
    renderViewer(
      seedShot({
        keyframe: image("still-1"),
        keyframe_versions: [image("still-1"), image("still-2")]
      })
    );

    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 1 of 2");
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 1 of 2");
    expect(storedShot().keyframe?.asset_id).toBe("still-1");

    screen.getByTestId("shot-edit-stage").focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 2 of 2");
    expect(storedShot().keyframe?.asset_id).toBe("still-1");

    await userEvent.click(
      screen.getByRole("button", { name: "Stage actions" })
    );
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Set as current" })
    );
    expect(storedShot().keyframe?.asset_id).toBe("still-2");
  });

  it("respects an arrow event another control already handled", () => {
    renderViewer(
      seedShot({
        keyframe: image("still-1"),
        keyframe_versions: [image("still-1"), image("still-2")]
      })
    );
    const stage = screen.getByTestId("shot-edit-stage");
    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true
    });
    event.preventDefault();
    stage.dispatchEvent(event);

    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 1 of 2");
  });

  it("leaves the arrows alone on a read-only board", async () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <ShotEditViewer
          boardId={BOARD}
          shot={seedShot({
            keyframe: image("still-1"),
            keyframe_versions: [image("still-1"), image("still-2")]
          })}
          readOnly
        />
      </ThemeProvider>
    );

    await userEvent.keyboard("{ArrowRight}");
    expect(storedShot().keyframe?.asset_id).toBe("still-1");
  });
});

describe("ShotEditViewer versions (criterion 15)", () => {
  it("pages the takes and says where in the run it is", () => {
    renderViewer(
      seedShot({
        keyframe: image("still-2"),
        keyframe_versions: [image("still-1"), image("still-2")]
      })
    );
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 2 of 2");
    expect(screen.getByText("Current Still · Take 2")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Still preview for shot 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next version" })).toBeDisabled();
  });

  it("previews the previous take without changing current media", async () => {
    renderViewer(
      seedShot({
        keyframe: image("still-2"),
        keyframe_versions: [image("still-1"), image("still-2")]
      })
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Previous version" })
    );
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 1 of 2");
    expect(storedShot().keyframe?.asset_id).toBe("still-2");
  });

  it("pages the takes with a finger swipe on the unzoomed stage", () => {
    // jsdom has no PointerEvent, so fireEvent would drop pointerType.
    class FakePointerEvent extends MouseEvent {
      pointerType: string;
      constructor(type: string, props: PointerEventInit = {}) {
        super(type, props);
        this.pointerType = props.pointerType ?? "mouse";
      }
    }
    const original = window.PointerEvent;
    // SAFETY: FakePointerEvent implements the pointer fields the viewer reads.
    window.PointerEvent = FakePointerEvent as unknown as typeof PointerEvent;
    renderViewer(
      seedShot({
        keyframe: image("still-2"),
        keyframe_versions: [image("still-1"), image("still-2")]
      })
    );
    const stage = screen.getByTestId("shot-edit-stage");
    const swipe = (fromX: number, toX: number, toY = 100) => {
      fireEvent.pointerDown(stage, {
        button: 0,
        pointerType: "touch",
        clientX: fromX,
        clientY: 100
      });
      fireEvent.pointerUp(stage, {
        pointerType: "touch",
        clientX: toX,
        clientY: toY
      });
    };

    swipe(100, 300);
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 1 of 2");
    // Mostly vertical: a scroll, not a swipe.
    swipe(300, 250, 400);
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 1 of 2");
    swipe(300, 100);
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 2 of 2");
    expect(storedShot().keyframe?.asset_id).toBe("still-2");
    window.PointerEvent = original;
  });

  it("shows a still made current outside the viewer, such as in the takes gallery", () => {
    const { rerender } = renderViewer(
      seedShot({
        keyframe: image("still-1"),
        keyframe_versions: [image("still-1"), image("still-2"), image("still-3")]
      })
    );
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 1 of 3");
    act(() => {
      useStoryboardStore.getState().acceptKeyframeVersion(BOARD, "shot-1", 2);
    });
    rerender(
      <ThemeProvider theme={mockTheme}>
        <ShotEditViewer boardId={BOARD} shot={storedShot()} />
      </ThemeProvider>
    );
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 3 of 3");
    expect(screen.getByText("Current Still · Take 3")).toBeInTheDocument();
  });

  it("shows a take that lands while open, without making it current", () => {
    const { rerender } = renderViewer(seedShot());
    act(() => {
      useStoryboardStore
        .getState()
        .appendShotKeyframeVersion(BOARD, "shot-1", image("still-edit"));
    });
    rerender(
      <ThemeProvider theme={mockTheme}>
        <ShotEditViewer boardId={BOARD} shot={storedShot()} />
      </ThemeProvider>
    );
    expect(screen.getByTestId("shot-version-pager")).toHaveTextContent("Version 2 of 2");
    expect(
      screen.getByText("Previewing Still take 2 · Current take 1")
    ).toBeInTheDocument();
    expect(storedShot().keyframe?.asset_id).toBe("still-1");
  });

  it("hides the version pager, current-take caption, and pan arrows for a single version at 100% zoom", () => {
    renderViewer(seedShot());

    expect(screen.queryByTestId("shot-version-pager")).not.toBeInTheDocument();
    expect(screen.queryByText(/Current Still/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Pan right" })
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("shot-stage-zoom-trigger")).toHaveTextContent(
      "100%"
    );
  });

  it("makes the flip the current still and keeps the still it mirrored", async () => {
    renderViewer(seedShot());

    await userEvent.click(
      screen.getByRole("button", { name: "Stage actions" })
    );
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Flip image" })
    );
    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalled());
    expect(flippedStillMock).toHaveBeenCalledWith(
      "https://assets.test/still-1",
      expect.stringContaining("flipped")
    );

    uploadAssetMock.mock.calls[0][0].onCompleted?.({ id: "still-2" });

    const shot = storedShot();
    expect(shot.keyframe_versions?.map((v) => v.asset_id)).toEqual([
      "still-1",
      "still-2"
    ]);
    expect(shot.keyframe?.asset_id).toBe("still-2");
  });

  it("opens the image editor on a copy, so the edit lands as a new take", async () => {
    renderViewer(seedShot());

    await userEvent.click(
      screen.getByRole("button", { name: "Stage actions" })
    );
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Open editor" })
    );
    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalled());
    expect(copiedStillMock).toHaveBeenCalledWith(
      "https://assets.test/still-1",
      expect.stringContaining("edit")
    );

    uploadAssetMock.mock.calls[0][0].onCompleted?.({ id: "still-2" });

    const shot = storedShot();
    expect(shot.keyframe_versions?.map((v) => v.asset_id)).toEqual([
      "still-1",
      "still-2"
    ]);
    const tabs = useWorkspaceTabsStore.getState().tabs;
    expect(tabs.some((t) => t.type === "image" && t.ref === "still-2")).toBe(
      true
    );
  });

  it("offers no edits on a read-only board", () => {
    render(
      <ThemeProvider theme={mockTheme}>
        <ShotEditViewer boardId={BOARD} shot={seedShot()} readOnly />
      </ThemeProvider>
    );
    expect(
      screen.queryByRole("button", { name: "Stage actions" })
    ).not.toBeInTheDocument();
  });

  it("shows pan controls only once zoomed above 100%", async () => {
    renderViewer(seedShot());

    const transform = screen.getByTestId("shot-edit-media-transform");
    expect(transform).toHaveStyle({
      transform: "translate(0px, 0px) scale(1)"
    });
    expect(
      screen.queryByRole("button", { name: "Pan right" })
    ).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId("shot-stage-zoom-trigger"));
    await userEvent.click(screen.getByRole("button", { name: /Zoom in/i }));
    await userEvent.keyboard("{Escape}");

    await userEvent.click(screen.getByRole("button", { name: "Pan right" }));
    await userEvent.click(screen.getByRole("button", { name: "Pan down" }));
    expect(transform.style.transform).not.toContain("translate(0px, 0px)");

    expect(screen.getByRole("button", { name: "Pan up" })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Pan left" })
    ).toBeInTheDocument();
  });

  it("does not open the image editor when its leave guard refuses", async () => {
    const onBeforeImageEditor = jest.fn(async () => false);
    render(
      <ThemeProvider theme={mockTheme}>
        <ShotEditViewer
          boardId={BOARD}
          shot={seedShot()}
          onBeforeImageEditor={onBeforeImageEditor}
        />
      </ThemeProvider>
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Stage actions" })
    );
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Open editor" })
    );
    expect(onBeforeImageEditor).toHaveBeenCalled();
    expect(copiedStillMock).not.toHaveBeenCalled();
    expect(uploadAssetMock).not.toHaveBeenCalled();
  });
});

describe("ShotEditViewer generation overlay", () => {
  it("covers the stage while the shot's still job runs", () => {
    useStoryboardGenerationStore.setState({
      shotJobs: {
        "shot-1": {
          shotId: "shot-1",
          boardId: BOARD,
          jobId: "job-1",
          kind: "keyframe",
          status: "running"
        }
      },
      jobToShot: { "job-1": "shot-1" }
    });
    renderViewer(seedShot());
    expect(screen.getByTestId("shot-edit-generating")).toBeInTheDocument();
    expect(screen.getByTestId("shot-edit-stage")).toHaveAttribute(
      "aria-busy",
      "true"
    );
  });

  it("covers the stage while the shot renders", () => {
    renderViewer(seedShot({ status: "keyframe_generating" }));
    expect(screen.getByTestId("shot-edit-generating")).toBeInTheDocument();
  });

  it("shows the still bare once nothing runs", () => {
    renderViewer(seedShot());
    expect(screen.queryByTestId("shot-edit-generating")).toBeNull();
    expect(screen.getByTestId("shot-edit-stage")).not.toHaveAttribute(
      "aria-busy"
    );
  });
});
