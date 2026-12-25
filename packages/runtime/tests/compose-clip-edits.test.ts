/**
 * The composed clip keeps the base clip's length, size, rate and sound, and
 * changes the picture only inside the edited ranges.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ALL_FORMATS,
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output
} from "mediabunny";
import { clipEditSegments, type ClipEdit } from "@nodetool-ai/protocol";

import {
  composeClipEdits,
  fitClipEditResult
} from "../src/compose-clip-edits.js";
import { mp4DurationSeconds } from "../src/providers/video-duration.js";
import {
  decodeAudioToPcm,
  openRgbaFrameReader,
  packetTimes,
  probeMedia
} from "../src/media/index.js";
import {
  resolveAudioEncoder,
  resolveVideoEncoder,
  runFfmpeg,
  videoEncoderCliArgs
} from "../src/media/ffmpeg.js";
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

/**
 * Remux `source` into an MP4 whose primary video packets start `videoOffsetSeconds`
 * late, without relying on FFmpeg's version-dependent `-itsoffset` CFR padding.
 */
async function makeLateStartingVideoMp4(
  source: Uint8Array,
  videoOffsetSeconds: number,
  options: { includeAudio: boolean }
): Promise<Uint8Array> {
  const input = new Input({
    source: new BufferSource(source),
    formats: ALL_FORMATS
  });
  try {
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack || !videoTrack.codec) {
      throw new Error("Expected a decodable primary video track");
    }
    const videoDecoderConfig = await videoTrack.getDecoderConfig();
    if (!videoDecoderConfig) {
      throw new Error("Expected video decoder configuration");
    }

    const audioTrack = options.includeAudio
      ? await input.getPrimaryAudioTrack()
      : null;
    if (options.includeAudio && (!audioTrack || !audioTrack.codec)) {
      throw new Error("Expected a decodable primary audio track");
    }
    const audioDecoderConfig = audioTrack
      ? await audioTrack.getDecoderConfig()
      : null;
    if (audioTrack && !audioDecoderConfig) {
      throw new Error("Expected audio decoder configuration");
    }

    const target = new BufferTarget();
    const output = new Output({
      format: new Mp4OutputFormat(),
      target
    });
    const videoSource = new EncodedVideoPacketSource(videoTrack.codec);
    output.addVideoTrack(videoSource);
    const audioSource =
      audioTrack && audioTrack.codec
        ? new EncodedAudioPacketSource(audioTrack.codec)
        : null;
    if (audioSource) {
      output.addAudioTrack(audioSource);
    }

    await output.start();
    const videoSink = new EncodedPacketSink(videoTrack);
    let firstVideo = true;
    for await (const packet of videoSink.packets()) {
      await videoSource.add(
        packet.clone({ timestamp: packet.timestamp + videoOffsetSeconds }),
        firstVideo ? { decoderConfig: videoDecoderConfig } : undefined
      );
      firstVideo = false;
    }
    videoSource.close();

    if (audioTrack && audioSource && audioDecoderConfig) {
      const audioSink = new EncodedPacketSink(audioTrack);
      let firstAudio = true;
      let audioShift = 0;
      for await (const packet of audioSink.packets()) {
        if (firstAudio && packet.timestamp < 0) {
          audioShift = -packet.timestamp;
        }
        await audioSource.add(
          audioShift > 0
            ? packet.clone({ timestamp: packet.timestamp + audioShift })
            : packet,
          firstAudio ? { decoderConfig: audioDecoderConfig } : undefined
        );
        firstAudio = false;
      }
      audioSource.close();
    }

    await output.finalize();
    if (!target.buffer) {
      throw new Error("Expected finalized MP4 buffer");
    }
    return new Uint8Array(target.buffer);
  } finally {
    input.dispose();
  }
}

