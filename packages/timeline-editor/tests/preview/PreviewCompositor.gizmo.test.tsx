// @vitest-environment jsdom
/**
 * The transform gizmo traces the picture at the playhead, so a clip with an
 * animation or keyframes shows its box where the frame draws it, not at the
 * stored transform.
 */

import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "@mui/material/styles";
import { ThemeNodetool } from "@nodetool-ai/ui";
import { makeClip, makeTrack } from "@nodetool-ai/timeline";
import type { TimelineClip, TimelineTrack } from "@nodetool-ai/timeline";
import {
  createAnimationCompileCache,
  resolveAnimatedLayerProps
} from "@nodetool-ai/timeline/render";

const PLAYHEAD_MS = 250;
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
    gizmoProps: [] as Array<{ clipId: string; displayTransform?: unknown }>
  }
}));

const track: TimelineTrack = makeTrack({
  id: "picture",
  type: "video",
  index: 0
});
state.track = track;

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
    currentTimeMs: PLAYHEAD_MS,
    isPlaying: false,
    getTimeMs: () => PLAYHEAD_MS,
    pause: vi.fn(),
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
  TransformGizmoOverlay: (props: { clipId: string; displayTransform?: unknown }) => {
    state.gizmoProps.push(props);
    return null;
  }
}));

vi.mock("../../src/components/preview/Model3DOrbitOverlay.js", () => ({
  Model3DOrbitOverlay: () => null
}));

vi.mock("../../src/components/preview/Model3DLayerSource.js", () => ({
  Model3DLayerSource: class {
    revive = vi.fn();
    frame = () => null;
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

describe("PreviewCompositor — the transform gizmo", () => {
  const naturalWidth = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    "naturalWidth"
  );
  const naturalHeight = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    "naturalHeight"
  );
  const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");

  beforeAll(() => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    // jsdom fetches no images: report each one decoded instead.
    Object.defineProperty(HTMLImageElement.prototype, "src", {
      configurable: true,
      get() {
        return (this as { fakeSrc?: string }).fakeSrc ?? "";
      },
      set(value: string) {
        const img = this as HTMLImageElement & { fakeSrc?: string };
        img.fakeSrc = value;
        queueMicrotask(() => img.onload?.(new Event("load")));
      }
    });
    Object.defineProperty(HTMLImageElement.prototype, "complete", {
      configurable: true,
      get: () => true
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", {
      configurable: true,
      get: () => 400
    });
    Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", {
      configurable: true,
      get: () => 200
    });
  });

  afterAll(() => {
    vi.restoreAllMocks();
    if (src) Object.defineProperty(HTMLImageElement.prototype, "src", src);
    delete (HTMLImageElement.prototype as { complete?: boolean }).complete;
    if (naturalWidth) {
      Object.defineProperty(HTMLImageElement.prototype, "naturalWidth", naturalWidth);
    }
    if (naturalHeight) {
      Object.defineProperty(HTMLImageElement.prototype, "naturalHeight", naturalHeight);
    }
  });

  it("draws the box at the clip's animated transform", async () => {
    const clip: TimelineClip = makeClip({
      id: "still",
      trackId: track.id,
      name: "still",
      mediaType: "image",
      sourceType: "imported",
      status: "generated",
      startMs: 0,
      durationMs: 4000,
      currentAssetId: "asset-png",
      animations: [
        {
          id: "slide",
          role: "in",
          preset: "slide",
          durationMs: 1000,
          easing: "linear",
          params: { direction: "left", distance: 0.5 }
        }
      ]
    });
    state.mockClips = [clip];
    state.mockSelected = new Set(["still"]);
    state.gizmoProps = [];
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
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
    });

    const last = state.gizmoProps.filter((p) => p.clipId === "still").at(-1);
    expect(last).toBeDefined();
    const expected = resolveAnimatedLayerProps(
      { clip, transform: clip.transform, opacity: clip.opacity ?? 1 },
      PLAYHEAD_MS,
      { width: WIDTH, height: HEIGHT },
      createAnimationCompileCache()
    ).transform;
    expect(expected).not.toEqual(clip.transform);
    expect(last!.displayTransform).toEqual(expected);
    view.unmount();
  });
});
