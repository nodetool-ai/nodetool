/**
 * libavfilter graphs over media files via the `ffmpeg` CLI. The graph strings
 * are the standard `-vf`, `-af`, and `-filter_complex` expressions.
 *
 * `run.frames()` also carries an internal descriptor so `muxAudioWithVideoCopy`
 * and `encodeAudioToFile` can execute the filter graph and mux/encode in a
 * single `ffmpeg` process without copying frames through JavaScript.
 */

import {
  abortError,
  hasStreamKind,
  spawnFfmpeg,
  throwIfAborted,
  type SpawnedFfmpeg
} from "./ffmpeg.js";

export type MediaKind = "audio" | "video";

export interface Rational {
  num: number;
  den: number;
}

/** Pure-TypeScript decoded frame interface yielded by {@link FilterRun.frames}. */
export interface MediaFrame {
  width: number;
  height: number;
  sampleRate: number;
  nbChannels: number;
  /** Alias for `nbChannels`, read by audio collectors. */
  channels: number;
  nbSamples: number;
  format: string | number;
  pts?: bigint;
  timeBase?: Rational;
  toBuffer(): Buffer;
  getMetadata(): { getAll(): Record<string, string> };
  free(): void;
}

/** Filtered frames from an open graph. */
export interface FilterRun {
  frames(): AsyncGenerator<MediaFrame>;
  /** Output frame rate when known, or null. */
  frameRate(): Rational | null;
  /** Stop the run and terminate any running `ffmpeg` child process. */
  close(): Promise<void>;
}

/** One input of a filter_complex graph: a file stream bound to a link label. */
export interface FilterComplexInput {
  filePath: string;
  kind: MediaKind;
  /** The graph's link label without brackets, e.g. `1:a`. */
  label: string;
}

export const FILTER_RUN_DESCRIPTOR = Symbol.for("nodetool.media.filterRunDescriptor");

export type FilterRunDescriptor =
  | {
      type: "simple";
      filePath: string;
      kind: MediaKind;
      filter: string;
      seekSec: number;
      signal?: AbortSignal;
    }
  | {
      type: "complex";
      inputs: FilterComplexInput[];
      graph: string;
      output: string;
      outputKind: MediaKind;
      signal?: AbortSignal;
    };

type DescribedFrameGenerator = AsyncGenerator<MediaFrame> & {
  [FILTER_RUN_DESCRIPTOR]?: FilterRunDescriptor;
};

/** Extract the FFmpeg filter-graph descriptor attached to a `run.frames()` generator. */
export function getFilterRunDescriptor(
  iterable: AsyncIterable<MediaFrame>
): FilterRunDescriptor | null {
  if (iterable && typeof iterable === "object" && FILTER_RUN_DESCRIPTOR in iterable) {
    const desc = (iterable as DescribedFrameGenerator)[FILTER_RUN_DESCRIPTOR];
    return desc ?? null;
  }
  return null;
}

/**
 * Rewrite input pad labels in `graph` so each `input.label` maps to its actual
 * FFmpeg `-i` stream specifier `[<index + offset>:<a|v>:0]` in a single pass.
 */
export function rewriteComplexGraphLabels(
  graph: string,
  inputs: readonly FilterComplexInput[],
  inputIndexOffset = 0
): string {
  const map = new Map<string, string>();
  inputs.forEach((input, index) => {
    const streamType = input.kind === "audio" ? "a" : "v";
    map.set(input.label, `${index + inputIndexOffset}:${streamType}:0`);
  });
  return graph.replace(/\[([^[\]]+)\]/g, (match, label: string) => {
    const mapped = map.get(label);
    return mapped ? `[${mapped}]` : match;
  });
}

function buildInputAndFilterArgs(descriptor: FilterRunDescriptor): string[] {
  if (descriptor.type === "simple") {
    const args: string[] = [];
    if (descriptor.seekSec > 0) {
      args.push("-ss", String(descriptor.seekSec));
    }
    const streamType = descriptor.kind === "audio" ? "a" : "v";
    args.push("-i", descriptor.filePath, "-map", `0:${streamType}:0`);
    if (descriptor.filter) {
      args.push(descriptor.kind === "audio" ? "-af" : "-vf", descriptor.filter);
    }
    return args;
  }
  const args: string[] = [];
  for (const input of descriptor.inputs) {
    args.push("-i", input.filePath);
  }
  const rewritten = rewriteComplexGraphLabels(descriptor.graph, descriptor.inputs, 0);
  args.push("-filter_complex", rewritten, "-map", `[${descriptor.output}]`);
  return args;
}

function outputKindOf(descriptor: FilterRunDescriptor): MediaKind {
  return descriptor.type === "simple" ? descriptor.kind : descriptor.outputKind;
}

