/**
 * T11: the live preview seeks a baked 3D clip by clip-local time (§D6).
 *
 * The pooled `<video>` element is the preview's decoder, so this renders the
 * compositor with a stub GPU backend and reads the element's `currentTime`.
 * A clip trimmed five seconds into its model and played at 2x still plays its
 * bake from zero, because the bake is that clip already evaluated.
 */

import React from "react";
import { act } from "@testing-library/react";
import { render } from "../../../../test-utils/renderTimeline";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../../__mocks__/themeMock";
import {
  computeModel3DBakeHash,
  DEFAULT_MODEL3D_STYLE,
  makeClip,
  makeTrack
} from "@nodetool-ai/timeline";
import type { TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";

const FPS = 30;
const WIDTH = 1920;
const HEIGHT = 1080;

const track: TimelineTrack = makeTrack({
  id: "picture",
  type: "video",
  index: 0
});

/** A trimmed, sped-up 3D clip carrying a bake of its current picture. */
function bakedClip(): TimelineClip {
  const clip = makeClip({
    id: "cube",
    trackId: track.id,
    name: "Cube",
    mediaType: "model3d",
    sourceType: "imported",
    status: "generated",
    startMs: 1000,
    durationMs: 4000,
    inPointMs: 5000,
    speedMultiplier: 2,
    currentAssetId: "asset-glb",
    model3dStyle: {
      ...DEFAULT_MODEL3D_STYLE,
      background: { transparent: false, color: "#101010" }
    }
  });
  clip.model3dStyle = {
    ...clip.model3dStyle!,
    bake: {
      assetId: "asset-bake",
      dependencyHash: computeModel3DBakeHash(clip, {
        fps: FPS,
        width: WIDTH,
        height: HEIGHT
      })
    }
  };
  return clip;
}

let mockClips: TimelineClip[] = [];
let mockTimeMs = 0;
let mockIsPlaying = false;
const mockSetLayers = jest.fn<void, [CompositeLayer[], CompositePrecomposite[]?, CompositeAdjustment[]?]>();
/** Asset responses by id; any other id answers a plain `blob:` URL. */
let mockAssets: Record<string, Record<string, unknown>> = {};

jest.mock("@nodetool-ai/timeline-editor/stores/TimelineStore", () => {
  const getState = () => ({
    tracks: [track],
    clips: mockClips,
    width: WIDTH,
    height: HEIGHT,
    fps: FPS,
    patchClip: jest.fn()
  });
  const useTimelineStore = <T,>(selector: (s: unknown) => T): T =>
    selector(getState());
  useTimelineStore.getState = getState;
  return { ...jest.requireActual<typeof import("@nodetool-ai/timeline-editor/stores/TimelineStore")>("@nodetool-ai/timeline-editor/stores/TimelineStore"), useTimelineStore, useTimelineStoreApi: () => ({ getState }) };
});

jest.mock("@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore", () => {
  const getState = () => ({
    currentTimeMs: mockTimeMs,
    isPlaying: mockIsPlaying,
    getTimeMs: () => mockTimeMs,
    subscribeTime: () => () => {}
  });
  const useTimelinePlaybackStore = <T,>(selector: (s: unknown) => T): T =>
    selector(getState());
  useTimelinePlaybackStore.getState = getState;
  return { ...jest.requireActual<typeof import("@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore")>("@nodetool-ai/timeline-editor/stores/TimelinePlaybackStore"), useTimelinePlaybackStore };
});

jest.mock("@nodetool-ai/timeline-editor/stores/TimelineUIStore", () => {
  const getState = () => ({ selectedClipIds: new Set<string>() });
  const useTimelineUIStore = <T,>(selector: (s: unknown) => T): T =>
    selector(getState());
  useTimelineUIStore.getState = getState;
  return { ...jest.requireActual<typeof import("@nodetool-ai/timeline-editor/stores/TimelineUIStore")>("@nodetool-ai/timeline-editor/stores/TimelineUIStore"), useTimelineUIStore };
});

jest.mock("@nodetool-ai/timeline-editor/stores/useTimelineHistoryBatch", () => ({
  useTimelineHistoryBatch: () => ({ begin: jest.fn(), end: jest.fn() })
}));

jest.mock("@nodetool-ai/editor-kit/host", () => {
  const actual = jest.requireActual<typeof import("@nodetool-ai/editor-kit/host")>("@nodetool-ai/editor-kit/host");
  const media = { get: async (id: string) => mockAssets[id] ?? { id, get_url: "blob:" + id } };
  return { ...actual, useHost: () => ({ ...actual.useHost(), media }) };
});

jest.mock("@nodetool-ai/timeline-editor/components/preview/gpu/createCompositor", () => ({
  createCompositor: jest.fn().mockResolvedValue({
    backend: "canvas2d",
    init: { ok: true },
    compositor: {
      resize: jest.fn(),
      setReferenceSize: jest.fn(),
      setAlpha: jest.fn(),
      setLayers: mockSetLayers,
      render: jest.fn(),
      flush: jest.fn().mockResolvedValue(undefined),
      dispose: jest.fn()
    }
  })
}));

jest.mock("@nodetool-ai/timeline-editor/views/preview/TransformGizmoOverlay", () => ({
  TransformGizmoOverlay: () => null
}));

jest.mock("@nodetool-ai/timeline-editor/components/preview/Model3DLayerSource", () => ({
  Model3DLayerSource: jest.fn().mockImplementation(() => ({
    revive: jest.fn(),
    frame: () => null,
    retain: jest.fn(),
    state: () => undefined,
    prune: jest.fn(),
    dispose: jest.fn()
  }))
}));

const rasterizer = () =>
  jest.fn().mockImplementation(() => ({
    rasterize: () => null,
    dispose: jest.fn()
  }));

jest.mock("@nodetool-ai/timeline-editor/components/preview/captionRender", () => ({ CaptionRasterizer: rasterizer() }));
jest.mock("@nodetool-ai/timeline-editor/components/preview/textRender", () => ({ TextRasterizer: rasterizer() }));
jest.mock("@nodetool-ai/timeline-editor/components/preview/shapeRender", () => ({ ShapeRasterizer: rasterizer() }));

import { PreviewCompositor } from "@nodetool-ai/timeline-editor/views/preview/PreviewCompositor";
import type { CompositeLayer, CompositePrecomposite, CompositeAdjustment } from "@nodetool-ai/timeline-editor/components/preview/gpu/types";

/**
 * jsdom's media element reports no metadata and refuses `load`/`play`, so the
 * pool would defer every seek forever. Reporting HAVE_METADATA and accepting
 * `currentTime` is exactly the browser behaviour the seek path needs.
 */
function stubMediaElement(): void {
  Object.defineProperty(HTMLMediaElement.prototype, "readyState", {
    configurable: true,
    get: () => 1
  });
  const times = new WeakMap<HTMLMediaElement, number>();
  Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
    configurable: true,
    get(this: HTMLMediaElement) {
      return times.get(this) ?? 0;
    },
    set(this: HTMLMediaElement, value: number) {
      times.set(this, value);
    }
  });
  HTMLMediaElement.prototype.load = jest.fn();
  HTMLMediaElement.prototype.play = jest.fn().mockResolvedValue(undefined);
  HTMLMediaElement.prototype.pause = jest.fn();
}

