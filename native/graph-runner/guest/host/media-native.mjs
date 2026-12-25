import "./media-native-bootstrap.mjs";
// Machine-dependent runtime/media exports. All files and codecs are authorized by the host.
// Every host operation except hasEncoder, openEncoder, close and abort
// returns a promise: it runs on a native lane, and the operations of one
// reader or encoder run one at a time, in call order.
function host() {
  if (!globalThis.__host?.media)
    throw new Error("Native media host is not installed");
  return globalThis.__host.media;
}
function poll(signal) {
  if (signal?.aborted)
    throw signal.reason ?? new Error("Media operation aborted");
}
export const DEFAULT_VIDEO_ENCODER = {
  codec: "libx264",
  pixelFormat: "yuv420p"
};

const H264_FALLBACK_ENCODERS = [
  "h264_videotoolbox",
  "h264_mf",
  "libopenh264"
];

const X264_ONLY_OPTIONS = new Set([
  "preset",
  "crf",
  "qp",
  "tune",
  "x264-params"
]);

export function hasNativeMedia() {
  const media = globalThis.__host?.media;
  if (!media || typeof media.hasEncoder !== "function") return false;
  try {
    media.hasEncoder("");
    return true;
  } catch {
    return false;
  }
}

export async function hasEncoder(name) {
  return host().hasEncoder(name);
}

function adaptFallbackSpec(base, fallback) {
  const filtered = {};
  if (base.options && typeof base.options === "object") {
    for (const [key, value] of Object.entries(base.options)) {
      if (X264_ONLY_OPTIONS.has(key)) continue;
      if (fallback === "libopenh264" && key === "bf") continue;
      if (key === "b:v") {
        if (!("b" in filtered)) filtered.b = value;
        continue;
      }
      filtered[key] = value;
    }
  }
  if (!("b" in filtered)) {
    filtered.b = "4M";
  }
  return {
    ...base,
    codec: fallback,
    options: filtered
  };
}

async function resolveVideoEncoderCandidates(spec) {
  const base = spec ?? DEFAULT_VIDEO_ENCODER;
  const codec = base.codec ?? DEFAULT_VIDEO_ENCODER.codec;
  if (codec !== "libx264" || (await hasEncoder("libx264"))) {
    return [base];
  }
  const candidates = [];
  for (const candidate of H264_FALLBACK_ENCODERS) {
    if (await hasEncoder(candidate)) {
      candidates.push(adaptFallbackSpec(base, candidate));
    }
  }
  // If no granted software-compatible fallback exists, return `base` so the
  // host raises its canonical allowlist / unavailable-encoder error.
  return candidates.length > 0 ? candidates : [base];
}

async function resolveVideoEncoderSpec(spec) {
  const candidates = await resolveVideoEncoderCandidates(spec);
  return candidates[0];
}

// Allocates a unique, exclusively owned staging directory near `outPath` via
// the host's MediaStaging facility (falling back to fs.promises.mkdtemp if
// running under a test mock host without tempDir). Releases ONLY the directory
// allocated by this call.
async function withOwnedStagingDir(outPath, fn) {
  const media = host();
  if (typeof media.tempDir === "function" && typeof media.releaseTempDir === "function") {
    const dir = media.tempDir(outPath);
    try {
      return await fn(dir);
    } finally {
      try {
        media.releaseTempDir(dir);
      } catch {}
    }
  }
  const { mkdtemp, rm } = await import("node:fs/promises");
  const slash = Math.max(outPath.lastIndexOf("/"), outPath.lastIndexOf("\\"));
  const parent = slash > 0 ? outPath.slice(0, slash) : ".";
  const dir = await mkdtemp(`${parent}/.nt-media-`);
  try {
    return await fn(dir);
  } finally {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {}
  }
}

async function resolveAudioEncoderName(codec) {
  if (!codec) return codec;
  if (codec === "aac" && !(await hasEncoder("aac")) && (await hasEncoder("aac_at"))) {
    return "aac_at";
  }
  return codec;
}

