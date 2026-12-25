import "../guest/env/index.mjs";
import { ContextAbortController } from "../guest/host/context-services.mjs";
import { PNG } from "./timeline-process-media.mjs";
import { writeFile, readFile } from "node:fs/promises";
import {
  DEFAULT_VIDEO_ENCODER,
  hasEncoder,
  hasNativeMedia,
  loadMediaModule,
  probeMedia,
  packetTimes,
  openVideoFrameEncoder,
  openRgbaFrameReader,
  decodeAudioToPcm,
  openFilterComplex,
  openFilterGraph,
  muxAudioWithVideoCopy,
  encodeAudioToFile,
  muxStreamCopy,
  transformMedia,
  concatCopy,
  concatSegments,
  convertAudioToWav,
  pngFrames,
  lastFramePng
} from "../guest/host/media-native.mjs";
const root = globalThis.__timelineRoot;
let checks = 0;
function assert(ok, message) {
  if (!ok) throw new Error(message);
  checks++;
}
assert(await hasEncoder("libx264"), "real libx264 discovery");
assert(!(await hasEncoder("missing_codec")), "missing codec discovery");
const path = `${root}/frames.mp4`;
const encoder = await openVideoFrameEncoder({
  outPath: path,
  fps: 1,
  input: "rgba",
  width: 8,
  height: 8,
  spec: {
    codec: "libx264",
    pixelFormat: "yuv420p",
    filter: "scale=out_color_matrix=bt709:out_range=tv",
    options: { preset: "veryfast", crf: "0" }
  }
});
for (const color of [
  [255, 0, 0, 255],
  [0, 255, 0, 255]
]) {
  const pixels = new Uint8Array(256);
  for (let i = 0; i < 256; i += 4) pixels.set(color, i);
  await encoder.write(pixels);
}
await encoder.finish();
// A yellow frame passed the former selected-channel-only reference checks.
const yellowEncoder = await openVideoFrameEncoder({
  outPath: `${root}/wrong-color.mp4`,
  fps: 1,
  input: "rgba",
  width: 8,
  height: 8,
  spec: {
    codec: "libx264",
    pixelFormat: "yuv420p",
    options: { preset: "veryfast", crf: "0" }
  }
});
const yellowPixels = new Uint8Array(256);
for (let i = 0; i < yellowPixels.length; i += 4)
  yellowPixels.set([255, 255, 0, 255], i);
await yellowEncoder.write(yellowPixels);
await yellowEncoder.finish();
const probe = await probeMedia(path);
assert(
  probe.video.width === 8 &&
    probe.video.height === 8 &&
    probe.durationSec === 2,
  "video probe"
);
assert((await packetTimes(path)).length === 2, "packet timestamps");
const reader = await openRgbaFrameReader({
  filePath: path,
  filter:
    "fps=1:round=up,scale=4:4:flags=accurate_rnd+full_chroma_int,format=rgba"
});
const red = await reader.next(),
  green = await reader.next();
assert(
  red.width === 4 && red.rgba[0] > 200 && red.rgba[1] < 30,
  "decoded red pixels"
);
assert(green.rgba[1] > 200 && green.rgba[0] < 30, "decoded green pixels");
assert((await reader.next()) === null, "decode EOF");
await reader.close();
const wav = new Uint8Array(44 + 48000 * 2);
const view = new DataView(wav.buffer);
function str(at, text) {
  for (let i = 0; i < text.length; i++) wav[at + i] = text.charCodeAt(i);
}
str(0, "RIFF");
view.setUint32(4, wav.length - 8, true);
str(8, "WAVEfmt ");
view.setUint32(16, 16, true);
view.setUint16(20, 1, true);
view.setUint16(22, 1, true);
view.setUint32(24, 48000, true);
view.setUint32(28, 96000, true);
view.setUint16(32, 2, true);
view.setUint16(34, 16, true);
str(36, "data");
view.setUint32(40, wav.length - 44, true);
for (let i = 0; i < 48000; i++)
  view.setInt16(
    44 + i * 2,
    Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 48000)),
    true
  );
await writeFile(`${root}/tone.wav`, wav);
const pcm = await decodeAudioToPcm(`${root}/tone.wav`, {
  sampleRate: 24000,
  channels: 1
});
assert(
  pcm.channels === 1 &&
    pcm.samples.length === 24000 &&
    pcm.samples.some((x) => x > 0.2),
  "audio PCM resample"
);
const mix = await openFilterComplex({
  inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "1:a" }],
  graph:
    "[1:a]atrim=start=0:end=1,asetpts=PTS-STARTPTS,volume=0.5,adelay=0|0,apad[aout]",
  output: "aout",
  outputKind: "audio"
});
await muxAudioWithVideoCopy({
  videoPath: path,
  audio: mix.frames(),
  outPath: `${root}/audio.mp4`,
  codec: "aac",
  sampleRate: 48000
});
await mix.close();
const mixed = await probeMedia(`${root}/audio.mp4`);
assert(
  mixed.video.width === 8 && mixed.audio.channels === 2,
  "copied video and AAC audio"
);
const audio = await decodeAudioToPcm(`${root}/audio.mp4`, {
  sampleRate: 48000,
  channels: 1,
  maxSeconds: 2
});
assert(
  audio.samples.some((x) => x > 0.05),
  "muxed audio is audible"
);
let refused = false;
try {
  await probeMedia("/etc/passwd");
} catch {
  refused = true;
}
assert(refused, "outside path refused");
const abort = new ContextAbortController();
abort.abort();
refused = false;
try {
  await probeMedia(path, { signal: abort.signal });
} catch {
  refused = true;
}
assert(refused, "cancelled probe refused");

await writeFile(`${root}/still.png`, new Uint8Array(PNG));
const still = await openRgbaFrameReader({
  filePath: `${root}/still.png`,
  filter: "scale=8:8,format=rgba"
});
const image = await still.next();
assert(
  image.width === 8 && image.rgba[0] === 255 && image.rgba[1] === 0,
  "real PNG decode"
);
await still.close();
await concatSegments({
  outPath: `${root}/concat.mp4`,
  width: 8,
  height: 8,
  fps: 1,
  segments: [
    { kind: "image", filePath: `${root}/still.png`, durationSec: 1 },
    { kind: "video", filePath: path, durationSec: 1, withAudio: false },
    { kind: "blank", durationSec: 1 }
  ],
  videoFilter: "scale=8:8,pad=8:8:(ow-iw)/2:(oh-ih)/2",
  video: {
    codec: "libx264",
    pixelFormat: "yuv420p",
    options: { preset: "veryfast" }
  },
  audioCodec: "aac"
});
const cut = await probeMedia(`${root}/concat.mp4`);
assert(
  cut.audio.channels === 2 && Math.abs(cut.durationSec - 3) < 0.03,
  "rough-cut concat container"
);
const cutFrames = await openRgbaFrameReader({
  filePath: `${root}/concat.mp4`,
  filter: "format=rgba"
});
const first = await cutFrames.next(),
  second = await cutFrames.next(),
  third = await cutFrames.next();
