/**
 * One output file from filtered or copied input streams via the `ffmpeg` CLI:
 * `-vf`, `-af`, `-filter_complex` with `-map`, `-c copy`, and `-shortest`.
 */

import { ALL_FORMATS, EncodedPacketSink, FilePathSource, Input } from "mediabunny";

import {
  colorSetparamsFilter,
  hasStreamKind,
  muxerFormatFor,
  muxerOptionCliArgs,
  resolveAudioEncoder,
  resolveVideoEncoder,
  runFfmpeg,
  throwIfAborted,
  videoEncoderCliArgs
} from "./ffmpeg.js";
import type { MediaKind } from "./filter-graph.js";
import type { VideoEncoderSpec } from "./rgba.js";

/** An input file, as `-ss S -to E -i path` names it. */
export interface TransformInput {
  filePath: string;
  /** Source seconds to start at (`-ss` before `-i`). */
  seekSec?: number;
  /** Source seconds to stop reading at (`-to` before `-i`). */
  toSec?: number;
}

/**
 * Where one output stream comes from.
 *
 * - `copy`: the input's first stream of the kind, packets unchanged (`-c copy`).
 * - `filter`: a `-vf` or `-af` chain over the input's first stream of the kind.
 * - `graph`: a `-filter_complex` graph whose inputs are labelled `[N:v]` and
 *   `[N:a]` after the input index, read at link `output`.
 *
 * A missing stream throws unless `optional` is set.
 */
export type StreamPlan =
  | { copy: number; optional?: boolean }
  | { filter: string; input?: number; optional?: boolean }
  | { graph: string; output: string };

/** Default video encoder for `.mp4` output: H.264 in yuv420p. */
export const DEFAULT_VIDEO_ENCODER: VideoEncoderSpec = {
  codec: "libx264",
  pixelFormat: "yuv420p"
};

/** Inspect a copy-trimmed video track's keyframe start and exact packet count via Mediabunny. */
async function probeCopyTrimWindow(
  filePath: string,
  seekSec: number,
  toSec: number | undefined,
  signal: AbortSignal | undefined
): Promise<{ startSec: number; frameCount: number | null } | null> {
  throwIfAborted(signal);
  const input = new Input({ source: new FilePathSource(filePath), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    let keyAtOrBefore = 0;
    const ptsList: number[] = [];
    for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, {
      metadataOnly: true
    })) {
      throwIfAborted(signal);
      ptsList.push(packet.timestamp);
      if (packet.type === "key" && packet.timestamp <= seekSec + 1e-6) {
        keyAtOrBefore = Math.max(keyAtOrBefore, packet.timestamp);
      }
    }
    const startSec = seekSec > 0 ? keyAtOrBefore : 0;
    if (toSec === undefined) {
      return { startSec, frameCount: null };
    }
    let frameCount = 0;
    for (const pts of ptsList) {
      if (pts >= startSec - 1e-6 && pts < toSec - 1e-6) {
        frameCount += 1;
      }
    }
    return { startSec, frameCount };
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  } finally {
    input.dispose();
  }
}

/** Validate every `[N:v]` and `[N:a]` reference inside a `graph` plan. */
async function validateGraphReferences(
  graph: string,
  inputs: TransformInput[],
  signal: AbortSignal | undefined
): Promise<void> {
  const seen = new Set<string>();
  for (const match of graph.matchAll(/\[(\d+):([va])\]/g)) {
    const idx = Number(match[1]);
    const kind: MediaKind = match[2] === "v" ? "video" : "audio";
    const label = `${idx}:${match[2]}`;
    if (seen.has(label)) continue;
    seen.add(label);
    const input = inputs[idx];
    if (!input) {
      throw new Error(`The graph reads [${label}] but there is no input ${match[1]}`);
    }
    if (input.seekSec || input.toSec !== undefined) {
      throw new Error(`Input ${match[1]} is seeked; a filter_complex input cannot be`);
    }
    if (!(await hasStreamKind(input.filePath, kind, signal))) {
      throw new Error(`${input.filePath} has no ${kind} stream for [${label}]`);
    }
  }
}

/** Prefix internal (non-input) pad labels in a graph so two graphs never collide. */
function namespaceGraphPads(
  graph: string,
  output: string,
  prefix: string
): { graph: string; output: string } {
  const renamed = graph.replace(/\[([^[\]]+)\]/g, (match, label: string) => {
    if (/^\d+:[va](?::\d+)?$/.test(label)) return match;
    return `[${prefix}${label}]`;
  });
  return { graph: renamed, output: `${prefix}${output}` };
}