function colorSetparamsFilter(options) {
  if (!options || typeof options !== "object") return null;
  const parts = [];
  if (options.colorspace) parts.push(`colorspace=${options.colorspace}`);
  if (options.color_primaries) parts.push(`color_primaries=${options.color_primaries}`);
  if (options.color_trc) parts.push(`color_trc=${options.color_trc}`);
  if (options.color_range) parts.push(`range=${options.color_range}`);
  return parts.length > 0 ? `setparams=${parts.join(":")}` : null;
}
export async function probeMedia(path, options = {}) {
  poll(options.signal);
  return host().probe(path);
}
export async function probeDurationSec(path, options = {}) {
  try {
    return (await probeMedia(path, options)).durationSec;
  } catch (error) {
    poll(options.signal);
    return null;
  }
}
export async function probeHasAudio(path, options = {}) {
  try {
    return Boolean((await probeMedia(path, options)).audio);
  } catch (error) {
    poll(options.signal);
    return false;
  }
}
export async function probeVideoStream(path, options = {}) {
  try {
    return (await probeMedia(path, options)).video;
  } catch (error) {
    poll(options.signal);
    return null;
  }
}
export async function packetTimes(path, options = {}) {
  poll(options.signal);
  return host().packetTimes(path, options.maxPackets ?? 1000000);
}
export async function openRgbaFrameReader(options) {
  poll(options.signal);
  const id = await host().openFilter({
    inputs: [
      {
        filePath: options.filePath,
        kind: "video",
        label: "in",
        seekSec: options.seekSec ?? 0
      }
    ],
    graph: `[in]${options.filter}[out]`,
    output: "out",
    outputKind: "video"
  });
  let closed = false;
  return {
    async next() {
      if (closed) return null;
      poll(options.signal);
      return host().next(id);
    },
    async close() {
      if (!closed) host().close(id);
      closed = true;
    }
  };
}
export async function openVideoFrameEncoder(options) {
  poll(options.signal);
  const spec = await resolveVideoEncoderSpec(options.spec);
  const id = host().openEncoder({ ...options, spec });
  let closed = false;
  function guard() {
    poll(options.signal);
    if (closed) throw new Error("Media encoder closed");
  }
  return {
    async write(bytes) {
      try {
        guard();
        await host().write(id, bytes);
      } catch (error) {
        host().abort(id);
        closed = true;
        throw error;
      }
    },
    async finish() {
      try {
        guard();
        await host().finish(id);
      } finally {
        host().abort(id);
        closed = true;
      }
    },
    async abort() {
      host().abort(id);
      closed = true;
    }
  };
}
const filterSpec = Symbol("native media filter");
function filterNeedsAllowNonRgba(options) {
  if (options.allowNonRgba !== undefined) return Boolean(options.allowNonRgba);
  if (options.outputKind !== "video") return false;
  const graph = String(options.graph ?? "").trim();
  const outLabel = options.output ? `[${options.output}]` : "";
  const escaped = outLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = escaped
    ? new RegExp(`(?:^|[,;\\]])\\s*format\\s*=\\s*(?:pix_fmts\\s*=\\s*)?rgba\\s*${escaped}`, "i")
    : /(?:^|[,;\]])\s*format\s*=\s*(?:pix_fmts\s*=\s*)?rgba\s*(?:\[[^\]]+\])?\s*$/i;
  return !pattern.test(graph);
}
export async function openFilterComplex(options) {
  poll(options.signal);
  const allowNonRgba = filterNeedsAllowNonRgba(options);
  const openOpts = allowNonRgba ? { ...options, allowNonRgba: true } : options;
  let id = null;
  let opening = null;
  let closed = false;
  const stream = {
    [filterSpec]: openOpts,
    async *[Symbol.asyncIterator]() {
      if (closed) return;
      try {
        opening ??= host().openFilter(openOpts);
        id = await opening;
        for (;;) {
          poll(options.signal);
          const frame = await host().next(id, options.batchSec ?? 0, options.s16 === true);
          if (!frame) return;
          yield {
            ...frame,
            getMetadata: () => ({ getAll: () => ({ ...(frame.metadata ?? {}) }) }),
            toBuffer: () => frame.pcm ?? frame.rgba,
            free() {}
          };
        }
      } finally {
        await close();
      }
    }
  };
  // Closes the reader once its open settled, also when close() comes first.
  async function close() {
    closed = true;
    if (id === null && opening) {
      try {
        id = await opening;
      } catch {
        return;
      }
    }
    if (id !== null) host().close(id);
  }
  return { frames: () => stream, close };
}
export async function openFilterGraph(options) {
  return openFilterComplex({
    inputs: [
      {
        filePath: options.filePath,
        kind: options.kind,
        label: "in",
        seekSec: options.seekSec ?? 0
      }
    ],
    graph: `[in]${options.filter}[out]`,
    output: "out",
    outputKind: options.kind,
    ...(options.allowNonRgba !== undefined ? { allowNonRgba: options.allowNonRgba } : {}),
    batchSec: options.batchSec,
    s16: options.s16,
    signal: options.signal
  });
}
async function readAudioChunks(path, options) {
  poll(options.signal);
  const layout = options.channels
    ? `:channel_layouts=${options.channels === 1 ? "mono" : options.channels === 2 ? "stereo" : `${options.channels}c`}`
    : "";
  const filter = [
    options.filter,
    `aresample=${options.sampleRate}`,
    `aformat=sample_fmts=flt${layout}`,
    options.maxSeconds === undefined ? null : `atrim=end=${options.maxSeconds}`
  ]
    .filter(Boolean)
    .join(",");
  const run = await openFilterGraph({
    filePath: path,
    kind: "audio",
    filter,
    batchSec: 1,
    s16: options.s16 === true,
    signal: options.signal
  });
  const chunks = [];
  let bytes = 0;
  let channels = options.channels ?? 0;
  const hasCustomCap = options.maxBytes !== undefined;
  const byteLimit = hasCustomCap
    ? Math.min(512 * 1024 * 1024, options.maxBytes)
    : 512 * 1024 * 1024;
  try {
    for await (const frame of run.frames()) {
      channels = frame.channels;
      bytes += frame.pcm.byteLength;
      if (bytes > byteLimit)
        throw new Error(
          hasCustomCap
            ? "Native media output byte quota exceeded"
            : "Native PCM byte quota exceeded"
        );
      chunks.push(frame.pcm);
    }
  } finally {
    await run.close();
  }
  return { chunks, bytes, channels, sampleRate: options.sampleRate };
}
// Copies the chunks into `target` from `offset`, dropping each as it goes so
// the pieces and the whole are not all alive at the peak.
function joinChunks(chunks, target, offset) {
  for (let i = 0; i < chunks.length; i++) {
    target.set(chunks[i], offset);
    offset += chunks[i].byteLength;
    chunks[i] = null;
  }
}
export async function* decodeAudioChunks(path, options) {
  poll(options.signal);
  const layout = options.channels
    ? `:channel_layouts=${options.channels === 1 ? "mono" : options.channels === 2 ? "stereo" : `${options.channels}c`}`
    : "";
  const filter = [
    options.filter,
    `aresample=${options.sampleRate}`,
    `aformat=sample_fmts=flt${layout}`,
    options.maxSeconds === undefined ? null : `atrim=end=${options.maxSeconds}`
  ]
    .filter(Boolean)
    .join(",");
  const run = await openFilterGraph({
    filePath: path,
    kind: "audio",
    filter,
    batchSec: 1,
    s16: false,
    signal: options.signal
  });
  try {
    for await (const frame of run.frames()) {
      const pcm = frame.pcm;
      const samples = new Float32Array(pcm.byteLength / 4);
      new Uint8Array(samples.buffer).set(pcm);
      yield { samples, channels: frame.channels };
    }
  } finally {
    await run.close();
  }
}
export async function decodeAudioToPcm(path, options) {
  const { chunks, bytes, channels, sampleRate } = await readAudioChunks(path, options);
  const samples = new Float32Array(bytes / 4);
  joinChunks(chunks, new Uint8Array(samples.buffer), 0);
  return { samples, channels, sampleRate };
}
export async function muxAudioWithVideoCopy(options) {
  poll(options.signal);
  const { audio, signal: _signal, ...rest } = options;
  const spec = audio?.[filterSpec];
  if (!spec)
    throw new Error("Native audio mux requires a native filter stream");
  const codec = await resolveAudioEncoderName(rest.codec ?? "aac");
  await host().muxAudio({ ...rest, codec, filter: spec });
}
export async function encodeAudioToFile(options) {
  poll(options.signal);
  const { audio, signal: _signal, ...rest } = options;
  const spec = audio?.[filterSpec];
  if (!spec)
    throw new Error("Native audio encode requires a native filter stream");
  const requested =
    rest.codec ||
    (/\.(?:aac|m4a)$/i.test(String(rest.outPath ?? "")) ? "aac" : rest.codec);
  const codec = await resolveAudioEncoderName(requested);
  await host().encodeAudio({
    ...rest,
    ...(codec !== undefined ? { codec } : {}),
    filter: spec
  });
}