/** Render the preview at `atMs` and answer the bound element's seek time. */
async function seekAt(atMs: number, asset = "asset-bake", clipId?: string): Promise<number | undefined> {
  return (await boundAt(atMs, `blob:${asset}`, clipId))?.currentTime;
}

/** Render the preview at `atMs` and answer the element bound to `url`. */
async function boundAt(
  atMs: number,
  url: string,
  clipId?: string
): Promise<HTMLVideoElement | undefined> {
  mockTimeMs = atMs;
  const view = render(
    <ThemeProvider theme={mockTheme}>
      <PreviewCompositor />
    </ThemeProvider>
  );
  // The asset URL resolves on a microtask, and the pool binds on the render
  // that follows it.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  const bound = [...view.container.querySelectorAll("video")].find(
    (el) => el.getAttribute("data-asset") === url &&
      (clipId === undefined || el.dataset.clipId === clipId)
  );
  view.unmount();
  return bound;
}

describe("PreviewCompositor — a baked 3D clip", () => {
  beforeAll(stubMediaElement);

  beforeEach(() => {
    mockClips = [bakedClip()];
  });

  it("seeks the bake to zero at the clip's first frame", async () => {
    expect(await seekAt(1000)).toBe(0);
  });

  it("seeks one second in one second later", async () => {
    expect(await seekAt(2000)).toBe(1);
  });

  it("binds no video element while the bake is stale", async () => {
    const stale = bakedClip();
    stale.model3dStyle = {
      ...stale.model3dStyle!,
      bake: { assetId: "asset-bake", dependencyHash: "not-the-hash" }
    };
    mockClips = [stale];
    expect(await seekAt(2000)).toBeUndefined();
  });

  it("binds no video element once the set was saved after the bake", async () => {
    const clip = bakedClip();
    clip.model3dStyle = {
      ...clip.model3dStyle!,
      bake: { ...clip.model3dStyle!.bake!, assetRevision: "2026-11-01T10:00:00Z" }
    };
    mockClips = [clip];
    mockAssets = {
      "asset-glb": { id: "asset-glb", get_url: "blob:asset-glb", updated_at: "2026-11-01T10:00:00Z" }
    };
    expect(await seekAt(2000)).toBe(1);
    mockAssets = {
      "asset-glb": { id: "asset-glb", get_url: "blob:asset-glb", updated_at: "2026-11-02T09:00:00Z" }
    };
    expect(await seekAt(2000)).toBeUndefined();
    mockAssets = {};
  });
});

