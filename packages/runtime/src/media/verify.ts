/**
 * Decode a whole stream with FFmpeg's strict error detection and keep nothing:
 * `ffmpeg -xerror -err_detect explode -i in -f null -`.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { runFfmpeg, throwIfAborted } from "./ffmpeg.js";
import type { MediaKind } from "./filter-graph.js";

function hasDecodedOutput(progressOutput: string, kind: MediaKind): boolean {
  if (kind === "video") {
    for (const match of progressOutput.matchAll(/^frame=\s*(\d+)/gm)) {
      if (Number(match[1]) > 0) return true;
    }
    return false;
  }
  for (const match of progressOutput.matchAll(/^out_time_us=\s*(-?\d+)/gm)) {
    if (Number(match[1]) > 0) return true;
  }
  return false;
}

/**
 * Decode every frame of `bytes`' first `kind` stream. `format` names the
 * demuxer (`wav`, `ogg`, `mp3`, `png_pipe`, `jpeg_pipe`, `webp_pipe`) instead
 * of probing for it. Throws when the stream is missing, any packet fails to
 * decode, or the stream decodes to nothing.
 */
export async function verifyDecodes(
  bytes: Uint8Array,
  opts: { kind: MediaKind; format?: string; signal?: AbortSignal }
): Promise<void> {
  const { signal } = opts;
  throwIfAborted(signal);
  if (bytes.length === 0) {
    throw new Error(`The ${opts.kind} stream decoded to nothing`);
  }

  const dir = await mkdtemp(path.join(tmpdir(), "nodetool-verify-"));
  try {
    const inputPath = path.join(dir, "input.bin");
    await writeFile(inputPath, bytes);
    const streamType = opts.kind === "audio" ? "a" : "v";
    const args: string[] = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-xerror",
      "-err_detect",
      "explode"
    ];
    if (opts.format) {
      args.push("-f", opts.format);
    }
    args.push("-i", inputPath, "-map", `0:${streamType}:0`, "-progress", "pipe:1", "-f", "null", "-");
    const { stdout } = await runFfmpeg(args, { signal, collectStdout: true });
    if (!hasDecodedOutput(stdout.toString("utf8"), opts.kind)) {
      throw new Error(`The ${opts.kind} stream decoded to nothing`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
