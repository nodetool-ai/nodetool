// Guest implementation of `@nodetool-ai/runtime/compose-clip-edits` backed by
// the native host media capability (`probeMedia`, `packetTimes`, `transformMedia`).
import { mkdtemp, readFile, rm, writeFile } from "./fs-promises.mjs";
import { tmpdir } from "./os.mjs";
import * as path from "./path.mjs";
import { packetTiming, probeMedia, transformMedia } from "./media-native.mjs";

const LENGTH_TOLERANCE_SECONDS = 0.25;
const WINDOW_TOLERANCE_SECONDS = 0.01;
const SLICE_TOLERANCE_SECONDS = 0.001;
const DEFAULT_OUTPUT_FPS = 24;

export const MAX_CLIP_EDIT_DURATION_SECONDS = 300;
export const MAX_CLIP_EDIT_FRAMES = 18_000;
export const MAX_CLIP_EDIT_FPS = 120;
export const MAX_CLIP_EDIT_RETIME_FACTOR = 10;
const MAX_CLIP_EDIT_SEGMENTS = 200;

export class ClipEditInputError extends Error {
  constructor(message, code = "invalid_input") {
    super(message);
    this.name = "ClipEditInputError";
    this.code = code;
  }
}

function chooseOutputFps(video, frameCount, durationSeconds) {
  const nominal =
    video.nominalFps !== null && Number.isFinite(video.nominalFps) && video.nominalFps > 0
      ? video.nominalFps
      : null;
  if (video.constantFrameRate && nominal !== null && frameCount >= 2) {
    return Math.min(nominal, MAX_CLIP_EDIT_FPS);
  }
  if (frameCount < 2) {
    return nominal !== null ? Math.min(nominal, MAX_CLIP_EDIT_FPS) : DEFAULT_OUTPUT_FPS;
  }
  const measured = durationSeconds > 0 ? frameCount / durationSeconds : 0;
  const average =
    Number.isFinite(measured) && measured > 0
      ? measured
      : Number.isFinite(video.averageFps) && video.averageFps > 0
        ? video.averageFps
        : (nominal ?? DEFAULT_OUTPUT_FPS);
  return Math.max(1, Math.min(MAX_CLIP_EDIT_FPS, Math.round(average)));
}

function measureDuration(probe, timing) {
  const { sortedTimes, maxPacketEnd, lastPacketDuration, trackMetadataEnd } = timing;
  const video = probe.video;
  if (!video || sortedTimes.length === 0) return 0;
  const minPts = sortedTimes[0] ?? 0;
  const maxPts = sortedTimes[sortedTimes.length - 1] ?? minPts;
  const ptsSpan = Math.max(0, maxPts - minPts);

  // Prefer actual video packet presentation end (pts + duration) when available,
  // preserving legitimately held final frames on CFR and VFR tracks while
  // ignoring excess audio-track length.
  if (
    lastPacketDuration > 0 &&
    maxPacketEnd !== null &&
    Number.isFinite(maxPacketEnd) &&
    maxPacketEnd > maxPts
  ) {
    return maxPacketEnd - minPts;
  }

  // Fall back to video-track metadata duration before container-level duration.
  if (
    trackMetadataEnd !== null &&
    Number.isFinite(trackMetadataEnd) &&
    trackMetadataEnd > maxPts
  ) {
    return trackMetadataEnd - minPts;
  }

  let estimated = ptsSpan;
  if (
    video.constantFrameRate &&
    video.nominalFps !== null &&
    Number.isFinite(video.nominalFps) &&
    video.nominalFps > 0 &&
    sortedTimes.length >= 2 &&
    ptsSpan > 0
  ) {
    estimated = ptsSpan + 1 / video.nominalFps;
  } else if (sortedTimes.length >= 2 && ptsSpan > 0) {
    let positiveGaps = 0;
    for (let i = 1; i < sortedTimes.length; i += 1) {
      if ((sortedTimes[i] ?? 0) - (sortedTimes[i - 1] ?? 0) > 0) positiveGaps += 1;
    }
    if (positiveGaps > 0) estimated = ptsSpan + ptsSpan / positiveGaps;
  }
  const probeRelative =
    probe.durationSec !== null && Number.isFinite(probe.durationSec) && probe.durationSec > minPts
      ? probe.durationSec - minPts
      : null;
  if (probeRelative !== null) {
    if (estimated === 0) return probeRelative;
    if (probe.audio === null) return probeRelative >= ptsSpan ? probeRelative : estimated;
  }
  return estimated;
}

