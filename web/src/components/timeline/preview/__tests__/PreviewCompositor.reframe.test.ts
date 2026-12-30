import { makeClip, makeTrack } from "@nodetool-ai/timeline";
import { computeActiveLayers, computeActiveLayersWithHorizon } from "@nodetool-ai/timeline/render";
import type { ActiveLayer } from "@nodetool-ai/timeline/render";

import { layoutDependsOnAnimatedText, sceneRequiresPerFrameResolution } from "@nodetool-ai/timeline-editor/views/preview/PreviewCompositor";
import { buildCompositePrecomposites } from "@nodetool-ai/timeline-editor/components/preview/compositeLayers";

function layer(reframe: boolean): ActiveLayer {
  const clip = makeClip({ id: "shot" });
  if (reframe) {
    clip.reframe = {
      mode: "auto",
      samples: [
        { sourceMs: 0, x: 0.2, y: 0.5 },
        { sourceMs: 1000, x: 0.8, y: 0.5 }
      ]
    };
  }
  return {
    kind: "image",
    clip,
    clipId: "shot",
    trackIndex: 0,
    blendMode: "normal",
    opacity: 1,
    assetId: "asset"
  };
}

describe("Smart Reframe preview scheduling", () => {
  it("resolves reframed still and video layers on every playback frame", () => {
    expect(sceneRequiresPerFrameResolution([layer(true)])).toBe(true);
    expect(sceneRequiresPerFrameResolution([layer(false)])).toBe(false);
  });
});

describe("group transition preview scheduling", () => {
  it("re-resolves animated grain on groups and adjustment clips", () => {
    const track = makeTrack({ id: "video", type: "video", index: 0 });
    for (const mediaType of ["group", "adjustment"] as const) {
      const grainClip = makeClip({
        id: "grain", trackId: track.id, mediaType, durationMs: 1000,
        effects: [{ id: "grain", type: "grain", enabled: true, animate: true, amount: 0.25 }]
      });
      const child = makeClip({
        trackId: track.id, mediaType: "image", currentAssetId: "asset", status: "generated", durationMs: 1000
      });
      if (mediaType === "group") {
        child.parentId = grainClip.id;
      }
      const clips = [grainClip, child];
      const scene = computeActiveLayersWithHorizon([track], clips, 0, { canvas: { width: 100, height: 100, fps: 24 } });
      expect(sceneRequiresPerFrameResolution(scene.layers, false, buildCompositePrecomposites(scene.precomposites), clips)).toBe(true);
    }
  });

  it("re-resolves a group-only still scene as its transition progresses", () => {
    const video = makeTrack({ id: "video", type: "video", index: 0, visible: true });
    const overlay = makeTrack({ id: "overlay", type: "overlay", index: 1, visible: true });
    const group = makeClip({
      id: "group", trackId: video.id, mediaType: "group", status: "generated",
      startMs: 0, durationMs: 1000,
      transitionIn: { type: "crossfade", durationMs: 400 }
    });
    const child = makeClip({
      id: "child", trackId: overlay.id, parentId: group.id,
      mediaType: "image", currentAssetId: "asset", status: "generated",
      startMs: 0, durationMs: 1000
    });
    const at = (timeMs: number) => computeActiveLayersWithHorizon(
      [video, overlay], [group, child], timeMs,
      { canvas: { width: 100, height: 100 } }
    );
    const first = at(100);
    const firstGroups = buildCompositePrecomposites(first.precomposites);
    expect(first.layers.every((item) => item.transition === undefined)).toBe(true);
    expect(sceneRequiresPerFrameResolution(first.layers, false, firstGroups)).toBe(true);
    const laterGroups = buildCompositePrecomposites(at(300).precomposites);
    expect(firstGroups[0].opacity).toBeCloseTo(0.25);
    expect(laterGroups[0].opacity).toBeCloseTo(0.75);
    expect(first.nextChangeMs).toBe(400);
    expect(buildCompositePrecomposites(at(400).precomposites)[0].transition).toBeUndefined();
  });
});

describe("animated text layout preview scheduling", () => {
  it("re-resolves a fitted plate when its text target changes size", () => {
    const track = makeTrack({ id: "track", type: "video", visible: true });
    const container = makeClip({ id: "card", trackId: track.id, mediaType: "group", status: "generated", startMs: 0, durationMs: 1000, layout: { display: "flex", padding: 10 } });
    const target = makeClip({ id: "title", trackId: track.id, parentId: "card", mediaType: "text", status: "generated", startMs: 0, durationMs: 1000, textStyle: { text: "Title", fontSizePx: 20, color: "#fff" }, animations: [{ id: "grow", role: "emphasis", preset: "custom", durationMs: 1000, styleTracks: [{ target: "text.fontSizePx", keyframes: [{ t: 0, value: 20 }, { t: 1, value: 100 }] }] }] });
    const plate = makeClip({ id: "plate", trackId: track.id, parentId: "card", mediaType: "shape", status: "generated", startMs: 0, durationMs: 1000, shapeStyle: { kind: "rect" }, flexItem: { position: "absolute", inset: 0 } });
    expect(sceneRequiresPerFrameResolution([{ ...layer(false), clip: plate, clipId: "plate" }], layoutDependsOnAnimatedText([container, target, plate]))).toBe(true);
    const at = (timeMs: number) => computeActiveLayers([track], [container, target, plate], timeMs, { canvas: { width: 1000, height: 500 } }).find((candidate) => candidate.clipId === "plate")?.clip.shapeStyle?.width;
    expect(at(500)).toBeGreaterThan(at(0) ?? 0);
  });
});