const COPY_CODECS = {
  mp4: {
    video: new Set(["h264", "hevc", "av1", "vp9", "mpeg4"]),
    audio: new Set(["aac", "mp3", "opus", "flac", "alac", "ac3", "eac3"])
  },
  mov: {
    video: new Set(["h264", "hevc", "av1", "vp9", "mpeg4", "prores"]),
    audio: new Set(["aac", "mp3", "opus", "flac", "alac", "ac3", "eac3", "pcm_s16le"])
  },
  webm: {
    video: new Set(["vp8", "vp9", "av1"]),
    audio: new Set(["opus", "vorbis"])
  },
  mkv: null
};

function holdsCopyCodecs(container, video, audio) {
  const codecs = COPY_CODECS[container];
  if (!codecs) return true;
  return (!video || codecs.video.has(video)) && (!audio || codecs.audio.has(audio));
}

export function copyContainerFor(video, audio) {
  if (holdsCopyCodecs("webm", video, audio)) return "webm";
  if (holdsCopyCodecs("mp4", video, audio)) return "mp4";
  return "mkv";
}

export async function streamCodecs(filePath, signal) {
  const info = await probeMedia(filePath, { signal });
  return {
    video: info.video?.codec ?? null,
    audio: info.audio?.codec ?? null
  };
}

