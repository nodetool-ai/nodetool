/**
 * Video frames as PNG files via the `ffmpeg` CLI (`image2pipe -vcodec png`).
 */

import {
  abortError,
  hasStreamKind,
  probeVideoInput,
  spawnFfmpeg,
  throwIfAborted
} from "./ffmpeg.js";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Incremental self-framing parser for concatenated PNG files on `image2pipe`. */
export class PngStreamParser {
  private parts: Buffer[] = [];
  private totalBytes = 0;
  private state: "sig" | "chunk-header" | "chunk-body" = "sig";
  private headerScratch = Buffer.alloc(8);
  private headerFilled = 0;
  private bodyRemaining = 0;
  private isIend = false;

  push(chunk: Buffer): Uint8Array[] {
    if (chunk.length === 0) return [];
    const images: Uint8Array[] = [];
    let offset = 0;
    let sliceStart = 0;

    while (offset < chunk.length) {
      if (this.state === "sig") {
        const take = Math.min(8 - this.headerFilled, chunk.length - offset);
        chunk.copy(this.headerScratch, this.headerFilled, offset, offset + take);
        this.headerFilled += take;
        offset += take;
        if (this.headerFilled === 8) {
          if (!this.headerScratch.equals(PNG_SIG)) {
            throw new Error("Unexpected non-PNG bytes in ffmpeg image2pipe output");
          }
          this.state = "chunk-header";
          this.headerFilled = 0;
        }
      } else if (this.state === "chunk-header") {
        const take = Math.min(8 - this.headerFilled, chunk.length - offset);
        chunk.copy(this.headerScratch, this.headerFilled, offset, offset + take);
        this.headerFilled += take;
        offset += take;
        if (this.headerFilled === 8) {
          const length = this.headerScratch.readUInt32BE(0);
          const type = this.headerScratch.subarray(4, 8).toString("ascii");
          this.isIend = type === "IEND";
          this.bodyRemaining = length + 4;
          this.headerFilled = 0;
          this.state = "chunk-body";
        }
      } else {
        const take = Math.min(this.bodyRemaining, chunk.length - offset);
        this.bodyRemaining -= take;
        offset += take;
        if (this.bodyRemaining === 0) {
          if (this.isIend) {
            const tailLen = offset - sliceStart;
            const png = new Uint8Array(this.totalBytes + tailLen);
            let pos = 0;
            for (const part of this.parts) {
              png.set(part, pos);
              pos += part.byteLength;
            }
            if (tailLen > 0) {
              png.set(chunk.subarray(sliceStart, offset), pos);
            }
            images.push(png);
            this.parts = [];
            this.totalBytes = 0;
            this.state = "sig";
            this.headerFilled = 0;
            this.isIend = false;
            sliceStart = offset;
          } else {
            this.state = "chunk-header";
            this.headerFilled = 0;
          }
        }
      }
    }

    if (offset > sliceStart) {
      const slice = Buffer.from(chunk.subarray(sliceStart, offset));
      this.parts.push(slice);
      this.totalBytes += slice.length;
    }

    return images;
  }
}

/**
 * PNG bytes of every frame `filter` passes, in order. Frames are RGB, or RGBA
 * with `alpha`. `seekSec` starts at the frame shown at that time; `limit` stops
 * after that many. Yields nothing when the file has no video stream.
 */
export async function* pngFrames(opts: {
  filePath: string;
  filter?: string;
  seekSec?: number;
  limit?: number;
  alpha?: boolean;
  signal?: AbortSignal;
}): AsyncGenerator<Uint8Array> {
  const { signal } = opts;
  throwIfAborted(signal);
  let inputDecoder: string | null = null;
  if (opts.alpha) {
    const video = await probeVideoInput(opts.filePath, signal);
    if (!video.hasVideo) {
      return;
    }
    inputDecoder = video.inputDecoder;
  } else if (!(await hasStreamKind(opts.filePath, "video", signal))) {
    return;
  }

  const seekSec = opts.seekSec && opts.seekSec > 0 ? opts.seekSec : 0;
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  if (limit <= 0) {
    return;
  }

  const args: string[] = ["-hide_banner", "-loglevel", "error"];
  if (seekSec > 0) {
    args.push("-ss", String(seekSec));
  }
  if (inputDecoder) {
    args.push("-c:v", inputDecoder);
  }
  args.push("-i", opts.filePath, "-map", "0:v:0", "-fps_mode", "passthrough");
  if (opts.filter) {
    args.push("-vf", opts.filter);
  }
  args.push("-pix_fmt", opts.alpha ? "rgba" : "rgb24");
  if (Number.isFinite(limit)) {
    args.push("-frames:v", String(limit));
  }
  args.push("-f", "image2pipe", "-vcodec", "png", "pipe:1");

  const proc = spawnFfmpeg(args, { stdin: "ignore", stdout: "pipe", signal });
  const parser = new PngStreamParser();
  let count = 0;
  let finished = false;
  try {
    const stdout = proc.child.stdout;
    if (stdout) {
      for await (const chunk of stdout as AsyncIterable<Buffer>) {
        if (signal?.aborted) throw abortError(signal);
        for (const png of parser.push(chunk)) {
          if (count >= limit) break;
          yield png;
          count += 1;
          if (count >= limit) break;
        }
        if (count >= limit) break;
      }
    }
    finished = count < limit;
    if (!finished) {
      proc.killForClose();
      await proc.exited;
      finished = true;
    } else {
      await proc.done;
    }
  } finally {
    if (!finished) {
      proc.killForClose();
      await proc.exited;
    }
  }
}

/**
 * The last frame of `filePath` as PNG, or null when it has no picture.
 * Decodes only the last `tailSec` seconds.
 */
export async function lastFramePng(opts: {
  filePath: string;
  durationSec: number | null;
  alpha?: boolean;
  tailSec?: number;
  signal?: AbortSignal;
}): Promise<Uint8Array | null> {
  const { signal } = opts;
  throwIfAborted(signal);
  const seekSec = Math.max(0, (opts.durationSec ?? 0) - (opts.tailSec ?? 1));
  let last: Uint8Array | null = null;
  for await (const png of pngFrames({
    filePath: opts.filePath,
    seekSec,
    alpha: opts.alpha,
    signal
  })) {
    last = png;
  }
  return last;
}
