/**
 * End-to-end AF16 regression test: a transparent WebM VP9 (`yuva420p`) 3D bake
 * decoded through the production Node compositor (`renderTimelineComposited`)
 * over both light and dark solid backgrounds must preserve transparent,
 * semi-transparent, and opaque regions.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  computeModel3DBakeHash,
  DEFAULT_MODEL3D_STYLE,
  makeClip,
  makeSequence,
  makeTrack
} from "@nodetool-ai/timeline";

import { renderTimelineComposited } from "../src/nodes/timeline/compositeRender.js";
import { resolveTimelineOutput } from "../src/nodes/timeline/outputFormats.js";
import { libavHasEncoder, openFrameEncoder } from "../src/nodes/timeline/rawFrames.js";

const WIDTH = 48;
const HEIGHT = 32;
const FPS = 4;

/**
 * Three vertical bands (each 16px wide):
 * - Left [0..15]: fully transparent (alpha=0)
 * - Middle [16..31]: 50% blue (0, 0, 255, alpha=128)
 * - Right [32..47]: opaque blue (0, 0, 255, alpha=255)
 */
function threeBandBakeFrame(): Uint8Array {
  const rgba = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const idx = (y * WIDTH + x) * 4;
      if (x < 16) {
        rgba[idx + 3] = 0;
      } else if (x < 32) {
        rgba[idx + 2] = 255;
        rgba[idx + 3] = 128;
      } else {
        rgba[idx + 2] = 255;
        rgba[idx + 3] = 255;
      }
    }
  }
  return rgba;
}

function samplePixel(rgba: Uint8Array, x: number, y: number): [number, number, number, number] {
  const idx = (y * WIDTH + x) * 4;
  return [rgba[idx]!, rgba[idx + 1]!, rgba[idx + 2]!, rgba[idx + 3]!];
}

const hasVp9 = await libavHasEncoder("libvpx-vp9");

describe.runIf(hasVp9)("transparent VP9 3D bake compositing in renderTimelineComposited (AF16)", () => {
  let directory = "";
  let bakeFile = "";

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "timeline-vp9-alpha-composite-"));
    const output = resolveTimelineOutput({ format: "webm", alpha: true });
    bakeFile = join(directory, `bake.${output.extension}`);
    const encoder = openFrameEncoder({
      outPath: bakeFile,
      width: WIDTH,
      height: HEIGHT,
      fps: FPS,
      encoderArgs: output.encoderArgs
    });
    const frame = threeBandBakeFrame();
    for (let i = 0; i < 4; i++) {
      await encoder.write(frame);
    }
    await encoder.finish();
  }, 60_000);

  afterAll(async () => {
    if (directory) {
      await rm(directory, { recursive: true, force: true });
    }
  });

  async function compositeOver(backgroundHex: string): Promise<Uint8Array> {
    // Lower track index sits on top in NodeTool's timeline scene model.
    const fgTrack = makeTrack({ id: "t-3d", type: "overlay", index: 0 });
    const bgTrack = makeTrack({ id: "t-bg", type: "video", index: 1 });
    const bgClip = makeClip({
      id: "bg-rect",
      name: "Backdrop",
      trackId: bgTrack.id,
      mediaType: "shape",
      status: "generated",
      startMs: 0,
      durationMs: 1000,
      shapeStyle: {
        kind: "rect",
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        fill: backgroundHex
      }
    });
    const modelClip = makeClip({
      id: "clip-3d",
      name: "Baked 3D",
      trackId: fgTrack.id,
      mediaType: "model3d",
      status: "generated",
      currentAssetId: "model-asset",
      startMs: 0,
      durationMs: 1000,
      model3dStyle: {
        ...structuredClone(DEFAULT_MODEL3D_STYLE),
        background: { transparent: true }
      }
    });
    const doc = makeSequence({
      width: WIDTH,
      height: HEIGHT,
      fps: FPS,
      durationMs: 1000,
      tracks: [bgTrack, fgTrack],
      clips: [bgClip, modelClip]
    });
    modelClip.model3dStyle = {
      ...modelClip.model3dStyle!,
      bake: {
        assetId: "vp9-alpha-bake",
        dependencyHash: computeModel3DBakeHash(modelClip, doc)
      }
    };

    const frames: Uint8Array[] = [];
    const result = await renderTimelineComposited({
      sequence: doc,
      width: WIDTH,
      height: HEIGHT,
      fps: FPS,
      durationMs: 1000,
      resolveAssetPath: async (id) => (id === "vp9-alpha-bake" ? bakeFile : null),
      outPath: "unused",
      writeFrame: async (_index, frame) => {
        frames.push(frame);
      }
    });
    expect(result).toMatchObject({ complete: true, diagnostics: [] });
    expect(frames.length).toBeGreaterThanOrEqual(2);
    return frames[1]!;
  }

  it("reveals a light backdrop through transparent pixels and blends semi-transparent pixels", async () => {
    const frame = await compositeOver("#f0e020");
    // Left (alpha 0): backdrop yellow (#f0e020 -> 240, 224, 32)
    const [lr, lg, lb, la] = samplePixel(frame, 8, 16);
    expect(lr).toBeGreaterThan(220);
    expect(lg).toBeGreaterThan(200);
    expect(lb).toBeLessThan(60);
    expect(la).toBe(255);

    // Middle (alpha ~128): blended blue over yellow
    const [mr, mg, mb] = samplePixel(frame, 24, 16);
    expect(mr).toBeGreaterThan(80);
    expect(mr).toBeLessThan(165);
    expect(mg).toBeGreaterThan(75);
    expect(mg).toBeLessThan(155);
    expect(mb).toBeGreaterThan(100);
    expect(mb).toBeLessThan(190);

    // Right (alpha 255): opaque blue
    const [rr, rg, rb] = samplePixel(frame, 40, 16);
    expect(rr).toBeLessThan(30);
    expect(rg).toBeLessThan(30);
    expect(rb).toBeGreaterThan(225);
  }, 60_000);

  it("reveals a dark red backdrop through transparent pixels and blends semi-transparent pixels", async () => {
    const frame = await compositeOver("#401010");
    // Left (alpha 0): dark red backdrop (#401010 -> 64, 16, 16)
    const [lr, lg, lb] = samplePixel(frame, 8, 16);
    expect(lr).toBeGreaterThan(45);
    expect(lr).toBeLessThan(85);
    expect(lg).toBeLessThan(35);
    expect(lb).toBeLessThan(35);

    // Middle (alpha ~128): blended blue over dark red
    const [mr, , mb] = samplePixel(frame, 24, 16);
    expect(mr).toBeGreaterThan(15);
    expect(mr).toBeLessThan(55);
    expect(mb).toBeGreaterThan(100);
    expect(mb).toBeLessThan(185);

    // Right (alpha 255): opaque blue
    const [rr, rg, rb] = samplePixel(frame, 40, 16);
    expect(rr).toBeLessThan(30);
    expect(rg).toBeLessThan(30);
    expect(rb).toBeGreaterThan(225);
  }, 60_000);
});