export async function muxStreamCopy(opts) {
  const { signal } = opts;
  poll(signal);
  const sameFile = opts.videoPath === opts.audioPath;
  const video = (await streamCodecs(opts.videoPath, signal)).video;
  if (!video) throw new Error(`${opts.videoPath} has no video stream`);
  const audio = (await streamCodecs(opts.audioPath, signal)).audio;
  if (!audio && !sameFile) throw new Error(`${opts.audioPath} has no audio stream`);
  const requested = String(opts.container ?? "auto").trim().toLowerCase().replace(/^\./, "");
  const container =
    requested === "" || requested === "auto" ? copyContainerFor(video, audio) : requested;
  if (!Object.hasOwn(COPY_CODECS, container)) {
    throw new Error(
      `Cannot write container "${opts.container}": use auto, mp4, mov, webm or mkv`
    );
  }
  const pair = audio ? `${video} video with ${audio} audio` : `${video} video`;
  if (!holdsCopyCodecs(container, video, audio)) {
    throw new Error(
      `Cannot stream-copy ${pair} into ${container} without re-encoding. ` +
        `Use container auto or mkv.`
    );
  }
  const outPath = `${opts.outStem}.${container}`;
  try {
    await host().muxStreamCopy({
      videoPath: opts.videoPath,
      ...(audio ? { audioPath: opts.audioPath } : {}),
      outPath,
      container
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(
      `Could not stream-copy ${pair} into ${container}: ` +
        `${error instanceof Error ? error.message : String(error)}`
    );
  }
  return { outPath, container, video, audio };
}

// The timeline's explicit rough-cut fallback. Pictures are streamed, not retained as a whole movie.
export async function concatSegments(options) {
  await withOwnedStagingDir(options.outPath, async (stageDir) => {
    const picturePath = `${stageDir}/picture.mp4`;
    const encoder = await openVideoFrameEncoder({
      outPath: picturePath,
      fps: options.fps,
      width: options.width,
      height: options.height,
      input: "rgba",
      spec: options.video,
      signal: options.signal
    });
    const inputs = [];
    const steps = [];
    const labels = [];
    let elapsed = 0;
    try {
      for (const segment of options.segments) {
        poll(options.signal);
        if (!(segment.durationSec > 0 && Number.isFinite(segment.durationSec)))
          throw new Error(
            "Native concat requires finite positive segment duration"
          );
        const count = Math.ceil(segment.durationSec * options.fps - 1e-9);
        let reader = null;
        let last = new Uint8Array(options.width * options.height * 4);
        if (segment.kind !== "blank")
          reader = await openRgbaFrameReader({
            filePath: segment.filePath,
            seekSec: segment.inSec ?? 0,
            filter: [
              options.videoFilter,
              `fps=${options.fps}:round=up`,
              "format=rgba"
            ]
              .filter(Boolean)
              .join(","),
            signal: options.signal
          });
        try {
          for (let i = 0; i < count; i++) {
            const f = reader ? await reader.next() : null;
            if (f) last = f.rgba;
            await encoder.write(last);
          }
        } finally {
          await reader?.close();
        }
        if (
          segment.kind === "video" &&
          segment.withAudio &&
          (await probeHasAudio(segment.filePath))
        ) {
          const index = inputs.length;
          inputs.push({
            filePath: segment.filePath,
            kind: "audio",
            label: `s${index}`
          });
          steps.push(
            `[s${index}]atrim=start=${segment.inSec ?? 0}:end=${Math.min(segment.outSec ?? Infinity, (segment.inSec ?? 0) + segment.durationSec)},asetpts=PTS-STARTPTS,adelay=${Math.round(elapsed * 1000)}|${Math.round(elapsed * 1000)}[a${index}]`
          );
          labels.push(`[a${index}]`);
        }
        elapsed += count / options.fps;
      }
      await encoder.finish();
      const graph = labels.length
        ? [
            ...steps,
            `${labels.join("")}amix=inputs=${labels.length}:duration=longest:normalize=0,apad[out]`
          ].join(";")
        : "anullsrc=r=48000:cl=stereo[out]";
      const audio = await openFilterComplex({
        inputs,
        graph,
        output: "out",
        outputKind: "audio",
        signal: options.signal
      });
      try {
        await muxAudioWithVideoCopy({
          videoPath: picturePath,
          audio: audio.frames(),
          outPath: options.outPath,
          codec: options.audioCodec,
          signal: options.signal
        });
      } finally {
        await audio.close();
      }
    } catch (error) {
      await encoder.abort();
      throw error;
    }
  });
}

// `source`'s first audio track as 16-bit PCM WAV at `outPath`, at its own rate
// and channel count unless options say otherwise. Bytes go through a temp file.
export async function convertAudioToWav(source, outPath, options = {}) {
  poll(options.signal);
  const maxOutputBytes =
    options.maxOutputBytes !== undefined &&
    Number.isFinite(options.maxOutputBytes) &&
    options.maxOutputBytes > 0
      ? Math.floor(options.maxOutputBytes)
      : null;
  if (maxOutputBytes !== null && maxOutputBytes < 44) {
    throw new Error("Native media output byte quota exceeded");
  }
  const { writeFile } = await import("node:fs/promises");
  const runConvert = async (path) => {
    const info = await probeMedia(path, options);
    if (!info.audio) throw new Error("The media has no audio track");
    const sampleRate = options.sampleRate ?? info.audio.sampleRate;
    // The host makes the 16-bit samples, so no sample passes through here.
    const pcm = await readAudioChunks(path, {
      sampleRate,
      channels: options.channels ?? info.audio.channels,
      s16: true,
      maxBytes: maxOutputBytes !== null ? maxOutputBytes - 44 : undefined,
      signal: options.signal
    });
    const count = pcm.bytes / 2;
    const wav = new Uint8Array(44 + count * 2);
    const view = new DataView(wav.buffer);
    const text = (at, s) => { for (let i = 0; i < s.length; i++) wav[at + i] = s.charCodeAt(i); };
    text(0, "RIFF"); view.setUint32(4, 36 + count * 2, true); text(8, "WAVE");
    text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, pcm.channels, true); view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * pcm.channels * 2, true);
    view.setUint16(32, pcm.channels * 2, true); view.setUint16(34, 16, true);
    text(36, "data"); view.setUint32(40, count * 2, true);
    joinChunks(pcm.chunks, wav, 44);
    await writeFile(outPath, wav);
  };
  if (typeof source === "string") {
    await runConvert(source);
    return;
  }
  await withOwnedStagingDir(outPath, async (stageDir) => {
    const temp = `${stageDir}/source`;
    await writeFile(temp, source);
    await runConvert(temp);
  });
}

