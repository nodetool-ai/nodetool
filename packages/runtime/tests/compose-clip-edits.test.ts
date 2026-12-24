/**
 * The composed clip keeps the base clip's length, size, rate and sound, and
 * changes the picture only inside the edited ranges.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clipEditSegments, type ClipEdit } from "@nodetool-ai/protocol";

import {
  composeClipEdits,
  fitClipEditResult
} from "../src/compose-clip-edits.js";
import {
  decodeAudioToPcm,
  openRgbaFrameReader,
  packetTimes,
  probeMedia
} from "../src/media/index.js";
import { generateMedia } from "../src/media/testing.js";

const FPS = 24;
let dir: string;
let base: Uint8Array;
let red: Uint8Array;
let green: Uint8Array;

async function make(
  name: string,
  video: string,
  audio?: string
): Promise<Uint8Array> {
  const outPath = path.join(dir, name);
  await generateMedia({
    outPath,
    video: { source: video },
    ...(audio && { audio: { source: audio } })
  });
  return new Uint8Array(await readFile(outPath));
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "compose-clip-edits-test-"));
  base = await make(
    "base.mp4",
    `color=c=blue:size=128x72:rate=${FPS}:duration=4`,
    "sine=frequency=440:duration=4"
  );
  // Longer than the range it replaces, another size and rate.
  red = await make("red.mp4", "color=c=red:size=64x48:rate=30:duration=1.5");
  green = await make(
    "green.mp4",
    "color=c=green:size=128x72:rate=24:duration=0.5"
  );
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** The dominant channel of every frame: "r", "g" or "b". */
async function colors(bytes: Uint8Array): Promise<string> {
  const file = path.join(dir, `probe-${Math.random()}.mp4`);
  await writeFile(file, bytes);
  const reader = await openRgbaFrameReader({
    filePath: file,
    filter: "scale=8:8"
  });
  if (!reader) {
    throw new Error("No video stream");
  }
  let out = "";
  try {
    let frame = await reader.next();
    while (frame) {
      const [r, g, blue] = frame.rgba;
      out += r > g && r > blue ? "r" : g > blue ? "g" : "b";
      frame = await reader.next();
    }
  } finally {
    await reader.close();
  }
  return out;
}

async function sound(bytes: Uint8Array): Promise<Float32Array> {
  const file = path.join(dir, `sound-${Math.random()}.mp4`);
  await writeFile(file, bytes);
  return (await decodeAudioToPcm(file, { sampleRate: 8000, channels: 1 }))
    .samples;
}

const kept = (
  id: string,
  start: number,
  end: number,
  asset: string
): ClipEdit => ({
  id,
  base_asset_id: "base",
  start_seconds: start,
  end_seconds: end,
  frame_seconds: start,
  comment: "",
  marks: [],
  status: "kept",
  result_asset_id: asset,
  created_by: "user"
});