describe("PreviewCompositor — repeated video", () => {
  beforeAll(stubMediaElement);

  it("seeks each expanded copy using its own shifted start", async () => {
    mockClips = [makeClip({
      id: "shot",
      trackId: track.id,
      name: "Shot",
      mediaType: "video",
      sourceType: "imported",
      status: "generated",
      startMs: 0,
      durationMs: 2000,
      inPointMs: 1000,
      currentAssetId: "asset-video",
      repeater: { count: 2, positionStep: { x: 20, y: 0 }, timeStepMs: 100 },
      temporalEcho: { copies: 1, intervalMs: 200, opacityDecay: 0.5 }
    })];
    expect(await seekAt(500, "asset-video", "shot:repeat:1")).toBeCloseTo(1.4);
    expect(await seekAt(500, "asset-video", "shot:repeat:1:echo:1")).toBeCloseTo(1.2);
  });
});

describe("PreviewCompositor — preview proxy", () => {
  beforeAll(stubMediaElement);

  function shot(): TimelineClip {
    return makeClip({
      id: "shot",
      trackId: track.id,
      name: "Shot",
      mediaType: "video",
      sourceType: "imported",
      status: "generated",
      startMs: 0,
      durationMs: 2000,
      inPointMs: 1000,
      currentAssetId: "asset-4k"
    });
  }

  afterEach(() => {
    mockAssets = {};
  });

  it("plays the proxy once the server reports it ready, at the same source time", async () => {
    mockClips = [shot()];
    mockAssets = {
      "asset-4k": {
        id: "asset-4k",
        content_type: "video/mp4",
        get_url: "/api/storage/user-1/asset-4k.mp4",
        proxy_status: "ready",
        proxy_url: "/api/storage/user-1/asset-4k_proxy.mp4?v=abc"
      }
    };
    const proxy = await boundAt(
      500,
      "/api/storage/user-1/asset-4k_proxy.mp4?v=abc"
    );
    expect(proxy?.currentTime).toBeCloseTo(1.5);
  });

  it("plays the original while the proxy is still being made", async () => {
    mockClips = [shot()];
    mockAssets = {
      "asset-4k": {
        id: "asset-4k",
        content_type: "video/mp4",
        get_url: "/api/storage/user-1/asset-4k.mp4",
        proxy_status: "running",
        proxy_url: null
      }
    };
    const original = await boundAt(500, "/api/storage/user-1/asset-4k.mp4");
    expect(original?.currentTime).toBeCloseTo(1.5);
  });
});