assert(
  first.rgba[0] > 200 &&
    second.rgba[0] > 200 &&
    third.rgba[0] < 30 &&
    (await cutFrames.next()) === null,
  "concat actual frames"
);
await cutFrames.close();
const sampledPngs = [];
for await (const png of pngFrames({ filePath: `${root}/concat.mp4`, seekSec: 0.1, limit: 2 })) {
  sampledPngs.push(png);
}
assert(
  sampledPngs.length === 2 &&
    sampledPngs[0][0] === 0x89 &&
    sampledPngs[0][1] === 0x50 &&
    sampledPngs[0][2] === 0x4e &&
    sampledPngs[0][3] === 0x47,
  "pngFrames encodes PNG via host image codec"
);
const tailPng = await lastFramePng({
  filePath: `${root}/concat.mp4`,
  durationSec: cut.durationSec,
  tailSec: 1
});
assert(
  tailPng instanceof Uint8Array &&
    tailPng.byteLength > 8 &&
    tailPng[0] === 0x89 &&
    tailPng[1] === 0x50 &&
    tailPng[2] === 0x4e &&
    tailPng[3] === 0x47,
  "lastFramePng encodes last video frame as PNG"
);
for (const [name, fn] of [
  ["default deny", () => globalThis.__mediaDenied.hasEncoder("libx264")],
  ["host cancellation", () => globalThis.__mediaCancelled.probe(path)],
  [
    "pixel quota",
    () =>
      globalThis.__mediaLimited.openFilter({
        inputs: [{ filePath: path, kind: "video", label: "in" }],
        graph: "[in]format=rgba[out]",
        output: "out",
        outputKind: "video"
      })
  ],
  [
    "external filter",
    () =>
      globalThis.__host.media.openFilter({
        inputs: [],
        graph: "movie=/etc/passwd[out]",
        output: "out",
        outputKind: "video"
      })
  ],
  [
    "file-reading filter",
    () =>
      globalThis.__host.media.openFilter({
        inputs: [{ filePath: path, kind: "video", label: "in" }],
        graph: "[in]lut3d=file=/etc/passwd[out]",
        output: "out",
        outputKind: "video"
      })
  ],
  [
    "command-file filter",
    () =>
      globalThis.__host.media.openFilter({
        inputs: [{ filePath: path, kind: "video", label: "in" }],
        graph: "[in]sendcmd=f=/etc/passwd,null[out]",
        output: "out",
        outputKind: "video"
      })
  ],
  [
    "codec grant",
    () =>
      globalThis.__host.media.openEncoder({
        outPath: `${root}/denied.mp4`,
        spec: { codec: "mpeg4" }
      })
  ]
]) {
  let failed = false;
  try {
    // A refusal throws at the call, or rejects once the host checked it.
    await fn();
  } catch {
    failed = true;
  }
  assert(failed, name);
}
const invalid = await openVideoFrameEncoder({
  outPath: `${root}/invalid.mp4`,
  fps: 1,
  input: "rgba",
  width: 8,
  height: 8,
  spec: {
    codec: "libx264",
    pixelFormat: "yuv420p",
    options: { preset: "veryfast", crf: 1 }
  }
});
let invalidRefused = false;
try {
  await invalid.write(new Uint8Array(256));
} catch {
  invalidRefused = true;
} finally {
  await invalid.abort();
}
assert(invalidRefused, "invalid codec options release dictionaries");
// Handle ids that are NaN, infinite, not integers or outside the int range
// throw a RangeError before the host converts them to int.
{
  const host = globalThis.__host.media;
  const badIds = [NaN, Infinity, -Infinity, 2 ** 31, -(2 ** 31) - 1, 1.5];
  for (const op of ["next", "write", "finish", "close", "abort"]) {
    for (const id of badIds) {
      let message = "";
      try {
        await host[op](id, new Uint8Array(0));
      } catch (error) {
        message = String(error?.message ?? error);
      }
      assert(message.startsWith("RangeError: "), `${op}(${id}) throws a RangeError, got "${message}"`);
    }
  }
}