const GRAPH_INPUT_RE = /\[(\d+):([va])(?::(\d+))?\]/g;

function validateInputWindow(source) {
  if (!source) return;
  const seekSec = source.seekSec !== undefined && source.seekSec > 0 ? source.seekSec : 0;
  if (source.seekSec !== undefined && (!Number.isFinite(source.seekSec) || source.seekSec < 0)) {
    throw new RangeError("Media seekSec out of range");
  }
  if (source.toSec !== undefined) {
    if (!Number.isFinite(source.toSec) || source.toSec < 0) {
      throw new RangeError("Media toSec out of range");
    }
    if (source.toSec <= seekSec) {
      throw new RangeError("Media toSec must be greater than seekSec");
    }
  }
}

async function validateGraphReferences(graph, inputs, signal) {
  const seen = new Set();
  for (const match of graph.matchAll(GRAPH_INPUT_RE)) {
    const idx = Number(match[1]);
    const kind = match[2] === "v" ? "video" : "audio";
    const ordinal = match[3] !== undefined ? Number(match[3]) : null;
    const label = ordinal !== null ? `${idx}:${match[2]}:${ordinal}` : `${idx}:${match[2]}`;
    if (seen.has(label)) continue;
    seen.add(label);
    const source = inputs[idx];
    if (!source) {
      throw new Error(`The graph reads [${label}] but there is no input ${match[1]}`);
    }
    if (source.seekSec || source.toSec !== undefined) {
      throw new Error(`Input ${match[1]} is seeked; a filter_complex input cannot be`);
    }
    const info = await probeMedia(source.filePath, { signal });
    if (!info[kind]) {
      throw new Error(`${source.filePath} has no ${kind} stream for [${label}]`);
    }
  }
}

// Validate and resolve a stream plan, preserving `{ copy: N }` intact.
async function resolveStreamPlan(plan, kind, inputs, signal) {
  if (!plan) return null;
  if ("graph" in plan) {
    await validateGraphReferences(plan.graph, inputs, signal);
    return plan;
  }
  const index = "copy" in plan ? plan.copy : (plan.input ?? 0);
  const source = inputs[index];
  if (!source) throw new Error(`There is no input ${index}`);
  validateInputWindow(source);
  const info = await probeMedia(source.filePath, { signal });
  if (!info[kind]) {
    if (plan.optional) return null;
    throw new Error(`${source.filePath} has no ${kind} stream`);
  }
  return plan;
}