describe("composeClipEdits", () => {
  it("changes the picture only inside the range and keeps the sound", async () => {
    const segments = clipEditSegments("base", 4, [kept("a", 1, 2, "red")]);
    const out = await composeClipEdits({
      base,
      segments,
      results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
    });

    const probe = await probeMedia(out);
    expect(probe.video?.displayWidth).toBe(128);
    expect(probe.video?.displayHeight).toBe(72);
    expect(probe.video?.nominalFps).toBe(FPS);
    expect((await packetTimes(out))?.length).toBe(4 * FPS);
    expect(Math.abs((probe.durationSec ?? 0) - 4)).toBeLessThanOrEqual(1 / FPS);
    expect(await colors(out)).toBe(
      "b".repeat(FPS) + "r".repeat(FPS) + "b".repeat(2 * FPS)
    );

    const before = await sound(base);
    const after = await sound(out);
    expect(after.length).toBeGreaterThanOrEqual(4 * 8000 - 400);
    expect(after).toEqual(before.subarray(0, after.length));
    expect(before.length - after.length).toBeLessThan(400);
  });

  it("layers a later edit over an earlier one", async () => {
    const segments = clipEditSegments("base", 4, [
      kept("a", 1, 2, "red"),
      kept("b", 1.5, 2, "green")
    ]);
    const out = await composeClipEdits({
      base,
      segments,
      results: new Map([
        ["red", { bytes: red, rangeSeconds: 1 }],
        ["green", { bytes: green, rangeSeconds: 0.5 }]
      ])
    });
    expect(await colors(out)).toBe(
      "b".repeat(FPS) +
        "r".repeat(FPS / 2) +
        "g".repeat(FPS / 2) +
        "b".repeat(2 * FPS)
    );
  });

  it("refuses segments of another clip length", async () => {
    await expect(
      composeClipEdits({
        base,
        segments: clipEditSegments("base", 6, []),
        results: new Map()
      })
    ).rejects.toThrow(/length/);
  });

  it("stops when aborted", async () => {
    await expect(
      composeClipEdits({
        base,
        segments: clipEditSegments("base", 4, []),
        results: new Map(),
        signal: AbortSignal.abort()
      })
    ).rejects.toThrow();
  });

  it("composes a variable-frame-rate base clip and retimes a variable-frame-rate edit result accurately", async () => {
    // 240 frames spanning 10 s on a 30 fps lattice (4 of every 5 frames kept):
    // nominalFps is 30, so nb_frames / nominalFps would falsely read 8 s.
    const vfrBasePath = path.join(dir, "vfr-base.mp4");
    await generateMedia({
      outPath: vfrBasePath,
      video: {
        source: "color=c=blue:size=128x72:rate=30:duration=10",
        filter: "select='lt(mod(n\\,5)\\,4)'"
      },
      audio: { source: "sine=frequency=440:duration=10" }
    });
    const vfrBase = new Uint8Array(await readFile(vfrBasePath));
    const baseProbe = await probeMedia(vfrBase, { frameRatePackets: Infinity });
    const baseTimes = await packetTimes(vfrBase);
    expect(baseProbe.video?.nominalFps).toBe(30);
    expect(baseProbe.video?.constantFrameRate).toBe(false);
    expect(baseTimes?.length).toBe(240);

    // 96 frames spanning 4 s on a 60 fps lattice (2 of every 5 frames kept),
    // red for the first 2 s and green for the last 2 s.
    const vfrResultPath = path.join(dir, "vfr-result.mp4");
    await generateMedia({
      outPath: vfrResultPath,
      video: {
        source: "color=c=red:size=128x72:rate=60:duration=4",
        filter: "drawbox=color=green:t=fill:enable='gte(t,2)',select='lt(mod(n\\,5)\\,2)'"
      }
    });
    const vfrResult = new Uint8Array(await readFile(vfrResultPath));
    const resultProbe = await probeMedia(vfrResult, { frameRatePackets: Infinity });
    const resultTimes = await packetTimes(vfrResult);
    expect(resultProbe.video?.nominalFps).toBe(60);
    expect(resultProbe.video?.constantFrameRate).toBe(false);
    expect(resultTimes?.length).toBe(96);

    const segments = clipEditSegments("base", 10, [kept("vfr-edit", 4, 6, "vfr-res")]);
    const out = await composeClipEdits({
      base: vfrBase,
      segments,
      results: new Map([["vfr-res", { bytes: vfrResult, rangeSeconds: 2 }]])
    });

    const outProbe = await probeMedia(out);
    const outFps = outProbe.video?.nominalFps ?? outProbe.video?.averageFps ?? 0;
    expect(outFps).toBeGreaterThanOrEqual(20);
    expect(outFps).toBeLessThanOrEqual(30);
    expect(Math.abs((outProbe.durationSec ?? 0) - 10)).toBeLessThanOrEqual(0.1);

    const frameColors = await colors(out);
    const total = frameColors.length;
    expect(Math.abs(total - Math.round(10 * outFps))).toBeLessThanOrEqual(1);
    const expectedBlueBefore = Math.round(4 * outFps);
    const expectedRed = Math.round(1 * outFps);
    const expectedGreen = Math.round(1 * outFps);
    const expectedBlueAfter = total - expectedBlueBefore - expectedRed - expectedGreen;
    expect(frameColors).toBe(
      "b".repeat(expectedBlueBefore) +
        "r".repeat(expectedRed) +
        "g".repeat(expectedGreen) +
        "b".repeat(expectedBlueAfter)
    );
  });

  it("rejects a base segment whose source window extends past probed base duration", async () => {
    await expect(
      composeClipEdits({
        base,
        segments: [{ asset_id: "base", in_seconds: 10, duration_seconds: 4, edit_id: null }],
        results: new Map()
      })
    ).rejects.toThrow(/source window|bounds|duration|media/i);

    await expect(
      composeClipEdits({
        base,
        segments: [
          { asset_id: "base", in_seconds: 1, duration_seconds: 3.5, edit_id: null },
          { asset_id: "green", in_seconds: 0, duration_seconds: 0.5, edit_id: "a" }
        ],
        results: new Map([["green", { bytes: green, rangeSeconds: 0.5 }]])
      })
    ).rejects.toThrow(/source window|bounds|duration|media/i);
  });

  it("rejects an edit segment whose source window extends past its result range", async () => {
    await expect(
      composeClipEdits({
        base,
        segments: [
          { asset_id: "base", in_seconds: 0, duration_seconds: 1, edit_id: null },
          { asset_id: "red", in_seconds: 0.5, duration_seconds: 1, edit_id: "a" },
          { asset_id: "base", in_seconds: 2, duration_seconds: 2, edit_id: null }
        ],
        results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
      })
    ).rejects.toThrow(/source window|bounds|range|duration/i);
  });

  it("rejects segments or retiming expansions that exceed duration or retime budgets", async () => {
    await expect(
      composeClipEdits({
        base,
        segments: [{ asset_id: "base", in_seconds: 0, duration_seconds: 400, edit_id: null }],
        results: new Map()
      })
    ).rejects.toThrow(/maximum|duration|budget/i);

    // 0.1 s clip stretched to 4 s is a 40x expansion.
    const tiny = await make("tiny.mp4", "color=c=red:size=32x32:rate=24:duration=0.1");
    await expect(
      composeClipEdits({
        base,
        segments: [{ asset_id: "tiny", in_seconds: 0, duration_seconds: 4, edit_id: "a" }],
        results: new Map([["tiny", { bytes: tiny, rangeSeconds: 4 }]])
      })
    ).rejects.toThrow(/retim|budget|limit|factor/i);
  });
});