function filterExpressionOf(descriptor: FilterRunDescriptor): string {
  return descriptor.type === "simple" ? descriptor.filter : descriptor.graph;
}

const PAM_ENDHDR = Buffer.from("ENDHDR\n", "ascii");

interface PamFrame {
  width: number;
  height: number;
  rgba: Buffer;
}

interface InProgressPamFrame {
  width: number;
  height: number;
  rgba: Buffer;
  filled: number;
}

/** Incremental parser for uncompressed PAM (`P7 ... ENDHDR\n<pixels>`) frames. */
export class PamStreamParser {
  private headerBuf: Buffer = Buffer.alloc(0);
  private current: InProgressPamFrame | null = null;

  push(chunk: Buffer): PamFrame[] {
    if (chunk.length === 0) return [];
    const frames: PamFrame[] = [];
    let data = chunk;
    let offset = 0;

    while (offset < data.length) {
      if (this.current) {
        const remaining = this.current.rgba.length - this.current.filled;
        const take = Math.min(remaining, data.length - offset);
        data.copy(this.current.rgba, this.current.filled, offset, offset + take);
        this.current.filled += take;
        offset += take;
        if (this.current.filled === this.current.rgba.length) {
          frames.push({
            width: this.current.width,
            height: this.current.height,
            rgba: this.current.rgba
          });
          this.current = null;
        }
        continue;
      }

      if (this.headerBuf.length > 0) {
        data = Buffer.concat([this.headerBuf, data.subarray(offset)]);
        this.headerBuf = Buffer.alloc(0);
        offset = 0;
      }

      const endIdx = data.indexOf(PAM_ENDHDR, offset);
      if (endIdx < 0) {
        this.headerBuf = Buffer.from(data.subarray(offset));
        break;
      }

      const headerStr = data.subarray(offset, endIdx).toString("ascii");
      offset = endIdx + PAM_ENDHDR.length;
      let width = 0;
      let height = 0;
      let depth = 0;
      for (const line of headerStr.split(/\r?\n/)) {
        if (line.startsWith("WIDTH ")) width = Number.parseInt(line.slice(6), 10);
        else if (line.startsWith("HEIGHT ")) height = Number.parseInt(line.slice(7), 10);
        else if (line.startsWith("DEPTH ")) depth = Number.parseInt(line.slice(6), 10);
      }
      if (!(width > 0 && height > 0 && depth > 0)) {
        throw new Error(`Invalid PAM header from ffmpeg: ${headerStr}`);
      }
      const payloadBytes = width * height * depth;
      this.current = {
        width,
        height,
        rgba: Buffer.allocUnsafe(payloadBytes),
        filled: 0
      };
    }
    return frames;
  }
}

/** Incremental parser for streaming `ffmpeg -f wav -acodec pcm_f32le pipe:1`. */
class FloatWavStreamParser {
  private buf: Buffer = Buffer.alloc(0);
  private headerParsed = false;
  sampleRate = 0;
  channels = 0;

  push(chunk: Buffer): Buffer[] {
    if (chunk.length === 0) return [];
    this.buf = this.buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buf, chunk]);

    if (!this.headerParsed) {
      if (this.buf.length < 12) return [];
      const riff = this.buf.subarray(0, 4).toString("ascii");
      const wave = this.buf.subarray(8, 12).toString("ascii");
      if (riff !== "RIFF" || wave !== "WAVE") {
        throw new Error(`Expected WAV stream from ffmpeg, got ${riff}/${wave}`);
      }
      let offset = 12;
      while (offset + 8 <= this.buf.length) {
        const id = this.buf.subarray(offset, offset + 4).toString("ascii");
        const size = this.buf.readUInt32LE(offset + 4);
        if (id === "data") {
          if (!(this.sampleRate > 0 && this.channels > 0)) {
            throw new Error("WAV stream from ffmpeg had data chunk before fmt chunk");
          }
          this.headerParsed = true;
          this.buf =
            offset + 8 < this.buf.length
              ? Buffer.from(this.buf.subarray(offset + 8))
              : Buffer.alloc(0);
          break;
        }
        const padded = 8 + size + (size & 1);
        if (offset + padded > this.buf.length) {
          // Wait for more bytes before parsing this chunk.
          return [];
        }
        if (id === "fmt " && size >= 16) {
          this.channels = this.buf.readUInt16LE(offset + 10);
          this.sampleRate = this.buf.readUInt32LE(offset + 12);
        }
        offset += padded;
      }
      if (!this.headerParsed) return [];
    }

    const frameBytes = this.channels * 4;
    if (frameBytes <= 0 || this.buf.length < frameBytes) return [];
    const usable = this.buf.length - (this.buf.length % frameBytes);
    const out = Buffer.from(this.buf.subarray(0, usable));
    this.buf = usable < this.buf.length ? Buffer.from(this.buf.subarray(usable)) : Buffer.alloc(0);
    return [out];
  }
}

