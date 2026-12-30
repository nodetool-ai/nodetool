// @vitest-environment jsdom
/**
 * P0 native media editing preview seam.
 *
 * The inspector owns the audition selection, while PreviewCompositor owns the
 * source substitution and source-clock mapping. This test keeps the same
 * playhead position while switching between Original and Candidate and
 * observes the video source that the compositor asks the GPU to draw.
 */
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@mui/material/styles";
import { ThemeNodetool } from "@nodetool-ai/ui";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { EnglishEditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import {
  clipSourceMsAt,
  createMediaEditRequest,
  ensureBaselineTake,
  makeClip,
  makeTrack,
  mediaEditTakeMetadata
} from "@nodetool-ai/timeline";
import type { TimelineClip } from "@nodetool-ai/timeline";

const { mockBuildCompositeLayers, mockGetAsset } = vi.hoisted(() => ({
  mockBuildCompositeLayers: vi.fn(),
  mockGetAsset: vi.fn(async (id: string) => ({
    id,
    get_url: `blob:${id}`,
    content_type: "video/mp4"
  }))
}));

vi.mock("../../src/components/preview/gpu/createCompositor.js", () => ({
  createCompositor: vi.fn(async () => ({
    backend: "canvas2d",
    init: { ok: true },
    compositor: {
      resize: vi.fn(),
      setReferenceSize: vi.fn(),
      setAlpha: vi.fn(),
      setLayers: vi.fn(),
      render: vi.fn(),
      flush: vi.fn(async () => {}),
      dispose: vi.fn()
    }
  }))
}));

vi.mock("../../src/components/preview/TransformGizmoOverlay.js", () => ({
  TransformGizmoOverlay: () => null
}));

vi.mock("../../src/components/preview/ReframeFocusOverlay.js", () => ({
  ReframeFocusOverlay: () => null
}));

vi.mock("../../src/components/preview/Model3DOrbitOverlay.js", () => ({
  Model3DOrbitOverlay: () => null
}));

vi.mock("../../src/components/preview/Model3DLayerSource.js", () => ({
  Model3DLayerSource: class {
    revive = vi.fn();
    frame = vi.fn(() => null);
    retain = vi.fn();
    state = vi.fn(() => undefined);
    prune = vi.fn();
    dispose = vi.fn();
  }
}));

vi.mock("../../src/components/preview/captionRender.js", () => ({
  CaptionRasterizer: class {
    rasterize = vi.fn(() => null);
    dispose = vi.fn();
  }
}));
vi.mock("../../src/components/preview/textRender.js", () => ({
  TextRasterizer: class {
    rasterize = vi.fn(() => null);
    dispose = vi.fn();
  }
}));
vi.mock("../../src/components/preview/shapeRender.js", () => ({
  ShapeRasterizer: class {
    rasterize = vi.fn(() => null);
    dispose = vi.fn();
  }
}));

vi.mock("../../src/components/preview/compositeLayers.js", () => ({
  buildCompositeLayers: (layers: unknown[]) => {
    mockBuildCompositeLayers(layers);
    return [];
  },
  buildCompositePrecomposites: () => [],
  buildCompositeAdjustments: () => []
}));

vi.mock("@nodetool-ai/editor-kit/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/editor-kit/host")>();
  const media = { get: (id: string) => mockGetAsset(id) };
  return { ...actual, useHost: () => ({ ...actual.useHost(), media }) };
});

import english from "../../src/locales/en.js";
import {
  createTimelineInstance,
  TimelineProvider,
  type TimelineInstance
} from "../../src/stores/TimelineInstance.js";
import { PreviewCompositor } from "../../src/components/preview/PreviewCompositor.js";

afterEach(cleanup);

function wrapPreview(instance: TimelineInstance, children: React.ReactNode) {
  return (
    <ThemeProvider theme={ThemeNodetool}>
      <EnglishEditorLocaleProvider english={english}>
        <EditorHostProvider host={createMemoryHost()}>
          <TimelineProvider instance={instance}>
            {children}
          </TimelineProvider>
        </EditorHostProvider>
      </EnglishEditorLocaleProvider>
    </ThemeProvider>
  );
}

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
    HTMLMediaElement.prototype.load = vi.fn();
    HTMLMediaElement.prototype.pause = vi.fn();
    HTMLMediaElement.prototype.play = vi.fn(async () => {});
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
    const view = render(wrapPreview(instance, <PreviewCompositor />));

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
        {wrapPreview(
          instance,
          <>
            <PreviewCompositor />
            <SuspendedSibling />
          </>
        )}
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
        {wrapPreview(instance, <PreviewCompositor />)}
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
    const view = render(wrapPreview(instance, <PreviewCompositor />));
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
    vi.useFakeTimers();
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
    const view = render(wrapPreview(instance, <PreviewCompositor />));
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
        vi.advanceTimersByTime(2_100);
        await Promise.resolve();
      });
      expect(instance.playback.getState().currentTimeMs).toBe(2_200);
      expect(mockGetAsset).toHaveBeenCalledWith("asset-next");
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("replaces a failed decoder and canvas while preserving timeline edits and the playhead", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    const instance = makePreviewInstance();
    const originalClips = instance.doc.getState().clips;
    const view = render(wrapPreview(instance, <PreviewCompositor />));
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