// PT14: audio decode batches frames, and convertAudioToWav matches the
// per-sample float to int16 formula.
{
  const seconds = 60, rate = 48000;
  const long = new Uint8Array(44 + seconds * rate * 4);
  const lv = new DataView(long.buffer);
  const lstr = (at, s) => { for (let i = 0; i < s.length; i++) long[at + i] = s.charCodeAt(i); };
  lstr(0, "RIFF"); lv.setUint32(4, long.length - 8, true); lstr(8, "WAVE");
  lstr(12, "fmt "); lv.setUint32(16, 16, true); lv.setUint16(20, 1, true);
  lv.setUint16(22, 2, true); lv.setUint32(24, rate, true); lv.setUint32(28, rate * 4, true);
  lv.setUint16(32, 4, true); lv.setUint16(34, 16, true);
  lstr(36, "data"); lv.setUint32(40, long.length - 44, true);
  let seed = 12345;
  for (let i = 0; i < seconds * rate * 2; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const v = i % 997 === 0 ? 32767 : i % 991 === 0 ? -32768 : (seed >> 8) % 65536 - 32768;
    lv.setInt16(44 + i * 2, v, true);
  }
  await writeFile(`${root}/long.wav`, long);
  const media = globalThis.__host.media;
  const realNext = media.next;
  let nextCalls = 0;
  media.next = (...args) => { nextCalls++; return realNext.apply(media, args); };
  const decoded = await decodeAudioToPcm(`${root}/long.wav`, { sampleRate: rate, channels: 2 });
  await convertAudioToWav(`${root}/long.wav`, `${root}/long-out.wav`);
  media.next = realNext;
  const out = new Uint8Array(await readFile(`${root}/long-out.wav`));
  let hash = 2166136261;
  for (let i = 0; i < out.length; i++) hash = Math.imul(hash ^ out[i], 16777619) >>> 0;
  console.log(`PT14 next calls ${nextCalls} wav bytes ${out.length} fnv ${hash}`);
  // The old formula, applied to the float decode.
  const ref = new DataView(new ArrayBuffer(decoded.samples.length * 2));
  for (let i = 0; i < decoded.samples.length; i++) {
    const s = Math.max(-1, Math.min(1, decoded.samples[i]));
    ref.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  assert(out.length === 44 + decoded.samples.length * 2, "wav length");
  const body = out.subarray(44);
  let same = true;
  for (let i = 0; i < body.length; i++) if (body[i] !== ref.getUint8(i)) { same = false; break; }
  assert(same, "convertAudioToWav matches the float to int16 formula");
  assert(nextCalls <= 130, `audio decode batches frames, got ${nextCalls} next calls`);
}

// Frame metadata wrapper on openFilterGraph / openFilterComplex frames.
{
  const metaRun = await openFilterGraph({
    filePath: path,
    kind: "video",
    filter: "format=rgba"
  });
  let sawMetadataMethod = false;
  try {
    for await (const frame of metaRun.frames()) {
      const tags = frame.getMetadata().getAll();
      assert(tags !== null && typeof tags === "object", "frame.getMetadata().getAll() returns an object");
      sawMetadataMethod = true;
      break;
    }
  } finally {
    await metaRun.close();
  }
  assert(sawMetadataMethod, "openFilterGraph yielded at least one frame with getMetadata");
}

// transformMedia with video+audio and shortest (uses runPipeline when host installs it).
{
  const out = `${root}/transformed.mp4`;
  await transformMedia({
    inputs: [{ filePath: path }, { filePath: `${root}/tone.wav` }],
    outPath: out,
    video: { filter: "null", input: 0 },
    audio: { filter: "anull", input: 1 },
    audioCodec: "aac",
    shortest: true
  });
  const probed = await probeMedia(out);
  assert(probed.video && probed.audio, "transformMedia video+audio with shortest produces both streams");
}

// New C++ media host ops (allowNonRgba/cropdetect, encodeAudio, muxStreamCopy).
if (typeof globalThis.__host.media.encodeAudio === "function") {
  const cropRun = await openFilterGraph({
    filePath: path,
    kind: "video",
    filter: "cropdetect=limit=24:round=2:reset=0:skip=0"
  });
  let sawCropTag = false;
  try {
    for await (const frame of cropRun.frames()) {
      const tags = frame.getMetadata().getAll();
      if (tags["lavfi.cropdetect.w"]) sawCropTag = true;
    }
  } finally {
    await cropRun.close();
  }
  assert(sawCropTag, "cropdetect non-RGBA filter exposes lavfi.cropdetect metadata");

  const audioMix = await openFilterGraph({
    filePath: `${root}/tone.wav`,
    kind: "audio",
    filter: "anull"
  });
  try {
    await encodeAudioToFile({
      audio: audioMix.frames(),
      outPath: `${root}/encoded-audio.m4a`,
      codec: "aac",
      sampleRate: 48000,
      channels: 2
    });
  } finally {
    await audioMix.close();
  }
  const encodedAudio = await probeMedia(`${root}/encoded-audio.m4a`);
  assert(Boolean(encodedAudio.audio), "encodeAudioToFile produces audio file");

  await transformMedia({
    inputs: [{ filePath: `${root}/tone.wav` }],
    outPath: `${root}/transform-audio-only.m4a`,
    video: null,
    audio: { filter: "anull" },
    audioCodec: "aac"
  });
  const audioOnly = await probeMedia(`${root}/transform-audio-only.m4a`);
  assert(Boolean(audioOnly.audio) && !audioOnly.video, "transformMedia audio-only produces audio file");
}

if (typeof globalThis.__host.media.muxStreamCopy === "function") {
  const copied = await muxStreamCopy({
    videoPath: path,
    audioPath: `${root}/audio.mp4`,
    outStem: `${root}/stream-copied`,
    container: "mp4"
  });
  assert(
    copied.outPath === `${root}/stream-copied.mp4` &&
      copied.container === "mp4" &&
      copied.video === "h264" &&
      copied.audio === "aac",
    "muxStreamCopy returns container and stream codecs"
  );
  const probedCopy = await probeMedia(copied.outPath);
  assert(Boolean(probedCopy.video) && Boolean(probedCopy.audio), "muxStreamCopy output probes with both streams");
}

// M1: loadMediaModule, hasNativeMedia, DEFAULT_VIDEO_ENCODER.
{
  assert(
    DEFAULT_VIDEO_ENCODER.codec === "libx264" &&
      DEFAULT_VIDEO_ENCODER.pixelFormat === "yuv420p",
    "DEFAULT_VIDEO_ENCODER matches runtime spec"
  );
  assert(hasNativeMedia() === true, "hasNativeMedia true when host media enabled");
  const realMedia = globalThis.__host.media;
  try {
    globalThis.__host.media = globalThis.__mediaDenied;
    assert(hasNativeMedia() === false, "hasNativeMedia false when host media denied");
  } finally {
    globalThis.__host.media = realMedia;
  }
  const mod = await loadMediaModule();
  assert(
    typeof mod.probeMedia === "function" &&
      typeof mod.transformMedia === "function" &&
      typeof mod.concatCopy === "function" &&
      typeof mod.convertAudioToWav === "function" &&
      typeof mod.pngFrames === "function" &&
      mod.hasNativeMedia() === true &&
      mod.DEFAULT_VIDEO_ENCODER.codec === "libx264",
    "loadMediaModule returns media module namespace"
  );
  const modProbe = await mod.probeMedia(path);
  assert(modProbe.video.width === 8, "loadMediaModule().probeMedia works");
}

// M2: LGPL encoder fallback (deterministic spy + real allowlist without libx264/aac).
{
  const realMedia = globalThis.__host.media;
  let capturedOpen = null;
  let capturedMux = null;
  let capturedAudio = null;
  let allowedSpy = new Set(["h264_mf", "aac_at"]);
  try {
    globalThis.__host.media = {
      ...realMedia,
      hasEncoder: (name) => allowedSpy.has(name),
      openEncoder: (opts) => {
        capturedOpen = opts;
        return 9999;
      },
      abort: () => {},
      muxAudio: async (opts) => {
        capturedMux = opts;
      },
      encodeAudio: async (opts) => {
        capturedAudio = opts;
      }
    };
    const spyEnc = await openVideoFrameEncoder({
      outPath: `${root}/spy.mp4`,
      fps: 10,
      input: "rgba",
      width: 64,
      height: 64,
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: {
          preset: "veryfast",
          crf: "20",
          qp: "18",
          tune: "film",
          "x264-params": "keyint=12",
          profile: "high"
        }
      }
    });
    await spyEnc.abort();
    assert(
      capturedOpen.spec.codec === "h264_mf" &&
        capturedOpen.spec.options.b === "4M" &&
        capturedOpen.spec.options.profile === "high" &&
        !("preset" in capturedOpen.spec.options) &&
        !("crf" in capturedOpen.spec.options) &&
        !("qp" in capturedOpen.spec.options) &&
        !("tune" in capturedOpen.spec.options) &&
        !("x264-params" in capturedOpen.spec.options),
      "M2 fallback strips x264-only options and defaults b=4M"
    );
    allowedSpy = new Set(["libopenh264", "aac_at"]);
    const spyOpenh264 = await openVideoFrameEncoder({
      outPath: `${root}/spy2.mp4`,
      fps: 10,
      input: "rgba",
      width: 64,
      height: 64,
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "fast", bf: "2", b: "2M" }
      }
    });
    await spyOpenh264.abort();
    assert(
      capturedOpen.spec.codec === "libopenh264" &&
        capturedOpen.spec.options.b === "2M" &&
        !("bf" in capturedOpen.spec.options),
      "M2 libopenh264 fallback preserves explicit bitrate and strips bf"
    );
    const spyAudioRun = await openFilterGraph({
      filePath: `${root}/tone.wav`,
      kind: "audio",
      filter: "anull"
    });
    try {
      await muxAudioWithVideoCopy({
        videoPath: path,
        audio: spyAudioRun.frames(),
        outPath: `${root}/spy-mux.mp4`,
        codec: "aac",
        sampleRate: 48000
      });
      await encodeAudioToFile({
        audio: spyAudioRun.frames(),
        outPath: `${root}/spy-audio.m4a`,
        codec: "aac",
        sampleRate: 48000,
        channels: 2
      });
    } finally {
      await spyAudioRun.close();
    }
    assert(capturedMux.codec === "aac_at", "M2 muxAudioWithVideoCopy falls back from aac to aac_at");
    assert(capturedAudio.codec === "aac_at", "M2 encodeAudioToFile falls back from aac to aac_at");
  } finally {
    globalThis.__host.media = realMedia;
  }

  // Real LGPL allowlist test (no libx264, no aac granted).
  try {
    globalThis.__host.media = globalThis.__mediaLgpl;
    assert(!(await hasEncoder("libx264")), "LGPL allowlist excludes libx264");
    assert(!(await hasEncoder("aac")), "LGPL allowlist excludes aac");
    const hasLgplH264 =
      (await hasEncoder("h264_videotoolbox")) ||
      (await hasEncoder("h264_mf")) ||
      (await hasEncoder("h264_vaapi")) ||
      (await hasEncoder("libopenh264"));
    if (hasLgplH264) {
      const lgplPath = `${root}/lgpl-video.mp4`;
      const lgplEnc = await openVideoFrameEncoder({
        outPath: lgplPath,
        fps: 10,
        input: "rgba",
        width: 64,
        height: 64,
        spec: {
          codec: "libx264",
          pixelFormat: "yuv420p",
          options: { preset: "veryfast", crf: "23", tune: "film" }
        }
      });
      const frame64 = new Uint8Array(64 * 64 * 4);
      for (let i = 0; i < frame64.length; i += 4) frame64.set([180, 40, 40, 255], i);
      await lgplEnc.write(frame64);
      await lgplEnc.write(frame64);
      await lgplEnc.finish();
      const lgplProbed = await probeMedia(lgplPath);
      assert(
        lgplProbed.video &&
          lgplProbed.video.width === 64 &&
          lgplProbed.video.height === 64 &&
          lgplProbed.video.codec === "h264",
        "M2 real LGPL H.264 fallback encodes valid video without libx264"
      );
      const hasAacAt = await hasEncoder("aac_at");
      const lgplTransformed = `${root}/lgpl-transformed.mp4`;
      await transformMedia({
        inputs: [{ filePath: lgplPath }, { filePath: `${root}/tone.wav` }],
        outPath: lgplTransformed,
        video: { filter: "hflip", input: 0 },
        audio: hasAacAt ? { filter: "anull", input: 1 } : null,
        audioCodec: "aac",
        shortest: true
      });
      const lgplTProbe = await probeMedia(lgplTransformed);
      assert(
        Boolean(lgplTProbe.video) && (!hasAacAt || Boolean(lgplTProbe.audio)),
        "M2 transformMedia succeeds on LGPL allowlist without libx264"
      );
    }
    if (await hasEncoder("aac_at")) {
      const lgplAudioRun = await openFilterGraph({
        filePath: `${root}/tone.wav`,
        kind: "audio",
        filter: "anull"
      });
      try {
        await encodeAudioToFile({
          audio: lgplAudioRun.frames(),
          outPath: `${root}/lgpl-audio.m4a`,
          codec: "aac",
          sampleRate: 48000,
          channels: 2
        });
      } finally {
        await lgplAudioRun.close();
      }
      const lgplAProbe = await probeMedia(`${root}/lgpl-audio.m4a`);
      assert(Boolean(lgplAProbe.audio), "M2 real aac_at fallback encodes audio without aac");
    }
  } finally {
    globalThis.__host.media = realMedia;
  }

  // Zero-encoder host must fail cleanly when H.264 encoding is requested.
  try {
    globalThis.__host.media = globalThis.__mediaNoEncoders;
    let failedNoH264 = false;
    try {
      await openVideoFrameEncoder({
        outPath: `${root}/no-h264.mp4`,
        fps: 10,
        input: "rgba",
        width: 16,
        height: 16,
        spec: { codec: "libx264", pixelFormat: "yuv420p" }
      });
    } catch {
      failedNoH264 = true;
    }
    assert(failedNoH264, "M2 throws when no H.264 encoder is granted");
  } finally {
    globalThis.__host.media = realMedia;
  }
}