async function makeHeldFinalFrameVfrClip(name: string): Promise<Uint8Array> {
  // 2 s of red VFR frames (30 fps lattice dropping 1 of every 5 frames, keeping
  // frame 59 so segment 1 ends at 2.0 s) followed by 1 green frame held for 3 s
  // (video track ends at 5.0 s), paired with 5 s of AAC audio.
  const seg1 = path.join(dir, `${name}-seg1.mp4`);
  const seg2 = path.join(dir, `${name}-seg2.mp4`);
  const listFile = path.join(dir, `${name}-concat.txt`);
  const outPath = path.join(dir, name);
  const videoEncoder = await resolveVideoEncoder("libx264", undefined);
  const audioCodec = await resolveAudioEncoder("aac");

  await runFfmpeg([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:size=128x72:rate=30:duration=2",
    "-fps_mode",
    "passthrough",
    "-vf",
    "select='not(eq(mod(n\\,5)\\,2))'",
    "-video_track_timescale",
    "30000",
    ...videoEncoderCliArgs(videoEncoder, "yuv420p"),
    seg1
  ]);
  await runFfmpeg([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=green:size=128x72:rate=1/3:duration=3",
    "-video_track_timescale",
    "30000",
    ...videoEncoderCliArgs(videoEncoder, "yuv420p"),
    seg2
  ]);
  await writeFile(listFile, `file '${seg1}'\nfile '${seg2}'\n`);
  await runFfmpeg([
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    listFile,
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=5",
    "-map",
    "0:v:0",
    "-c:v",
    "copy",
    "-map",
    "1:a:0",
    "-c:a",
    audioCodec,
    outPath
  ]);
  return new Uint8Array(await readFile(outPath));
}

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

  it("preserves a VFR clip with audio whose final frame is intentionally held", async () => {
    const heldBase = await makeHeldFinalFrameVfrClip("vfr-held-base.mp4");
    const heldProbe = await probeMedia(heldBase, { frameRatePackets: Infinity });
    const heldTimes = await packetTimes(heldBase);
    expect(heldProbe.video?.constantFrameRate).toBe(false);
    expect(heldProbe.audio).not.toBeNull();
    expect(heldTimes?.length).toBe(49);

    const blueEdit = await make(
      "blue-held-edit.mp4",
      "color=c=blue:size=128x72:rate=24:duration=1"
    );
    const segments = clipEditSegments("base", 5, [
      kept("held-edit", 3, 4, "blue-edit")
    ]);
    const out = await composeClipEdits({
      base: heldBase,
      segments,
      results: new Map([["blue-edit", { bytes: blueEdit, rangeSeconds: 1 }]])
    });

    const outProbe = await probeMedia(out);
    const outFps = outProbe.video?.nominalFps ?? outProbe.video?.averageFps ?? 0;
    expect(Math.abs((outProbe.durationSec ?? 0) - 5)).toBeLessThanOrEqual(0.15);

    const frameColors = await colors(out);
    const total = frameColors.length;
    expect(Math.abs(total - Math.round(5 * outFps))).toBeLessThanOrEqual(1);
    const redEnd = Math.round(2 * outFps);
    const blueStart = Math.round(3 * outFps);
    const blueEnd = Math.round(4 * outFps);
    expect(frameColors.slice(0, redEnd)).toBe("r".repeat(redEnd));
    expect(frameColors.slice(redEnd, blueStart)).toBe(
      "g".repeat(blueStart - redEnd)
    );
    expect(frameColors.slice(blueStart, blueEnd)).toBe(
      "b".repeat(blueEnd - blueStart)
    );
    expect(frameColors.slice(blueEnd)).toBe("g".repeat(total - blueEnd));
  });

  it("ignores excess audio duration beyond the video track when measuring clip length", async () => {
    const shortVideoLongAudio = await make(
      "short-video-long-audio.mp4",
      `color=c=blue:size=128x72:rate=${FPS}:duration=2`,
      "sine=frequency=440:duration=5"
    );
    await expect(
      composeClipEdits({
        base: shortVideoLongAudio,
        segments: clipEditSegments("base", 5, []),
        results: new Map()
      })
    ).rejects.toThrow(/length/i);

    const out = await composeClipEdits({
      base: shortVideoLongAudio,
      segments: clipEditSegments("base", 2, []),
      results: new Map()
    });
    const outProbe = await probeMedia(out);
    expect(Math.abs((outProbe.durationSec ?? 0) - 2)).toBeLessThanOrEqual(
      1 / FPS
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

  it("rejects a base segment ending past baseDuration even within total composition tolerance", async () => {
    // base is 4.0 s; total covered duration 4.2 s is within LENGTH_TOLERANCE_SECONDS (0.25 s),
    // yet the base segment asks for 0..4.2 s past the probed 4.0 s source media.
    await expect(
      composeClipEdits({
        base,
        segments: [
          { asset_id: "base", in_seconds: 0, duration_seconds: 4.2, edit_id: null }
        ],
        results: new Map()
      })
    ).rejects.toThrow(/source window|probed media duration/i);

    await expect(
      composeClipEdits({
        base,
        segments: [
          { asset_id: "base", in_seconds: 0, duration_seconds: 1, edit_id: null },
          { asset_id: "red", in_seconds: 0, duration_seconds: 1, edit_id: "a" },
          { asset_id: "base", in_seconds: 2, duration_seconds: 2.2, edit_id: null }
        ],
        results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
      })
    ).rejects.toThrow(/source window|probed media duration/i);
  });

  it("accepts a trailing base segment matching a real AAC audio tail while still rejecting out-of-bounds base windows (O-BE-1 / F15)", async () => {
    // 4.0 s video track with a 4.12 s audio track (120 ms AAC audio tail).
    const baseWithTail = await make(
      "base-audio-tail.mp4",
      `color=c=blue:size=128x72:rate=${FPS}:duration=4`,
      "sine=frequency=440:duration=4.12"
    );
    const containerDuration = mp4DurationSeconds(baseWithTail);
    expect(containerDuration).not.toBeNull();
    expect(containerDuration!).toBeGreaterThan(4.05);
    expect(containerDuration!).toBeLessThanOrEqual(4.25);

    // Caller lays out segments from mp4DurationSeconds (container duration)
    // with an edit in the middle [1, 2], leaving trailing base [2, containerDuration].
    const segments = clipEditSegments("base", containerDuration!, [
      kept("mid", 1, 2, "red")
    ]);
    const out = await composeClipEdits({
      base: baseWithTail,
      segments,
      results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
    });

    const outProbe = await probeMedia(out);
    expect(Math.abs((outProbe.durationSec ?? 0) - 4)).toBeLessThanOrEqual(
      1 / FPS
    );
    expect(await colors(out)).toBe(
      "b".repeat(FPS) + "r".repeat(FPS) + "b".repeat(2 * FPS)
    );
    const before = await sound(baseWithTail);
    const after = await sound(out);
    expect(after.length).toBeGreaterThanOrEqual(4 * 8000 - 400);
    // Exclude the final ~20 ms resampler EOF edge where the unclipped 4.12 s
    // source still has future samples for the 8 kHz FIR filter.
    const checkedSamples = 4 * 8000 - 400;
    expect(after.subarray(0, checkedSamples)).toEqual(
      before.subarray(0, checkedSamples)
    );

    // A non-trailing base segment extending into the audio tail must still be rejected.
    await expect(
      composeClipEdits({
        base: baseWithTail,
        segments: [
          {
            asset_id: "base",
            in_seconds: 0.5,
            duration_seconds: containerDuration! - 0.5,
            edit_id: null
          },
          { asset_id: "green", in_seconds: 0, duration_seconds: 0.5, edit_id: "a" }
        ],
        results: new Map([["green", { bytes: green, rangeSeconds: 0.5 }]])
      })
    ).rejects.toThrow(/source window|probed media duration/i);

    // A trailing base segment extending past containerDuration + tolerance must still be rejected.
    await expect(
      composeClipEdits({
        base: baseWithTail,
        segments: [
          { asset_id: "base", in_seconds: 0, duration_seconds: 1, edit_id: null },
          { asset_id: "red", in_seconds: 0, duration_seconds: 1, edit_id: "a" },
          {
            asset_id: "base",
            in_seconds: 2,
            duration_seconds: containerDuration! - 2 + 0.08,
            edit_id: null
          }
        ],
        results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
      })
    ).rejects.toThrow(/source window|probed media duration/i);

    // Without an audio track / audio tail, extending past video duration is still rejected (F15).
    const videoOnly = await make(
      "video-only-4s.mp4",
      `color=c=blue:size=128x72:rate=${FPS}:duration=4`
    );
    await expect(
      composeClipEdits({
        base: videoOnly,
        segments: [
          { asset_id: "base", in_seconds: 0, duration_seconds: 1, edit_id: null },
          { asset_id: "red", in_seconds: 0, duration_seconds: 1, edit_id: "a" },
          { asset_id: "base", in_seconds: 2, duration_seconds: 2.12, edit_id: null }
        ],
        results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
      })
    ).rejects.toThrow(/source window|probed media duration/i);
  });

  it("rejects trailing base overruns caused only by a longer secondary video track when primary audio has no tail (F36)", async () => {
    const multiTrackPath = path.join(dir, "multi-track-secondary-video.mp4");
    const videoEncoder = await resolveVideoEncoder("libx264", undefined);
    const audioCodec = await resolveAudioEncoder("aac");
    await runFfmpeg([
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=blue:size=128x72:rate=${FPS}:duration=4`,
      "-f",
      "lavfi",
      "-i",
      `color=c=red:size=128x72:rate=${FPS}:duration=4.15`,
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=4",
      "-map",
      "0:v:0",
      "-map",
      "1:v:0",
      "-map",
      "2:a:0",
      ...videoEncoderCliArgs(videoEncoder, "yuv420p"),
      "-c:a",
      audioCodec,
      multiTrackPath
    ]);
    const multiTrack = new Uint8Array(await readFile(multiTrackPath));
    const containerDuration = mp4DurationSeconds(multiTrack);
    expect(containerDuration).not.toBeNull();
    expect(containerDuration!).toBeGreaterThan(4.14);
    expect(containerDuration!).toBeLessThanOrEqual(4.25);

    // A trailing base segment extending to the 4.15+ s secondary video track
    // must be rejected because primary video and primary audio are both 4.00 s.
    await expect(
      composeClipEdits({
        base: multiTrack,
        segments: clipEditSegments("base", containerDuration!, [
          kept("mid", 1, 2, "red")
        ]),
        results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
      })
    ).rejects.toThrow(/source window|probed media duration/i);

    await expect(
      composeClipEdits({
        base: multiTrack,
        segments: [
          {
            asset_id: "base",
            in_seconds: 0,
            duration_seconds: containerDuration!,
            edit_id: null
          }
        ],
        results: new Map()
      })
    ).rejects.toThrow(/source window|probed media duration/i);

    // Segments matching the primary 4.00 s video track still compose cleanly.
    const out = await composeClipEdits({
      base: multiTrack,
      segments: clipEditSegments("base", 4, [kept("mid", 1, 2, "red")]),
      results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
    });
    const outProbe = await probeMedia(out);
    expect(Math.abs((outProbe.durationSec ?? 0) - 4)).toBeLessThanOrEqual(
      1 / FPS
    );
    expect(await colors(out)).toBe(
      "b".repeat(FPS) + "r".repeat(FPS) + "b".repeat(2 * FPS)
    );
  });

  it("composes a late-starting video track whose trailing base segment ends at full container duration (O-BE-19)", async () => {
    const lateVideoOnly = await makeLateStartingVideoMp4(base, 0.08, {
      includeAudio: false
    });
    const videoOnlyTimes = await packetTimes(lateVideoOnly);
    expect(videoOnlyTimes?.length).toBe(4 * FPS);
    expect(Math.min(...(videoOnlyTimes ?? []))).toBeGreaterThanOrEqual(0.075);
    const videoOnlyContainerDuration = mp4DurationSeconds(lateVideoOnly);
    expect(videoOnlyContainerDuration).not.toBeNull();
    expect(videoOnlyContainerDuration!).toBeGreaterThan(4.05);
    expect(videoOnlyContainerDuration!).toBeLessThanOrEqual(4.25);

    const outVideoOnly = await composeClipEdits({
      base: lateVideoOnly,
      segments: clipEditSegments("base", videoOnlyContainerDuration!, [
        kept("mid", 1, 2, "red")
      ]),
      results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
    });
    const outVideoOnlyProbe = await probeMedia(outVideoOnly);
    expect(
      Math.abs((outVideoOnlyProbe.durationSec ?? 0) - 4)
    ).toBeLessThanOrEqual(1 / FPS);
    expect(await colors(outVideoOnly)).toBe(
      "b".repeat(FPS) + "r".repeat(FPS) + "b".repeat(2 * FPS)
    );

    // Late-starting video with audio also composes cleanly and preserves audio.
    const lateWithAudio = await makeLateStartingVideoMp4(base, 0.08, {
      includeAudio: true
    });
    const withAudioTimes = await packetTimes(lateWithAudio);
    expect(withAudioTimes?.length).toBe(4 * FPS);
    expect(Math.min(...(withAudioTimes ?? []))).toBeGreaterThanOrEqual(0.075);
    const audioContainerDuration = mp4DurationSeconds(lateWithAudio);
    expect(audioContainerDuration).not.toBeNull();
    expect(audioContainerDuration!).toBeGreaterThan(4.05);
    expect(audioContainerDuration!).toBeLessThanOrEqual(4.25);

    const outWithAudio = await composeClipEdits({
      base: lateWithAudio,
      segments: clipEditSegments("base", audioContainerDuration!, [
        kept("mid", 1, 2, "red")
      ]),
      results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
    });
    const outWithAudioProbe = await probeMedia(outWithAudio);
    expect(outWithAudioProbe.audio).not.toBeNull();
    expect(
      Math.abs((outWithAudioProbe.durationSec ?? 0) - 4)
    ).toBeLessThanOrEqual(1 / FPS);
    expect(await colors(outWithAudio)).toBe(
      "b".repeat(FPS) + "r".repeat(FPS) + "b".repeat(2 * FPS)
    );

    // Non-trailing overruns and overruns past container end + tolerance are still rejected.
    await expect(
      composeClipEdits({
        base: lateVideoOnly,
        segments: [
          {
            asset_id: "base",
            in_seconds: 0.5,
            duration_seconds: videoOnlyContainerDuration! - 0.5,
            edit_id: null
          },
          {
            asset_id: "green",
            in_seconds: 0,
            duration_seconds: 0.5,
            edit_id: "a"
          }
        ],
        results: new Map([["green", { bytes: green, rangeSeconds: 0.5 }]])
      })
    ).rejects.toThrow(/source window|probed media duration/i);

    await expect(
      composeClipEdits({
        base: lateVideoOnly,
        segments: [
          { asset_id: "base", in_seconds: 0, duration_seconds: 1, edit_id: null },
          { asset_id: "red", in_seconds: 0, duration_seconds: 1, edit_id: "a" },
          {
            asset_id: "base",
            in_seconds: 2,
            duration_seconds: videoOnlyContainerDuration! - 2 + 0.08,
            edit_id: null
          }
        ],
        results: new Map([["red", { bytes: red, rangeSeconds: 1 }]])
      })
    ).rejects.toThrow(/source window|probed media duration/i);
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

  it("retimes a VFR model answer with audio and an intentionally held final frame accurately", async () => {
    // 5 s clip: red for 0..2 s (VFR), green final frame held for 2..5 s, with 5 s audio.
    // Retiming to a 2.5 s slice (0.5x) maps red to 0..1 s and green to 1..2.5 s;
    // cutting [1.5, 2.5] must yield all green frames.
    const heldResult = await makeHeldFinalFrameVfrClip("vfr-held-fit.mp4");
    const out = await fitClipEditResult({
      result: heldResult,
      sliceSeconds: 2.5,
      offsetSeconds: 1.5,
      durationSeconds: 1
    });
    const outProbe = await probeMedia(out);
    expect(outProbe.audio).toBeNull();
    expect(Math.abs((outProbe.durationSec ?? 0) - 1)).toBeLessThanOrEqual(0.1);
    const frameColors = await colors(out);
    expect(frameColors.length).toBeGreaterThanOrEqual(8);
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
