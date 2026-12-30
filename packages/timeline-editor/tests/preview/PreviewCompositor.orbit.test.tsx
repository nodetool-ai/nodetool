// @vitest-environment jsdom
/**
 * T10 wiring: the preview mounts the orbit overlay for a selected `model3d`
 * clip, and an in-flight pose reaches the layer the 3D source draws.
 *
 * The overlay itself is covered by `Model3DOrbitOverlay.test.tsx`; this pins
 * the seam between the two, which is the part that can silently go missing —
 * the overlay shipped unmounted, and nothing failed.
 */

import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@mui/material/styles";
import { ThemeNodetool } from "@nodetool-ai/ui";
import { DEFAULT_MODEL3D_STYLE, makeClip, makeTrack } from "@nodetool-ai/timeline";
import type {
  ClipModel3DCamera,
  TimelineClip,
  TimelineTrack
} from "@nodetool-ai/timeline";

const FPS = 30;
const WIDTH = 640;
const HEIGHT = 360;

Object.defineProperty(globalThis, "ResizeObserver", {
  configurable: true,
  value: class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
});

const { state } = vi.hoisted(() => ({
  state: {
    track: null as unknown as TimelineTrack,
    mockClips: [] as TimelineClip[],
    mockSelected: new Set<string>(),
    overlayMounts: [] as Array<{ clipId: string; frameHeight: number }>,
    publishPose: null as ((camera: ClipModel3DCamera | null) => void) | null,
    framedCameras: [] as ClipModel3DCamera[]
  }
}));

const track: TimelineTrack = makeTrack({
  id: "picture",
  type: "video",
  index: 0
});
state.track = track;

function modelClip(id: string, mediaType: "model3d" | "video"): TimelineClip {
  const clip = makeClip({
    id,
    trackId: track.id,
    name: id,
    mediaType,
    sourceType: "imported",
    status: "generated",
    startMs: 0,
    durationMs: 4000,
    currentAssetId: "asset-glb"
  });
  if (mediaType === "model3d") {
    clip.model3dStyle = { ...DEFAULT_MODEL3D_STYLE };
  }
  return clip;
}

vi.mock("../../src/stores/TimelineStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/stores/TimelineStore.js")>();
  const getState = () => ({
    tracks: [state.track],
    clips: state.mockClips,
    width: WIDTH,
    height: HEIGHT,
    fps: FPS,
    patchClip: vi.fn()
  });
  const useTimelineStore = <T,>(selector: (s: unknown) => T): T =>
    selector(getState());
  useTimelineStore.getState = getState;
  return { ...actual, useTimelineStore, useTimelineStoreApi: () => ({ getState }) };
});

vi.mock("../../src/stores/TimelinePlaybackStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/stores/TimelinePlaybackStore.js")>();
  const getState = () => ({
    currentTimeMs: 0,
    isPlaying: false,
    getTimeMs: () => 0,
    subscribeTime: () => () => {}
  });
  const useTimelinePlaybackStore = <T,>(selector: (s: unknown) => T): T =>
    selector(getState());
  useTimelinePlaybackStore.getState = getState;
  return { ...actual, useTimelinePlaybackStore };
});

vi.mock("../../src/stores/TimelineUIStore.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/stores/TimelineUIStore.js")>();
  const getState = () => ({ selectedClipIds: state.mockSelected });
  const useTimelineUIStore = <T,>(selector: (s: unknown) => T): T =>
    selector(getState());
  useTimelineUIStore.getState = getState;
  return { ...actual, useTimelineUIStore };
});

vi.mock("../../src/stores/useTimelineHistoryBatch.js", () => ({
  useTimelineHistoryBatch: () => ({ begin: vi.fn(), end: vi.fn() })
}));

vi.mock("@nodetool-ai/editor-kit/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/editor-kit/host")>();
  const media = { get: async (id: string) => ({ id, get_url: "blob:" + id }) };
  return { ...actual, useHost: () => ({ ...actual.useHost(), media }) };
});

vi.mock("../../src/components/preview/gpu/createCompositor.js", () => ({
  createCompositor: vi.fn().mockResolvedValue({
    backend: "canvas2d",
    init: { ok: true },
    compositor: {
      resize: vi.fn(),
      setReferenceSize: vi.fn(),
      setAlpha: vi.fn(),
      setLayers: vi.fn(),
      render: vi.fn(),
      flush: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn()
    }
  })
}));