// Create a 20-frame 10fps 16x16 A/V fixture for M3 incompatibility and M4 trim tests.
const clip16Path = `${root}/clip16.mp4`;
const clip16AvPath = `${root}/clip16-av.mp4`;
{
  const enc16 = await openVideoFrameEncoder({
    outPath: clip16Path,
    fps: 10,
    input: "rgba",
    width: 16,
    height: 16,
    spec: { codec: "libx264", pixelFormat: "yuv420p", options: { preset: "veryfast", crf: "0" } }
  });
  for (let f = 0; f < 20; f++) {
    const px = new Uint8Array(16 * 16 * 4);
    const v = Math.min(255, 20 + f * 10);
    for (let i = 0; i < px.length; i += 4) px.set([v, v, v, 255], i);
    await enc16.write(px);
  }
  await enc16.finish();
  const mix16 = await openFilterComplex({
    inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "a" }],
    graph: "[a]apad[out]",
    output: "out",
    outputKind: "audio"
  });
  try {
    await muxAudioWithVideoCopy({
      videoPath: clip16Path,
      audio: mix16.frames(),
      outPath: clip16AvPath,
      codec: "aac",
      sampleRate: 48000,
      shortest: true
    });
  } finally {
    await mix16.close();
  }
}

// M3: packet-level zero-reencode concatCopy succeeds with ZERO encoders granted.
{
  const realMedia = globalThis.__host.media;
  try {
    globalThis.__host.media = globalThis.__mediaNoEncoders;
    const joinedVideo = `${root}/concat-copy-video.mp4`;
    await concatCopy({ inputPaths: [path, path], outPath: joinedVideo });
    const joinedProbe = await probeMedia(joinedVideo);
    const joinedTimes = await packetTimes(joinedVideo);
    assert(
      joinedProbe.video.width === 8 &&
        Math.abs(joinedProbe.durationSec - 4) < 0.05 &&
        joinedTimes.length === 4 &&
        joinedTimes[1] > joinedTimes[0] &&
        joinedTimes[2] > joinedTimes[1] &&
        joinedTimes[3] > joinedTimes[2],
      "M3 concatCopy joins video packets with zero encoders granted"
    );

    const joinedAv = `${root}/concat-copy-av.mp4`;
    await concatCopy({
      inputPaths: [`${root}/audio.mp4`, `${root}/audio.mp4`],
      outPath: joinedAv
    });
    const joinedAvProbe = await probeMedia(joinedAv);
    const joinedAvTimes = await packetTimes(joinedAv);
    assert(
      Boolean(joinedAvProbe.video) &&
        Boolean(joinedAvProbe.audio) &&
        joinedAvTimes.length === 4 &&
        Math.abs(joinedAvProbe.durationSec - 4) < 0.25,
      "M3 concatCopy joins video+audio packets with zero encoders granted"
    );

    let incompatibleRejected = false;
    try {
      await concatCopy({
        inputPaths: [path, clip16Path],
        outPath: `${root}/concat-copy-bad.mp4`
      });
    } catch {
      incompatibleRejected = true;
    }
    assert(incompatibleRejected, "M3 concatCopy rejects incompatible video dimensions");

    let byteCapRejected = false;
    try {
      await concatCopy({
        inputPaths: [path, path],
        outPath: `${root}/concat-copy-capped.mp4`,
        maxOutputBytes: 64
      });
    } catch {
      byteCapRejected = true;
    }
    assert(byteCapRejected, "M3 concatCopy enforces maxOutputBytes");
  } finally {
    globalThis.__host.media = realMedia;
  }
}