async function pictureOf(bytes, signal) {
  let probe;
  let timingRaw;
  try {
    [probe, timingRaw] = await Promise.all([
      probeMedia(bytes, { signal }),
      packetTiming(bytes, { signal, maxPackets: MAX_CLIP_EDIT_FRAMES + 1 })
    ]);
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ClipEditInputError("The clip has no readable video stream.");
  }
  const video = probe?.video;
  if (!video) throw new ClipEditInputError("The clip has no readable video stream.");
  const rawTimes = Array.isArray(timingRaw)
    ? timingRaw
    : Array.isArray(timingRaw?.times)
      ? timingRaw.times
      : [];
  const sortedTimes = rawTimes.filter(Number.isFinite).sort((a, b) => a - b);
  if (sortedTimes.length > MAX_CLIP_EDIT_FRAMES) {
    throw new ClipEditInputError("The clip exceeds the maximum allowed frame budget.");
  }
  if (sortedTimes.length === 0) {
    throw new ClipEditInputError("The clip has no readable video stream.");
  }
  const timing = {
    sortedTimes,
    maxPacketEnd:
      typeof timingRaw?.maxPacketEnd === "number" && Number.isFinite(timingRaw.maxPacketEnd)
        ? timingRaw.maxPacketEnd
        : null,
    lastPacketDuration:
      typeof timingRaw?.lastPacketDuration === "number" && Number.isFinite(timingRaw.lastPacketDuration)
        ? timingRaw.lastPacketDuration
        : 0,
    trackMetadataEnd:
      typeof timingRaw?.trackMetadataEnd === "number" && Number.isFinite(timingRaw.trackMetadataEnd)
        ? timingRaw.trackMetadataEnd
        : null,
    audioEndSeconds:
      typeof timingRaw?.audioEndSeconds === "number" &&
      Number.isFinite(timingRaw.audioEndSeconds) &&
      timingRaw.audioEndSeconds > 0
        ? timingRaw.audioEndSeconds
        : null
  };
  const durationSeconds = measureDuration(probe, timing);
  const minPts = sortedTimes[0] ?? 0;
  const firstVideoTimestampSeconds = minPts > 0 ? minPts : 0;
  const outputFps = chooseOutputFps(video, sortedTimes.length, durationSeconds);
  const rawW = video.displayWidth ?? video.width ?? 0;
  const rawH = video.displayHeight ?? video.height ?? 0;
  const width = rawW - (rawW % 2);
  const height = rawH - (rawH % 2);
  if (!(durationSeconds > 0) || !(outputFps > 0) || width < 2 || height < 2) {
    throw new ClipEditInputError("The clip has no readable video stream.");
  }
  if (durationSeconds > MAX_CLIP_EDIT_DURATION_SECONDS) {
    throw new ClipEditInputError("The clip exceeds the maximum allowed duration.");
  }
  return {
    durationSeconds,
    firstVideoTimestampSeconds,
    audioDurationSeconds:
      timing.audioEndSeconds ??
      (probe.audio && Number.isFinite(probe.durationSec) ? probe.durationSec : null),
    outputFps,
    width,
    height,
    audioCodec: probe.audio?.codec ?? null
  };
}

