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
});