// M4: transformMedia stream copy (including trim), zero-copy runPipeline, setparams, graph labels & options.
{
  const realMedia = globalThis.__host.media;
  try {
    globalThis.__host.media = globalThis.__mediaNoEncoders;
    const copyBoth = `${root}/transform-copy-both.mp4`;
    await transformMedia({
      inputs: [{ filePath: `${root}/audio.mp4` }],
      outPath: copyBoth,
      video: { copy: 0 },
      audio: { copy: 0, optional: true }
    });
    const copyBothProbe = await probeMedia(copyBoth);
    assert(
      Boolean(copyBothProbe.video) && Boolean(copyBothProbe.audio),
      "M4 transformMedia stream copy succeeds with zero encoders granted"
    );

    const copyTrim = `${root}/transform-copy-trim.mp4`;
    await transformMedia({
      inputs: [{ filePath: clip16AvPath, seekSec: 0, toSec: 1.0 }],
      outPath: copyTrim,
      video: { copy: 0 },
      audio: { copy: 0, optional: true }
    });
    const trimTimes = await packetTimes(copyTrim);
    const trimProbe = await probeMedia(copyTrim);
    assert(
      trimTimes.length === 10 &&
        Math.abs(trimTimes[0]) < 0.05 &&
        Boolean(trimProbe.audio) &&
        trimProbe.durationSec > 0.8 &&
        trimProbe.durationSec < 1.25,
      "M4 transformMedia stream-copy trim window works with zero encoders granted"
    );

    const copyAudioOnly = `${root}/transform-copy-audio.m4a`;
    await transformMedia({
      inputs: [{ filePath: `${root}/audio.mp4` }],
      outPath: copyAudioOnly,
      video: null,
      audio: { copy: 0 }
    });
    const copyAudioProbe = await probeMedia(copyAudioOnly);
    assert(
      !copyAudioProbe.video && Boolean(copyAudioProbe.audio),
      "M4 transformMedia audio-only copy works with zero encoders granted"
    );

    const copyFmt = `${root}/transform-copy-fmt.bin`;
    await transformMedia({
      inputs: [{ filePath: path }],
      outPath: copyFmt,
      format: "mp4",
      video: { copy: 0 },
      audio: null
    });
    const copyFmtProbe = await probeMedia(copyFmt);
    assert(copyFmtProbe.video.width === 8, "M4 transformMedia honors opts.format on stream copy");

    let copyMaxRejected = false;
    try {
      await transformMedia({
        inputs: [{ filePath: clip16AvPath }],
        outPath: `${root}/transform-copy-max.mp4`,
        video: { copy: 0 },
        audio: { copy: 0 },
        maxOutputBytes: 64
      });
    } catch {
      copyMaxRejected = true;
    }
    assert(copyMaxRejected, "M4 transformMedia honors opts.maxOutputBytes on stream copy");
  } finally {
    globalThis.__host.media = realMedia;
  }

  // Zero-copy runPipeline (no format=rgba) + colorSetparamsFilter injection.
  let pipelineArgs = null;
  const realPipeline = realMedia.runPipeline;
  realMedia.runPipeline = (opts) => {
    pipelineArgs = opts;
    return realPipeline.call(realMedia, opts);
  };
  try {
    const colorOut = `${root}/transform-color.mp4`;
    await transformMedia({
      inputs: [{ filePath: path }],
      outPath: colorOut,
      video: { filter: "hflip" },
      audio: null,
      videoEncoder: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: {
          preset: "veryfast",
          colorspace: "bt709",
          color_primaries: "bt709",
          color_trc: "bt709",
          color_range: "tv"
        }
      }
    });
    assert(
      pipelineArgs !== null &&
        !pipelineArgs.filter.graph.includes("format=rgba") &&
        pipelineArgs.spec.filter.includes(
          "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv"
        ),
      "M4 runPipeline omits format=rgba and injects colorSetparamsFilter"
    );
    const colorProbe = await probeMedia(colorOut);
    assert(colorProbe.video.width === 8, "M4 color-tagged runPipeline output probes cleanly");
  } finally {
    realMedia.runPipeline = realPipeline;
  }

  // Stream-index graph label [0:v:0], opts.format on runPipeline, and graph validation errors.
  const idxGraphOut = `${root}/transform-graph-idx.out`;
  await transformMedia({
    inputs: [{ filePath: path }],
    outPath: idxGraphOut,
    format: "matroska",
    video: { graph: "[0:v:0]hflip[outv]", output: "outv" },
    audio: null
  });
  const idxGraphProbe = await probeMedia(idxGraphOut);
  assert(
    idxGraphProbe.video.width === 8,
    "M4 transformMedia supports [0:v:0] graph labels and opts.format on runPipeline"
  );

  let missingStreamErr = "";
  try {
    await transformMedia({
      inputs: [{ filePath: path }],
      outPath: `${root}/transform-missing-stream.m4a`,
      video: null,
      audio: { graph: "[0:a:0]anull[aout]", output: "aout" }
    });
  } catch (error) {
    missingStreamErr = String(error?.message ?? error);
  }
  assert(
    missingStreamErr.includes("has no audio stream"),
    "M4 graph mode validates referenced stream existence"
  );

  let seekedGraphErr = "";
  try {
    await transformMedia({
      inputs: [{ filePath: path, seekSec: 0.5 }],
      outPath: `${root}/transform-seeked-graph.mp4`,
      video: { graph: "[0:v]hflip[outv]", output: "outv" },
      audio: null
    });
  } catch (error) {
    seekedGraphErr = String(error?.message ?? error);
  }
  assert(
    seekedGraphErr.includes("seeked"),
    "M4 graph mode rejects seeked inputs"
  );

  let pipeMaxRejected = false;
  try {
    await transformMedia({
      inputs: [{ filePath: clip16Path }],
      outPath: `${root}/transform-pipe-max.mp4`,
      video: { filter: "hflip" },
      audio: null,
      maxOutputBytes: 64
    });
  } catch {
    pipeMaxRejected = true;
  }
  assert(pipeMaxRejected, "M4 transformMedia honors opts.maxOutputBytes on runPipeline");

  let audioMaxRejected = false;
  try {
    await transformMedia({
      inputs: [{ filePath: `${root}/tone.wav` }],
      outPath: `${root}/transform-audio-max.wav`,
      video: null,
      audio: { filter: "anull" },
      audioCodec: "pcm_s16le",
      maxOutputBytes: 8000
    });
  } catch {
    audioMaxRejected = true;
  }
  assert(audioMaxRejected, "M4 transformMedia honors opts.maxOutputBytes on audio-only encode");
}