// As transformMedia in @nodetool-ai/runtime/media/transform.ts, on the host's
// filter, encoder, audio encoder, stream copy and mux operations.
export async function transformMedia(opts) {
  poll(opts.signal);
  const { inputs, signal } = opts;
  if (!opts.video && !opts.audio) throw new Error("The output has no stream");
  const videoPlan = await resolveStreamPlan(opts.video, "video", inputs, signal);
  const audioPlan = await resolveStreamPlan(opts.audio, "audio", inputs, signal);
  if (!videoPlan && !audioPlan) throw new Error("No input stream reached the output");

  const isVideoCopy = Boolean(videoPlan && "copy" in videoPlan);
  const isAudioCopy = Boolean(audioPlan && "copy" in audioPlan);

  // Pure stream copy: video copy only, video+audio copy, or audio copy only.
  // Routes straight through host().muxStreamCopy (zero decode/re-encode,
  // honoring per-input seekSec/toSec keyframe-aligned copy windows).
  if ((!videoPlan || isVideoCopy) && (!audioPlan || isAudioCopy)) {
    const copyInputs = [];
    if (videoPlan) {
      const src = inputs[videoPlan.copy];
      copyInputs.push({
        filePath: src.filePath,
        kind: "video",
        ...(src.seekSec > 0 ? { seekSec: src.seekSec } : {}),
        ...(src.toSec !== undefined ? { toSec: src.toSec } : {})
      });
    }
    if (audioPlan) {
      const src = inputs[audioPlan.copy];
      copyInputs.push({
        filePath: src.filePath,
        kind: "audio",
        ...(src.seekSec > 0 ? { seekSec: src.seekSec } : {}),
        ...(src.toSec !== undefined ? { toSec: src.toSec } : {})
      });
    }
    await host().muxStreamCopy({
      inputs: copyInputs,
      outPath: opts.outPath,
      ...(opts.format ? { format: opts.format } : {}),
      ...(opts.shortest !== undefined ? { shortest: opts.shortest } : {}),
      ...(opts.muxerOptions ? { muxerOptions: opts.muxerOptions } : {}),
      ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {})
    });
    return;
  }

  if (!videoPlan) {
    const firstIndex = "graph" in audioPlan ? 0 : (audioPlan.input ?? 0);
    const probed = inputs[firstIndex]
      ? await probeMedia(inputs[firstIndex].filePath, { signal }).catch(() => null)
      : null;
    const sampleRate = probed?.audio?.sampleRate || 48000;
    const codec = opts.audioCodec ?? "aac";
    const rawChannels = probed?.audio?.channels || 2;
    const channels = codec === "libmp3lame" || codec === "mp3" ? Math.min(rawChannels, 2) : rawChannels;
    const audio = await openFilterComplex({ ...planFilter(audioPlan, "audio", inputs, ""), signal });
    try {
      await encodeAudioToFile({
        audio: audio.frames(),
        outPath: opts.outPath,
        codec,
        sampleRate,
        channels,
        ...(opts.format ? { format: opts.format } : {}),
        ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
        signal
      });
    } finally {
      await audio.close();
    }
    return;
  }

  const fmtLower = String(opts.format ?? "").toLowerCase();
  const tempExt =
    fmtLower === "matroska" || fmtLower === "mkv" || /\.mkv$/i.test(opts.outPath)
      ? ".mkv"
      : fmtLower === "webm" || /\.webm$/i.test(opts.outPath)
        ? ".webm"
        : fmtLower === "mov" || /\.mov$/i.test(opts.outPath)
          ? ".mov"
          : ".mp4";

  const needsStaging =
    (isVideoCopy &&
      Boolean(inputs[videoPlan.copy].seekSec || inputs[videoPlan.copy].toSec !== undefined)) ||
    (!isVideoCopy && Boolean(audioPlan));

  const runTransformBody = async (stageDir) => {
    let picturePath = null;
    if (isVideoCopy) {
      const source = inputs[videoPlan.copy];
      if (!source.seekSec && source.toSec === undefined) {
        picturePath = source.filePath;
      } else {
        picturePath = `${stageDir}/picture${tempExt}`;
        await host().muxStreamCopy({
          inputs: [
            {
              filePath: source.filePath,
              kind: "video",
              ...(source.seekSec > 0 ? { seekSec: source.seekSec } : {}),
              ...(source.toSec !== undefined ? { toSec: source.toSec } : {})
            }
          ],
          outPath: picturePath,
          ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {})
        });
      }
    } else {
      picturePath = audioPlan ? `${stageDir}/picture${tempExt}` : opts.outPath;
      await encodePicture(
        videoPlan,
        inputs,
        picturePath,
        audioPlan ? { ...opts, format: undefined } : opts,
        signal
      );
    }
    if (!audioPlan) return;
    if (isAudioCopy) {
      const audioSource = inputs[audioPlan.copy];
      await host().muxStreamCopy({
        inputs: [
          { filePath: picturePath, kind: "video" },
          {
            filePath: audioSource.filePath,
            kind: "audio",
            ...(audioSource.seekSec > 0 ? { seekSec: audioSource.seekSec } : {}),
            ...(audioSource.toSec !== undefined ? { toSec: audioSource.toSec } : {})
          }
        ],
        outPath: opts.outPath,
        ...(opts.format ? { format: opts.format } : {}),
        ...(opts.shortest !== undefined ? { shortest: opts.shortest } : {}),
        ...(opts.muxerOptions ? { muxerOptions: opts.muxerOptions } : {}),
        ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {})
      });
      return;
    }
    const audio = await openFilterComplex({ ...planFilter(audioPlan, "audio", inputs, ""), signal });
    try {
      await muxAudioWithVideoCopy({
        videoPath: picturePath,
        audio: audio.frames(),
        outPath: opts.outPath,
        codec: opts.audioCodec ?? "aac",
        ...(opts.format ? { format: opts.format } : {}),
        ...(opts.muxerOptions ? { muxerOptions: opts.muxerOptions } : {}),
        ...(opts.shortest !== undefined ? { shortest: opts.shortest } : {}),
        ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
        signal
      });
    } finally {
      await audio.close();
    }
  };

  if (needsStaging) {
    await withOwnedStagingDir(opts.outPath, runTransformBody);
  } else {
    await runTransformBody(null);
  }
}

