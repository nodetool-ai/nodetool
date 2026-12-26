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
  probeDurationSec,
  probeHasAudio,
  probeVideoStream,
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
        pipelineArgs.spec.filter === undefined &&
        pipelineArgs.spec.options?.colorspace === "bt709" &&
        pipelineArgs.spec.options?.color_range === "tv",
      "ASTRA-R2-GR-14 runPipeline omits format=rgba and passes color tags without setparams relabelling"
    );
    const colorProbe = await probeMedia(colorOut);
    assert(
      colorProbe.video.width === 8 &&
        colorProbe.video.colorspace === "bt709" &&
        colorProbe.video.colorRange === "tv",
      `ASTRA-R2-GR-14 color-tagged runPipeline output preserves metadata (cs=${colorProbe.video?.colorspace}, range=${colorProbe.video?.colorRange})`
    );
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
    // ASTRA-R2-GR-6: direct muxStreamCopy on an exact B-frame boundary where an
    // in-window B-frame depends on an out-of-window reference frame must fail
    // explicitly rather than leaking a visible frame past toSec.
    let directBframeRejected = false;
    try {
      await globalThis.__host.media.muxStreamCopy({
        inputs: [{ filePath: bframeClip, kind: "video", seekSec: 0, toSec: 1.25 }],
        outPath: `${root}/bframe-direct-copy.mp4`,
        format: "mp4"
      });
    } catch (e) {
      directBframeRejected = String(e?.message ?? e).includes("out-of-window reference frame");
    }
    assert(
      !hasReordered || directBframeRejected,
      "ASTRA-R2-GR-6 direct muxStreamCopy rejects B-frame boundary requiring out-of-window reference"
    );

    // Every presentation timestamp 0.0, 0.1, ..., 1.2 (13 frames) must be present
    // AND zero decoded frames past the 1.25s boundary may be presented!
    const inWindowDecoded = decodedPts.filter((t) => t >= -0.02 && t < 1.25);
    const outOfWindowDecoded = decodedPts.filter((t) => t >= 1.25);
    assert(
      hasReordered && inWindowDecoded.length === 13 && outOfWindowDecoded.length === 0,
      `ASTRA-R2-GR-6 B-frame trim keeps all 13 in-window frames with 0 frames >= 1.25s (reordered=${hasReordered}, inWindow=${inWindowDecoded.length}, outOfWindow=${outOfWindowDecoded.length}, total=${decodedPts.length})`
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

    // Filter::init propagates frame_rate so CFR filters such as xfade configure cleanly.
    const xfadeOut = `${root}/xfade-cfr.mp4`;
    await transformMedia({
      inputs: [{ filePath: clip16Path }, { filePath: clip16Path }],
      outPath: xfadeOut,
      video: {
        graph: "[0:v][1:v]xfade=transition=fade:duration=0.3:offset=1.0[outv]",
        output: "outv"
      },
      audio: null
    });
    const xfadeProbe = await probeMedia(xfadeOut);
    assert(
      xfadeProbe.video && xfadeProbe.video.width === 16 && xfadeProbe.durationSec > 1.5,
      `Filter::init frame_rate enables xfade transition (dur=${xfadeProbe.durationSec})`
    );
  }

  // ASTRA-R2-GR-1 & ASTRA-R3-GR-1: same-file overwrite is refused across
  // runPipeline, encodeAudio, muxAudio, AND multi-input mixed transforms (where
  // intermediate video staging would otherwise lose original input identity),
  // preserving every single byte of the source and any existing destination.
  const bytesEqual = (a, b) => {
    if (!a || !b || a.byteLength !== b.byteLength) return false;
    for (let i = 0; i < a.byteLength; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  };
  {
    const inplacePath = `${root}/inplace-guard.mp4`;
    const origBytes = await readFile(clip16AvPath);
    await writeFile(inplacePath, origBytes);
    const audioOnlyPath = `${root}/inplace-audio-b.m4a`;
    await transformMedia({
      inputs: [{ filePath: `${root}/tone.wav` }],
      outPath: audioOnlyPath,
      video: null,
      audio: { filter: "anull", input: 0 },
      audioCodec: "aac"
    });
    for (const [label, opts] of [
      [
        "runPipeline",
        { inputs: [{ filePath: inplacePath }], outPath: inplacePath, video: { filter: "hflip", input: 0 }, audio: null }
      ],
      [
        "encodeAudio",
        { inputs: [{ filePath: inplacePath }], outPath: inplacePath, video: null, audio: { filter: "anull", input: 0 }, audioCodec: "aac" }
      ],
      [
        "muxAudio",
        { inputs: [{ filePath: inplacePath }], outPath: inplacePath, video: { copy: 0 }, audio: { filter: "anull", input: 0 }, audioCodec: "aac" }
      ],
      [
        "mixed-2-input-filtered-video-copied-audio",
        {
          inputs: [{ filePath: inplacePath }, { filePath: audioOnlyPath }],
          outPath: inplacePath,
          video: { filter: "hflip", input: 0 },
          audio: { copy: 1 }
        }
      ],
      [
        "mixed-2-input-trimmed-copy-video-filtered-audio",
        {
          inputs: [{ filePath: inplacePath, seekSec: 0, toSec: 0.8 }, { filePath: `${root}/tone.wav` }],
          outPath: inplacePath,
          video: { copy: 0 },
          audio: { filter: "anull", input: 1 },
          audioCodec: "aac"
        }
      ]
    ]) {
      let rejected = false;
      try {
        await transformMedia(opts);
      } catch {
        rejected = true;
      }
      const after = await readFile(inplacePath);
      assert(
        rejected && bytesEqual(after, origBytes),
        `ASTRA-R3-GR-1 ${label} refuses same-file overwrite without mutating a single byte of input`
      );
    }

    const keepDest = `${root}/existing-dest-preserved.mp4`;
    const sentinel = new Uint8Array([83, 65, 70, 69, 95, 68, 69, 83, 84]);
    await writeFile(keepDest, sentinel);
    let failed = false;
    try {
      await transformMedia({
        inputs: [{ filePath: clip16AvPath }],
        outPath: keepDest,
        video: { filter: "hflip", input: 0 },
        audio: null,
        maxOutputBytes: 32
      });
    } catch {
      failed = true;
    }
    const afterDest = await readFile(keepDest);
    assert(
      failed && bytesEqual(afterDest, sentinel),
      "ASTRA-R2-GR-1 failing runPipeline leaves pre-existing destination intact"
    );

    // ASTRA-R3-GR-2: streaming openVideoFrameEncoder writes exclusively to
    // staging and publishes only in finish(); aborting or failing on frame 2
    // (dimension mismatch) leaves an existing destination completely intact.
    const streamAbortDest = `${root}/stream-abort-dest.mp4`;
    await writeFile(streamAbortDest, sentinel);
    const encAbort = await openVideoFrameEncoder({
      outPath: streamAbortDest,
      fps: 2,
      width: 8,
      height: 8,
      input: "rgba",
      spec: { codec: "libx264", pixelFormat: "yuv420p", options: { preset: "veryfast", crf: "0" } }
    });
    const frame8 = new Uint8Array(8 * 8 * 4);
    for (let i = 0; i < frame8.length; i += 4) frame8.set([10, 200, 50, 255], i);
    await encAbort.write(frame8);
    await encAbort.abort();
    assert(
      bytesEqual(await readFile(streamAbortDest), sentinel),
      "ASTRA-R3-GR-2 streaming encoder abort after frame 0 preserves existing destination bytes"
    );

    const streamFail2Dest = `${root}/stream-fail2-dest.mp4`;
    await writeFile(streamFail2Dest, sentinel);
    const png8 = await globalThis.__host.image.encodePngAsync(frame8, 8, 8);
    const frame16 = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < frame16.length; i += 4) frame16.set([200, 10, 50, 255], i);
    const png16 = await globalThis.__host.image.encodePngAsync(frame16, 16, 16);
    const encFail2 = await openVideoFrameEncoder({
      outPath: streamFail2Dest,
      fps: 2,
      width: 8,
      height: 8,
      input: "png",
      spec: { codec: "libx264", pixelFormat: "yuv420p", options: { preset: "veryfast", crf: "0" } }
    });
    await encFail2.write(png8);
    let secondFrameFailed = false;
    try {
      await encFail2.write(png16);
    } catch {
      secondFrameFailed = true;
    }
    await encFail2.abort();
    assert(
      secondFrameFailed && bytesEqual(await readFile(streamFail2Dest), sentinel),
      "ASTRA-R3-GR-2 streaming encoder frame-2 dimension failure preserves existing destination bytes"
    );
  }

  // ASTRA-R2-GR-5: muxStreamCopy schedules on the shared output timeline so
  // delayed audio + shortest cuts at the true shared-timeline end (not shifted
  // by per-stream firstDts).
  {
    const delayedShortAudioAv = `${root}/delayed-short-audio.mkv`;
    // Video is 2.0s (clip16Path); audio runs [0.5s, 1.2s] (0.7s duration ending at 1.2s).
    const delayedShortAud = await openFilterComplex({
      inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "a" }],
      graph: "[a]apad=whole_dur=2,atrim=end=0.7,asetpts=PTS+0.5/TB[out]",
      output: "out",
      outputKind: "audio"
    });
    try {
      await muxAudioWithVideoCopy({
        videoPath: clip16Path,
        audio: delayedShortAud.frames(),
        outPath: delayedShortAudioAv,
        format: "matroska",
        codec: "aac",
        sampleRate: 48000,
        shortest: false
      });
    } finally {
      await delayedShortAud.close();
    }
    const shortestOut = `${root}/delayed-short-audio-shortest.mkv`;
    await transformMedia({
      inputs: [{ filePath: delayedShortAudioAv }],
      outPath: shortestOut,
      format: "matroska",
      video: { copy: 0 },
      audio: { copy: 0 },
      shortest: true
    });
    const vPts = await packetTimes(shortestOut);
    const vMax = vPts.length ? Math.max(...vPts) : 0;
    const pcm = await decodeAudioToPcm(shortestOut, { sampleRate: 48000, channels: 2 });
    const aDur = pcm.samples.length / (pcm.channels * pcm.sampleRate);
    assert(
      vMax >= 1.0 && vMax <= 1.4 && aDur >= 0.5 && aDur <= 0.9,
      `ASTRA-R2-GR-5 shortest cuts on shared output timeline ~1.2s (vMax=${vMax.toFixed(3)}, aDur=${aDur.toFixed(3)})`
    );
  }

  // ASTRA-R2-GR-7: transformMedia honors shortest=false by default and
  // muxAudioWithVideoCopy stops video at the shorter filtered audio when shortest=true.
  {
    const shortVid = `${root}/short-05s.mp4`;
    await transformMedia({
      inputs: [{ filePath: clip16Path, seekSec: 0, toSec: 0.5 }],
      outPath: shortVid,
      video: { copy: 0 },
      audio: null
    });
    const defaultNoShortestOut = `${root}/default-no-shortest.mkv`;
    await transformMedia({
      inputs: [{ filePath: shortVid }, { filePath: `${root}/tone.wav` }],
      outPath: defaultNoShortestOut,
      format: "matroska",
      video: { copy: 0 },
      audio: { filter: "apad=whole_dur=1.5,atrim=end=1.5", input: 1 },
      audioCodec: "aac"
    });
    const longPcm = await decodeAudioToPcm(defaultNoShortestOut, { sampleRate: 48000, channels: 2 });
    const longAudDur = longPcm.samples.length / (longPcm.channels * longPcm.sampleRate);
    assert(
      longAudDur >= 1.2,
      `ASTRA-R2-GR-7 omitted shortest defaults to false and keeps full 1.5s audio (got ${longAudDur.toFixed(3)}s)`
    );

    const shortestAudioWinsOut = `${root}/shortest-audio-wins.mkv`;
    await transformMedia({
      inputs: [{ filePath: clip16Path }, { filePath: `${root}/tone.wav` }],
      outPath: shortestAudioWinsOut,
      format: "matroska",
      video: { copy: 0 },
      audio: { filter: "atrim=end=0.5", input: 1 },
      audioCodec: "aac",
      shortest: true
    });
    const shortVideoPts = await packetTimes(shortestAudioWinsOut);
    const shortVideoMax = shortVideoPts.length ? Math.max(...shortVideoPts) : 0;
    assert(
      shortVideoPts.length > 0 && shortVideoMax <= 0.55,
      `ASTRA-R2-GR-7 / ASTRA-R3-GR-6 shortest=true truncates 2s video to 0.5s filtered audio (vMax=${shortVideoMax.toFixed(3)}, pkts=${shortVideoPts.length})`
    );
  }

  // ASTRA-R3-GR-5: muxStreamCopy establishes a known video toSec cutoff BEFORE
  // decoder reorder lookahead advances the scheduler so unrestricted longer
  // audio cannot be muxed past the 1.0s video cutoff when shortest=true.
  {
    const vid4s = `${root}/nonreordered-4s.mp4`;
    const enc4 = await openVideoFrameEncoder({
      outPath: vid4s,
      fps: 10,
      width: 16,
      height: 16,
      input: "rgba",
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "ultrafast", crf: "23", profile: "baseline" }
      }
    });
    const px4 = new Uint8Array(16 * 16 * 4);
    for (let f = 0; f < 40; f++) {
      for (let i = 0; i < px4.length; i += 4) px4.set([(f * 6) & 255, 100, 180, 255], i);
      await enc4.write(px4);
    }
    await enc4.finish();
    const aud4s = `${root}/audio-4s.m4a`;
    await transformMedia({
      inputs: [{ filePath: `${root}/tone.wav` }],
      outPath: aud4s,
      video: null,
      audio: { filter: "apad=whole_dur=4,atrim=end=4", input: 0 },
      audioCodec: "aac"
    });
    const cut1sOut = `${root}/r3-gr5-short-video-long-audio.mkv`;
    await transformMedia({
      inputs: [{ filePath: vid4s, seekSec: 0, toSec: 1.0 }, { filePath: aud4s }],
      outPath: cut1sOut,
      format: "matroska",
      video: { copy: 0 },
      audio: { copy: 1 },
      shortest: true
    });
    const vPts = await packetTimes(cut1sOut);
    const vMax = vPts.length ? Math.max(...vPts) : 99;
    const pcm = await decodeAudioToPcm(cut1sOut, { sampleRate: 48000, channels: 2 });
    const aDur = pcm.samples.length / (pcm.channels * pcm.sampleRate);
    assert(
      vPts.length === 10 && vMax <= 0.95 && aDur >= 0.85 && aDur <= 1.1,
      `ASTRA-R3-GR-5 shortest=true with 1.0s video cutoff stops BOTH tracks at ~1.0s (vPkts=${vPts.length}, vMax=${vMax.toFixed(3)}, aDur=${aDur.toFixed(3)})`
    );
  }

  // ASTRA-R3-GR-6: mixed muxing (muxAudio) holds pending frames/packets before
  // committing so delayed-first-frame audio (> video end) writes 0 delayed audio
  // frames and reordered B-frame video + short audio rejects/re-encodes cleanly
  // without leaking frames past the audio cutoff.
  {
    const delayed3sOut = `${root}/r3-gr6-delayed-3s-audio.mkv`;
    await transformMedia({
      inputs: [{ filePath: clip16Path }, { filePath: `${root}/tone.wav` }],
      outPath: delayed3sOut,
      format: "matroska",
      video: { copy: 0 },
      audio: { filter: "atrim=end=0.5,asetpts=PTS+3/TB", input: 1 },
      audioCodec: "aac",
      shortest: true
    });
    const delayedProbe = await probeMedia(delayed3sOut);
    let delayedAudDur = 0;
    try {
      const delayedPcm = await decodeAudioToPcm(delayed3sOut, { sampleRate: 48000, channels: 2 });
      delayedAudDur = delayedPcm.samples.length / (delayedPcm.channels * delayedPcm.sampleRate);
    } catch (err) {
      if (!String(err?.message ?? err).includes("input has no frames")) throw err;
    }
    assert(
      delayedProbe.durationSec <= 2.15 && delayedAudDur <= 0.05,
      `ASTRA-R3-GR-6 delayed 3s audio + 2s video with shortest=true emits no audio past 2s (dur=${delayedProbe.durationSec}, aDur=${delayedAudDur.toFixed(3)})`
    );

    const bframeShortAudOut = `${root}/r3-gr6-bframe-short-audio.mkv`;
    const bframeSrcPath = `${root}/bframe-clip.mp4`;
    await transformMedia({
      inputs: [{ filePath: bframeSrcPath }, { filePath: `${root}/tone.wav` }],
      outPath: bframeShortAudOut,
      format: "matroska",
      video: { copy: 0 },
      audio: { filter: "atrim=end=0.5", input: 1 },
      audioCodec: "aac",
      shortest: true
    });
    const bfReader = await openRgbaFrameReader({ filePath: bframeShortAudOut, filter: "format=rgba" });
    const bfPts = [];
    try {
      for (;;) {
        const f = await bfReader.next();
        if (!f) break;
        bfPts.push(f.ptsSec);
      }
    } finally {
      await bfReader.close();
    }
    const bfMax = bfPts.length ? Math.max(...bfPts) : 99;
    assert(
      bfPts.length > 0 && bfMax <= 0.55,
      `ASTRA-R3-GR-6 reordered B-frame video + 0.5s audio with shortest=true emits no video frame past 0.5s (count=${bfPts.length}, max=${bfMax.toFixed(3)})`
    );
  }

  // ASTRA-R3-GR-7: non-keyframe seek (0.5s with keyframe at 0.0s) resolves the
  // copy start window ONCE and propagates that exact origin/duration through
  // B-frame re-encode fallback AND companion filtered audio.
  {
    const markerVid = `${root}/r3-gr7-marker-vid.mp4`;
    const encM = await openVideoFrameEncoder({
      outPath: markerVid,
      fps: 10,
      width: 32,
      height: 32,
      input: "rgba",
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "medium", crf: "18", profile: "high" }
      }
    });
    for (let f = 0; f < 20; f++) {
      const px = new Uint8Array(32 * 32 * 4);
      // [0.0..0.5) RED, [0.5..1.0) GREEN, [1.0..2.0) BLUE, with subtle pattern so B-frames form.
      const base = f < 5 ? [235, 20, 20] : f < 10 ? [20, 235, 20] : [20, 20, 235];
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          const idx = (y * 32 + x) * 4;
          const jitter = ((f * 7 + x + y) % 16) - 8;
          px[idx] = Math.max(0, Math.min(255, base[0] + jitter));
          px[idx + 1] = Math.max(0, Math.min(255, base[1] + jitter));
          px[idx + 2] = Math.max(0, Math.min(255, base[2] + jitter));
          px[idx + 3] = 255;
        }
      }
      await encM.write(px);
    }
    await encM.finish();

    // Audio marker: [0.0..0.5) loud 440Hz tone, [0.5..2.0) silence.
    const markerAv = `${root}/r3-gr7-marker-av.mp4`;
    const markerAud = await openFilterComplex({
      inputs: [],
      graph: "sine=frequency=440:sample_rate=48000:duration=0.5[s1];anullsrc=r=48000:cl=mono,atrim=end=1.5[s2];[s1][s2]concat=n=2:v=0:a=1[out]",
      output: "out",
      outputKind: "audio"
    });
    try {
      await muxAudioWithVideoCopy({
        videoPath: markerVid,
        audio: markerAud.frames(),
        outPath: markerAv,
        codec: "aac",
        sampleRate: 48000,
        channels: 1,
        shortest: false
      });
    } finally {
      await markerAud.close();
    }

    const sampleFirstRgb = async (file) => {
      const r = await openRgbaFrameReader({ filePath: file, filter: "format=rgba" });
      let first = null;
      let count = 0;
      try {
        for (;;) {
          const f = await r.next();
          if (!f) break;
          if (!first) first = f;
          count++;
        }
      } finally {
        await r.close();
      }
      const off = (16 * 32 + 16) * 4;
      return {
        count,
        rgb: first ? [first.rgba[off], first.rgba[off + 1], first.rgba[off + 2]] : [-1, -1, -1]
      };
    };

    // (a) Copy-trim (with B-frame fallback) at seekSec=0.5, toSec=1.05 -> starts at keyframe 0.0 (RED, ~11 frames).
    const fbTrimOut = `${root}/r3-gr7-bframe-fallback.mp4`;
    await transformMedia({
      inputs: [{ filePath: markerAv, seekSec: 0.5, toSec: 1.05 }],
      outPath: fbTrimOut,
      video: { copy: 0 },
      audio: null
    });
    const fbInfo = await sampleFirstRgb(fbTrimOut);
    assert(
      fbInfo.count >= 10 && fbInfo.count <= 12 && fbInfo.rgb[0] > 180 && fbInfo.rgb[1] < 80,
      `ASTRA-R3-GR-7 non-keyframe copy-trim preserves keyframe-aligned [0.0, 1.05] RED start (count=${fbInfo.count}, rgb=${fbInfo.rgb})`
    );

    // (b) Mixed copied-video + filtered-audio at seekSec=0.5, toSec=1.05 -> BOTH video (RED) AND audio (loud 440Hz in first 0.3s) start at 0.0s!
    const mixedTrimOut = `${root}/r3-gr7-mixed-sync.mp4`;
    await transformMedia({
      inputs: [{ filePath: markerAv, seekSec: 0.5, toSec: 1.05 }],
      outPath: mixedTrimOut,
      video: { copy: 0 },
      audio: { filter: "volume=1.0", input: 0 },
      audioCodec: "aac",
      shortest: false
    });
    const mixInfo = await sampleFirstRgb(mixedTrimOut);
    const mixPcm = await decodeAudioToPcm(mixedTrimOut, { sampleRate: 48000, channels: 1 });
    const firstSliceLen = Math.min(mixPcm.samples.length, Math.floor(48000 * 0.3));
    let sumSq = 0;
    for (let i = 0; i < firstSliceLen; i++) sumSq += mixPcm.samples[i] * mixPcm.samples[i];
    const firstRms = firstSliceLen > 0 ? Math.sqrt(sumSq / firstSliceLen) : 0;
    const silentStart = Math.min(mixPcm.samples.length, Math.floor(48000 * 0.6));
    const silentEnd = Math.min(mixPcm.samples.length, Math.floor(48000 * 0.9));
    let silentSq = 0;
    for (let i = silentStart; i < silentEnd; i++) silentSq += mixPcm.samples[i] * mixPcm.samples[i];
    const silentRms = silentEnd > silentStart ? Math.sqrt(silentSq / (silentEnd - silentStart)) : 1;
    const mixAudDur = mixPcm.samples.length / (mixPcm.channels * mixPcm.sampleRate);
    assert(
      mixInfo.count >= 10 &&
        mixInfo.rgb[0] > 180 &&
        mixInfo.rgb[1] < 80 &&
        firstRms > 0.05 &&
        silentRms < 0.01 &&
        mixAudDur >= 0.9,
      `ASTRA-R3-GR-7 mixed copy-video + filtered-audio aligns BOTH to keyframe 0.0s (frames=${mixInfo.count}, rgb=${mixInfo.rgb}, firstRms=${firstRms.toFixed(3)}, silentRms=${silentRms.toFixed(3)}, aDur=${mixAudDur.toFixed(3)})`
    );
  }

  // ASTRA-R2-GR-8: filtering a delayed audio track preserves its offset relative
  // to the container's shared origin instead of rebasing it to 0.
  {
    const delayedSrc = `${root}/delayed-audio-av.mkv`;
    const filteredDelayedOut = `${root}/filtered-delayed-av.mkv`;
    await transformMedia({
      inputs: [{ filePath: delayedSrc, seekSec: 0, toSec: 1.0 }],
      outPath: filteredDelayedOut,
      format: "matroska",
      video: { copy: 0 },
      audio: { filter: "volume=0.8", input: 0 },
      audioCodec: "aac",
      shortest: false
    });
    const rAud = await openFilterGraph({
      filePath: filteredDelayedOut,
      kind: "audio",
      filter: "aformat=sample_fmts=flt:sample_rates=48000:channel_layouts=stereo"
    });
    let firstPts = null;
    try {
      for await (const f of rAud.frames()) {
        firstPts = f.ptsSec;
        break;
      }
    } finally {
      await rAud.close();
    }
    assert(
      firstPts !== null && firstPts >= 0.35 && firstPts <= 0.7,
      `ASTRA-R2-GR-8 filtered delayed audio preserves ~0.5s offset (got firstPts=${firstPts})`
    );
  }

  // ASTRA-R2-GR-9: AbortSignal cancellation prevents concatCopy / transformMedia
  // from overwriting an existing target.
  {
    const abortTarget = `${root}/abort-target.mp4`;
    const sentinel = new Uint8Array([65, 66, 79, 82, 84]);
    await writeFile(abortTarget, sentinel);
    const ac = new ContextAbortController();
    ac.abort(new Error("cancelled by caller"));
    let concatAborted = false;
    try {
      await concatCopy({ inputPaths: [clip16Path], outPath: abortTarget, signal: ac.signal });
    } catch {
      concatAborted = true;
    }
    const after = await readFile(abortTarget);
    assert(
      concatAborted && after.byteLength === sentinel.byteLength && after[0] === 65,
      "ASTRA-R2-GR-9 aborted concatCopy rejects without replacing destination"
    );
  }

  // ASTRA-R2-GR-11: composite installMedia + installSandboxAvTracks with empty
  // workspaceDir and writable assetDir keeps staging dir helper intact and
  // writes mixed transformMedia output cleanly into assetDir.
  {
    const realMedia = globalThis.__host.media;
    const assetDir = globalThis.__timelineAssetDir;
    const inAssetClip = `${assetDir}/asset-only-in.mp4`;
    const outAssetMixed = `${assetDir}/asset-only-mixed.mp4`;
    await writeFile(inAssetClip, await readFile(clip16AvPath));
    try {
      globalThis.__host.media = globalThis.__mediaAssetOnly;
      await transformMedia({
        inputs: [{ filePath: inAssetClip, seekSec: 0, toSec: 0.6 }],
        outPath: outAssetMixed,
        video: { copy: 0 },
        audio: { filter: "anull", input: 0 },
        audioCodec: "aac",
        shortest: true
      });
    } finally {
      globalThis.__host.media = realMedia;
    }
    const assetProbe = await probeMedia(outAssetMixed);
    assert(
      Boolean(assetProbe.video) && Boolean(assetProbe.audio),
      "ASTRA-R2-GR-11 mixed transformMedia succeeds when installMedia and installSandboxAvTracks share __host.media without workspaceDir"
    );
  }

  // ASTRA-R2-GR-12: hasEncoder checks requested pixel format support, and both
  // runPipeline and openEncoder fall back across fallbackSpecs during init only.
  {
    assert(await hasEncoder("libx264", "yuv420p"), "ASTRA-R2-GR-12 hasEncoder accepts libx264+yuv420p");
    assert(!(await hasEncoder("libx264", "rgba")), "ASTRA-R2-GR-12 hasEncoder rejects libx264+rgba");
    assert(!(await hasEncoder("libx264", "invalid_pix_fmt")), "ASTRA-R2-GR-12 hasEncoder rejects invalid pixelFormat");

    const fbPipeOut = `${root}/fallback-init-pipeline.mp4`;
    await globalThis.__host.media.runPipeline({
      filter: {
        inputs: [{ filePath: path, kind: "video", label: "in" }],
        graph: "[in]null[out]",
        output: "out",
        outputKind: "video"
      },
      outPath: fbPipeOut,
      fps: 1,
      spec: { codec: "missing_primary_codec", pixelFormat: "yuv420p" },
      fallbackSpecs: [{ codec: "libx264", pixelFormat: "yuv420p", options: { preset: "veryfast", crf: "0" } }]
    });
    const fbPipeProbe = await probeMedia(fbPipeOut);
    assert(fbPipeProbe.video?.width === 8, "ASTRA-R2-GR-12 runPipeline init falls back to working fallbackSpec");

    const fbEncOut = `${root}/fallback-init-encoder.mp4`;
    const encId = globalThis.__host.media.openEncoder({
      outPath: fbEncOut,
      fps: 1,
      width: 8,
      height: 8,
      input: "rgba",
      spec: { codec: "missing_primary_codec", pixelFormat: "yuv420p" },
      fallbackSpecs: [{ codec: "libx264", pixelFormat: "yuv420p", options: { preset: "veryfast", crf: "0" } }]
    });
    try {
      const solid = new Uint8Array(8 * 8 * 4);
      for (let i = 0; i < solid.length; i += 4) solid.set([32, 128, 224, 255], i);
      await globalThis.__host.media.write(encId, solid);
      await globalThis.__host.media.finish(encId);
    } finally {
      globalThis.__host.media.abort(encId);
    }
    const fbEncProbe = await probeMedia(fbEncOut);
    assert(fbEncProbe.video?.width === 8, "ASTRA-R2-GR-12 streaming openEncoder init falls back to working fallbackSpec");
  }

  // ASTRA-R2-GR-13: audio/video ordinal selection reads metadata defaults from
  // the exact selected stream ordinal, and rejects non-32-bit ordinals.
  {
    const mono16Path = `${root}/mono-16k.wav`;
    const stereo48Path = `${root}/stereo-48k.wav`;
    const makeRateWav = async (outWav, rate, layout) => {
      const r = await openFilterComplex({
        inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "a" }],
        graph: `[a]atrim=end=0.3,aformat=sample_rates=${rate}:channel_layouts=${layout}[out]`,
        output: "out",
        outputKind: "audio"
      });
      try {
        await encodeAudioToFile({
          audio: r.frames(),
          outPath: outWav,
          codec: "pcm_s16le",
          sampleRate: rate,
          channels: layout === "mono" ? 1 : 2
        });
      } finally {
        await r.close();
      }
    };
    await makeRateWav(mono16Path, 16000, "mono");
    await makeRateWav(stereo48Path, 48000, "stereo");
    const dualRateMkv = `${root}/dual-rate.mkv`;
    await globalThis.__host.media.muxStreamCopy({
      inputs: [
        { filePath: mono16Path, kind: "audio" },
        { filePath: stereo48Path, kind: "audio" }
      ],
      outPath: dualRateMkv,
      format: "matroska"
    });
    const ord1Out = `${root}/ord1-48k-stereo.wav`;
    await transformMedia({
      inputs: [{ filePath: dualRateMkv }],
      outPath: ord1Out,
      video: null,
      audio: { graph: "[0:a:1]anull[outa]", output: "outa" },
      audioCodec: "pcm_s16le"
    });
    const ord1Probe = await probeMedia(ord1Out);
    assert(
      ord1Probe.audio?.sampleRate === 48000 && ord1Probe.audio?.channels === 2,
      `ASTRA-R2-GR-13 [0:a:1] inherits 48kHz stereo from track 1 (got ${ord1Probe.audio?.sampleRate}Hz ${ord1Probe.audio?.channels}ch)`
    );

    let overflowOrdinalRejected = false;
    try {
      await transformMedia({
        inputs: [{ filePath: dualRateMkv }],
        outPath: `${root}/overflow-ord.wav`,
        video: null,
        audio: { graph: "[0:a:999999999999]anull[outa]", output: "outa" },
        audioCodec: "pcm_s16le"
      });
    } catch {
      overflowOrdinalRejected = true;
    }
    assert(overflowOrdinalRejected, "ASTRA-R2-GR-13 out-of-range ordinal [0:a:999999999999] is rejected");

    // ASTRA-R3-GR-10: mixed video + audio muxing preserves selected track's
    // sample rate and channel count (44.1 kHz mono on track 1), and unqualified
    // [1:a] consistently selects ordinal 0 for both metadata and decoded audio.
    const stereo16Path = `${root}/r3-gr10-stereo-16k.wav`;
    const mono44Path = `${root}/r3-gr10-mono-44k.wav`;
    await makeRateWav(stereo16Path, 16000, "stereo");
    await makeRateWav(mono44Path, 44100, "mono");
    const dualMixedMkv = `${root}/r3-gr10-dual.mkv`;
    await globalThis.__host.media.muxStreamCopy({
      inputs: [
        { filePath: stereo16Path, kind: "audio" },
        { filePath: mono44Path, kind: "audio" }
      ],
      outPath: dualMixedMkv,
      format: "matroska"
    });
    const mixedOrd1Out = `${root}/r3-gr10-mixed-ord1.mkv`;
    await transformMedia({
      inputs: [{ filePath: clip16Path }, { filePath: dualMixedMkv }],
      outPath: mixedOrd1Out,
      format: "matroska",
      video: { copy: 0 },
      audio: { graph: "[1:a:1]anull[outa]", output: "outa" },
      audioCodec: "aac",
      shortest: true
    });
    const mixedOrd1Probe = await probeMedia(mixedOrd1Out);
    assert(
      mixedOrd1Probe.audio?.sampleRate === 44100 && mixedOrd1Probe.audio?.channels === 1,
      `ASTRA-R3-GR-10 mixed [1:a:1] preserves 44.1kHz mono (got ${mixedOrd1Probe.audio?.sampleRate}Hz ${mixedOrd1Probe.audio?.channels}ch)`
    );

    const mixedUnqualOut = `${root}/r3-gr10-mixed-unqual.mkv`;
    await transformMedia({
      inputs: [{ filePath: clip16Path }, { filePath: dualMixedMkv }],
      outPath: mixedUnqualOut,
      format: "matroska",
      video: { copy: 0 },
      audio: { graph: "[1:a]anull[outa]", output: "outa" },
      audioCodec: "aac",
      shortest: true
    });
    const mixedUnqualProbe = await probeMedia(mixedUnqualOut);
    assert(
      mixedUnqualProbe.audio?.sampleRate === 16000 && mixedUnqualProbe.audio?.channels === 2,
      `ASTRA-R3-GR-10 unqualified mixed [1:a] consistently selects ordinal 0 (got ${mixedUnqualProbe.audio?.sampleRate}Hz ${mixedUnqualProbe.audio?.channels}ch)`
    );
  }

  // ASTRA-R2-GR-14: requesting color_range/colorspace performs real pixel range
  // conversion via swscale rather than relabelling limited-range samples as full.
  {
    const tvSrc = `${root}/tv-black-white.mp4`;
    const encTv = await openVideoFrameEncoder({
      outPath: tvSrc,
      fps: 2,
      input: "rgba",
      width: 16,
      height: 16,
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        filter: "scale=out_color_matrix=bt709:out_range=tv",
        options: { preset: "veryfast", crf: "0" }
      }
    });
    const bw = new Uint8Array(16 * 16 * 4);
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        // 4 quadrants: top-left black (0,0,0), top-right white (255,255,255),
        // bottom-left pure red (255,0,0), bottom-right pure blue (0,0,255).
        let r = 0, g = 0, b = 0;
        if (y < 8 && x >= 8) { r = 255; g = 255; b = 255; }
        else if (y >= 8 && x < 8) { r = 255; g = 0; b = 0; }
        else if (y >= 8 && x >= 8) { r = 0; g = 0; b = 255; }
        const off = (y * 16 + x) * 4;
        bw[off] = r;
        bw[off + 1] = g;
        bw[off + 2] = b;
        bw[off + 3] = 255;
      }
    }
    await encTv.write(bw);
    await encTv.finish();

    const pcOut = `${root}/pc-black-white.mp4`;
    await transformMedia({
      inputs: [{ filePath: tvSrc }],
      outPath: pcOut,
      video: { filter: "null", input: 0 },
      audio: null,
      videoEncoder: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "veryfast", crf: "0", color_range: "pc", colorspace: "bt709" }
      }
    });
    const pcProbe = await probeMedia(pcOut);
    const pcReader = await openRgbaFrameReader({ filePath: pcOut, filter: "format=rgba" });
    let pcFrame = null;
    try {
      pcFrame = await pcReader.next();
    } finally {
      await pcReader.close();
    }
    const sample = (x, y) => {
      const off = (y * 16 + x) * 4;
      return pcFrame ? [pcFrame.rgba[off], pcFrame.rgba[off + 1], pcFrame.rgba[off + 2]] : [-1, -1, -1];
    };
    const [blkR, blkG, blkB] = sample(3, 3);
    const [whtR, whtG, whtB] = sample(12, 3);
    const [redR, redG, redB] = sample(3, 12);
    const [bluR, bluG, bluB] = sample(12, 12);
    assert(
      pcProbe.video?.colorRange === "pc" &&
        pcProbe.video?.colorspace === "bt709" &&
        blkR <= 10 && blkG <= 10 && blkB <= 10 &&
        whtR >= 245 && whtG >= 245 && whtB >= 245 &&
        redR >= 230 && redG <= 25 && redB <= 25 &&
        bluR <= 25 && bluG <= 25 && bluB >= 230,
      `ASTRA-R2-GR-14 tv->pc conversion preserves black/white/chroma pixels and pc/bt709 tags (range=${pcProbe.video?.colorRange}, cs=${pcProbe.video?.colorspace}, blk=${blkR},${blkG},${blkB}, wht=${whtR},${whtG},${whtB}, red=${redR},${redG},${redB}, blu=${bluR},${bluG},${bluB})`
    );

    // ASTRA-R3-GR-11: streaming openVideoFrameEncoder converts limited-range
    // filtered pixels to match requested color_range=pc and colorspace=bt709.
    const streamPcOut = `${root}/r3-gr11-stream-pc.mp4`;
    const encStreamPc = await openVideoFrameEncoder({
      outPath: streamPcOut,
      fps: 2,
      input: "rgba",
      width: 16,
      height: 16,
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        filter: "scale=out_color_matrix=bt709:out_range=tv",
        options: { preset: "veryfast", crf: "0", color_range: "pc", colorspace: "bt709" }
      }
    });
    await encStreamPc.write(bw);
    await encStreamPc.finish();
    const sPcProbe = await probeMedia(streamPcOut);
    const sPcReader = await openRgbaFrameReader({ filePath: streamPcOut, filter: "format=rgba" });
    let sPcFrame = null;
    try {
      sPcFrame = await sPcReader.next();
    } finally {
      await sPcReader.close();
    }
    const sSample = (x, y) => {
      const off = (y * 16 + x) * 4;
      return sPcFrame ? [sPcFrame.rgba[off], sPcFrame.rgba[off + 1], sPcFrame.rgba[off + 2]] : [-1, -1, -1];
    };
    const [sBlkR, sBlkG, sBlkB] = sSample(3, 3);
    const [sWhtR, sWhtG, sWhtB] = sSample(12, 3);
    const [sRedR, sRedG, sRedB] = sSample(3, 12);
    const [sBluR, sBluG, sBluB] = sSample(12, 12);
    assert(
      sPcProbe.video?.colorRange === "pc" &&
        sPcProbe.video?.colorspace === "bt709" &&
        sBlkR <= 10 && sBlkG <= 10 && sBlkB <= 10 &&
        sWhtR >= 245 && sWhtG >= 245 && sWhtB >= 245 &&
        sRedR >= 230 && sRedG <= 25 && sRedB <= 25 &&
        sBluR <= 25 && sBluG <= 25 && sBluB >= 230,
      `ASTRA-R3-GR-11 streaming encoder tv->pc converts pixels to match pc/bt709 tags (range=${sPcProbe.video?.colorRange}, cs=${sPcProbe.video?.colorspace}, blk=${sBlkR},${sBlkG},${sBlkB}, wht=${sWhtR},${sWhtG},${sWhtB}, red=${sRedR},${sRedG},${sRedB}, blu=${sBluR},${sBluG},${sBluB})`
    );
  }

  // ASTRA-R2-GR-15: probeMedia, probeDurationSec, probeHasAudio, probeVideoStream,
  // and packetTimes accept Uint8Array buffers directly via in-memory AVIO.
  {
    const mp4Bytes = await readFile(clip16AvPath);
    const byteProbe = await probeMedia(mp4Bytes);
    const pathProbe = await probeMedia(clip16AvPath);
    const byteDur = await probeDurationSec(mp4Bytes);
    const byteHasAudio = await probeHasAudio(mp4Bytes);
    const byteVideo = await probeVideoStream(mp4Bytes);
    const bytePts = await packetTimes(mp4Bytes);
    const mod = await loadMediaModule();
    const modProbe = await mod.probeMedia(mp4Bytes);
    assert(
      byteProbe.video?.width === pathProbe.video?.width &&
        byteProbe.video?.height === pathProbe.video?.height &&
        Boolean(byteProbe.audio) === Boolean(pathProbe.audio) &&
        typeof byteDur === "number" &&
        byteDur > 1.5 &&
        byteHasAudio === true &&
        byteVideo?.width === 16 &&
        bytePts.length === 20 &&
        modProbe.video?.width === 16,
      `ASTRA-R2-GR-15 Uint8Array probe/packetTimes match path-based results (dur=${byteDur}, pts=${bytePts.length})`
    );
  }
  // ASTRA-R4-GR-1: mixed shortest muxing bounds audio commitment by the
  // confirmed video presentation interval so large PCM frames (48000 samples =
  // 1s) cannot be committed past an undiscovered 200ms video EOF.
  {
    const vid200ms = `${root}/r4-gr1-200ms.mp4`;
    const enc200 = await openVideoFrameEncoder({
      outPath: vid200ms,
      fps: 10,
      width: 16,
      height: 16,
      input: "rgba",
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "ultrafast", crf: "23", profile: "baseline" }
      }
    });
    const px200 = new Uint8Array(16 * 16 * 4);
    for (let f = 0; f < 2; f++) {
      for (let i = 0; i < px200.length; i += 4) px200.set([f * 80 + 40, 120, 200, 255], i);
      await enc200.write(px200);
    }
    await enc200.finish();

    const gr1Out = `${root}/r4-gr1-large-pcm.mkv`;
    await transformMedia({
      inputs: [{ filePath: vid200ms }, { filePath: `${root}/tone.wav` }],
      outPath: gr1Out,
      format: "matroska",
      video: { copy: 0 },
      audio: { filter: "aformat=sample_rates=48000:channel_layouts=mono,asetnsamples=n=48000", input: 1 },
      audioCodec: "pcm_s16le",
      shortest: true
    });
    const gr1Pcm = await decodeAudioToPcm(gr1Out, { sampleRate: 48000, channels: 1 });
    assert(
      gr1Pcm.samples.length === 9600,
      `ASTRA-R4-GR-1 large-frame PCM shortest=true with 200ms video commits exact 9600 samples (got ${gr1Pcm.samples.length})`
    );
  }

  // ASTRA-R4-GR-2: B-frame boundary recovery encodes without reordering so the
  // second mux can never reproduce the rejected B-frame boundary, covering both
  // copied and initially filtered video with both copied and filtered audio.
  {
    const bf20Path = `${root}/r4-gr2-bframe-20f.mp4`;
    const bfEnc = await openVideoFrameEncoder({
      outPath: bf20Path,
      fps: 10,
      width: 32,
      height: 32,
      input: "rgba",
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "medium", crf: "18", profile: "high" }
      }
    });
    for (let f = 0; f < 20; f++) {
      const px = new Uint8Array(32 * 32 * 4);
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
          const off = (y * 32 + x) * 4;
          px[off] = (f * 17 + x * 5) & 255;
          px[off + 1] = (f * 29 + y * 7) & 255;
          px[off + 2] = ((f * 13 + x + y) * 3) & 255;
          px[off + 3] = 255;
        }
      }
      await bfEnc.write(px);
    }
    await bfEnc.finish();

    const aud500ms = `${root}/r4-gr2-aud-500ms.m4a`;
    await transformMedia({
      inputs: [{ filePath: `${root}/tone.wav` }],
      outPath: aud500ms,
      video: null,
      audio: { filter: "atrim=end=0.5", input: 0 },
      audioCodec: "aac"
    });

    // Pick a shortest cutoff where the encoded B-frame clip genuinely has a
    // reference packet with PTS >= cutoff preceding a dependent packet with PTS < cutoff.
    const rawPts = await packetTimes(bf20Path);
    let boundarySec = null;
    for (let i = 0; i + 1 < rawPts.length; i++) {
      if (rawPts[i] > rawPts[i + 1] + 0.05) {
        boundarySec = (rawPts[i] + rawPts[i + 1]) / 2;
        break;
      }
    }
    assert(
      boundarySec !== null && boundarySec > 0.05 && boundarySec < 1.9,
      `ASTRA-R4-GR-2 fixture genuinely contains reordered B-frames (boundarySec=${boundarySec})`
    );

    const cutAud = `${root}/r4-gr2-cut-aud.m4a`;
    await transformMedia({
      inputs: [{ filePath: `${root}/tone.wav` }],
      outPath: cutAud,
      video: null,
      audio: { filter: `atrim=end=${boundarySec.toFixed(4)}`, input: 0 },
      audioCodec: "aac"
    });

    // Prove raw muxStreamCopy actually rejects this exact boundary before recovery.
    let directRejected = false;
    try {
      await globalThis.__host.media.muxStreamCopy({
        inputs: [
          { filePath: bf20Path, kind: "video", streamIndex: 0 },
          { filePath: cutAud, kind: "audio", streamIndex: 0 }
        ],
        outPath: `${root}/r4-gr2-direct-should-fail.mkv`,
        format: "matroska",
        shortest: true
      });
    } catch (err) {
      directRejected = String(err?.message ?? err).includes("requires out-of-window reference frame");
    }
    assert(directRejected, "ASTRA-R4-GR-2 fixture triggers real B-frame boundary rejection before recovery");

    const highEncSpec = {
      codec: "libx264",
      pixelFormat: "yuv420p",
      options: { preset: "medium", crf: "18", profile: "high" }
    };
    const cases = [
      ["copy-v+copy-a", { copy: 0 }, { copy: 1 }],
      ["copy-v+filter-a", { copy: 0 }, { filter: `atrim=end=${boundarySec.toFixed(4)}`, input: 2 }],
      ["filter-v+copy-a", { filter: "null", input: 0 }, { copy: 1 }],
      ["filter-v+filter-a", { filter: "null", input: 0 }, { filter: `atrim=end=${boundarySec.toFixed(4)}`, input: 2 }]
    ];
    for (const [label, videoPlan, audioPlan] of cases) {
      const outFile = `${root}/r4-gr2-${label}.mkv`;
      await transformMedia({
        inputs: [{ filePath: bf20Path }, { filePath: cutAud }, { filePath: `${root}/tone.wav` }],
        outPath: outFile,
        format: "matroska",
        video: videoPlan,
        audio: audioPlan,
        videoEncoder: highEncSpec,
        audioCodec: "aac",
        shortest: true
      });
      const rdr = await openRgbaFrameReader({ filePath: outFile, filter: "format=rgba" });
      const pts = [];
      try {
        for (;;) {
          const f = await rdr.next();
          if (!f) break;
          pts.push(f.ptsSec);
        }
      } finally {
        await rdr.close();
      }
      const maxPts = pts.length ? Math.max(...pts) : 99;
      assert(
        pts.length > 0 && maxPts <= boundarySec + 0.06,
        `ASTRA-R4-GR-2 ${label} recovers cleanly without reproducing B-frame boundary (count=${pts.length}, max=${maxPts.toFixed(3)}, bound=${boundarySec.toFixed(3)})`
      );
    }
  }

  // ASTRA-R4-GR-3: fractional nonzero 30fps keyframe at frame 32 (1.066666667s)
  // is preserved without microsecond-rounding drop during B-frame fallback.
  {
    const segA = `${root}/r4-gr3-segA.mp4`;
    const segB = `${root}/r4-gr3-segB.mp4`;
    const makeSeg = async (outFile, colorForFrame) => {
      const e = await openVideoFrameEncoder({
        outPath: outFile,
        fps: 30,
        width: 32,
        height: 32,
        input: "rgba",
        spec: {
          codec: "libx264",
          pixelFormat: "yuv420p",
          options: { preset: "medium", crf: "18", profile: "high" }
        }
      });
      for (let f = 0; f < 32; f++) {
        const px = new Uint8Array(32 * 32 * 4);
        const [r0, g0, b0] = colorForFrame(f);
        for (let y = 0; y < 32; y++) {
          for (let x = 0; x < 32; x++) {
            const off = (y * 32 + x) * 4;
            const j = f === 0 ? 0 : (((f * 11 + x * 3 + y * 5) % 16) - 8);
            px[off] = Math.max(0, Math.min(255, r0 + j));
            px[off + 1] = Math.max(0, Math.min(255, g0 + j));
            px[off + 2] = Math.max(0, Math.min(255, b0 + j));
            px[off + 3] = 255;
          }
        }
        await e.write(px);
      }
      await e.finish();
    };
    await makeSeg(segA, () => [230, 20, 20]);
    await makeSeg(segB, (f) => (f === 0 ? [20, 235, 20] : [20, 20, 230]));
    const fracKfClip = `${root}/r4-gr3-30fps-kf32.mp4`;
    await concatCopy({ inputPaths: [segA, segB], outPath: fracKfClip });

    const segBPts = await packetTimes(fracKfClip);
    // Find a reordered boundary inside segment B (> 1.15s) to guarantee fallback runs.
    let fbToSec = 1.55;
    for (let i = 33; i + 1 < segBPts.length; i++) {
      if (segBPts[i] > segBPts[i + 1] + 0.02) {
        fbToSec = (segBPts[i] + segBPts[i + 1]) / 2;
        break;
      }
    }
    let fracDirectFailed = false;
    try {
      await globalThis.__host.media.muxStreamCopy({
        inputs: [{ filePath: fracKfClip, kind: "video", streamIndex: 0, seekSec: 1.12, toSec: fbToSec }],
        outPath: `${root}/r4-gr3-direct-fail.mp4`
      });
    } catch (err) {
      fracDirectFailed = String(err?.message ?? err).includes("requires out-of-window reference frame");
    }
    assert(fracDirectFailed, `ASTRA-R4-GR-3 fractional keyframe clip triggers real B-frame fallback at toSec=${fbToSec.toFixed(4)}`);

    const gr3Out = `${root}/r4-gr3-fallback.mp4`;
    await transformMedia({
      inputs: [{ filePath: fracKfClip, seekSec: 1.12, toSec: fbToSec }],
      outPath: gr3Out,
      video: { copy: 0 },
      audio: null
    });
    const gr3Reader = await openRgbaFrameReader({ filePath: gr3Out, filter: "format=rgba" });
    let firstFrame = null;
    try {
      firstFrame = await gr3Reader.next();
    } finally {
      await gr3Reader.close();
    }
    const midOff = (16 * 32 + 16) * 4;
    const rgb = firstFrame
      ? [firstFrame.rgba[midOff], firstFrame.rgba[midOff + 1], firstFrame.rgba[midOff + 2]]
      : [-1, -1, -1];
    assert(
      rgb[1] > 180 && rgb[0] < 80 && rgb[2] < 80,
      `ASTRA-R4-GR-3 fractional 30fps keyframe #32 (1.0666667s) retained as frame 0 (GREEN) during fallback (got rgb=${rgb})`
    );
  }

  // ASTRA-R4-GR-4: resolved copy duration constrains independent companion
  // audio on BOTH direct-copy (including fallback) and mixed-filter paths even
  // when shortest is false.
  {
    const baseVid = `${root}/nonreordered-4s.mp4`;
    const bfVid = `${root}/r3-gr7-marker-vid.mp4`;
    const longAud = `${root}/audio-4s.m4a`;
    const gr4Cases = [
      ["direct-copy-baseline", baseVid, { copy: 1 }],
      ["direct-copy-bframe-fb", bfVid, { copy: 1 }],
      ["mixed-filter-baseline", baseVid, { filter: "anull", input: 1 }],
      ["mixed-filter-bframe-fb", bfVid, { filter: "anull", input: 1 }]
    ];
    for (const [label, vFile, audioPlan] of gr4Cases) {
      const outFile = `${root}/r4-gr4-${label}.mkv`;
      await transformMedia({
        inputs: [{ filePath: vFile, seekSec: 0.5, toSec: 1.05 }, { filePath: longAud }],
        outPath: outFile,
        format: "matroska",
        video: { copy: 0 },
        audio: audioPlan,
        audioCodec: "aac",
        shortest: false
      });
      const pcm = await decodeAudioToPcm(outFile, { sampleRate: 48000, channels: 2 });
      const aDur = pcm.samples.length / (pcm.channels * pcm.sampleRate);
      assert(
        aDur >= 0.9 && aDur <= 1.2,
        `ASTRA-R4-GR-4 ${label} caps independent 4s audio to ~1.05s with shortest=false (aDur=${aDur.toFixed(3)})`
      );
    }
  }

  // ASTRA-R4-GR-5: mixed audio preserves distinct multichannel speaker layouts
  // (quad vs 4.0) and per-channel speaker assignments without remapping to 4c.
  {
    const makeLayoutWav = async (outFile, layout, expr) => {
      const r = await openFilterComplex({
        inputs: [],
        graph: `aevalsrc=${expr}:s=48000:c=${layout}:d=0.4[out]`,
        output: "out",
        outputKind: "audio"
      });
      try {
        await encodeAudioToFile({
          audio: r.frames(),
          outPath: outFile,
          format: "wav",
          codec: "pcm_s16le",
          sampleRate: 48000,
          channels: 4,
          channelLayout: layout
        });
      } finally {
        await r.close();
      }
    };
    const measureSpeaker = async (file, speaker) => {
      const r = await openFilterComplex({
        inputs: [{ filePath: file, kind: "audio", label: "a" }],
        graph: `[a]pan=mono|c0=${speaker},aformat=sample_fmts=flt:sample_rates=48000:channel_layouts=mono[out]`,
        output: "out",
        outputKind: "audio"
      });
      let sum = 0;
      let count = 0;
      try {
        for await (const f of r.frames()) {
          const vals = new Float32Array(f.pcm.buffer, f.pcm.byteOffset, f.pcm.byteLength / 4);
          for (let i = 0; i < vals.length; i++) {
            sum += vals[i];
            count++;
          }
        }
      } finally {
        await r.close();
      }
      return count > 0 ? sum / count : NaN;
    };

    const quadSrc = `${root}/r4-gr5-quad-src.wav`;
    const fourZeroSrc = `${root}/r4-gr5-40-src.wav`;
    await makeLayoutWav(quadSrc, "quad", "0.10|0.30|0.50|0.70");
    await makeLayoutWav(fourZeroSrc, "4.0", "0.15|0.35|0.55|0.75");
    assert(
      (await probeMedia(quadSrc)).audio?.channelLayout === "quad" &&
        (await probeMedia(fourZeroSrc)).audio?.channelLayout === "4.0",
      "ASTRA-R4-GR-5 probeMedia exposes distinct quad and 4.0 speaker layouts"
    );

    const quadMixed = `${root}/r4-gr5-quad-mixed.mkv`;
    await transformMedia({
      inputs: [{ filePath: clip16Path }, { filePath: quadSrc }],
      outPath: quadMixed,
      format: "matroska",
      video: { copy: 0 },
      audio: { filter: "anull", input: 1 },
      audioCodec: "flac",
      shortest: true
    });
    const quadProbe = await probeMedia(quadMixed);
    const qFL = await measureSpeaker(quadMixed, "FL");
    const qFR = await measureSpeaker(quadMixed, "FR");
    const qBL = await measureSpeaker(quadMixed, "BL");
    const qBR = await measureSpeaker(quadMixed, "BR");
    assert(
      quadProbe.audio?.channels === 4 &&
        quadProbe.audio?.channelLayout === "quad" &&
        Math.abs(qFL - 0.10) < 0.02 &&
        Math.abs(qFR - 0.30) < 0.02 &&
        Math.abs(qBL - 0.50) < 0.02 &&
        Math.abs(qBR - 0.70) < 0.02,
      `ASTRA-R4-GR-5 mixed quad preserves layout & speaker markers (layout=${quadProbe.audio?.channelLayout}, FL=${qFL.toFixed(3)}, FR=${qFR.toFixed(3)}, BL=${qBL.toFixed(3)}, BR=${qBR.toFixed(3)})`
    );

    const fourZeroMixed = `${root}/r4-gr5-40-mixed.mkv`;
    await transformMedia({
      inputs: [{ filePath: clip16Path }, { filePath: fourZeroSrc }],
      outPath: fourZeroMixed,
      format: "matroska",
      video: { copy: 0 },
      audio: { filter: "anull", input: 1 },
      audioCodec: "flac",
      shortest: true
    });
    const fzProbe = await probeMedia(fourZeroMixed);
    const fFL = await measureSpeaker(fourZeroMixed, "FL");
    const fFR = await measureSpeaker(fourZeroMixed, "FR");
    const fFC = await measureSpeaker(fourZeroMixed, "FC");
    const fBC = await measureSpeaker(fourZeroMixed, "BC");
    assert(
      fzProbe.audio?.channels === 4 &&
        fzProbe.audio?.channelLayout === "4.0" &&
        Math.abs(fFL - 0.15) < 0.02 &&
        Math.abs(fFR - 0.35) < 0.02 &&
        Math.abs(fFC - 0.55) < 0.02 &&
        Math.abs(fBC - 0.75) < 0.02,
      `ASTRA-R4-GR-5 mixed 4.0 preserves layout & speaker markers (layout=${fzProbe.audio?.channelLayout}, FL=${fFL.toFixed(3)}, FR=${fFR.toFixed(3)}, FC=${fFC.toFixed(3)}, BC=${fBC.toFixed(3)})`
    );

    // Also verify default AAC mixed muxing preserves quad layout (not remapped to 4.0).
    const quadAacMixed = `${root}/r4-gr5-quad-aac.mp4`;
    await transformMedia({
      inputs: [{ filePath: clip16Path }, { filePath: quadSrc }],
      outPath: quadAacMixed,
      format: "mp4",
      video: { copy: 0 },
      audio: { filter: "anull", input: 1 },
      audioCodec: "aac",
      shortest: true
    });
    const quadAacProbe = await probeMedia(quadAacMixed);
    assert(
      quadAacProbe.audio?.channels === 4 && quadAacProbe.audio?.channelLayout === "quad",
      `ASTRA-R4-GR-5 mixed AAC preserves quad layout (got ${quadAacProbe.audio?.channels}ch ${quadAacProbe.audio?.channelLayout})`
    );
  }

  // ASTRA-R4-GR-6: mux stream ordinals validate numeric type, finiteness,
  // integrality, and representable range before narrowing, while preserving -1.
  {
    const badOrdinals = [1.5, -0.5, -2, 1e12, "0"];
    for (const bad of badOrdinals) {
      let copyRejected = false;
      try {
        await globalThis.__host.media.muxStreamCopy({
          inputs: [{ filePath: clip16Path, kind: "video", streamIndex: bad }],
          outPath: `${root}/r4-gr6-bad-copy.mp4`
        });
      } catch {
        copyRejected = true;
      }
      assert(copyRejected, `ASTRA-R4-GR-6 muxStreamCopy rejects streamIndex=${JSON.stringify(bad)}`);

      let muxRejected = false;
      try {
        await globalThis.__host.media.muxAudio({
          videoPath: clip16Path,
          videoStreamIndex: bad,
          outPath: `${root}/r4-gr6-bad-mux.mkv`,
          format: "matroska",
          codec: "aac",
          sampleRate: 48000,
          channels: 2,
          filter: {
            inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "a" }],
            graph: "[a]atrim=end=0.2[out]",
            output: "out",
            outputKind: "audio"
          }
        });
      } catch {
        muxRejected = true;
      }
      assert(muxRejected, `ASTRA-R4-GR-6 muxAudio rejects videoStreamIndex=${JSON.stringify(bad)}`);
    }

    await globalThis.__host.media.muxStreamCopy({
      inputs: [{ filePath: clip16Path, kind: "video", streamIndex: -1 }],
      outPath: `${root}/r4-gr6-sentinel-copy.mp4`
    });
    await globalThis.__host.media.muxAudio({
      videoPath: clip16Path,
      videoStreamIndex: -1,
      outPath: `${root}/r4-gr6-sentinel-mux.mkv`,
      format: "matroska",
      codec: "aac",
      sampleRate: 48000,
      channels: 2,
      filter: {
        inputs: [{ filePath: `${root}/tone.wav`, kind: "audio", label: "a" }],
        graph: "[a]atrim=end=0.2[out]",
        output: "out",
        outputKind: "audio"
      }
    });
    assert(true, "ASTRA-R4-GR-6 muxStreamCopy and muxAudio preserve -1 sentinel");
  }

  // ASTRA-R4-GR-7: unsupported color matrices (bt2020c, ycgco) are rejected
  // cleanly on both runPipeline and streaming openVideoFrameEncoder instead of
  // tagging SWS_CS_DEFAULT / mismatched pixels, while supported bt2020nc works.
  {
    const px = new Uint8Array(16 * 16 * 4);
    for (let i = 0; i < px.length; i += 4) px.set([200, 100, 50, 255], i);
    for (const badCs of ["bt2020c", "ycgco"]) {
      let pipeRejected = false;
      try {
        await transformMedia({
          inputs: [{ filePath: clip16Path }],
          outPath: `${root}/r4-gr7-pipe-${badCs}.mp4`,
          video: { filter: "null", input: 0 },
          audio: null,
          videoEncoder: {
            codec: "libx264",
            pixelFormat: "yuv420p",
            options: { preset: "veryfast", crf: "0", colorspace: badCs }
          }
        });
      } catch (err) {
        pipeRejected = String(err?.message ?? err).includes("unsupported colorspace");
      }
      assert(pipeRejected, `ASTRA-R4-GR-7 runPipeline rejects unsupported colorspace=${badCs}`);

      let streamRejected = false;
      const encBad = await openVideoFrameEncoder({
        outPath: `${root}/r4-gr7-stream-${badCs}.mp4`,
        fps: 2,
        input: "rgba",
        width: 16,
        height: 16,
        spec: {
          codec: "libx264",
          pixelFormat: "yuv420p",
          options: { preset: "veryfast", crf: "0", colorspace: badCs }
        }
      });
      try {
        await encBad.write(px);
        await encBad.finish();
      } catch (err) {
        streamRejected = String(err?.message ?? err).includes("unsupported colorspace");
      } finally {
        await encBad.abort();
      }
      assert(streamRejected, `ASTRA-R4-GR-7 streaming encoder rejects unsupported colorspace=${badCs}`);
    }

    const bt2020Out = `${root}/r4-gr7-bt2020nc.mp4`;
    const enc2020 = await openVideoFrameEncoder({
      outPath: bt2020Out,
      fps: 2,
      input: "rgba",
      width: 16,
      height: 16,
      spec: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "veryfast", crf: "0", colorspace: "bt2020nc" }
      }
    });
    await enc2020.write(px);
    await enc2020.finish();
    const bt2020Probe = await probeMedia(bt2020Out);
    assert(
      bt2020Probe.video?.colorspace === "bt2020nc",
      `ASTRA-R4-GR-7 supported bt2020nc succeeds with matching tag (got ${bt2020Probe.video?.colorspace})`
    );
  }
}
globalThis.__timelineChecks = checks;
globalThis.__timelineResult = JSON.stringify({ checks, probe, mixed });
globalThis.__nodetool = {};