async function renderPieces({ pieces, fps, width, height, audio, outPath, signal }) {
  const inputs = pieces.map((piece) => ({ filePath: piece.file }));
  const chains = pieces.map((piece, index) => {
    const chain = [
      `setpts=(PTS-STARTPTS)*${piece.retime}`,
      `fps=${fps}`,
      `scale=${width}:${height}:force_original_aspect_ratio=increase`,
      `crop=${width}:${height}`,
      "setsar=1",
      "tpad=stop_mode=clone:stop_duration=2",
      `trim=start_frame=${piece.firstFrame}:end_frame=${piece.firstFrame + piece.frames}`,
      "setpts=PTS-STARTPTS",
      "format=yuv420p"
    ].join(",");
    return `[${index}:v:0]${chain}[v${index}]`;
  });
  const labels = pieces.map((_, index) => `[v${index}]`).join("");
  chains.push(`${labels}concat=n=${pieces.length}:v=1:a=0[outv]`);

  let audioPlan = null;
  let audioCodec;
  if (audio) {
    const audioInputIndex = inputs.length;
    inputs.push({ filePath: audio.file });
    if (["aac", "mp3"].includes(audio.codec)) {
      audioPlan = { copy: audioInputIndex };
    } else {
      audioPlan = { input: audioInputIndex, filter: "anull", optional: true };
      audioCodec = "aac";
    }
  }

  const totalFrames = pieces.reduce((sum, piece) => sum + piece.frames, 0);
  const targetDurationSec = totalFrames / fps;

  await transformMedia({
    inputs,
    outPath,
    video: { graph: chains.join(";"), output: "outv" },
    audio: audioPlan,
    ...(audioCodec ? { audioCodec } : {}),
    fps,
    skipFpsFilter: true,
    maxDurationSec: targetDurationSec,
    videoEncoder: {
      codec: "libx264",
      pixelFormat: "yuv420p",
      options: { crf: "18", preset: "veryfast" }
    },
    format: "mp4",
    muxerOptions: { movflags: "+faststart" },
    shortest: false,
    signal
  });
}