describe("animated group preview scheduling", () => {
  it("re-resolves a still child of an animated group on every frame", () => {
    const track = makeTrack({ id: "video", type: "video", index: 0, visible: true });
    const outer = makeClip({
      id: "outer", trackId: track.id, mediaType: "group", status: "generated",
      startMs: 0, durationMs: 1000,
      animations: [{
        id: "slide", role: "in", preset: "slide", durationMs: 1000,
        easing: "linear", params: { direction: "left", distance: 0.5 }
      }]
    });
    const inner = makeClip({
      id: "inner", trackId: track.id, parentId: outer.id, mediaType: "group",
      status: "generated", startMs: 0, durationMs: 1000
    });
    const child = makeClip({
      id: "child", trackId: track.id, parentId: inner.id, mediaType: "image",
      currentAssetId: "asset", status: "generated", startMs: 0, durationMs: 1000
    });
    const clips = [outer, inner, child];
    const { layers } = computeActiveLayersWithHorizon([track], clips, 100, {
      canvas: { width: 100, height: 100 }
    });
    expect(layers.map((item) => item.clipId)).toEqual(["child"]);
    expect(sceneRequiresPerFrameResolution(layers, false, [], clips)).toBe(true);

    const stillOuter = { ...outer, animations: undefined };
    const stillClips = [stillOuter, inner, child];
    expect(sceneRequiresPerFrameResolution(layers, false, [], stillClips)).toBe(false);
  });
});

describe("live 3D preview scheduling", () => {
  const model3d = (speed: number, assetId: string | undefined): ActiveLayer => ({
    ...layer(false),
    kind: "model3d",
    assetId,
    model3dStyle: {
      camera: { mode: "orbit" },
      animation: { loop: true, speed },
      lighting: "studio",
      lightIntensity: 1,
      background: { transparent: true }
    } as NonNullable<ActiveLayer["model3dStyle"]>,
    sourceTimeSec: 0
  });

  it("re-resolves a live glTF every frame so its animation clock advances", () => {
    expect(sceneRequiresPerFrameResolution([model3d(1, "glb")])).toBe(true);
  });

  it("holds a 3D layer whose animation is stopped or that has nothing loaded", () => {
    expect(sceneRequiresPerFrameResolution([model3d(0, "glb")])).toBe(false);
    expect(sceneRequiresPerFrameResolution([model3d(1, undefined)])).toBe(false);
  });
});

describe("clip fade preview scheduling", () => {
  it("re-resolves a fading clip on every frame instead of holding its first-frame opacity", () => {
    const track = makeTrack({ id: "video", type: "video", index: 0, visible: true });
    const memory = makeClip({
      id: "memory", trackId: track.id, mediaType: "video", currentAssetId: "asset",
      status: "generated", startMs: 0, durationMs: 3000, fadeInMs: 250, fadeOutMs: 250
    });
    // The layer set from the clip's first frame carries the fade-in's opacity 0.
    const { layers } = computeActiveLayersWithHorizon([track], [memory], 0);
    expect(layers[0].opacity).toBe(0);
    expect(sceneRequiresPerFrameResolution(layers)).toBe(true);

    const plain = { ...memory, fadeInMs: undefined, fadeOutMs: undefined };
    expect(sceneRequiresPerFrameResolution(computeActiveLayers([track], [plain], 0))).toBe(false);
  });
});


describe("nested fade preview resolution", () => {
  it.each(["alpha", "luma"] as const)("resolves a fading still %s matte every frame", (mode) => {
    const track = makeTrack({ id: "picture", type: "video" });
    const picture = makeClip({ id: "picture", trackId: track.id, mediaType: "image", currentAssetId: "picture", status: "generated", durationMs: 4000, matte: { sourceClipId: "matte", mode } });
    const matte = makeClip({ id: "matte", trackId: track.id, mediaType: "image", currentAssetId: "matte", status: "generated", durationMs: 4000, fadeInMs: 1000 });
    const layers = computeActiveLayers([track], [picture, matte], 250);
    expect(layers).toHaveLength(1);
    expect(sceneRequiresPerFrameResolution(layers)).toBe(true);
  });

  it("resolves adjustment fades on a still scene", () => {
    const adjustment = makeClip({ mediaType: "adjustment", durationMs: 4000, fadeInMs: 1000 });
    expect(sceneRequiresPerFrameResolution([layer(false)], false, [], [adjustment])).toBe(true);
    expect(sceneRequiresPerFrameResolution([layer(false)], false, [], [{ ...adjustment, fadeInMs: 0 }])).toBe(false);
  });
});