vi.mock("../../src/components/preview/TransformGizmoOverlay.js", () => ({
  TransformGizmoOverlay: () => null
}));

vi.mock("../../src/components/preview/Model3DOrbitOverlay.js", () => ({
  Model3DOrbitOverlay: (props: {
    clip: TimelineClip;
    frameHeight: number;
    onPreviewCamera?: (camera: ClipModel3DCamera | null) => void;
  }) => {
    state.overlayMounts.push({
      clipId: props.clip.id,
      frameHeight: props.frameHeight
    });
    state.publishPose = props.onPreviewCamera ?? null;
    return null;
  }
}));

vi.mock("../../src/components/preview/Model3DLayerSource.js", () => ({
  Model3DLayerSource: class {
    revive = vi.fn();
    frame = (layer: { model3dStyle?: { camera: ClipModel3DCamera } }) => {
      if (layer.model3dStyle) state.framedCameras.push(layer.model3dStyle.camera);
      return null;
    };
    retain = vi.fn();
    state = () => undefined;
    prune = vi.fn();
    dispose = vi.fn();
  }
}));

vi.mock("../../src/components/preview/captionRender.js", () => ({
  CaptionRasterizer: class {
    rasterize = () => null;
    dispose = vi.fn();
  }
}));
vi.mock("../../src/components/preview/textRender.js", () => ({
  TextRasterizer: class {
    rasterize = () => null;
    dispose = vi.fn();
  }
}));
vi.mock("../../src/components/preview/shapeRender.js", () => ({
  ShapeRasterizer: class {
    rasterize = () => null;
    dispose = vi.fn();
  }
}));

import { PreviewCompositor } from "../../src/components/preview/PreviewCompositor.js";
import { createTimelineInstance, TimelineProvider } from "../../src/stores/TimelineInstance.js";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { EnglishEditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";
import english from "../../src/locales/en.js";

afterEach(cleanup);

async function mountPreview() {
  const instance = createTimelineInstance();
  const view = render(
    <ThemeProvider theme={ThemeNodetool}>
      <EnglishEditorLocaleProvider english={english}>
        <EditorHostProvider host={createMemoryHost()}>
          <TimelineProvider instance={instance}>
            <PreviewCompositor />
          </TimelineProvider>
        </EditorHostProvider>
      </EnglishEditorLocaleProvider>
    </ThemeProvider>
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return view;
}

describe("PreviewCompositor — the orbit overlay", () => {
  beforeAll(() => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
  });

  afterAll(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    state.overlayMounts = [];
    state.framedCameras.length = 0;
    state.publishPose = null;
  });

  it("mounts the overlay for a selected 3D clip", async () => {
    state.mockClips = [modelClip("cube", "model3d")];
    state.mockSelected = new Set(["cube"]);
    const view = await mountPreview();
    expect(state.overlayMounts.map((m) => m.clipId)).toContain("cube");
    view.unmount();
  });

  it("does not mount it for a selected clip that is not 3D", async () => {
    state.mockClips = [modelClip("shot", "video")];
    state.mockSelected = new Set(["shot"]);
    const view = await mountPreview();
    expect(state.overlayMounts).toHaveLength(0);
    view.unmount();
  });

  it("does not mount it when nothing is selected", async () => {
    state.mockClips = [modelClip("cube", "model3d")];
    state.mockSelected = new Set<string>();
    const view = await mountPreview();
    expect(state.overlayMounts).toHaveLength(0);
    view.unmount();
  });

  it("draws the pose a gesture publishes, before it is committed", async () => {
    state.mockClips = [modelClip("cube", "model3d")];
    state.mockSelected = new Set(["cube"]);
    const view = await mountPreview();
    expect(state.publishPose).not.toBeNull();

    const dragged: ClipModel3DCamera = {
      ...DEFAULT_MODEL3D_STYLE.camera,
      azimuthDeg: 217,
      elevationDeg: -12
    };
    state.framedCameras.length = 0;
    await act(async () => {
      state.publishPose!(dragged);
      await Promise.resolve();
    });

    expect(state.framedCameras.at(-1)).toMatchObject({
      azimuthDeg: 217,
      elevationDeg: -12
    });
    expect(state.mockClips[0].model3dStyle?.camera.azimuthDeg).toBe(
      DEFAULT_MODEL3D_STYLE.camera.azimuthDeg
    );
    view.unmount();
  });
});
