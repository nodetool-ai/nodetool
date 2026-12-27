import { describe, expect, it } from "vitest";

import { DEFAULT_MODEL3D_STYLE, makeClip, makeTrack } from "../src/index.js";
import type { TimelineClip, TimelineTrack } from "../src/index.js";
import {
  computeActiveLayersWithHorizon,
  MAX_VIDEO_LAYERS
} from "../src/render/sceneModel.js";

const clip = (overrides: Partial<TimelineClip>): TimelineClip =>
  makeClip({
    status: "generated",
    currentAssetId: "asset-1",
    mediaType: "video",
    durationMs: 4000,
    ...overrides
  });

const track = (overrides: Partial<TimelineTrack>): TimelineTrack =>
  makeTrack({ type: "video", visible: true, ...overrides });

const group = (overrides: Partial<TimelineClip>): TimelineClip =>
  makeClip({ mediaType: "group", durationMs: 4000, ...overrides });

describe("computeActiveLayersWithHorizon characterization", () => {
  it("drops a child whose group window has not opened and an adjustment inside it", () => {
    const tracks = [
      track({ id: "fx", index: 0 }),
      track({ id: "v", index: 1 }),
      track({ id: "g", index: 2 })
    ];
    const clips = [
      group({ id: "grp", trackId: "g", startMs: 2000, durationMs: 1000 }),
      clip({ id: "kid", trackId: "v", startMs: 0, parentId: "grp" }),
      clip({
        id: "adj",
        trackId: "fx",
        startMs: 0,
        mediaType: "adjustment",
        parentId: "grp",
        effects: [{ id: "e", type: "color", enabled: true, brightness: 0.5 }]
      }),
      clip({ id: "free", trackId: "v", startMs: 0 })
    ];
    const before = computeActiveLayersWithHorizon(tracks, clips, 1000);
    expect(before.layers.map((l) => l.clipId)).toEqual(["free"]);
    expect(before.adjustments).toEqual([]);
    expect(before.nextChangeMs).toBe(2000);

    const inside = computeActiveLayersWithHorizon(tracks, clips, 2500);
    expect(inside.layers.map((l) => l.clipId).sort()).toEqual(["free", "kid"]);
    expect(inside.adjustments).toHaveLength(1);
    expect(inside.nextChangeMs).toBe(3000);

    const after = computeActiveLayersWithHorizon(tracks, clips, 3000);
    expect(after.layers.map((l) => l.clipId)).toEqual(["free"]);
    expect(after.adjustments).toEqual([]);
  });

  it("counts a fresh 3D bake against the video cap and names the dropped clip", () => {
    const hash = "h1";
    const style = {
      ...DEFAULT_MODEL3D_STYLE,
      bake: { assetId: "mp4-1", dependencyHash: hash }
    };
    const tracks = Array.from({ length: MAX_VIDEO_LAYERS + 1 }, (_, i) =>
      track({ id: `t${i}`, index: i })
    );
    const clips = tracks.map((t) =>
      makeClip({
        id: `m-${t.id}`,
        trackId: t.id,
        mediaType: "model3d",
        status: "generated",
        currentAssetId: "glb-1",
        durationMs: 4000,
        model3dStyle: style
      })
    );
    const result = computeActiveLayersWithHorizon(tracks, clips, 100, {
      model3dBakeHash: () => hash
    });
    expect(result.layers).toHaveLength(MAX_VIDEO_LAYERS);
    expect(result.layers.every((l) => l.kind === "video")).toBe(true);
    expect(result.droppedLayers).toEqual([
      { clipId: `m-t${MAX_VIDEO_LAYERS}`, reason: "video_layer_cap" }
    ]);
  });

  it("reports caption word boundaries on the change horizon", () => {
    const tracks = [track({ id: "v", index: 0 })];
    const clips = [
      clip({
        id: "c",
        trackId: "v",
        startMs: 1000,
        durationMs: 5000,
        caption: {
          words: [
            { word: "a", startMs: 0, endMs: 300 },
            { word: "b", startMs: 500, endMs: 900 }
          ]
        }
      })
    ];
    expect(computeActiveLayersWithHorizon(tracks, clips, 1100).nextChangeMs).toBe(1300);
    expect(computeActiveLayersWithHorizon(tracks, clips, 1400).nextChangeMs).toBe(1500);
    expect(computeActiveLayersWithHorizon(tracks, clips, 1600).nextChangeMs).toBe(1900);
  });
});
