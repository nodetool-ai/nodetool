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

export async function hasEncoder(name, pixelFormat) {
  return pixelFormat !== undefined
    ? host().hasEncoder(name, pixelFormat)
    : host().hasEncoder(name);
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

// Keep the complete ordered list of granted candidates supporting the requested
// pixel format (including alternatives even when libx264 is registered) so
// native initialization can fall back before opening output or accepting frames
// (ASTRA-R2-GR-12).
async function resolveVideoEncoderCandidates(spec) {
  const base = spec ?? DEFAULT_VIDEO_ENCODER;
  const codec = base.codec ?? DEFAULT_VIDEO_ENCODER.codec;
  const pixelFormat = base.pixelFormat ?? DEFAULT_VIDEO_ENCODER.pixelFormat;
  if (codec !== "libx264") {
    return [base];
  }
  const candidates = [];
  if (await hasEncoder("libx264", pixelFormat)) {
    candidates.push(base);
  }
  for (const candidate of H264_FALLBACK_ENCODERS) {
    if (await hasEncoder(candidate, pixelFormat)) {
      candidates.push(adaptFallbackSpec(base, candidate));
    }
  }
  // If no granted software-compatible candidate exists, return `base` so the
  // host raises its canonical allowlist / unavailable-encoder error.
  return candidates.length > 0 ? candidates : [base];
}

// Connects an independently supplied AbortSignal to an in-flight one-shot host
// media job so aborting the signal cancels the native job before publication
// (ASTRA-R2-GR-9).
async function withHostCancel(signal, fn) {
  poll(signal);
  const media = host();
  if (!signal || typeof media.createCancelToken !== "function") {
    return fn(undefined);
  }
  const token = media.createCancelToken();
  const onAbort = () => {
    try {
      media.cancelToken(token);
    } catch {}
  };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  try {
    return await fn(token);
  } finally {
    signal.removeEventListener("abort", onAbort);
    try {
      media.releaseCancelToken(token);
    } catch {}
  }
}

// Allocates a unique, exclusively owned staging directory near `outPath` via
// the host's output-relative staging binding (`createOutputTempDir`), which is
// distinct from sandbox_av_tracks's zero-argument workspace `tempDir`
// (ASTRA-R2-GR-11). Releases ONLY the directory allocated by this call.
async function withOwnedStagingDir(outPath, fn) {
  const media = host();
  if (
    typeof media.createOutputTempDir === "function" &&
    typeof media.releaseOutputTempDir === "function"
  ) {
    const dir = media.createOutputTempDir(outPath);
    try {
      return await fn(dir);
    } finally {
      try {
        media.releaseOutputTempDir(dir);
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

function normalizeProbeSource(source) {
  if (typeof source === "string") return source;
  if (source instanceof Uint8Array) return source;
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  throw new TypeError("Native media probe requires a file path or Uint8Array");
}

export async function probeMedia(source, options = {}) {
  const normalized = normalizeProbeSource(source);
  return withHostCancel(options.signal, (cancelToken) =>
    cancelToken !== undefined
      ? host().probe(normalized, cancelToken)
      : host().probe(normalized)
  );
}
export async function probeDurationSec(source, options = {}) {
  try {
    return (await probeMedia(source, options)).durationSec;
  } catch (error) {
    poll(options.signal);
    return null;
  }
}
export async function probeHasAudio(source, options = {}) {
  try {
    return Boolean((await probeMedia(source, options)).audio);
  } catch (error) {
    poll(options.signal);
    return false;
  }
}
export async function probeVideoStream(source, options = {}) {
  try {
    return (await probeMedia(source, options)).video;
  } catch (error) {
    poll(options.signal);
    return null;
  }
}
export async function packetTimes(source, options = {}) {
  const normalized = normalizeProbeSource(source);
  const maxPackets = options.maxPackets ?? 1000000;
  return withHostCancel(options.signal, (cancelToken) =>
    cancelToken !== undefined
      ? host().packetTimes(normalized, maxPackets, cancelToken)
      : host().packetTimes(normalized, maxPackets)
  );
}
export async function packetTiming(source, options = {}) {
  const normalized = normalizeProbeSource(source);
  const maxPackets = options.maxPackets ?? 1000000;
  if (typeof host().packetTiming === "function") {
    return withHostCancel(options.signal, (cancelToken) =>
      cancelToken !== undefined
        ? host().packetTiming(normalized, maxPackets, cancelToken)
        : host().packetTiming(normalized, maxPackets)
    );
  }
  const times = await packetTimes(normalized, options);
  if (times === null || times === undefined) return null;
  return {
    times,
    maxPacketEnd: null,
    lastPacketDuration: 0,
    trackMetadataEnd: null,
    audioEndSeconds: null
  };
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
  const candidates = await resolveVideoEncoderCandidates(options.spec);
  const [spec, ...fallbackSpecs] = candidates;
  const id = host().openEncoder({
    ...options,
    spec,
    ...(fallbackSpecs.length > 0 ? { fallbackSpecs } : {})
  });
  let closed = false;
  const onAbort = () => {
    if (!closed) {
      closed = true;
      try {
        host().abort(id);
      } catch {}
    }
  };
  if (options.signal) {
    options.signal.addEventListener("abort", onAbort, { once: true });
    if (options.signal.aborted) onAbort();
  }
  function cleanupAbort() {
    if (options.signal) {
      options.signal.removeEventListener("abort", onAbort);
    }
  }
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
        cleanupAbort();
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
        cleanupAbort();
        host().abort(id);
        closed = true;
      }
    },
    async abort() {
      cleanupAbort();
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
  const { audio, signal, ...rest } = options;
  const spec = audio?.[filterSpec];
  if (!spec)
    throw new Error("Native audio mux requires a native filter stream");
  const codec = await resolveAudioEncoderName(rest.codec ?? "aac");
  await withHostCancel(signal, (cancelToken) =>
    host().muxAudio({
      ...rest,
      codec,
      filter: spec,
      ...(cancelToken !== undefined ? { cancelToken } : {})
    })
  );
}
export async function encodeAudioToFile(options) {
  const { audio, signal, ...rest } = options;
  const spec = audio?.[filterSpec];
  if (!spec)
    throw new Error("Native audio encode requires a native filter stream");
  const requested =
    rest.codec ||
    (/\.(?:aac|m4a)$/i.test(String(rest.outPath ?? "")) ? "aac" : rest.codec);
  const codec = await resolveAudioEncoderName(requested);
  await withHostCancel(signal, (cancelToken) =>
    host().encodeAudio({
      ...rest,
      ...(codec !== undefined ? { codec } : {}),
      filter: spec,
      ...(cancelToken !== undefined ? { cancelToken } : {})
    })
  );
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
    await withHostCancel(signal, (cancelToken) =>
      host().muxStreamCopy({
        videoPath: opts.videoPath,
        ...(audio ? { audioPath: opts.audioPath } : {}),
        outPath,
        container,
        ...(cancelToken !== undefined ? { cancelToken } : {})
      })
    );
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
          shortest: true,
          videoOriginSec: 0,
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
const MAX_STREAM_ORDINAL = 2147483647;

function parseStreamOrdinal(raw, label) {
  if (raw === undefined) return null;
  if (!/^\d+$/.test(raw)) {
    throw new RangeError(`Invalid stream ordinal in [${label}]`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_STREAM_ORDINAL) {
    throw new RangeError(`Stream ordinal out of range in [${label}]`);
  }
  return n;
}

function probedStreamAt(info, kind, ordinal) {
  if (!info) return null;
  const listKey = kind === "video" ? "videoStreams" : "audioStreams";
  const list = info[listKey];
  const idx = ordinal ?? 0;
  if (Array.isArray(list)) {
    return list[idx] ?? null;
  }
  return idx === 0 ? (info[kind] ?? null) : null;
}

function firstSelectedStreamRef(plan, kind) {
  const shortKind = kind === "video" ? "v" : "a";
  if ("graph" in plan) {
    for (const match of plan.graph.matchAll(GRAPH_INPUT_RE)) {
      if (match[2] !== shortKind) continue;
      const label = match[3] !== undefined ? `${match[1]}:${match[2]}:${match[3]}` : `${match[1]}:${match[2]}`;
      return {
        inputIndex: Number(match[1]),
        ordinal: parseStreamOrdinal(match[3], label) ?? 0
      };
    }
    return { inputIndex: 0, ordinal: 0 };
  }
  return { inputIndex: plan.input ?? 0, ordinal: 0 };
}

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
    const label = match[3] !== undefined ? `${idx}:${match[2]}:${match[3]}` : `${idx}:${match[2]}`;
    const ordinal = parseStreamOrdinal(match[3], label);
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
    if (!probedStreamAt(info, kind, ordinal)) {
      throw new Error(
        ordinal !== null
          ? `${source.filePath} has no ${kind} stream at index ${ordinal} for [${label}]`
          : `${source.filePath} has no ${kind} stream for [${label}]`
      );
    }
  }
}

function isBframeBoundaryError(error) {
  return Boolean(
    error &&
      typeof error.message === "string" &&
      error.message.includes("requires out-of-window reference frame")
  );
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

function selectedInputPaths(videoPlan, audioPlan, inputs) {
  const paths = new Set();
  const addPlan = (plan) => {
    if (!plan) return;
    if ("graph" in plan) {
      for (const match of plan.graph.matchAll(GRAPH_INPUT_RE)) {
        const src = inputs[Number(match[1])];
        if (src?.filePath) paths.add(src.filePath);
      }
      return;
    }
    const idx = "copy" in plan ? plan.copy : (plan.input ?? 0);
    const src = inputs[idx];
    if (src?.filePath) paths.add(src.filePath);
  };
  addPlan(videoPlan);
  addPlan(audioPlan);
  return [...paths];
}

async function resolveAudioOutputFormat(audioPlan, inputs, codec, signal) {
  const ref = firstSelectedStreamRef(audioPlan, "audio");
  const probed = inputs[ref.inputIndex]
    ? await probeMedia(inputs[ref.inputIndex].filePath, { signal }).catch(() => null)
    : null;
  const selectedAudio = probedStreamAt(probed, "audio", ref.ordinal);
  const sampleRate = selectedAudio?.sampleRate || 48000;
  const rawChannels = selectedAudio?.channels || 2;
  const mp3Downmix = codec === "libmp3lame" || codec === "mp3";
  const channels = mp3Downmix ? Math.min(rawChannels, 2) : rawChannels;
  const channelLayout =
    mp3Downmix && rawChannels > 2
      ? "stereo"
      : typeof selectedAudio?.channelLayout === "string" &&
          selectedAudio.channelLayout.length > 0
        ? selectedAudio.channelLayout
        : undefined;
  return { sampleRate, channels, channelLayout };
}

async function resolveCopyStart(filePath, seekSec, signal) {
  if (!(seekSec > 0)) return { startSec: 0, exact: null };
  const media = host();
  if (typeof media.resolveCopyStart !== "function") {
    return { startSec: seekSec, exact: null };
  }
  const resolved = await withHostCancel(signal, (cancelToken) =>
    cancelToken !== undefined
      ? media.resolveCopyStart(filePath, seekSec, 0, cancelToken)
      : media.resolveCopyStart(filePath, seekSec, 0)
  );
  if (typeof resolved === "number" && Number.isFinite(resolved)) {
    return { startSec: Math.max(0, resolved), exact: null };
  }
  if (
    resolved &&
    typeof resolved === "object" &&
    Number.isFinite(resolved.startSec)
  ) {
    const exact =
      Number.isSafeInteger(resolved.pts) &&
      resolved.pts >= 0 &&
      Number.isInteger(resolved.timeBaseNum) &&
      resolved.timeBaseNum > 0 &&
      Number.isInteger(resolved.timeBaseDen) &&
      resolved.timeBaseDen > 0
        ? {
            pts: resolved.pts,
            timeBaseNum: resolved.timeBaseNum,
            timeBaseDen: resolved.timeBaseDen
          }
        : null;
    return { startSec: Math.max(0, resolved.startSec), exact };
  }
  return { startSec: seekSec, exact: null };
}

function exactSeekFields(source) {
  const ex = source?.seekExact;
  if (!ex) return {};
  return {
    seekPts: ex.pts,
    seekTimeBaseNum: ex.timeBaseNum,
    seekTimeBaseDen: ex.timeBaseDen
  };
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

  // Check final destination against EVERY original selected input BEFORE
  // creating any staging dir or running intermediate encodes (ASTRA-R3-GR-1).
  const origInputPaths = selectedInputPaths(videoPlan, audioPlan, inputs);
  const sameFileFn = host().sameFile;
  for (const inPath of origInputPaths) {
    if (
      inPath === opts.outPath ||
      (typeof sameFileFn === "function" && sameFileFn(inPath, opts.outPath))
    ) {
      throw new Error("Native media output cannot alias an input");
    }
  }

  const isVideoCopy = Boolean(videoPlan && "copy" in videoPlan);
  const isAudioCopy = Boolean(audioPlan && "copy" in audioPlan);
  const shortest = opts.shortest ?? false;
  const noReorder = opts._noReorder === true;

  // Resolve the keyframe-aligned copy window ONCE up front (preserving exact
  // stream-timebase ticks, ASTRA-R4-GR-3) and carry the resolved output
  // duration independently of `shortest` (ASTRA-R4-GR-4) across staging,
  // B-frame recovery retries, and independent companion audio inputs.
  let outputDurationSec =
    typeof opts._outputDurationSec === "number" &&
    Number.isFinite(opts._outputDurationSec)
      ? Math.max(0, opts._outputDurationSec)
      : typeof opts.maxDurationSec === "number" &&
          Number.isFinite(opts.maxDurationSec)
        ? Math.max(0, opts.maxDurationSec)
        : null;
  let effectiveInputs = inputs;
  if (isVideoCopy) {
    const copyIdx = videoPlan.copy;
    const videoSrc = inputs[copyIdx];
    if (videoSrc) {
      let actualStart = 0;
      let actualExact = null;
      if (videoSrc.seekSec > 0) {
        const resolved = await resolveCopyStart(
          videoSrc.filePath,
          videoSrc.seekSec,
          signal
        );
        actualStart = resolved.startSec;
        actualExact = resolved.exact;
        effectiveInputs = inputs.map((item, idx) => {
          if (!item) return item;
          if (
            idx === copyIdx ||
            (item.filePath === videoSrc.filePath &&
              item.seekSec === videoSrc.seekSec)
          ) {
            return {
              ...item,
              seekSec: actualStart,
              ...(actualExact ? { seekExact: actualExact } : {})
            };
          }
          return item;
        });
      }
      if (outputDurationSec === null && videoSrc.toSec !== undefined) {
        outputDurationSec = Math.max(0, videoSrc.toSec - actualStart);
      }
    }
  }

  // Pure stream copy: video copy only, video+audio copy, or audio copy only.
  // Routes straight through host().muxStreamCopy (zero decode/re-encode,
  // honoring per-input seekSec/toSec keyframe-aligned copy windows). If an
  // exact video trim boundary requires an out-of-window B-frame reference that
  // the container cannot hide (ASTRA-R2-GR-6), fall back cleanly to a
  // no-reorder video re-encode using the already-resolved copy window and
  // duration (ASTRA-R3-GR-7, ASTRA-R4-GR-2, ASTRA-R4-GR-4).
  if ((!videoPlan || isVideoCopy) && (!audioPlan || isAudioCopy)) {
    const copyInputs = [];
    if (videoPlan) {
      const src = effectiveInputs[videoPlan.copy];
      copyInputs.push({
        filePath: src.filePath,
        kind: "video",
        streamIndex: 0,
        ...(src.seekSec > 0 ? { seekSec: src.seekSec } : {}),
        ...exactSeekFields(src),
        ...(src.toSec !== undefined ? { toSec: src.toSec } : {})
      });
    }
    if (audioPlan) {
      const src = effectiveInputs[audioPlan.copy];
      copyInputs.push({
        filePath: src.filePath,
        kind: "audio",
        streamIndex: 0,
        ...(src.seekSec > 0 ? { seekSec: src.seekSec } : {}),
        ...exactSeekFields(src),
        ...(src.toSec !== undefined ? { toSec: src.toSec } : {})
      });
    }
    try {
      await withHostCancel(signal, (cancelToken) =>
        host().muxStreamCopy({
          inputs: copyInputs,
          outPath: opts.outPath,
          sourceInputPaths: origInputPaths,
          ...(opts.format ? { format: opts.format } : {}),
          shortest,
          ...(outputDurationSec !== null ? { maxDurationSec: outputDurationSec } : {}),
          ...(opts.muxerOptions ? { muxerOptions: opts.muxerOptions } : {}),
          ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
          ...(cancelToken !== undefined ? { cancelToken } : {})
        })
      );
      return;
    } catch (error) {
      if (!signal?.aborted && isVideoCopy && !noReorder && isBframeBoundaryError(error)) {
        return transformMedia({
          ...opts,
          inputs: effectiveInputs,
          video: { filter: "null", input: videoPlan.copy },
          audio: audioPlan,
          _noReorder: true,
          ...(outputDurationSec !== null ? { _outputDurationSec: outputDurationSec } : {})
        });
      }
      throw error;
    }
  }

  if (!videoPlan) {
    const codec = opts.audioCodec ?? "aac";
    const { sampleRate, channels, channelLayout } = await resolveAudioOutputFormat(
      audioPlan,
      effectiveInputs,
      codec,
      signal
    );
    const audio = await openFilterComplex({
      ...planFilter(audioPlan, "audio", effectiveInputs, ""),
      signal
    });
    try {
      await encodeAudioToFile({
        audio: audio.frames(),
        outPath: opts.outPath,
        sourceInputPaths: origInputPaths,
        codec,
        sampleRate,
        channels,
        ...(channelLayout ? { channelLayout } : {}),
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
      Boolean(
        effectiveInputs[videoPlan.copy].seekSec ||
          effectiveInputs[videoPlan.copy].toSec !== undefined
      )) ||
    (!isVideoCopy && Boolean(audioPlan));

  const runTransformBody = async (stageDir) => {
    let picturePath = null;
    let pictureOriginNormalized = false;
    if (isVideoCopy) {
      const source = effectiveInputs[videoPlan.copy];
      if (!source.seekSec && source.toSec === undefined) {
        picturePath = source.filePath;
      } else {
        picturePath = `${stageDir}/picture${tempExt}`;
        try {
          await withHostCancel(signal, (cancelToken) =>
            host().muxStreamCopy({
              inputs: [
                {
                  filePath: source.filePath,
                  kind: "video",
                  streamIndex: 0,
                  ...(source.seekSec > 0 ? { seekSec: source.seekSec } : {}),
                  ...exactSeekFields(source),
                  ...(source.toSec !== undefined ? { toSec: source.toSec } : {})
                }
              ],
              outPath: picturePath,
              ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
              ...(cancelToken !== undefined ? { cancelToken } : {})
            })
          );
          pictureOriginNormalized = true;
        } catch (error) {
          if (!signal?.aborted && isBframeBoundaryError(error)) {
            await encodePicture(
              { filter: "null", input: videoPlan.copy },
              effectiveInputs,
              picturePath,
              audioPlan
                ? { ...opts, format: undefined, _noReorder: true }
                : { ...opts, _noReorder: true },
              signal,
              undefined
            );
            pictureOriginNormalized = true;
          } else {
            throw error;
          }
        }
      }
    } else {
      picturePath = audioPlan ? `${stageDir}/picture${tempExt}` : opts.outPath;
      await encodePicture(
        videoPlan,
        effectiveInputs,
        picturePath,
        audioPlan ? { ...opts, format: undefined } : opts,
        signal,
        audioPlan ? undefined : origInputPaths
      );
      pictureOriginNormalized = true;
    }
    if (!audioPlan) return;
    if (isAudioCopy) {
      const audioSource = effectiveInputs[audioPlan.copy];
      try {
        await withHostCancel(signal, (cancelToken) =>
          host().muxStreamCopy({
            inputs: [
              {
                filePath: picturePath,
                kind: "video",
                streamIndex: 0,
                ...(pictureOriginNormalized ? { originSec: 0 } : {})
              },
              {
                filePath: audioSource.filePath,
                kind: "audio",
                streamIndex: 0,
                ...(audioSource.seekSec > 0 ? { seekSec: audioSource.seekSec } : {}),
                ...exactSeekFields(audioSource),
                ...(audioSource.toSec !== undefined ? { toSec: audioSource.toSec } : {})
              }
            ],
            outPath: opts.outPath,
            sourceInputPaths: origInputPaths,
            ...(opts.format ? { format: opts.format } : {}),
            shortest,
            ...(outputDurationSec !== null ? { maxDurationSec: outputDurationSec } : {}),
            ...(opts.muxerOptions ? { muxerOptions: opts.muxerOptions } : {}),
            ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
            ...(cancelToken !== undefined ? { cancelToken } : {})
          })
        );
        return;
      } catch (error) {
        if (!signal?.aborted && !noReorder && isBframeBoundaryError(error)) {
          return transformMedia({
            ...opts,
            inputs: effectiveInputs,
            video: isVideoCopy ? { filter: "null", input: videoPlan.copy } : videoPlan,
            audio: audioPlan,
            _noReorder: true,
            ...(outputDurationSec !== null ? { _outputDurationSec: outputDurationSec } : {})
          });
        }
        throw error;
      }
    }
    const audioCodec = opts.audioCodec ?? "aac";
    const { sampleRate, channels, channelLayout } = await resolveAudioOutputFormat(
      audioPlan,
      effectiveInputs,
      audioCodec,
      signal
    );
    const audio = await openFilterComplex({
      ...planFilter(audioPlan, "audio", effectiveInputs, ""),
      signal
    });
    try {
      await muxAudioWithVideoCopy({
        videoPath: picturePath,
        videoStreamIndex: 0,
        audio: audio.frames(),
        outPath: opts.outPath,
        sourceInputPaths: origInputPaths,
        codec: audioCodec,
        sampleRate,
        channels,
        ...(channelLayout ? { channelLayout } : {}),
        ...(opts.format ? { format: opts.format } : {}),
        ...(opts.muxerOptions ? { muxerOptions: opts.muxerOptions } : {}),
        shortest,
        ...(outputDurationSec !== null ? { maxDurationSec: outputDurationSec } : {}),
        ...(pictureOriginNormalized ? { videoOriginSec: 0 } : {}),
        ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
        signal
      });
    } catch (error) {
      if (!signal?.aborted && !noReorder && isBframeBoundaryError(error)) {
        await audio.close();
        return transformMedia({
          ...opts,
          inputs: effectiveInputs,
          video: isVideoCopy ? { filter: "null", input: videoPlan.copy } : videoPlan,
          audio: audioPlan,
          _noReorder: true,
          ...(outputDurationSec !== null ? { _outputDurationSec: outputDurationSec } : {})
        });
      }
      throw error;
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
// Explicitly selects ordinal 0 for unqualified references so decoded samples
// always match probed metadata (ASTRA-R3-GR-10).
function planFilter(plan, kind, inputs, tail) {
  if ("graph" in plan) {
    const found = new Map();
    const graph = plan.graph.replace(GRAPH_INPUT_RE, (_, n, k, ord) => {
      const source = inputs[Number(n)];
      const refLabel = ord !== undefined ? `${n}:${k}:${ord}` : `${n}:${k}`;
      if (!source) throw new Error(`The graph reads [${refLabel}] but there is no input ${n}`);
      const parsedOrd = parseStreamOrdinal(ord, refLabel);
      const streamIndex = parsedOrd ?? 0;
      const label = parsedOrd !== null ? `i${n}${k}_${parsedOrd}` : `i${n}${k}`;
      if (!found.has(label)) {
        found.set(label, {
          filePath: source.filePath,
          kind: k === "v" ? "video" : "audio",
          label,
          seekSec: source.seekSec ?? 0,
          ...exactSeekFields(source),
          streamIndex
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
    inputs: [
      {
        filePath: source.filePath,
        kind,
        label: "in",
        seekSec,
        ...exactSeekFields(source),
        streamIndex: 0
      }
    ],
    graph: `[in]${chain}[out]`,
    output: "out",
    outputKind: kind
  };
}

// Filtered video frames encoded at the selected video input's frame rate.
// Output color tags stay in encoder options (never injected via setparams onto
// decoded input frames, ASTRA-R2-GR-14) and candidate fallback happens strictly
// during native encoder initialization before output opens (ASTRA-R2-GR-1, 12).
async function encodePicture(plan, inputs, outPath, opts, signal, sourceInputPaths) {
  const ref = firstSelectedStreamRef(plan, "video");
  const first = inputs[ref.inputIndex];
  const info = first ? await probeMedia(first.filePath, { signal }) : null;
  const selectedVideo = probedStreamAt(info, "video", ref.ordinal);
  if (!selectedVideo && !("graph" in plan)) {
    throw new Error(`${first?.filePath ?? "input"} has no video stream`);
  }
  const explicitFps =
    typeof opts.fps === "number" && Number.isFinite(opts.fps) && opts.fps > 0
      ? opts.fps
      : null;
  const fps = explicitFps ?? (selectedVideo?.nominalFps || selectedVideo?.averageFps || 30);
  const omitFpsFilter = opts.preserveTimestamps === true || opts.skipFpsFilter === true;
  const candidates = await resolveVideoEncoderCandidates(opts.videoEncoder ?? DEFAULT_VIDEO_ENCODER);
  const [primarySpec, ...fallbackSpecs] = candidates;
  if (typeof host().runPipeline === "function") {
    const filter = planFilter(plan, "video", inputs, omitFpsFilter ? "" : `fps=${fps}`);
    await withHostCancel(signal, (cancelToken) =>
      host().runPipeline({
        filter,
        outPath,
        ...(sourceInputPaths ? { sourceInputPaths } : {}),
        fps,
        spec: primarySpec,
        ...(fallbackSpecs.length > 0 ? { fallbackSpecs } : {}),
        ...(opts._noReorder ? { noReorder: true } : {}),
        ...(opts.format ? { format: opts.format } : {}),
        ...(opts.muxerOptions ? { muxerOptions: opts.muxerOptions } : {}),
        ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
        ...(cancelToken !== undefined ? { cancelToken } : {})
      })
    );
    return;
  }
  const filter = planFilter(
    plan,
    "video",
    inputs,
    omitFpsFilter ? "format=rgba" : `fps=${fps},format=rgba`
  );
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
        spec: primarySpec,
        ...(opts._noReorder ? { noReorder: true } : {}),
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
  await withHostCancel(opts.signal, (cancelToken) =>
    host().concatCopy({
      inputPaths: opts.inputPaths,
      outPath: opts.outPath,
      ...(opts.format ? { format: opts.format } : {}),
      ...(opts.maxOutputBytes !== undefined ? { maxOutputBytes: opts.maxOutputBytes } : {}),
      ...(cancelToken !== undefined ? { cancelToken } : {})
    })
  );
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

// Re-encode a file's video stream through native transformMedia, preserving
// input timestamps (no forced fps filter) so VFR sources remain variable-rate.
export async function transcodeVideo(opts) {
  await transformMedia({
    inputs: [{ filePath: opts.inputPath }],
    outPath: opts.outPath,
    video: { filter: "null" },
    audio: null,
    videoEncoder: opts.spec,
    preserveTimestamps: true,
    format: opts.format,
    muxerOptions: opts.muxerOptions,
    signal: opts.signal
  });
}

// Re-encode `[startSec, endSec)` of `source` as an MP4 starting at zero.
export async function trimVideo(source, startSec, endSec, options = {}) {
  const { signal } = options;
  poll(signal);
  if (
    !Number.isFinite(startSec) ||
    !Number.isFinite(endSec) ||
    startSec < 0 ||
    endSec <= startSec
  ) {
    throw new Error("Video trim range must be a positive finite window");
  }
  const { mkdtemp, readFile, rm, writeFile } = await import("./fs-promises.mjs");
  const { tmpdir } = await import("./os.mjs");
  const dir = await mkdtemp(`${tmpdir().replace(/\/+$/, "")}/nodetool-trim-`);
  try {
    let inputPath = source;
    if (typeof source !== "string") {
      inputPath = `${dir}/input.bin`;
      await writeFile(inputPath, source);
    }
    const outPath = `${dir}/out.mp4`;
    await transformMedia({
      inputs: [{ filePath: inputPath, seekSec: startSec, toSec: endSec }],
      outPath,
      video: { filter: "null" },
      audio: { filter: "anull", optional: true },
      videoEncoder: {
        codec: "libx264",
        pixelFormat: "yuv420p",
        options: { preset: "veryfast", crf: "20" }
      },
      audioCodec: "aac",
      muxerOptions: { movflags: "+faststart" },
      format: "mp4",
      signal
    });
    return new Uint8Array(await readFile(outPath));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function trimVideoWindow(input, startMs, endMs, signal) {
  if (
    !input ||
    input.length === 0 ||
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    startMs < 0 ||
    endMs <= startMs
  ) {
    throw new Error("Video edit source window must be a positive finite range.");
  }
  signal?.throwIfAborted();
  return trimVideo(input, startMs / 1000, endMs / 1000, { signal });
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
      transcodeVideo,
      transformMedia,
      trimVideo
    });
  }
  return mediaNamespace;
}
