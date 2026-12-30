/**
 * P0 native media editing preview seam.
 *
 * The inspector owns the audition selection, while PreviewCompositor owns the
 * source substitution and source-clock mapping. This test keeps the same
 * playhead position while switching between Original and Candidate and
 * observes the video source that the compositor asks the GPU to draw.
 *
 * @jest-environment jsdom
 */
import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { ThemeProvider } from "@mui/material/styles";
import {
  clipSourceMsAt,
  createMediaEditRequest,
  ensureBaselineTake,
  makeClip,
  makeTrack,
  mediaEditTakeMetadata
} from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";

import mockTheme from "../../../../__mocks__/themeMock";
import {
  createTimelineInstance,
  TimelineProvider
} from "../../../../editor_host/timeline/TimelineInstance";
import { PreviewCompositor } from "@nodetool-ai/timeline-editor/views/preview/PreviewCompositor";

const mockBuildCompositeLayers = jest.fn();

jest.mock("@nodetool-ai/timeline-editor/components/preview/gpu/createCompositor", () => ({
  createCompositor: jest.fn(async () => ({
    backend: "canvas2d",
    init: { ok: true },
    compositor: {
      resize: jest.fn(),
      setReferenceSize: jest.fn(),
      setAlpha: jest.fn(),
      setLayers: jest.fn(),
      render: jest.fn(),
      flush: jest.fn(async () => {}),
      dispose: jest.fn()
    }
  }))
}));

jest.mock("@nodetool-ai/timeline-editor/views/preview/TransformGizmoOverlay", () => ({
  TransformGizmoOverlay: () => null
}));

jest.mock("@nodetool-ai/timeline-editor/views/preview/ReframeFocusOverlay", () => ({
  ReframeFocusOverlay: () => null
}));

jest.mock("@nodetool-ai/timeline-editor/views/preview/Model3DOrbitOverlay", () => ({
  Model3DOrbitOverlay: () => null
}));

jest.mock("@nodetool-ai/timeline-editor/components/preview/Model3DLayerSource", () => ({
  Model3DLayerSource: jest.fn().mockImplementation(() => ({
    revive: jest.fn(),
    frame: jest.fn(() => null),
    retain: jest.fn(),
    state: jest.fn(() => undefined),
    prune: jest.fn(),
    dispose: jest.fn()
  }))
}));

function mockRasterizer() {
  return {
    rasterize: jest.fn(() => null),
    dispose: jest.fn()
  };
}

jest.mock("@nodetool-ai/timeline-editor/components/preview/captionRender", () => ({
  CaptionRasterizer: jest.fn().mockImplementation(mockRasterizer)
}));
jest.mock("@nodetool-ai/timeline-editor/components/preview/textRender", () => ({
  TextRasterizer: jest.fn().mockImplementation(mockRasterizer)
}));
jest.mock("@nodetool-ai/timeline-editor/components/preview/shapeRender", () => ({
  ShapeRasterizer: jest.fn().mockImplementation(mockRasterizer)
}));

jest.mock("@nodetool-ai/timeline-editor/components/preview/compositeLayers", () => ({
  buildCompositeLayers: (layers: unknown[]) => {
    mockBuildCompositeLayers(layers);
    return [];
  },
  buildCompositePrecomposites: () => [],
  buildCompositeAdjustments: () => []
}));

const mockGetAsset = jest.fn(async (id: string) => ({
  id,
  get_url: `blob:${id}`,
  content_type: "video/mp4"
}));

jest.mock("@nodetool-ai/editor-kit/host", () => {
  const actual = jest.requireActual<typeof import("@nodetool-ai/editor-kit/host")>("@nodetool-ai/editor-kit/host");
  const media = { get: (id: string) => mockGetAsset(id) };
  return { ...actual, useHost: () => ({ ...actual.useHost(), media }) };
});

const capturedClip = (assetId: string) =>
  mockBuildCompositeLayers.mock.calls
    .map((call) => call[0])
    .filter((layers): layers is Array<{ clip: TimelineClip }> =>
      Array.isArray(layers)
    )
    .flat()
    .find(
      (layer) =>
        layer.clip.id === "clip-preview" &&
        layer.clip.currentAssetId === assetId
    )?.clip;