// M5: convertAudioToWav maxOutputBytes and pngFrames edge cases.
{
  let wavCapRejected = false;
  try {
    await convertAudioToWav(`${root}/tone.wav`, `${root}/wav-cap-fail.wav`, {
      maxOutputBytes: 8000
    });
  } catch {
    wavCapRejected = true;
  }
  assert(wavCapRejected, "M5 convertAudioToWav enforces maxOutputBytes");

  await convertAudioToWav(`${root}/tone.wav`, `${root}/wav-cap-ok.wav`, {
    maxOutputBytes: 200000
  });
  const okWav = await readFile(`${root}/wav-cap-ok.wav`);
  assert(okWav.byteLength > 44 && okWav.byteLength <= 200000, "M5 convertAudioToWav succeeds under maxOutputBytes");

  const zeroFrames = [];
  for await (const f of pngFrames({ filePath: path, limit: 0 })) zeroFrames.push(f);
  assert(zeroFrames.length === 0, "M5 pngFrames returns immediately for limit <= 0");

  const negFrames = [];
  for await (const f of pngFrames({ filePath: path, limit: -1 })) negFrames.push(f);
  assert(negFrames.length === 0, "M5 pngFrames returns immediately for negative limit");

  const audioOnlyFrames = [];
  for await (const f of pngFrames({ filePath: `${root}/tone.wav` })) audioOnlyFrames.push(f);
  assert(audioOnlyFrames.length === 0, "M5 pngFrames yields nothing for audio-only input");

  // Strip alpha when !opts.alpha, preserve alpha when opts.alpha is true.
  const alphaPixels = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < alphaPixels.length; i += 4) alphaPixels.set([200, 100, 50, 64], i);
  const alphaPngBytes = await globalThis.__host.image.encodePngAsync(alphaPixels, 4, 4);
  const alphaInputPath = `${root}/alpha-input.png`;
  await writeFile(alphaInputPath, alphaPngBytes);

  const strippedList = [];
  for await (const f of pngFrames({ filePath: alphaInputPath, limit: 1 })) strippedList.push(f);
  assert(strippedList.length === 1, "M5 pngFrames yields frame for opaque output");
  const strippedOutPath = `${root}/alpha-stripped.png`;
  await writeFile(strippedOutPath, strippedList[0]);
  const strippedReader = await openRgbaFrameReader({
    filePath: strippedOutPath,
    filter: "format=rgba"
  });
  const strippedFrame = await strippedReader.next();
  await strippedReader.close();
  assert(strippedFrame.rgba[3] === 255, "M5 pngFrames strips alpha when !opts.alpha");

  const keptList = [];
  for await (const f of pngFrames({ filePath: alphaInputPath, limit: 1, alpha: true })) keptList.push(f);
  assert(keptList.length === 1, "M5 pngFrames yields frame for alpha output");
  const keptOutPath = `${root}/alpha-kept.png`;
  await writeFile(keptOutPath, keptList[0]);
  const keptReader = await openRgbaFrameReader({
    filePath: keptOutPath,
    filter: "format=rgba"
  });
  const keptFrame = await keptReader.next();
  await keptReader.close();
  assert(keptFrame.rgba[3] === 64, "M5 pngFrames preserves alpha when opts.alpha is true");
}