async function* streamCropdetectFrames(
  descriptor: FilterRunDescriptor,
  setProc: (proc: SpawnedFfmpeg | null) => void,
  signal: AbortSignal | undefined
): AsyncGenerator<MediaFrame> {
  const args = [
    "-hide_banner",
    "-loglevel",
    "info",
    ...buildInputAndFilterArgs(descriptor),
    "-f",
    "null",
    "-"
  ];
  const proc = spawnFfmpeg(args, { stdin: "ignore", stdout: "ignore", signal });
  setProc(proc);
  let finished = false;
  try {
    let pending = "";
    const stderrStream = proc.child.stderr;
    if (stderrStream) {
      for await (const raw of stderrStream as AsyncIterable<Buffer>) {
        if (signal?.aborted) throw abortError(signal);
        pending += raw.toString("utf8");
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? "";
        for (const line of lines) {
          const match = /\bcrop=(\d+):(\d+):(\d+):(\d+)\b/.exec(line);
          if (!match) continue;
          const [, w, h, x, y] = match;
          const meta: Record<string, string> = {
            "lavfi.cropdetect.w": w!,
            "lavfi.cropdetect.h": h!,
            "lavfi.cropdetect.x": x!,
            "lavfi.cropdetect.y": y!
          };
          yield {
            width: Number.parseInt(w!, 10),
            height: Number.parseInt(h!, 10),
            sampleRate: 0,
            nbChannels: 0,
            channels: 0,
            nbSamples: 0,
            format: "rgba",
            toBuffer: () => Buffer.alloc(0),
            getMetadata: () => ({ getAll: () => ({ ...meta }) }),
            free: () => {}
          };
        }
      }
      if (pending) {
        const match = /\bcrop=(\d+):(\d+):(\d+):(\d+)\b/.exec(pending);
        if (match) {
          const [, w, h, x, y] = match;
          const meta: Record<string, string> = {
            "lavfi.cropdetect.w": w!,
            "lavfi.cropdetect.h": h!,
            "lavfi.cropdetect.x": x!,
            "lavfi.cropdetect.y": y!
          };
          yield {
            width: Number.parseInt(w!, 10),
            height: Number.parseInt(h!, 10),
            sampleRate: 0,
            nbChannels: 0,
            channels: 0,
            nbSamples: 0,
            format: "rgba",
            toBuffer: () => Buffer.alloc(0),
            getMetadata: () => ({ getAll: () => ({ ...meta }) }),
            free: () => {}
          };
        }
      }
    }
    finished = true;
    await proc.done;
  } finally {
    if (!finished) {
      proc.killForClose();
      await proc.exited;
    }
    setProc(null);
  }
}

async function* streamVideoPamFrames(
  descriptor: FilterRunDescriptor,
  setProc: (proc: SpawnedFfmpeg | null) => void,
  signal: AbortSignal | undefined
): AsyncGenerator<MediaFrame> {
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    ...buildInputAndFilterArgs(descriptor),
    "-fps_mode",
    "passthrough",
    "-pix_fmt",
    "rgba",
    "-f",
    "image2pipe",
    "-vcodec",
    "pam",
    "pipe:1"
  ];
  const proc = spawnFfmpeg(args, { stdin: "ignore", stdout: "pipe", signal });
  setProc(proc);
  let finished = false;
  try {
    const parser = new PamStreamParser();
    const stdout = proc.child.stdout;
    if (stdout) {
      for await (const chunk of stdout as AsyncIterable<Buffer>) {
        if (signal?.aborted) throw abortError(signal);
        for (const frame of parser.push(chunk)) {
          yield {
            width: frame.width,
            height: frame.height,
            sampleRate: 0,
            nbChannels: 0,
            channels: 0,
            nbSamples: 0,
            format: "rgba",
            toBuffer: () => frame.rgba,
            getMetadata: () => ({ getAll: () => ({}) }),
            free: () => {}
          };
        }
      }
    }
    finished = true;
    await proc.done;
  } finally {
    if (!finished) {
      proc.killForClose();
      await proc.exited;
    }
    setProc(null);
  }
}