const makePreviewInstance = () => {
  const instance = createTimelineInstance();
  const track = makeTrack({ id: "track-video", type: "video", name: "Video" });
  const original = makeClip({
    id: "clip-preview",
    trackId: track.id,
    name: "Imported station",
    mediaType: "video",
    sourceType: "imported",
    status: "generated",
    currentAssetId: "asset-original",
    startMs: 1_200,
    durationMs: 4_000,
    inPointMs: 40_000,
    outPointMs: 44_000,
    versions: []
  });
  const withBaseline = ensureBaselineTake(original, "2026-01-01T00:00:00.000Z");
  const request = createMediaEditRequest({
    sourceContext: {
      sequenceId: "sequence-preview",
      clipId: "clip-preview",
      sourceAssetId: "asset-original",
      sourceStartMs: 40_000,
      sourceEndMs: 44_000,
      timelineStartMs: 1_200,
      timelineDurationMs: 4_000,
      speedMultiplier: 1
    },
    instruction: "Make the station deserted at night",
    provider: "fake",
    model: "fake-video-edit"
  });
  const candidate = {
    id: "take-candidate",
    createdAt: "2026-01-01T00:01:00.000Z",
    jobId: "request-preview",
    assetId: "asset-candidate",
    workflowUpdatedAt: "2026-01-01T00:01:00.000Z",
    dependencyHash: "",
    paramOverridesSnapshot: {},
    durationMs: 4_000,
    status: "success" as const,
    mediaEdit: mediaEditTakeMetadata(request, "request-preview")
  };
  instance.doc.setState({
    sequenceId: "sequence-preview",
    tracks: [track],
    clips: [
      {
        ...withBaseline,
        versions: [...(withBaseline.versions ?? []), candidate]
      }
    ],
    durationMs: 8_000
  });
  instance.playback.getState().seek(2_200);
  return instance;
};