async function inTempDir(run) {
  const dir = await mkdtemp(path.join(tmpdir(), "nodetool-clip-edit-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function composeClipEdits({ base, segments, results, signal }) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new ClipEditInputError("Nothing to compose.");
  }
  if (segments.length > MAX_CLIP_EDIT_SEGMENTS) {
    throw new ClipEditInputError("The composition exceeds the maximum allowed segment count.");
  }
  let covered = 0;
  for (const segment of segments) {
    if (
      !Number.isFinite(segment.in_seconds) ||
      !Number.isFinite(segment.duration_seconds) ||
      segment.in_seconds < 0 ||
      !(segment.duration_seconds > 0)
    ) {
      throw new ClipEditInputError("A segment has an invalid source window.");
    }
    if (
      segment.in_seconds > MAX_CLIP_EDIT_DURATION_SECONDS ||
      segment.duration_seconds > MAX_CLIP_EDIT_DURATION_SECONDS ||
      segment.in_seconds + segment.duration_seconds > MAX_CLIP_EDIT_DURATION_SECONDS
    ) {
      throw new ClipEditInputError("A segment exceeds the maximum allowed duration.");
    }
    covered += segment.duration_seconds;
  }
  if (!Number.isFinite(covered) || covered > MAX_CLIP_EDIT_DURATION_SECONDS) {
    throw new ClipEditInputError("The composed clip exceeds the maximum allowed duration.");
  }
  signal?.throwIfAborted();

  return inTempDir(async (dir) => {
    const picture = await pictureOf(base, signal);
    const {
      outputFps: fps,
      durationSeconds: baseDuration,
      firstVideoTimestampSeconds,
      audioDurationSeconds
    } = picture;
    if (Math.abs(covered - baseDuration) > LENGTH_TOLERANCE_SECONDS) {
      throw new ClipEditInputError("The edits do not match the length of this clip.");
    }
    const totalFrames = Math.max(1, Math.round(baseDuration * fps));
    if (totalFrames > MAX_CLIP_EDIT_FRAMES) {
      throw new ClipEditInputError("The composed clip exceeds the maximum allowed frame budget.");
    }

    const baseWindowLimit = baseDuration + WINDOW_TOLERANCE_SECONDS;
    const confirmedAudioEnd =
      audioDurationSeconds !== null &&
      audioDurationSeconds > baseDuration &&
      audioDurationSeconds - baseDuration <= LENGTH_TOLERANCE_SECONDS
        ? audioDurationSeconds
        : null;
    const confirmedVideoOffsetEnd =
      firstVideoTimestampSeconds > 0 &&
      firstVideoTimestampSeconds <= LENGTH_TOLERANCE_SECONDS
        ? baseDuration + firstVideoTimestampSeconds
        : null;
    const confirmedTrailingEnd =
      confirmedAudioEnd !== null && confirmedVideoOffsetEnd !== null
        ? Math.max(confirmedAudioEnd, confirmedVideoOffsetEnd)
        : (confirmedAudioEnd ?? confirmedVideoOffsetEnd);
    const hasTrailingOverhang = confirmedTrailingEnd !== null;
    const trailingBaseWindowLimit = hasTrailingOverhang
      ? Math.min(confirmedTrailingEnd, baseDuration + LENGTH_TOLERANCE_SECONDS) + WINDOW_TOLERANCE_SECONDS
      : baseWindowLimit;

    const normalizedSegments = [];
    let outputCursor = 0;
    for (let index = 0; index < segments.length; index += 1) {
      const segment = segments[index];
      if (!segment.edit_id) {
        const isTrailingBase = index === segments.length - 1;
        const allowTrailingOverhang = isTrailingBase && hasTrailingOverhang;
        const endLimit = allowTrailingOverhang ? trailingBaseWindowLimit : baseWindowLimit;
        const segmentEnd = segment.in_seconds + segment.duration_seconds;
        const startsInTrailingOverhang =
          allowTrailingOverhang &&
          outputCursor >= baseDuration &&
          segment.in_seconds < trailingBaseWindowLimit;
        if ((segment.in_seconds >= baseDuration && !startsInTrailingOverhang) || segmentEnd > endLimit) {
          throw new ClipEditInputError(
            "A base segment source window extends past the probed media duration."
          );
        }
        if (allowTrailingOverhang && segmentEnd > baseDuration) {
          const clampedIn = Math.min(segment.in_seconds, baseDuration);
          normalizedSegments.push({
            ...segment,
            in_seconds: clampedIn,
            duration_seconds: Math.max(0, baseDuration - clampedIn)
          });
        } else {
          normalizedSegments.push(segment);
        }
      } else {
        const result = results.get(segment.asset_id);
        if (!result) {
          throw new ClipEditInputError("A kept edit has no result video.", "not_found");
        }
        if (
          !Number.isFinite(result.rangeSeconds) ||
          !(result.rangeSeconds > 0) ||
          result.rangeSeconds > MAX_CLIP_EDIT_DURATION_SECONDS
        ) {
          throw new ClipEditInputError("An edit result exceeds the maximum allowed duration.");
        }
        if (
          segment.in_seconds >= result.rangeSeconds ||
          segment.in_seconds + segment.duration_seconds > result.rangeSeconds + WINDOW_TOLERANCE_SECONDS
        ) {
          throw new ClipEditInputError("An edit segment source window extends past its result range.");
        }
        normalizedSegments.push(segment);
      }
      outputCursor += segment.duration_seconds;
    }

    const baseFile = path.join(dir, "base.mp4");
    const files = new Map();
    for (const [assetId, result] of results) {
      if (!segments.some((s) => s.edit_id && s.asset_id === assetId)) continue;
      if (
        !Number.isFinite(result.rangeSeconds) ||
        !(result.rangeSeconds > 0) ||
        result.rangeSeconds > MAX_CLIP_EDIT_DURATION_SECONDS
      ) {
        throw new ClipEditInputError("An edit result exceeds the maximum allowed duration.");
      }
      const own = await pictureOf(result.bytes, signal);
      const retime = result.rangeSeconds / own.durationSeconds;
      if (!Number.isFinite(retime) || !(retime > 0) || retime > MAX_CLIP_EDIT_RETIME_FACTOR) {
        throw new ClipEditInputError("An edit result retiming factor exceeds the allowed limit.");
      }
      if (Math.max(1, Math.round(result.rangeSeconds * fps)) > MAX_CLIP_EDIT_FRAMES) {
        throw new ClipEditInputError("An edit result exceeds the maximum allowed frame budget.");
      }
      const file = path.join(dir, `result-${files.size}.mp4`);
      await writeFile(file, result.bytes);
      files.set(assetId, { file, retime, durationSeconds: own.durationSeconds });
    }

    for (const segment of normalizedSegments) {
      if (!segment.edit_id) continue;
      const entry = files.get(segment.asset_id);
      if (!entry) throw new ClipEditInputError("A kept edit has no result video.", "not_found");
      const sourceIn = segment.in_seconds / entry.retime;
      const sourceEnd = (segment.in_seconds + segment.duration_seconds) / entry.retime;
      if (sourceIn >= entry.durationSeconds || sourceEnd > entry.durationSeconds + WINDOW_TOLERANCE_SECONDS) {
        throw new ClipEditInputError(
          "An edit segment source window extends past the probed media duration."
        );
      }
    }

    let seconds = 0;
    let frame = 0;
    const pieces = [];
    normalizedSegments.forEach((segment, index) => {
      seconds += segment.duration_seconds;
      const end =
        index === normalizedSegments.length - 1
          ? totalFrames
          : Math.min(Math.round(seconds * fps), totalFrames);
      const count = end - frame;
      frame = end;
      if (count <= 0) return;
      const result = segment.edit_id ? files.get(segment.asset_id) : null;
      if (segment.edit_id && !result) {
        throw new ClipEditInputError("A kept edit has no result video.", "not_found");
      }
      const firstFrame = Math.round(segment.in_seconds * fps);
      if (firstFrame < 0 || firstFrame + count > MAX_CLIP_EDIT_FRAMES) {
        throw new ClipEditInputError("A segment exceeds the maximum allowed frame budget.");
      }
      pieces.push({
        file: result ? result.file : baseFile,
        retime: result ? result.retime : 1,
        firstFrame,
        frames: count
      });
    });

    await writeFile(baseFile, base);
    const outPath = path.join(dir, "composed.mp4");
    await renderPieces({
      pieces,
      fps,
      width: picture.width,
      height: picture.height,
      audio: picture.audioCodec ? { file: baseFile, codec: picture.audioCodec } : undefined,
      outPath,
      signal
    });
    return new Uint8Array(await readFile(outPath));
  });
}

export async function fitClipEditResult({ result, sliceSeconds, offsetSeconds, durationSeconds, signal }) {
  if (
    !Number.isFinite(sliceSeconds) ||
    !Number.isFinite(offsetSeconds) ||
    !Number.isFinite(durationSeconds) ||
    !(sliceSeconds > 0) ||
    !(durationSeconds > 0) ||
    !(offsetSeconds >= 0) ||
    offsetSeconds + durationSeconds > sliceSeconds + SLICE_TOLERANCE_SECONDS
  ) {
    throw new ClipEditInputError("The range does not lie inside the slice.");
  }
  if (
    sliceSeconds > MAX_CLIP_EDIT_DURATION_SECONDS ||
    offsetSeconds > MAX_CLIP_EDIT_DURATION_SECONDS ||
    durationSeconds > MAX_CLIP_EDIT_DURATION_SECONDS
  ) {
    throw new ClipEditInputError("The clip edit exceeds the maximum allowed duration.");
  }
  signal?.throwIfAborted();

  return inTempDir(async (dir) => {
    const picture = await pictureOf(result, signal);
    const { outputFps: fps, durationSeconds: sourceDuration } = picture;
    const retime = sliceSeconds / sourceDuration;
    if (!Number.isFinite(retime) || !(retime > 0) || retime > MAX_CLIP_EDIT_RETIME_FACTOR) {
      throw new ClipEditInputError("The clip retiming factor exceeds the allowed limit.");
    }
    const firstFrame = Math.round(offsetSeconds * fps);
    const frames = Math.max(1, Math.round(durationSeconds * fps));
    const sliceFrames = Math.max(1, Math.round(sliceSeconds * fps));
    if (
      frames > MAX_CLIP_EDIT_FRAMES ||
      firstFrame + frames > MAX_CLIP_EDIT_FRAMES ||
      sliceFrames > MAX_CLIP_EDIT_FRAMES
    ) {
      throw new ClipEditInputError("The clip edit exceeds the maximum allowed frame budget.");
    }
    const file = path.join(dir, "result.mp4");
    await writeFile(file, result);
    const outPath = path.join(dir, "fitted.mp4");
    await renderPieces({
      pieces: [{ file, retime, firstFrame, frames }],
      fps,
      width: picture.width,
      height: picture.height,
      outPath,
      signal
    });
    return new Uint8Array(await readFile(outPath));
  });
}
