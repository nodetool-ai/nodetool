import { ThemeRoot } from "@nodetool-ai/ui";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Shot, ShotStatus } from "@nodetool-ai/protocol";

// Media sources resolve through TanStack Query; these suites render no
// QueryClientProvider, so use the manual mock (resolution itself is covered
// by hooks/__tests__/useResolvedMediaUri.test.tsx).
jest.mock("../../../hooks/useResolvedMediaUri");

// The gallery resolves the board's asset records the same way; same reason.
jest.mock("../../../hooks/assets/useAssetsForLocators");

// The fullscreen viewer is the asset explorer's, which pulls in routing and
// server state; stub it and assert what the card hands it.
jest.mock("../../assets/AssetViewer", () => ({
  __esModule: true,
  default: ({ url, contentType }: { url: string; contentType: string }) => (
    <div data-testid="asset-viewer">{`${contentType}:${url}`}</div>
  )
}));

// The card reads the board only to time a shot against the linked script.
jest.mock("../../../editor_host/storyboard/StoryboardStore", () => {
  const actual = jest.requireActual(
    "../../../editor_host/storyboard/StoryboardStore"
  );
  return {
    ...actual,
    useStoryboardStore: <T,>(selector: (s: unknown) => T) =>
      selector({ boards: { "board-1": { screenplay: null, shots: [] } } })
  };
});

jest.mock("../../../trpc/client", () => ({
  trpc: {
    scripts: {
      get: { useQuery: () => ({ data: undefined }) }
    }
  },
  trpcClient: {}
}));

// The card's cast chips read the entity library; the actions the card offers
// are covered in ShotCardActions.test.tsx, so here it is simply empty.
jest.mock("../../../editor_host/storyboard/ShotRenderDialog", () => ({
  __esModule: true,
  default: ({ step }: { step: string }) => (
    <div data-testid="shot-render-dialog" data-step={step} />
  )
}));
jest.mock("../../../serverState/useEntities", () => ({
  useEntities: () => ({ data: [] })
}));

jest.mock("../../../serverState/useAssetUpload", () => ({
  useAssetUpload: (selector: (state: unknown) => unknown) =>
    selector({ uploadAsset: jest.fn() })
}));

const generateKeyframeMock = jest.fn(async () => undefined);
const generateClipMock = jest.fn(async () => undefined);
const generateRevisedClipMock = jest.fn(async () => undefined);
const retryFailedRequestMock = jest.fn(async () => undefined);
jest.mock("../../../editor_host/storyboard/useGenerateShot", () => ({
  useGenerateShot: () => ({
    generateKeyframe: generateKeyframeMock,
    generateClip: generateClipMock,
    generateRevisedClip: generateRevisedClipMock,
    retryFailedRequest: retryFailedRequestMock
  })
}));

import ShotCard from "../../../editor_host/storyboard/ShotCard";
import { useStoryboardGenerationStore } from "../../../editor_host/storyboard/StoryboardGenerationStore";
import { useStoryboardViewStore } from "../../../editor_host/storyboard/StoryboardViewStore";

// The manual mock the card sees: reaching it by its own path would hand this
// suite a second copy, whose state the card never reads.
const { mockAssetWithoutThumbnail, resetMockAssetContentTypes } =
  // SAFETY: the manual mock replaces the module, and its declared shape is the mock file's own exports.
  jest.requireMock(
    "../../../hooks/useResolvedMediaUri"
  ) as typeof import("../../../hooks/__mocks__/useResolvedMediaUri");

const makeShot = (overrides: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id: "shot-1",
  index: 0,
  slug: "Opening",
  action: "A lighthouse at dusk",
  status: "planned",
  ...overrides
});

const renderCard = (
  shot: Shot,
  props: Partial<React.ComponentProps<typeof ShotCard>> = {}
) =>
  render(
    <ThemeRoot>
      <ShotCard boardId="board-1" shot={shot} {...props} />
    </ThemeRoot>
  );