async function* streamAudioFloatFrames(
  descriptor: FilterRunDescriptor,
  setProc: (proc: SpawnedFfmpeg | null) => void,
  signal: AbortSignal | undefined
): AsyncGenerator<MediaFrame> {
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    ...buildInputAndFilterArgs(descriptor),
    "-f",
    "wav",
    "-acodec",
    "pcm_f32le",
    "pipe:1"
  ];
  const proc = spawnFfmpeg(args, { stdin: "ignore", stdout: "pipe", signal });
  setProc(proc);
  let finished = false;
  try {
    const parser = new FloatWavStreamParser();
    const stdout = proc.child.stdout;
    let sampleCursor = 0;
    if (stdout) {
      for await (const chunk of stdout as AsyncIterable<Buffer>) {
        if (signal?.aborted) throw abortError(signal);
        for (const pcm of parser.push(chunk)) {
          const channels = parser.channels;
          const sampleRate = parser.sampleRate;
          const nbSamples = pcm.byteLength / (channels * 4);
          const pts = BigInt(sampleCursor);
          sampleCursor += nbSamples;
          yield {
            width: 0,
            height: 0,
            sampleRate,
            nbChannels: channels,
            channels,
            nbSamples,
            format: "flt",
            pts,
            timeBase: { num: 1, den: sampleRate },
            toBuffer: () => pcm,
            getMetadata: () => ({ getAll: () => ({}) }),
            free: () => {}
          };
        }
      }
    }
    finished = true;
    await proc.done;
  } finally {
    if (!finished) {
      proc.killForClose();
      await proc.exited;
    }
    setProc(null);
  }
}

function createFilterRun(
  descriptor: FilterRunDescriptor,
  signal: AbortSignal | undefined
): FilterRun {
  let active: DescribedFrameGenerator | null = null;
  let activeProc: SpawnedFfmpeg | null = null;
  let closed = false;

  const setProc = (proc: SpawnedFfmpeg | null): void => {
    activeProc = proc;
    if (closed && proc) {
      proc.killForClose();
    }
  };

  async function* runFrames(): AsyncGenerator<MediaFrame> {
    if (closed) return;
    throwIfAborted(signal);
    const kind = outputKindOf(descriptor);
    if (kind === "video") {
      if (/\bcropdetect\b/.test(filterExpressionOf(descriptor))) {
        yield* streamCropdetectFrames(descriptor, setProc, signal);
      } else {
        yield* streamVideoPamFrames(descriptor, setProc, signal);
      }
    } else {
      yield* streamAudioFloatFrames(descriptor, setProc, signal);
    }
  }

  return {
    frames(): AsyncGenerator<MediaFrame> {
      if (active) throw new Error("A filter run can be iterated once");
      const gen: DescribedFrameGenerator = runFrames();
      gen[FILTER_RUN_DESCRIPTOR] = descriptor;
      active = gen;
      return gen;
    },
    frameRate(): Rational | null {
      return null;
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      if (activeProc) {
        activeProc.killForClose();
      }
      if (active) {
        await active.return(undefined);
      }
    }
  };
}

/**
 * Run `filter` (a `-vf` or `-af` chain) over the first `kind` stream of
 * `filePath`. Returns `null` when the file has no such stream.
 */
export async function openFilterGraph(opts: {
  filePath: string;
  kind: MediaKind;
  filter: string;
  seekSec?: number;
  signal?: AbortSignal;
}): Promise<FilterRun | null> {
  throwIfAborted(opts.signal);
  if (!(await hasStreamKind(opts.filePath, opts.kind, opts.signal))) {
    return null;
  }
  const seekSec = opts.seekSec && opts.seekSec > 0 ? opts.seekSec : 0;
  return createFilterRun(
    {
      type: "simple",
      filePath: opts.filePath,
      kind: opts.kind,
      filter: opts.filter,
      seekSec,
      signal: opts.signal
    },
    opts.signal
  );
}

/**
 * Run a `-filter_complex` graph with one output. Every input is a file stream
 * the graph names by label, as `[1:a]` names the second input; a file may
 * appear more than once under different labels. Throws when an input has no
 * stream of its kind.
 */
export async function openFilterComplex(opts: {
  inputs: FilterComplexInput[];
  graph: string;
  /** The output link label without brackets, e.g. `aout`. */
  output: string;
  outputKind: MediaKind;
  signal?: AbortSignal;
}): Promise<FilterRun> {
  throwIfAborted(opts.signal);
  for (const input of opts.inputs) {
    if (!(await hasStreamKind(input.filePath, input.kind, opts.signal))) {
      throw new Error(`${input.filePath} has no ${input.kind} stream for [${input.label}]`);
    }
  }
  return createFilterRun(
    {
      type: "complex",
      inputs: opts.inputs,
      graph: opts.graph,
      output: opts.output,
      outputKind: opts.outputKind,
      signal: opts.signal
    },
    opts.signal
  );
}