// M6: Security, integrity, sync, B-frame, stream ordinal, encoder fallback, and color/SAR regressions.
{
  // ASTRA-GR-8 / SOL-GR-5: concatCopy rejects aliasing output to any input and
  // validates all segments before touching an existing output.
  {
    const aliasA = `${root}/concat-alias-a.mp4`;
    const aliasB = `${root}/concat-alias-b.mp4`;
    const existingOut = `${root}/concat-existing.mp4`;
    await writeFile(aliasA, await readFile(path));
    await writeFile(aliasB, await readFile(path));
    const origB = await readFile(aliasB);
    let aliasRejected = false;
    try {
      await concatCopy({ inputPaths: [aliasA, aliasB], outPath: aliasB });
    } catch {
      aliasRejected = true;
    }
    assert(aliasRejected, "M6 concatCopy rejects output aliasing an input");
    const afterB = await readFile(aliasB);
    assert(afterB.byteLength === origB.byteLength, "M6 concatCopy leaves aliased input intact");

    const sentinel = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    await writeFile(existingOut, sentinel);
    let compatRejected = false;
    try {
      await concatCopy({ inputPaths: [path, clip16Path], outPath: existingOut });
    } catch {
      compatRejected = true;
    }
    assert(compatRejected, "M6 concatCopy rejects incompatible second segment");
    const afterExisting = await readFile(existingOut);
    assert(
      afterExisting.byteLength === sentinel.byteLength && afterExisting[0] === 1 && afterExisting[7] === 8,
      "M6 concatCopy does not truncate existing output when a later segment is incompatible"
    );
  }

  // ASTRA-GR-9 / SOL-GR-8: concatCopy rejects same-dimension H.264 segments with
  // different codec extradata / profile.
  {
    const baseClip = `${root}/concat-prof-base.mp4`;
    const highClip = `${root}/concat-prof-high.mp4`;
    const makeProfiled = async (outFile, profile) => {
      const enc = await openVideoFrameEncoder({
        outPath: outFile,
        fps: 10,
        input: "rgba",
        width: 16,
        height: 16,
        spec: {
          codec: "libx264",
          pixelFormat: "yuv420p",
          options: { preset: "veryfast", crf: "23", profile }
        }
      });
      for (let f = 0; f < 4; f++) {
        const px = new Uint8Array(16 * 16 * 4);
        for (let i = 0; i < px.length; i += 4) px.set([40 + f * 30, 80, 120, 255], i);
        await enc.write(px);
      }
      await enc.finish();
    };
    await makeProfiled(baseClip, "baseline");
    await makeProfiled(highClip, "high");
    let extradataRejected = false;
    try {
      await concatCopy({
        inputPaths: [baseClip, highClip],
        outPath: `${root}/concat-prof-joined.mp4`
      });
    } catch {
      extradataRejected = true;
    }
    assert(extradataRejected, "M6 concatCopy rejects same-size H.264 segments with mismatched profile/extradata");
  }

  // ASTRA-GR-10 / SOL-GR-11: concatCopy advances video & audio together when
  // audio extends beyond video (1s video + 2s audio -> segment 2 starts at ~2s).
  {
    const shortVid = `${root}/sync-1s-vid.mp4`;
    const enc = await openVideoFrameEncoder({
      outPath: shortVid,
      fps: 10,
      input: "rgba",
      width: 16,
      height: 16,
      spec: { codec: "libx264", pixelFormat: "yuv420p", options: { preset: "veryfast", crf: "23" } }
    });
    for (let f = 0; f < 10; f++) {
      const px = new Uint8Array(16 * 16 * 4);
      for (let i = 0; i < px.length; i += 4) px.set([20 + f * 20, 60, 100, 255], i);
      await enc.write(px);
    }
    await enc.finish();
    const longAudioAv = `${root}/sync-1s-v-2s-a.mp4`;
    const longAud = await openFilterComplex({
      inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "a" }],
      graph: "[a]apad=whole_dur=2,atrim=end=2[out]",
      output: "out",
      outputKind: "audio"
    });
    try {
      await muxAudioWithVideoCopy({
        videoPath: shortVid,
        audio: longAud.frames(),
        outPath: longAudioAv,
        codec: "aac",
        sampleRate: 48000,
        shortest: false
      });
    } finally {
      await longAud.close();
    }
    const joinedSync = `${root}/sync-joined.mp4`;
    await concatCopy({ inputPaths: [longAudioAv, longAudioAv], outPath: joinedSync });
    const joinedPts = await packetTimes(joinedSync);
    assert(
      joinedPts.length === 20 && joinedPts[10] >= 1.85 && joinedPts[10] <= 2.25,
      `M6 concatCopy advances video to shared 2s boundary after 1s video + 2s audio (got ${joinedPts[10]})`
    );
  }

  // ASTRA-GR-11 / SOL-GR-6: mixed transformMedia must never clobber or unlink a
  // pre-existing `<outPath>.native-picture.mp4` sibling file.
  {
    const mixedCopyOut = `${root}/mixed-copy-out.mp4`;
    const bystanderCopy = `${mixedCopyOut}.native-picture.mp4`;
    const keepBytes = new Uint8Array([75, 69, 69, 80, 95, 77, 69]);
    await writeFile(bystanderCopy, keepBytes);
    await transformMedia({
      inputs: [{ filePath: clip16AvPath, seekSec: 0, toSec: 1.0 }],
      outPath: mixedCopyOut,
      video: { copy: 0 },
      audio: { filter: "anull", input: 0 },
      audioCodec: "aac",
      shortest: true
    });
    const afterBystanderCopy = await readFile(bystanderCopy);
    assert(
      afterBystanderCopy.byteLength === keepBytes.byteLength && afterBystanderCopy[0] === 75,
      "M6 mixed video-copy transformMedia does not overwrite or unlink bystander .native-picture.mp4"
    );

    const mixedEncOut = `${root}/mixed-enc-out.mp4`;
    const bystanderEnc = `${mixedEncOut}.native-picture.mp4`;
    await writeFile(bystanderEnc, keepBytes);
    await transformMedia({
      inputs: [{ filePath: clip16AvPath }],
      outPath: mixedEncOut,
      video: { filter: "hflip", input: 0 },
      audio: { copy: 0 },
      shortest: true
    });
    const afterBystanderEnc = await readFile(bystanderEnc);
    assert(
      afterBystanderEnc.byteLength === keepBytes.byteLength && afterBystanderEnc[0] === 75,
      "M6 mixed encoded-picture transformMedia does not overwrite or unlink bystander .native-picture.mp4"
    );
  }

  // ASTRA-GR-12 / SOL-GR-14: hardware-surface-only encoder h264_vaapi must not
  // be reported usable on software-frame pipelines even when granted.
  {
    const realMedia = globalThis.__host.media;
    try {
      globalThis.__host.media = globalThis.__mediaLgpl;
      assert(!(await hasEncoder("h264_vaapi")), "M6 hasEncoder rejects HW-surface-only h264_vaapi");
    } finally {
      globalThis.__host.media = realMedia;
    }
  }

  // SOL-GR-13: invalid copy/filter windows (toSec <= max(0, seekSec)) are rejected.
  {
    let copyBadWin = false;
    try {
      await transformMedia({
        inputs: [{ filePath: clip16AvPath, seekSec: 1.5, toSec: 1.0 }],
        outPath: `${root}/bad-win-copy.mp4`,
        video: { copy: 0 },
        audio: null
      });
    } catch {
      copyBadWin = true;
    }
    assert(copyBadWin, "M6 transformMedia stream copy rejects toSec <= seekSec");

    let zeroWin = false;
    try {
      await transformMedia({
        inputs: [{ filePath: clip16AvPath, seekSec: 0, toSec: 0 }],
        outPath: `${root}/bad-win-zero.mp4`,
        video: { filter: "hflip", input: 0 },
        audio: null
      });
    } catch {
      zeroWin = true;
    }
    assert(zeroWin, "M6 transformMedia filter plan rejects toSec <= max(0, seekSec)");
  }

  // ASTRA-GR-13 / SOL-GR-7: B-frame decode-order stream-copy trim must preserve
  // in-window B-frames instead of stopping on the first packet with PTS >= toSec.
  {
    const bframeClip = `${root}/bframe-clip.mp4`;
    const encB = await openVideoFrameEncoder({
      outPath: bframeClip,
      fps: 10,
      input: "rgba",
      width: 32,
      height: 32,
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "medium", crf: "23", profile: "high" }
      }
    });
    for (let f = 0; f < 30; f++) {
      const px = new Uint8Array(32 * 32 * 4);
      const r = (f * 37) % 256;
      const g = (f * 73) % 256;
      const b = (f * 113) % 256;
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          const idx = (y * 32 + x) * 4;
          px[idx] = (r + x * 4) & 255;
          px[idx + 1] = (g + y * 4) & 255;
          px[idx + 2] = b;
          px[idx + 3] = 255;
        }
      }
      await encB.write(px);
    }
    await encB.finish();

    const rawPts = await packetTimes(bframeClip);
    // Verify we actually generated a B-frame clip (non-monotonic PTS in decode order).
    let hasReordered = false;
    for (let i = 1; i < rawPts.length; i++) {
      if (rawPts[i] < rawPts[i - 1]) {
        hasReordered = true;
        break;
      }
    }
    // Trim [0, 1.25] (frames 0..12, i.e. 13 in-window frames at 10fps).
    const trimmedB = `${root}/bframe-trimmed.mp4`;
    await transformMedia({
      inputs: [{ filePath: bframeClip, seekSec: 0, toSec: 1.25 }],
      outPath: trimmedB,
      video: { copy: 0 },
      audio: null
    });
    const decReader = await openRgbaFrameReader({
      filePath: trimmedB,
      filter: "format=rgba"
    });
    const decodedPts = [];
    try {
      for (;;) {
        const f = await decReader.next();
        if (!f) break;
        decodedPts.push(f.ptsSec);
      }
    } finally {
      await decReader.close();
    }
    // Every presentation timestamp 0.0, 0.1, ..., 1.2 (13 frames) must be present
    // and cleanly decoded (none dropped by premature PTS >= toSec exit).
    const inWindowDecoded = decodedPts.filter((t) => t >= -0.02 && t < 1.25);
    assert(
      hasReordered && inWindowDecoded.length >= 13,
      `M6 B-frame stream-copy trim preserves all in-window frames (reordered=${hasReordered}, inWindow=${inWindowDecoded.length}, total=${decodedPts.length})`
    );
  }

  // SOL-GR-12: stream-copy window [0, 1.0] preserves intentional 500ms audio
  // delay (so only ~0.5s of audio from 0.5s..1.0s falls inside [0, 1.0], rather
  // than shifting audio back to 0.0 and copying 1.0s of audio!).
  {
    const delayedAv = `${root}/delayed-audio-av.mkv`;
    const delayedAud = await openFilterComplex({
      inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "a" }],
      graph: "[a]apad=whole_dur=2,atrim=end=1.5,asetpts=PTS+0.5/TB[out]",
      output: "out",
      outputKind: "audio"
    });
    try {
      await muxAudioWithVideoCopy({
        videoPath: clip16Path,
        audio: delayedAud.frames(),
        outPath: delayedAv,
        format: "matroska",
        codec: "aac",
        sampleRate: 48000,
        shortest: true
      });
    } finally {
      await delayedAud.close();
    }
    const copiedDelayed = `${root}/delayed-audio-copied.mkv`;
    await transformMedia({
      inputs: [{ filePath: delayedAv, seekSec: 0, toSec: 1.0 }],
      outPath: copiedDelayed,
      format: "matroska",
      video: { copy: 0 },
      audio: { copy: 0 }
    });
    const pcm = await decodeAudioToPcm(copiedDelayed, { sampleRate: 48000, channels: 2 });
    const audioDurSec = pcm.samples.length / (pcm.channels * pcm.sampleRate);
    assert(
      audioDurSec >= 0.3 && audioDurSec <= 0.7,
      `M6 muxStreamCopy preserves intentional 500ms audio delay across [0, 1.0] (got audioDurSec=${audioDurSec.toFixed(3)})`
    );
  }

  // ASTRA-GR-14: distinct stream ordinals [0:a:0] vs [0:a:1] do not collide and
  // select their respective streams; out-of-range ordinals fail explicitly.
  {
    const twoAudioPath = `${root}/two-audio.mkv`;
    const trackQuiet = `${root}/track-quiet.wav`;
    const trackLoud = `${root}/track-loud.wav`;
    const makeTrack = async (outWav, vol) => {
      const r = await openFilterComplex({
        inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "a" }],
        graph: `[a]atrim=end=0.3,volume=${vol}[out]`,
        output: "out",
        outputKind: "audio"
      });
      try {
        await encodeAudioToFile({
          audio: r.frames(),
          outPath: outWav,
          codec: "pcm_s16le",
          sampleRate: 48000,
          channels: 1
        });
      } finally {
        await r.close();
      }
    };
    await makeTrack(trackQuiet, 0.0);
    await makeTrack(trackLoud, 1.0);
    await globalThis.__host.media.muxStreamCopy({
      inputs: [
        { filePath: trackQuiet, kind: "audio" },
        { filePath: trackLoud, kind: "audio" }
      ],
      outPath: twoAudioPath,
      format: "matroska"
    });
    const pick0Out = `${root}/pick-ord-0.wav`;
    const pick1Out = `${root}/pick-ord-1.wav`;
    await transformMedia({
      inputs: [{ filePath: twoAudioPath }],
      outPath: pick0Out,
      video: null,
      audio: { graph: "[0:a:0]anull[outa]", output: "outa" },
      audioCodec: "pcm_s16le"
    });
    await transformMedia({
      inputs: [{ filePath: twoAudioPath }],
      outPath: pick1Out,
      video: null,
      audio: { graph: "[0:a:1]anull[outa]", output: "outa" },
      audioCodec: "pcm_s16le"
    });
    const peak = (samples) => {
      let m = 0;
      for (let i = 0; i < samples.length; i++) m = Math.max(m, Math.abs(samples[i]));
      return m;
    };
    const p0 = peak((await decodeAudioToPcm(pick0Out, { sampleRate: 48000, channels: 1 })).samples);
    const p1 = peak((await decodeAudioToPcm(pick1Out, { sampleRate: 48000, channels: 1 })).samples);
    assert(p0 < 0.01 && p1 > 0.1, `M6 [0:a:0] vs [0:a:1] select distinct tracks (p0=${p0}, p1=${p1})`);

    const mixTwoOut = `${root}/mixed-ordinals.wav`;
    await transformMedia({
      inputs: [{ filePath: twoAudioPath }],
      outPath: mixTwoOut,
      video: null,
      audio: {
        graph: "[0:a:0][0:a:1]amix=inputs=2:duration=shortest[outa]",
        output: "outa"
      },
      audioCodec: "pcm_s16le"
    });
    const mixedOrdProbe = await probeMedia(mixTwoOut);
    assert(Boolean(mixedOrdProbe.audio), "M6 [0:a:0] and [0:a:1] map to distinct filter pads without collision");

    let badOrdRejected = false;
    try {
      await transformMedia({
        inputs: [{ filePath: twoAudioPath }],
        outPath: `${root}/bad-ordinal.wav`,
        video: null,
        audio: { graph: "[0:a:2]anull[outa]", output: "outa" },
        audioCodec: "pcm_s16le"
      });
    } catch {
      badOrdRejected = true;
    }
    assert(badOrdRejected, "M6 out-of-range stream ordinal [0:a:2] is rejected");
  }

  // SOL-GR-15: SAR propagation and swscale color conversion accuracy.
  {
    const sarOut = `${root}/sar-2-1.mp4`;
    await transformMedia({
      inputs: [{ filePath: path }],
      outPath: sarOut,
      video: { filter: "setsar=2/1", input: 0 },
      audio: null
    });
    // Pipe sarOut through scale=iw*sar:ih to confirm SAR 2:1 survived into the encoded file!
    const darOut = `${root}/sar-applied.mp4`;
    await transformMedia({
      inputs: [{ filePath: sarOut }],
      outPath: darOut,
      video: { filter: "scale=trunc(iw*sar/2)*2:ih", input: 0 },
      audio: null
    });
    const darProbe = await probeMedia(darOut);
    assert(
      darProbe.video && darProbe.video.width === 16 && darProbe.video.height === 8,
      `M6 SAR 2/1 propagated through Filter::init and runPipeline (got ${darProbe.video?.width}x${darProbe.video?.height})`
    );
  }
}
globalThis.__timelineChecks = checks;
globalThis.__timelineResult = JSON.stringify({ checks, probe, mixed });
globalThis.__nodetool = {};