describe("ShotCard retry", () => {
  beforeEach(() => {
    generateKeyframeMock.mockClear();
    generateClipMock.mockClear();
    generateRevisedClipMock.mockClear();
    retryFailedRequestMock.mockClear();
    act(() => useStoryboardGenerationStore.setState({ shotJobs: {} }));
  });

  it("re-runs the failed step from the card without selecting it", async () => {
    const onSelect = jest.fn();
    const shot = makeShot({ status: "failed" });
    act(() => {
      useStoryboardGenerationStore.setState({
        shotJobs: {
          [shot.id]: {
            shotId: shot.id,
            boardId: "board-1",
            jobId: "job-1",
            kind: "clip",
            status: "failed",
            errorMessage: "Provider rejected the request"
          }
        }
      });
    });
    renderCard(shot, { onSelect });

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retryFailedRequestMock).toHaveBeenCalledWith("job-1");
    expect(generateClipMock).not.toHaveBeenCalled();
    expect(generateKeyframeMock).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("asks for the still model on Generate still", async () => {
    renderCard(makeShot({ status: "planned" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Generate still" })
    );
    expect(screen.getByTestId("shot-render-dialog")).toHaveAttribute(
      "data-step",
      "still"
    );
    expect(generateKeyframeMock).not.toHaveBeenCalled();
  });

  it("renders a single clip from the hover toolbar once a still exists", async () => {
    renderCard(
      makeShot({
        status: "keyframe_ready",
        keyframe: { type: "image", uri: "asset://still-1", asset_id: "still-1" }
      })
    );
    await userEvent.click(screen.getByRole("button", { name: "Render clip" }));
    expect(screen.getByTestId("shot-render-dialog")).toHaveAttribute(
      "data-step",
      "clip"
    );
  });

  it("disables a keyframe-mode shot's clip action in the menu until it has a still", async () => {
    renderCard(makeShot({ status: "planned", render_mode: "keyframe" }));
    await userEvent.click(screen.getByRole("button", { name: "Shot actions" }));
    expect(
      screen.getByRole("menuitem", { name: "Render clip…" })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("enables a default-mode shot's clip action in the menu without a still", async () => {
    renderCard(makeShot({ status: "planned" }));
    await userEvent.click(screen.getByRole("button", { name: "Shot actions" }));
    expect(
      screen.getByRole("menuitem", { name: "Render clip…" })
    ).not.toHaveAttribute("aria-disabled", "true");
  });

  it("retries the still when no job state says which step failed", async () => {
    const shot = makeShot({ status: "failed" });
    renderCard(shot);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(generateKeyframeMock).toHaveBeenCalledWith("board-1", shot);
  });

  it("retries a failed revise with its captured instruction and model", async () => {
    const shot = makeShot({
      status: "rendered",
      clip: { type: "video", uri: "asset://clip-1", asset_id: "clip-1" }
    });
    const mediaEdit = {
      action: "video_edit" as const,
      modelTask: "video_to_video" as const,
      requestId: "request-1",
      instruction: "remove the fog",
      provider: "captured-provider",
      model: "captured-model",
      sourceContext: {
        sequenceId: "board-1",
        clipId: shot.id,
        sourceAssetId: "clip-1",
        sourceStartMs: 0,
        sourceEndMs: 5_000,
        timelineStartMs: 0,
        timelineDurationMs: 5_000,
        speedMultiplier: 1
      }
    };
    act(() => {
      useStoryboardGenerationStore.setState({
        shotJobs: {
          [shot.id]: {
            shotId: shot.id,
            boardId: "board-1",
            jobId: "unstarted:shot-1",
            kind: "clip",
            status: "failed",
            errorMessage: "socket closed",
            mediaEdit
          }
        }
      });
    });
    renderCard(shot);

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retryFailedRequestMock).toHaveBeenCalledWith("unstarted:shot-1");
    expect(generateRevisedClipMock).not.toHaveBeenCalled();
    expect(generateClipMock).not.toHaveBeenCalled();
  });

  it("offers no retry on a read-only board", () => {
    renderCard(makeShot({ status: "failed" }), { readOnly: true });
    expect(
      screen.queryByRole("button", { name: "Retry" })
    ).not.toBeInTheDocument();
  });
});

describe("ShotCard drag to reorder", () => {
  it("reports drag start, hover and drop by shot id when draggable", () => {
    const onDragStart = jest.fn();
    const onDragEnter = jest.fn();
    const onDrop = jest.fn();
    renderCard(makeShot(), {
      onSelect: jest.fn(),
      draggable: true,
      onDragStart,
      onDragEnter,
      onDrop
    });
    const card = screen.getByRole("button", { name: "1. Opening" });
    expect(card).toHaveAttribute("draggable", "true");

    const dataTransfer = {
      setData: jest.fn(),
      effectAllowed: "",
      dropEffect: ""
    };
    fireEvent.dragStart(card, { dataTransfer });
    fireEvent.dragEnter(card, { dataTransfer });
    fireEvent.dragOver(card, { dataTransfer });
    fireEvent.drop(card, { dataTransfer });

    expect(onDragStart).toHaveBeenCalledWith("shot-1");
    expect(onDragEnter).toHaveBeenCalledWith("shot-1");
    expect(onDrop).toHaveBeenCalledWith("shot-1");
    expect(dataTransfer.dropEffect).toBe("move");
  });

  it("is not draggable by default", () => {
    renderCard(makeShot(), { onSelect: jest.fn() });
    expect(
      screen.getByRole("button", { name: "1. Opening" })
    ).not.toHaveAttribute("draggable");
  });

  it("marks the card a drop target", () => {
    renderCard(makeShot(), { onSelect: jest.fn(), dropTarget: true });
    expect(screen.getByRole("button", { name: "1. Opening" })).toHaveAttribute(
      "data-drop-target",
      "true"
    );
  });
});

describe("ShotCard", () => {
  it("shows compact scene/shot context and the planned action", () => {
    renderCard(makeShot({ index: 4, duration_seconds: 3 }), {
      caption: "Scene 2 | Shot 3"
    });
    expect(screen.getByText("Scene 2 | Shot 3")).toBeInTheDocument();
    expect(screen.getByText("A lighthouse at dusk")).toBeInTheDocument();
  });

  it("shows the duration next to the shot number", () => {
    renderCard(makeShot(), {
      caption: "Scene 1 | Shot 1",
      durationSeconds: 75
    });
    expect(screen.getByTestId("shot-card-duration")).toHaveTextContent(
      "1m 15s"
    );
    expect(screen.getByLabelText("75 seconds")).toBeInTheDocument();
  });

  it("shows no duration when the board has none for the shot", () => {
    renderCard(makeShot(), { caption: "Scene 1 | Shot 1" });
    expect(screen.queryByTestId("shot-card-duration")).not.toBeInTheDocument();
  });

  it("shows why the last render failed", () => {
    // Seed the job state directly: this suite mocks the storyboard store, so
    // the action that would write it has nothing to write to.
    act(() =>
      useStoryboardGenerationStore.setState({
        shotJobs: {
          "shot-1": {
            shotId: "shot-1",
            boardId: "board-1",
            jobId: "req-1",
            kind: "keyframe",
            status: "failed",
            errorMessage: "Out of credits"
          }
        }
      })
    );
    renderCard(makeShot({ status: "failed" }));
    expect(screen.getByTestId("shot-render-error")).toHaveTextContent(
      "Out of credits"
    );
    act(() => useStoryboardGenerationStore.setState({ shotJobs: {} }));
  });

  it("shows the reason saved on the shot when the job state is gone", () => {
    // A reload drops the job state; the board document still has the reason.
    renderCard(
      makeShot({ status: "failed", failure_reason: "No video model chosen" })
    );
    expect(screen.getByTestId("shot-render-error")).toHaveTextContent(
      "No video model chosen"
    );
  });

  it("falls back to a generic reason when the job state is gone", () => {
    renderCard(makeShot({ status: "failed" }));
    expect(screen.getByTestId("shot-render-error")).toHaveTextContent(
      "The render failed. Try again."
    );
  });
});

describe("ShotCard status pill", () => {
  const pill = () => screen.getByTestId("shot-status-pill");

  it("omits the status pill for an unrendered planned shot", () => {
    renderCard(makeShot());
    expect(screen.queryByTestId("shot-status-pill")).not.toBeInTheDocument();
  });

  it("omits the status pill for an idle still when no clip render was requested", () => {
    renderCard(
      makeShot({
        status: "keyframe_ready",
        keyframe: { type: "image", uri: "http://example.com/still.png" }
      })
    );
    expect(screen.queryByTestId("shot-status-pill")).not.toBeInTheDocument();
  });

  it("reads still · clip queued only while a clip job is actually queued or running", () => {
    act(() =>
      useStoryboardGenerationStore.setState({
        shotJobs: {
          "shot-1": {
            shotId: "shot-1",
            boardId: "board-1",
            jobId: "req-1",
            kind: "clip",
            status: "queued"
          }
        }
      })
    );
    renderCard(
      makeShot({
        status: "keyframe_ready",
        keyframe: { type: "image", uri: "http://example.com/still.png" }
      })
    );
    expect(pill()).toHaveTextContent("still · clip queued");
    act(() => useStoryboardGenerationStore.setState({ shotJobs: {} }));
  });

  it("says nothing once the clip is rendered", () => {
    renderCard(
      makeShot({
        status: "rendered",
        duration_seconds: 4,
        clip: { type: "video", uri: "http://example.com/clip.mp4" }
      })
    );
    expect(screen.queryByTestId("shot-status-pill")).not.toBeInTheDocument();
  });

  it("takes the render tone while a clip is in flight", () => {
    renderCard(makeShot({ status: "clip_generating" }));
    expect(pill()).toHaveTextContent("rendering clip");
    expect(pill()).toHaveAttribute("data-tone", "rendering");
  });

  it("takes the failed tone after a failed render", () => {
    renderCard(makeShot({ status: "failed" }));
    expect(pill()).toHaveAttribute("data-tone", "failed");
  });
});

describe("ShotCard selection", () => {
  it("selects the shot when the card is clicked", async () => {
    const onSelect = jest.fn();
    renderCard(makeShot(), { onSelect });

    await userEvent.click(screen.getByRole("button", { name: "1. Opening" }));
    expect(onSelect).toHaveBeenCalledWith("shot-1");
  });

  it("marks the selected card pressed", () => {
    renderCard(makeShot(), { onSelect: jest.fn(), selected: true });
    expect(screen.getByRole("button", { name: "1. Opening" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });
});

describe("ShotCard still", () => {
  const keyframe = {
    type: "image" as const,
    uri: "asset://img-9",
    asset_id: "img-9"
  };

  afterEach(() => resetMockAssetContentTypes());

  // A board holds dozens of cards a few hundred pixels wide, and a generated
  // still is 300 KB–1.2 MB. The card shows the server's 512px thumbnail; the
  // original is what fullscreen and download reach for (pinned above).
  it("shows the asset's thumbnail, not the stored still", () => {
    renderCard(makeShot({ status: "keyframe_ready", keyframe }));

    expect(screen.getByRole("img", { name: /Opening/ })).toHaveAttribute(
      "src",
      "https://assets.test/img-9_thumb.jpg"
    );
  });

  it("falls back to the still when the asset has no thumbnail", () => {
    mockAssetWithoutThumbnail("img-9");
    renderCard(makeShot({ status: "keyframe_ready", keyframe }));

    expect(screen.getByRole("img", { name: /Opening/ })).toHaveAttribute(
      "src",
      "https://assets.test/img-9"
    );
  });

  it("leaves the cards below the fold to the browser", () => {
    renderCard(makeShot({ status: "keyframe_ready", keyframe }));

    expect(screen.getByRole("img", { name: /Opening/ })).toHaveAttribute(
      "loading",
      "lazy"
    );
  });

  // A board whose ratio is not "W:H" (the fake Director's "fake") gave the
  // media box an invalid CSS aspect-ratio and so no height: every finished
  // still showed as an empty strip under its badge (UX study 4, D2).
  it.each([
    ["9:16", "9/16"],
    ["fake", "16/9"]
  ])("sizes the media box from the board ratio %s as %s", (ratio, css) => {
    renderCard(makeShot(), {
      // SAFETY: the invalid ratio "fake" is deliberate: it proves the card falls back to 16/9 for an unknown ratio.
      renderContext: { aspect_ratio: ratio } as React.ComponentProps<
        typeof ShotCard
      >["renderContext"]
    });

    // SAFETY: getByText found the label, whose parent is always an element.
    const box = screen.getByText("No still yet").parentElement as HTMLElement;
    expect(box).toHaveClass("nt-shot-card-media");
    if (ratio === "9:16") {
      expect(box.style.aspectRatio.replace(/ /g, "")).toBe(css);
    } else {
      expect(box.style.aspectRatio).toBe("");
      const shotCardCss = fs.readFileSync(
        path.resolve(__dirname, "../../../editor_host/storyboard/ShotCard.css"),
        "utf8"
      );
      expect(shotCardCss).toMatch(/\.nt-shot-card-media\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9;/);
    }
  });

  it("says so when the shot has no still", () => {
    renderCard(makeShot());

    expect(screen.getByText("No still yet")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
});

describe("ShotCard media viewer", () => {
  it("plays a rendered clip from its card without selecting the shot", async () => {
    const onSelect = jest.fn();
    const play = jest
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue(undefined);
    try {
      renderCard(
        makeShot({
          status: "rendered",
          clip: { type: "video", uri: "asset://vid-9", asset_id: "vid-9" }
        }),
        { onSelect }
      );

      await userEvent.click(screen.getByRole("button", { name: "Play clip" }));

      expect(play).toHaveBeenCalledTimes(1);
      expect(onSelect).not.toHaveBeenCalled();
    } finally {
      play.mockRestore();
    }
  });

  it("offers playback for a clip take before it is accepted", () => {
    renderCard(
      makeShot({
        status: "keyframe_ready",
        clip: null,
        clip_versions: [
          { type: "video", uri: "asset://vid-9", asset_id: "vid-9" }
        ]
      })
    );

    const play = screen.getByRole("button", { name: "Play clip" });
    // SAFETY: the matched .video-player element exists in the rendered card.
    const player = play.closest(".video-player") as HTMLElement;
    expect(play).toHaveClass("nt-video-player__prominent-play--hover");
    expect(player).toHaveClass("nt-video-player--hover-controls");
    expect(player).not.toHaveClass("nt-video-player--controls-visible");
    fireEvent.mouseEnter(player);
    expect(player).toHaveClass("nt-video-player--controls-visible");
  });

  it("does not play a take a one take replaced on a covered shot", () => {
    renderCard(
      makeShot({
        status: "rendered",
        clip: null,
        clip_versions: [
          { type: "video", uri: "asset://vid-9", asset_id: "vid-9" }
        ],
        covered_by: { shot_id: "owner", start_seconds: 2, end_seconds: 4 }
      })
    );

    expect(
      screen.queryByRole("button", { name: "Play clip" })
    ).not.toBeInTheDocument();
  });

  it("does not show a clip play action for an unrendered shot", () => {
    renderCard(makeShot());
    expect(
      screen.queryByRole("button", { name: "Play clip" })
    ).not.toBeInTheDocument();
  });

  it("opens the shot editor on double-click or Enter and plays on Space", async () => {
    const onSelect = jest.fn();
    const onEdit = jest.fn();
    const onPlay = jest.fn();
    renderCard(makeShot(), { onSelect, onEdit, onPlay });
    const card = screen.getByRole("button", { name: "1. Opening" });

    await userEvent.dblClick(card);
    expect(onEdit).toHaveBeenCalledWith("shot-1", "fields");

    onEdit.mockClear();
    card.focus();
    await userEvent.keyboard("{Enter}");
    expect(onEdit).toHaveBeenCalledWith("shot-1", "fields");

    await userEvent.keyboard(" ");
    expect(onPlay).toHaveBeenCalledWith("shot-1");
  });

  it("plays from the card menu without selecting the shot", async () => {
    const onSelect = jest.fn();
    const onPlay = jest.fn();
    renderCard(
      makeShot({
        status: "keyframe_ready",
        keyframe: { type: "image", uri: "asset://img-9", asset_id: "img-9" }
      }),
      { onSelect, onPlay }
    );

    await userEvent.click(screen.getByRole("button", { name: "Shot actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Play" }));
    expect(onPlay).toHaveBeenCalledWith("shot-1");
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByTestId("asset-viewer")).not.toBeInTheDocument();
  });
});

describe("ShotCard render state", () => {
  it("shows the shared gradient only while a still is rendering", () => {
    const { unmount } = renderCard(
      makeShot({ status: "keyframe_generating" })
    );
    expect(screen.getByTestId("still-render-gradient")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Rendering still…");
    unmount();

    const clip = renderCard(makeShot({ status: "clip_generating" }));
    expect(screen.queryByTestId("still-render-gradient")).not.toBeInTheDocument();
    clip.unmount();

    renderCard(makeShot({ status: "keyframe_ready" }));
    expect(screen.queryByTestId("still-render-gradient")).not.toBeInTheDocument();
  });

  it("marks the card as generating so the render border renders", () => {
    const statuses: ShotStatus[] = [
      "planned",
      "keyframe_generating",
      "clip_generating",
      "rendered"
    ];
    for (const status of statuses) {
      const { container, unmount } = renderCard(makeShot({ status }));
      // SAFETY: render() always mounts one root element.
      const card = container.firstElementChild as HTMLElement;
      expect(card?.getAttribute("data-generating")).toBe(
        status === "keyframe_generating" || status === "clip_generating"
          ? "true"
          : null
      );
      unmount();
    }
  });

  it("shows a progress bar only while a render is in flight", () => {
    const { unmount } = renderCard(makeShot({ status: "clip_generating" }));
    expect(screen.getAllByRole("progressbar").length).toBeGreaterThan(0);
    unmount();

    renderCard(makeShot());
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });
});

describe("ShotCard stills mode", () => {
  const renderedShot = makeShot({
    status: "rendered",
    keyframe: { type: "image", uri: "http://example.com/still.png" },
    clip: { type: "video", uri: "http://example.com/clip.mp4" }
  });

  afterEach(() => {
    act(() => useStoryboardViewStore.setState({ stillsOnly: false }));
  });

  it("shows the clip with a higher-specificity cover rule overriding VideoPlayer's contain default", () => {
    const { container } = renderCard(renderedShot);
    const video = container.querySelector("video");
    expect(video).toBeInTheDocument();
    expect(video?.closest(".video-player")).toBeInTheDocument();
    expect(video?.closest(".nt-shot-card-clip-wrapper")).toBeInTheDocument();
    const shotCardCss = fs.readFileSync(
      path.resolve(__dirname, "../../../editor_host/storyboard/ShotCard.css"),
      "utf8"
    );
    expect(shotCardCss).toMatch(
      /\.nt-shot-card-clip-wrapper\s+\.video-player\s+video\s*\{[^}]*object-fit:\s*cover;/
    );
  });

  it("shows the still instead of the clip in stills mode", () => {
    useStoryboardViewStore.setState({ stillsOnly: true });
    const { container } = renderCard(renderedShot);
    expect(container.querySelector("video")).not.toBeInTheDocument();
    expect(screen.getByRole("img")).toBeInTheDocument();
  });
});

describe("ShotCard scene clip generation", () => {
  const ownerJob = {
    shotId: "owner",
    boardId: "board-1",
    jobId: "job-scene",
    kind: "clip" as const,
    status: "running" as const,
    progress: 40,
    oneTake: {
      steps: [
        { shot_id: "owner", start_seconds: 0, end_seconds: 1 },
        { shot_id: "covered", start_seconds: 1, end_seconds: 2 }
      ]
    }
  };

  beforeEach(() => {
    act(() => useStoryboardGenerationStore.setState({ shotJobs: {} }));
  });

  it("shows a covered shot as generating while the scene clip renders on the first shot", () => {
    act(() => {
      useStoryboardGenerationStore.setState({
        shotJobs: { owner: ownerJob }
      });
    });
    renderCard(makeShot({ id: "covered", index: 1 }));

    expect(document.querySelector('[data-shot-id="covered"]')).toHaveAttribute(
      "data-generating",
      "true"
    );
  });

  it("stops showing it once the scene clip job settles", () => {
    act(() => {
      useStoryboardGenerationStore.setState({
        shotJobs: { owner: { ...ownerJob, status: "completed" } }
      });
    });
    renderCard(makeShot({ id: "covered", index: 1 }));

    expect(document.querySelector('[data-shot-id="covered"]')).not.toHaveAttribute(
      "data-generating"
    );
  });

  it("leaves a shot outside the run alone", () => {
    act(() => {
      useStoryboardGenerationStore.setState({
        shotJobs: { owner: ownerJob }
      });
    });
    renderCard(makeShot({ id: "elsewhere", index: 5 }));

    expect(document.querySelector('[data-shot-id="elsewhere"]')).not.toHaveAttribute(
      "data-generating"
    );
  });
});