// openFilterComplex options for a filter or graph plan, with `tail` after it.
function planFilter(plan, kind, inputs, tail) {
  if ("graph" in plan) {
    const found = new Map();
    const graph = plan.graph.replace(GRAPH_INPUT_RE, (_, n, k, ord) => {
      const source = inputs[Number(n)];
      const refLabel = ord !== undefined ? `${n}:${k}:${ord}` : `${n}:${k}`;
      if (!source) throw new Error(`The graph reads [${refLabel}] but there is no input ${n}`);
      const label = ord !== undefined ? `i${n}${k}_${ord}` : `i${n}${k}`;
      if (!found.has(label)) {
        found.set(label, {
          filePath: source.filePath,
          kind: k === "v" ? "video" : "audio",
          label,
          seekSec: source.seekSec ?? 0,
          ...(ord !== undefined ? { streamIndex: Number(ord) } : {})
        });
      }
      return `[${label}]`;
    });
    return {
      inputs: [...found.values()],
      graph: tail ? `${graph};[${plan.output}]${tail}[__transform_out]` : graph,
      output: tail ? "__transform_out" : plan.output,
      outputKind: kind
    };
  }
  const source = inputs[plan.input ?? 0];
  validateInputWindow(source);
  const seekSec = source.seekSec > 0 ? source.seekSec : 0;
  const prefix = kind === "audio" ? "a" : "";
  const chain = [
    seekSec > 0 ? `${prefix}trim=start=0` : null,
    source.toSec !== undefined ? `${prefix}trim=end=${source.toSec - seekSec}` : null,
    plan.filter,
    tail
  ].filter(Boolean).join(",") || (kind === "audio" ? "anull" : "null");
  return {
    inputs: [{ filePath: source.filePath, kind, label: "in", seekSec }],
    graph: `[in]${chain}[out]`,
    output: "out",
    outputKind: kind
  };
}