describe("native media editing preview comparison", () => {
  beforeEach(() => {
    mockBuildCompositeLayers.mockClear();
    mockGetAsset.mockClear();
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      value: class {
        observe(): void {}
        disconnect(): void {}
      }
    });
    HTMLMediaElement.prototype.load = jest.fn();
    HTMLMediaElement.prototype.pause = jest.fn();
    HTMLMediaElement.prototype.play = jest.fn(async () => {});
    Object.defineProperty(HTMLMediaElement.prototype, "readyState", {
      configurable: true,
      get: () => 1
    });
    Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", {
      configurable: true,
      get: () => 640
    });
    Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", {
      configurable: true,
      get: () => 360
    });
  });

  it("switches the compositor between Original and Candidate at one clip-relative time", async () => {
    const instance = makePreviewInstance();
    const view = render(
      <ThemeProvider theme={mockTheme}>
        <TimelineProvider instance={instance}>
          <PreviewCompositor />
        </TimelineProvider>
      </ThemeProvider>
    );

    await waitFor(() => {
      expect(capturedClip("asset-original")).toBeDefined();
    });
    const originalClip = capturedClip("asset-original");
    if (!originalClip) {
      throw new Error("Preview did not project the original clip");
    }
    expect(clipSourceMsAt(originalClip, 2_200)).toBe(41_000);

    act(() => {
      instance.ui.getState().setAudition({
        clipId: "clip-preview",
        takeId: "take-candidate"
      });
    });

    await waitFor(() => {
      expect(capturedClip("asset-candidate")).toBeDefined();
    });
    const candidateClip = capturedClip("asset-candidate");
    if (!candidateClip) {
      throw new Error("Preview did not project the candidate clip");
    }
    expect(clipSourceMsAt(candidateClip, 2_200)).toBe(1_000);
    expect(instance.doc.getState().clips[0].currentAssetId).toBe(
      "asset-original"
    );

    mockBuildCompositeLayers.mockClear();
    act(() => instance.ui.getState().setAudition(null));
    await waitFor(() => {
      const originalAfterClear = capturedClip("asset-original");
      expect(originalAfterClear).toBeDefined();
    });
    const originalAfterClear = capturedClip("asset-original");
    if (!originalAfterClear) {
      throw new Error("Preview did not restore the original clip");
    }
    expect(clipSourceMsAt(originalAfterClear, 2_200)).toBe(41_000);
    expect(instance.doc.getState().clips[0].currentAssetId).toBe(
      "asset-original"
    );
    view.unmount();
  });

  it("does not fetch assets for a preview whose render never commits", async () => {
    const suspension = new Promise<void>(() => {});
    const SuspendedSibling = (): null => {
      throw suspension;
    };
    const instance = makePreviewInstance();
    const view = render(
      <React.Suspense fallback={<div>Loading</div>}>
        <ThemeProvider theme={mockTheme}>
          <TimelineProvider instance={instance}>
            <PreviewCompositor />
            <SuspendedSibling />
          </TimelineProvider>
        </ThemeProvider>
      </React.Suspense>
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockGetAsset).not.toHaveBeenCalled();
    view.unmount();
  });

  it("resolves sources after StrictMode cancels the first mount's pending requests", async () => {
    const instance = makePreviewInstance();
    const view = render(
      <React.StrictMode>
        <ThemeProvider theme={mockTheme}>
          <TimelineProvider instance={instance}>
            <PreviewCompositor />
          </TimelineProvider>
        </ThemeProvider>
      </React.StrictMode>
    );
    await waitFor(() => expect(capturedClip("asset-original")).toBeDefined());
    await waitFor(() =>
      expect(
        view.container.querySelector('video[src="blob:asset-original"]')
      ).not.toBeNull()
    );
    view.unmount();
  });

  it("loads the scene's matte source separately from the visible clip", async () => {
    const instance = makePreviewInstance();
    const maskTrack = makeTrack({
      id: "mask-track",
      type: "video",
      name: "Mask"
    });
    const current = instance.doc.getState().clips[0];
    instance.doc.setState({
      tracks: [...instance.doc.getState().tracks, maskTrack],
      clips: [
        { ...current, matte: { sourceClipId: "mask", mode: "luma" } },
        makeClip({
          id: "mask",
          trackId: maskTrack.id,
          mediaType: "video",
          status: "generated",
          currentAssetId: "asset-mask",
          startMs: 1_200,
          durationMs: 4_000
        })
      ]
    });
    const view = render(
      <ThemeProvider theme={mockTheme}>
        <TimelineProvider instance={instance}>
          <PreviewCompositor />
        </TimelineProvider>
      </ThemeProvider>
    );
    await waitFor(() =>
      expect(mockGetAsset).toHaveBeenCalledWith("asset-mask")
    );
    await waitFor(() =>
      expect(
        view.container.querySelector('video[src="blob:asset-mask"]')
      ).not.toBeNull()
    );
    view.unmount();
  });

  it("preloads the next source while a long clip's reactive playhead stays fixed", async () => {
    jest.useFakeTimers();
    const instance = makePreviewInstance();
    const current = instance.doc.getState().clips[0];
    instance.doc.setState({
      clips: [
        { ...current, durationMs: 20_000, outPointMs: 60_000 },
        makeClip({
          id: "next",
          trackId: current.trackId,
          mediaType: "video",
          currentAssetId: "asset-next",
          status: "generated",
          startMs: 40_000,
          durationMs: 2_000
        })
      ],
      durationMs: 42_000
    });
    const view = render(
      <ThemeProvider theme={mockTheme}>
        <TimelineProvider instance={instance}>
          <PreviewCompositor />
        </TimelineProvider>
      </ThemeProvider>
    );
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(mockGetAsset).not.toHaveBeenCalledWith("asset-next");
      act(() => {
        instance.playback.getState().play();
        instance.playback.getState().setTimeMs(10_000);
      });
      await act(async () => {
        jest.advanceTimersByTime(2_100);
        await Promise.resolve();
      });
      expect(instance.playback.getState().currentTimeMs).toBe(2_200);
      expect(mockGetAsset).toHaveBeenCalledWith("asset-next");
    } finally {
      view.unmount();
      jest.useRealTimers();
    }
  });

  it("replaces a failed decoder and canvas while preserving timeline edits and the playhead", async () => {
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const instance = makePreviewInstance();
    const originalClips = instance.doc.getState().clips;
    const view = render(
      <ThemeProvider theme={mockTheme}>
        <TimelineProvider instance={instance}>
          <PreviewCompositor />
        </TimelineProvider>
      </ThemeProvider>
    );
    await waitFor(() => expect(capturedClip("asset-original")).toBeDefined());
    await waitFor(() =>
      expect(view.container.querySelector("video[src]")).not.toBeNull()
    );
    const canvas = view.container.querySelector("canvas");
    const video = view.container.querySelector("video[src]");
    if (!video) throw new Error("No video decoder bound");
    Object.defineProperty(video, "error", {
      value: { code: 3, message: "Decoder failed" }
    });
    act(() => video.dispatchEvent(new Event("error")));
    expect(screen.getByRole("alert")).toHaveTextContent("Restarting preview");
    await waitFor(() => {
      expect(view.container.querySelector("video[src]")).not.toBeNull();
      expect(view.container.querySelector("canvas")).not.toBe(canvas);
    });
    expect(view.container.querySelector("video[src]")).not.toBe(video);
    expect(instance.doc.getState().clips).toBe(originalClips);
    expect(instance.playback.getState().currentTimeMs).toBe(2_200);
    expect(instance.playback.getState().isPlaying).toBe(false);
    const replacement = view.container.querySelector("video[src]");
    if (!replacement) throw new Error("Decoder not replaced");
    Object.defineProperty(replacement, "readyState", { value: 4 });
    await act(async () => replacement.dispatchEvent(new Event("loadeddata")));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    view.unmount();
    consoleError.mockRestore();
  });
});