describe("PreviewCompositor — unresolved generated matte", () => {
  beforeAll(stubMediaElement);

  it("shows one placeholder for the picture and matte of the same clip", async () => {
    mockTimeMs = 500;
    mockClips = [makeClip({
      id: "matte-shot",
      trackId: track.id,
      name: "Matte shot",
      mediaType: "video",
      sourceType: "imported",
      status: "generated",
      startMs: 0,
      durationMs: 2000,
      currentAssetId: "asset-video",
      generatedMatte: {
        assetId: "asset-matte",
        sourceAssetId: "asset-video",
        sourceRange: { fromMs: 0, toMs: 2000 },
        settings: { model: "General Use (Light)" },
        status: "ready"
      }
    })];
    const view = render(
      <ThemeProvider theme={mockTheme}>
        <PreviewCompositor />
      </ThemeProvider>
    );
    expect(view.queryAllByText("Matte shot")).toHaveLength(1);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    view.unmount();
  });
});


describe("PreviewCompositor — fade playback", () => {
  let frame: FrameRequestCallback | undefined;

  beforeEach(() => {
    stubMediaElement();
    mockTimeMs = 250;
    mockIsPlaying = true;
    mockSetLayers.mockClear();
    jest.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frame = callback;
      return 1;
    });
    jest.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    jest.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function (this: HTMLImageElement) {
      queueMicrotask(() => this.dispatchEvent(new Event("load")));
    });
    jest.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
    jest.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(100);
    jest.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(100);
    Object.defineProperty(HTMLMediaElement.prototype, "readyState", { configurable: true, get: () => 2 });
    jest.spyOn(HTMLMediaElement.prototype, "paused", "get").mockReturnValue(false);
    jest.spyOn(HTMLVideoElement.prototype, "videoWidth", "get").mockReturnValue(100);
    jest.spyOn(HTMLVideoElement.prototype, "videoHeight", "get").mockReturnValue(100);
  });

  afterEach(() => {
    mockIsPlaying = false;
    frame = undefined;
    jest.restoreAllMocks();
  });

  async function drawAt(ms: number): Promise<void> {
    mockTimeMs = ms;
    await act(async () => {
      expect(frame).toBeDefined();
      frame?.(ms);
    });
  }

  it.each(["image", "video"] as const)("updates adjustment opacity over %s playback without a React scene change", async (mediaType) => {
    mockClips = [
      makeClip({ id: "picture", trackId: track.id, mediaType, currentAssetId: "picture", status: "generated", durationMs: 4000 }),
      makeClip({ id: "grade", trackId: track.id, mediaType: "adjustment", status: "generated", durationMs: 4000, fadeInMs: 1000, fadeOutMs: 1000, effects: [{ id: "grain", type: "grain", enabled: true, animate: false, amount: 0.25 }] })
    ];
    const view = render(<ThemeProvider theme={mockTheme}><PreviewCompositor /></ThemeProvider>);
    await act(async () => { await Promise.resolve(); });
    for (const [ms, opacity] of [[250, 0.25], [750, 0.75], [3250, 0.75], [3750, 0.25]]) {
      mockSetLayers.mockClear();
      await drawAt(ms);
      expect(mockSetLayers).toHaveBeenCalled();
      expect(mockSetLayers.mock.lastCall?.[2]?.[0].opacity).toBeCloseTo(opacity);
    }
    view.unmount();
  });

  it.each(["alpha", "luma"] as const)("updates the %s matte opacity on a still picture during playback", async (mode) => {
    mockClips = [
      makeClip({ id: "picture", trackId: track.id, mediaType: "image", currentAssetId: "picture", status: "generated", durationMs: 4000, matte: { sourceClipId: "matte", mode } }),
      makeClip({ id: "matte", trackId: track.id, mediaType: "image", currentAssetId: "matte", status: "generated", durationMs: 4000, fadeInMs: 1000, fadeOutMs: 1000 })
    ];
    const view = render(<ThemeProvider theme={mockTheme}><PreviewCompositor /></ThemeProvider>);
    await act(async () => { await Promise.resolve(); });
    for (const [ms, opacity] of [[250, 0.25], [750, 0.75], [3250, 0.75], [3750, 0.25]]) {
      mockSetLayers.mockClear();
      await drawAt(ms);
      expect(mockSetLayers).toHaveBeenCalled();
      expect(mockSetLayers.mock.lastCall?.[0][0].matte?.layer.opacity).toBeCloseTo(opacity);
    }
    view.unmount();
  });
});