// Filtered video frames encoded at the first video input's frame rate.
async function encodePicture(plan, inputs, outPath, opts, signal) {
  let first = null;
  if ("graph" in plan) {
    const match = /\[(\d+):v(?::\d+)?\]/.exec(plan.graph);
    first = match ? inputs[Number(match[1])] : inputs[0];
  } else {
    first = inputs[plan.input ?? 0];
  }
  const info = first ? await probeMedia(first.filePath, { signal }) : null;
  if (!info?.video && !("graph" in plan)) {
    throw new Error(`${first?.filePath ?? "input"} has no video stream`);
  }
  const fps = info?.video?.nominalFps || info?.video?.averageFps || 30;
  const candidates = await resolveVideoEncoderCandidates(opts.videoEncoder ?? DEFAULT_VIDEO_ENCODER);
  const makeSpec = (resolvedSpec) => {
    const setparams = colorSetparamsFilter(resolvedSpec.options);
    const combinedFilter = [resolvedSpec.filter, setparams].filter(Boolean).join(",");
    return combinedFilter ? { ...resolvedSpec, filter: combinedFilter } : resolvedSpec;
  };
  if (typeof host().runPipeline === "function") {
    let lastError = null;
    for (let i = 0; i < candidates.length; i += 1) {
      poll(signal);
      const spec = makeSpec(candidates[i]);
      const filter = planFilter(plan, "video", inputs, `fps=${fps}`);
      try {
        await host().runPipeline({
          filter,
          outPath,
          fps,
          spec,
          ...(opts.format ? { format: opts.format } : {}),
          ...(opts.muxerOptions ? { muxerOptions: opts.muxerOptions } : {}),
          ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {})
        });
        return;
      } catch (error) {
        lastError = error;
        if (signal?.aborted || i + 1 >= candidates.length) throw error;
      }
    }
    throw lastError;
  }
  const spec = makeSpec(candidates[0]);
  const filter = planFilter(plan, "video", inputs, `fps=${fps},format=rgba`);
  const run = await openFilterComplex({
    ...filter,
    signal
  });
  let encoder = null;
  try {
    for await (const frame of run.frames()) {
      encoder ??= await openVideoFrameEncoder({
        outPath,
        fps,
        width: frame.width,
        height: frame.height,
        input: "rgba",
        spec,
        muxerOptions: opts.muxerOptions,
        signal
      });
      await encoder.write(frame.rgba);
    }
    if (!encoder) throw new Error("No input stream reached the output");
    await encoder.finish();
  } catch (error) {
    await encoder?.abort();
    throw error;
  } finally {
    await run.close();
  }
}

// Packet-level concatenation via host media.concatCopy (zero decode/re-encode).
export async function concatCopy(opts) {
  poll(opts.signal);
  if (!Array.isArray(opts.inputPaths) || opts.inputPaths.length === 0)
    throw new Error("Nothing to join");
  await host().concatCopy({
    inputPaths: opts.inputPaths,
    outPath: opts.outPath,
    ...(opts.format ? { format: opts.format } : {}),
    ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {})
  });
}

// As pngFrames: frames after `filter`, encoded as PNG by the host image codec.
export async function* pngFrames(opts) {
  poll(opts.signal);
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  if (limit <= 0) return;
  if (!(await probeVideoStream(opts.filePath, { signal: opts.signal }))) return;
  const seekSec = opts.seekSec > 0 ? opts.seekSec : 0;
  const pixelFormat = opts.alpha ? "format=rgba" : "format=rgb24,format=rgba";
  const run = await openFilterGraph({
    filePath: opts.filePath,
    kind: "video",
    filter: [seekSec > 0 ? "trim=start=0" : null, opts.filter, pixelFormat].filter(Boolean).join(","),
    seekSec,
    signal: opts.signal
  });
  const image = globalThis.__host?.image;
  if (!image) throw new Error("The native runner has no host image codec capability");
  let count = 0;
  try {
    for await (const frame of run.frames()) {
      if (count >= limit) break;
      yield await image.encodePngAsync(frame.rgba, frame.width, frame.height);
      count += 1;
    }
  } finally {
    await run.close();
  }
}

// As lastFramePng: the last frame of `filePath` as PNG, or null when it has no picture.
export async function lastFramePng(opts) {
  poll(opts.signal);
  if (!(await probeVideoStream(opts.filePath, { signal: opts.signal }))) return null;
  const seekSec = Math.max(0, (opts.durationSec ?? 0) - (opts.tailSec ?? 1));
  const pixelFormat = opts.alpha ? "format=rgba" : "format=rgb24,format=rgba";
  const run = await openFilterGraph({
    filePath: opts.filePath,
    kind: "video",
    filter: [seekSec > 0 ? "trim=start=0" : null, pixelFormat].filter(Boolean).join(","),
    seekSec,
    signal: opts.signal
  });
  const image = globalThis.__host?.image;
  if (!image) throw new Error("The native runner has no host image codec capability");
  let last = null;
  try {
    for await (const frame of run.frames()) {
      last = frame;
    }
    return last ? await image.encodePngAsync(last.rgba, last.width, last.height) : null;
  } finally {
    await run.close();
  }
}

let mediaNamespace = null;
export async function loadMediaModule() {
  if (!mediaNamespace) {
    mediaNamespace = Object.freeze({
      DEFAULT_VIDEO_ENCODER,
      concatCopy,
      concatSegments,
      convertAudioToWav,
      copyContainerFor,
      decodeAudioChunks,
      decodeAudioToPcm,
      encodeAudioToFile,
      hasEncoder,
      hasNativeMedia,
      lastFramePng,
      muxAudioWithVideoCopy,
      muxStreamCopy,
      openFilterComplex,
      openFilterGraph,
      openRgbaFrameReader,
      openVideoFrameEncoder,
      packetTimes,
      pngFrames,
      probeDurationSec,
      probeHasAudio,
      probeMedia,
      probeVideoStream,
      streamCodecs,
      transformMedia
    });
  }
  return mediaNamespace;
}