/**
 * Write `outPath` from `inputs`. `video` and `audio` name where each output
 * stream comes from, or `null` for none. Filtered streams are encoded with
 * `videoEncoder` (H.264 yuv420p by default) and `audioCodec` (AAC by default).
 * `shortest` ends the file when its first stream ends, as `-shortest` does.
 */
export async function transformMedia(opts: {
  inputs: TransformInput[];
  outPath: string;
  video: StreamPlan | null;
  audio: StreamPlan | null;
  videoEncoder?: VideoEncoderSpec;
  audioCodec?: string;
  shortest?: boolean;
  /** Container muxer name; defaults to the one for the extension. */
  format?: string;
  muxerOptions?: Record<string, string>;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}): Promise<void> {
  const { signal, inputs } = opts;
  throwIfAborted(signal);
  if (!opts.video && !opts.audio) throw new Error("The output has no stream");

  const videoSpec = opts.videoEncoder ?? DEFAULT_VIDEO_ENCODER;
  const format = opts.format ?? muxerFormatFor(opts.outPath);

  let videoPlan = opts.video;
  let audioPlan = opts.audio;

  // Validate stream existence & optional streams before spawning ffmpeg.
  if (videoPlan) {
    if ("graph" in videoPlan) {
      await validateGraphReferences(videoPlan.graph, inputs, signal);
    } else {
      const idx = "copy" in videoPlan ? videoPlan.copy : (videoPlan.input ?? 0);
      const input = inputs[idx];
      if (!input) throw new Error(`There is no input ${idx}`);
      if (!(await hasStreamKind(input.filePath, "video", signal))) {
        if (videoPlan.optional) videoPlan = null;
        else throw new Error(`${input.filePath} has no video stream`);
      }
    }
  }

  if (audioPlan) {
    if ("graph" in audioPlan) {
      await validateGraphReferences(audioPlan.graph, inputs, signal);
    } else {
      const idx = "copy" in audioPlan ? audioPlan.copy : (audioPlan.input ?? 0);
      const input = inputs[idx];
      if (!input) throw new Error(`There is no input ${idx}`);
      if (!(await hasStreamKind(input.filePath, "audio", signal))) {
        if (audioPlan.optional) audioPlan = null;
        else throw new Error(`${input.filePath} has no audio stream`);
      }
    }
  }

  if (!videoPlan && !audioPlan) {
    throw new Error("No input stream reached the output");
  }

  // Resolve encoders up front so missing encoders fail clearly.
  const resolvedVideo =
    videoPlan && !("copy" in videoPlan)
      ? await resolveVideoEncoder(videoSpec.codec, videoSpec.options, signal)
      : null;
  const resolvedAudioCodec =
    audioPlan && !("copy" in audioPlan)
      ? await resolveAudioEncoder(opts.audioCodec ?? "aac", signal)
      : null;

  // For stream-copied video with seek/to, align seek to keyframe and cap exact frame count.
  const copyTrimOverrides = new Map<number, { startSec: number; durationSec?: number }>();
  let copyVideoFrameLimit: number | null = null;
  let copyOutputDurationSec: number | null = null;
  if (videoPlan && "copy" in videoPlan) {
    const inp = inputs[videoPlan.copy]!;
    const seekSec = inp.seekSec && inp.seekSec > 0 ? inp.seekSec : 0;
    if (seekSec > 0 || inp.toSec !== undefined) {
      const win = await probeCopyTrimWindow(inp.filePath, seekSec, inp.toSec, signal);
      if (win) {
        copyTrimOverrides.set(videoPlan.copy, { startSec: win.startSec });
        if (win.frameCount !== null) {
          copyVideoFrameLimit = win.frameCount;
          if (inp.toSec !== undefined) {
            copyOutputDurationSec = Math.max(0, inp.toSec - win.startSec);
          }
        }
      }
    }
  }

  const args: string[] = ["-hide_banner", "-loglevel", "error", "-y"];

  // Add input arguments.
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]!;
    const override = copyTrimOverrides.get(i);
    if (override) {
      if (override.startSec > 0) {
        args.push("-ss", String(override.startSec));
      }
    } else {
      const seekSec = input.seekSec && input.seekSec > 0 ? input.seekSec : 0;
      if (seekSec > 0) {
        args.push("-ss", String(seekSec));
      }
      if (input.toSec !== undefined) {
        args.push("-to", String(input.toSec));
      }
    }
    args.push("-i", input.filePath);
  }

  const videoTail = resolvedVideo
    ? [videoSpec.filter, colorSetparamsFilter(resolvedVideo.options)].filter(Boolean).join(",")
    : "";

  const usesComplex =
    (videoPlan !== null && "graph" in videoPlan) ||
    (audioPlan !== null && "graph" in audioPlan);

  if (usesComplex) {
    const parts: string[] = [];
    let videoMap: string | null = null;
    let audioMap: string | null = null;

    if (videoPlan) {
      if ("copy" in videoPlan) {
        videoMap = `${videoPlan.copy}:v:0`;
      } else if ("graph" in videoPlan) {
        const ns = namespaceGraphPads(videoPlan.graph, videoPlan.output, "__v_");
        if (videoTail) {
          parts.push(`${ns.graph};[${ns.output}]${videoTail}[__outv]`);
          videoMap = "[__outv]";
        } else {
          parts.push(ns.graph);
          videoMap = `[${ns.output}]`;
        }
      } else {
        const idx = videoPlan.input ?? 0;
        const chain = [videoPlan.filter, videoTail].filter(Boolean).join(",") || "null";
        parts.push(`[${idx}:v:0]${chain}[__outv]`);
        videoMap = "[__outv]";
      }
    }

    if (audioPlan) {
      if ("copy" in audioPlan) {
        audioMap = `${audioPlan.copy}:a:0`;
      } else if ("graph" in audioPlan) {
        const ns = namespaceGraphPads(audioPlan.graph, audioPlan.output, "__a_");
        parts.push(ns.graph);
        audioMap = `[${ns.output}]`;
      } else {
        const idx = audioPlan.input ?? 0;
        const chain = audioPlan.filter || "anull";
        parts.push(`[${idx}:a:0]${chain}[__outa]`);
        audioMap = "[__outa]";
      }
    }

    args.push("-filter_complex", parts.join(";"));
    if (videoMap) args.push("-map", videoMap);
    if (audioMap) args.push("-map", audioMap);
  } else {
    if (videoPlan && !("graph" in videoPlan)) {
      const idx = "copy" in videoPlan ? videoPlan.copy : (videoPlan.input ?? 0);
      args.push("-map", `${idx}:v:0`);
      if ("filter" in videoPlan) {
        const chain = [videoPlan.filter, videoTail].filter(Boolean).join(",");
        if (chain && chain !== "null") {
          args.push("-vf", chain);
        }
      }
    }
    if (audioPlan && !("graph" in audioPlan)) {
      const idx = "copy" in audioPlan ? audioPlan.copy : (audioPlan.input ?? 0);
      args.push("-map", `${idx}:a:0`);
      if ("filter" in audioPlan && audioPlan.filter && audioPlan.filter !== "anull") {
        args.push("-af", audioPlan.filter);
      }
    }
  }

  if (videoPlan) {
    if ("copy" in videoPlan) {
      args.push("-c:v", "copy");
      if (copyVideoFrameLimit !== null) {
        args.push("-frames:v", String(copyVideoFrameLimit));
      }
    } else {
      args.push(
        "-sws_flags",
        "accurate_rnd+full_chroma_int",
        "-fps_mode",
        "passthrough",
        ...videoEncoderCliArgs(resolvedVideo!, videoSpec.pixelFormat)
      );
    }
  }

  if (audioPlan) {
    if ("copy" in audioPlan) {
      args.push("-c:a", "copy");
    } else {
      args.push("-c:a", resolvedAudioCodec!);
    }
  }

  if (copyOutputDurationSec !== null) {
    args.push("-t", String(copyOutputDurationSec));
  }
  if (opts.shortest) {
    args.push("-shortest");
  }
  if (
    opts.maxOutputBytes !== undefined &&
    Number.isFinite(opts.maxOutputBytes) &&
    opts.maxOutputBytes > 0
  ) {
    args.push("-fs", String(Math.floor(opts.maxOutputBytes) + 1));
  }
  args.push(...muxerOptionCliArgs(opts.muxerOptions), "-f", format, opts.outPath);

  await runFfmpeg(args, { signal });
}