describe("fitClipEditResult", () => {
  it("cuts the range out of the slice, exactly as long as the range", async () => {
    // A 4 s answer for a 2 s slice, red for the first half. The range is the
    // second second of the slice.
    const file = path.join(dir, "halves.mp4");
    await generateMedia({
      outPath: file,
      video: {
        source: `color=c=red:size=128x72:rate=${FPS}:duration=4`,
        filter: "drawbox=color=green:t=fill:enable='gte(t,2)'"
      }
    });
    const out = await fitClipEditResult({
      result: new Uint8Array(await readFile(file)),
      sliceSeconds: 2,
      offsetSeconds: 1,
      durationSeconds: 1
    });
    expect((await probeMedia(out)).audio).toBeNull();
    expect(await colors(out)).toBe("g".repeat(FPS));
  });

  it("retimes a variable-frame-rate model answer from its actual duration", async () => {
    // 96 frames spanning 4 s on a 60 fps lattice (red 0..2 s, green 2..4 s).
    // Under nb_frames / nominalFps (96 / 60 = 1.6 s), retiming to a 2 s slice
    // would stretch by 1.25x instead of compressing by 0.5x and cut red frames.
    const file = path.join(dir, "vfr-halves.mp4");
    await generateMedia({
      outPath: file,
      video: {
        source: "color=c=red:size=128x72:rate=60:duration=4",
        filter: "drawbox=color=green:t=fill:enable='gte(t,2)',select='lt(mod(n\\,5)\\,2)'"
      }
    });
    const out = await fitClipEditResult({
      result: new Uint8Array(await readFile(file)),
      sliceSeconds: 2,
      offsetSeconds: 1,
      durationSeconds: 1
    });
    const outProbe = await probeMedia(out);
    expect(outProbe.audio).toBeNull();
    expect(Math.abs((outProbe.durationSec ?? 0) - 1)).toBeLessThanOrEqual(0.05);
    const frameColors = await colors(out);
    expect(frameColors.length).toBeGreaterThanOrEqual(20);
    expect(frameColors).toBe("g".repeat(frameColors.length));
  });

  it("refuses a range outside the slice", async () => {
    await expect(
      fitClipEditResult({
        result: red,
        sliceSeconds: 1,
        offsetSeconds: 0.5,
        durationSeconds: 1
      })
    ).rejects.toThrow(/inside/);
  });

  it("rejects excessive duration, retiming expansion, and frame-budget requests before encoding", async () => {
    await expect(
      fitClipEditResult({
        result: red,
        sliceSeconds: 400,
        offsetSeconds: 0,
        durationSeconds: 10
      })
    ).rejects.toThrow(/maximum|duration/i);

    await expect(
      fitClipEditResult({
        result: green,
        sliceSeconds: 20,
        offsetSeconds: 0,
        durationSeconds: 20
      })
    ).rejects.toThrow(/retim|budget|limit|factor/i);

    // 20 s at 120 fps = 2400 frames; retiming 8x to 160 s stays within the
    // duration (300 s) and retime (10x) limits but exceeds the 18,000-frame budget.
    const highFps = await make(
      "high-fps.mp4",
      "color=c=blue:size=16x16:rate=120:duration=20"
    );
    await expect(
      fitClipEditResult({
        result: highFps,
        sliceSeconds: 160,
        offsetSeconds: 0,
        durationSeconds: 160
      })
    ).rejects.toThrow(/frame budget|frames/i);
  });
});
