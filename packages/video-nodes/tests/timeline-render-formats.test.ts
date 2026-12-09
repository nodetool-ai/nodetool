/**
 * `RenderTimeline`'s format and alpha props (F13, T27): what reaches the frame
 * loop, what the mux is told, and the four things the node refuses.
 *
 * Every refusal is driven by an input that triggers it — an `mp4 + alpha`
 * request, a libav build with no `prores_ks`, an alpha request on a host with no
 * compositor — so none of these checks can pass by never firing (I12).
 * `compositeRender` and the media module are faked the same way
 * `timeline-composite.test.ts` fakes them: what is under test is the
 * orchestration, not the encode.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalWorkspace } from "@nodetool-ai/runtime";
import { fakeEncoders, mediaCalls, resetFakeMedia } from "./_fixtures/fake-media.js";

vi.mock("@nodetool-ai/runtime/media", async (importOriginal) =>
  (await import("./_fixtures/fake-media.js")).fakeMediaModule(await importOriginal())
);

const renderComposited = vi.fn();

vi.mock("../src/nodes/timeline/compositeRender.js", async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>;
  return {
    ...original,
    renderTimelineComposited: (opts: { outPath: string }) => {
      fsSync.writeFileSync(opts.outPath, Buffer.from("fake:composited"));
      return renderComposited(opts);
    }
  };
});

const { RenderTimelineNode } = await import("../src/nodes/timeline.js");
const { CompositorUnavailableError } = await import(
  "../src/nodes/timeline/compositeRender.js"
);

const VIDEO_TRACK = { id: "t-video", type: "video", index: 0, visible: true };
const AUDIO_TRACK = { id: "t-audio", type: "audio", index: 1, visible: true };

function sequence(overrides: Record<string, unknown> = {}) {
  return {
    id: "seq-1",
    name: "Test",
    width: 1280,
    height: 720,
    fps: 30,
    durationMs: 4000,
    tracks: [VIDEO_TRACK, AUDIO_TRACK],
    clips: [
      {
        id: "clip-v",
        trackId: "t-video",
        name: "Shot",
        startMs: 0,
        durationMs: 4000,
        mediaType: "video",
        status: "generated",
        currentAssetId: "asset-v"
      }
    ],
    transcript: [],
    ...overrides
  };
}

const audioClip = {
  id: "clip-a",
  trackId: "t-audio",
  name: "Music",
  startMs: 1000,
  durationMs: 3000,
  mediaType: "audio",
  status: "generated",
  currentAssetId: "asset-a"
};

let posted: Array<Record<string, unknown>> = [];
const scratchDirs: string[] = [];

function contextFor(seq: unknown) {
  const getTimelineSequence = vi.fn().mockResolvedValue(seq);
  let scratch: ReturnType<typeof createLocalWorkspace> | null = null;
  return {
    host: {
      db: { timelineSequences: { get: getTimelineSequence } },
      secrets: { setting: async (key: string) => process.env[key] ?? null },
      io: {
        files: () => {
          if (!scratch) {
            const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), "nodetool-test-scratch-"));
            scratchDirs.push(dir);
            scratch = createLocalWorkspace(dir);
          }
          return scratch;
        }
      }
    },
    getTimelineSequence,
    localPath: vi.fn(async () => null),
    resolveAssetBytes: vi
      .fn()
      .mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]) }),
    postMessage: (msg: Record<string, unknown>) => posted.push(msg),
    workflowId: "wf-1",
    signal: new AbortController().signal
  };
}

async function render(seq: unknown, props: Record<string, unknown> = {}) {
  const node = new RenderTimelineNode();
  Object.assign(node, {
    timeline: { type: "timeline", id: "seq-1" },
    __node_id: "node-1",
    ...props
  });
  return node.process(contextFor(seq) as never);
}

function logs(severity: string): string {
  return posted
    .filter((m) => m.type === "log_update" && m.severity === severity)
    .map((m) => String(m.content))
    .join(" ");
}

beforeEach(() => {
  resetFakeMedia();
  posted = [];
  fakeEncoders.names = ["libx264", "libx265", "libvpx-vp9", "prores_ks", "aac", "libopus"];
  renderComposited.mockReset();
  renderComposited.mockResolvedValue({
    totalFrames: 120,
    skippedClips: [],
    fontsUnavailable: []
  });
});

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    fsSync.rmSync(dir, { recursive: true, force: true });
  }
});

describe("RenderTimeline — refusals", () => {
  it("refuses mp4 with alpha before decoding anything", async () => {
    await expect(
      render(sequence(), { format: "mp4", alpha: true })
    ).rejects.toThrow(/no alpha channel[\s\S]*webm, mov, png_sequence/);
    expect(renderComposited).not.toHaveBeenCalled();
  });

  it("refuses a format the libav build has no encoder for", async () => {
    fakeEncoders.names = ["libx264", "aac"];
    await expect(render(sequence(), { format: "mov" })).rejects.toThrow(
      /no "prores_ks" encoder/
    );
    expect(renderComposited).not.toHaveBeenCalled();
  });

  it("renders mov once prores_ks is present — the same input, the other way", async () => {
    await expect(render(sequence(), { format: "mov" })).resolves.toBeDefined();
    expect(renderComposited).toHaveBeenCalledTimes(1);
  });

  it("accepts LGPL H.264 fallback encoders when libx264 is absent", async () => {
    fakeEncoders.names = ["h264_videotoolbox", "aac_at"];
    await expect(render(sequence(), { format: "mp4" })).resolves.toBeDefined();
    expect(renderComposited).toHaveBeenCalledTimes(1);

    renderComposited.mockClear();
    fakeEncoders.names = ["libopenh264", "aac_at"];
    await expect(render(sequence(), { format: "mp4" })).resolves.toBeDefined();
    expect(renderComposited).toHaveBeenCalledTimes(1);

    renderComposited.mockClear();
    fakeEncoders.names = ["libvpx-vp9", "libopus"];
    await expect(render(sequence(), { format: "mp4" })).rejects.toThrow(
      /no "libx264" encoder/
    );
    expect(renderComposited).not.toHaveBeenCalled();
  });

  it("refuses an unknown format and names the ones it has", async () => {
    await expect(render(sequence(), { format: "gif" })).rejects.toThrow(
      /Unknown render format "gif"/
    );
  });

  it("refuses to answer an alpha request with the opaque rough cut", async () => {
    renderComposited.mockRejectedValue(
      new CompositorUnavailableError(new Error("no adapter"))
    );
    await expect(
      render(sequence(), { format: "webm", alpha: true })
    ).rejects.toThrow(/rough-cut fallback only writes opaque MP4/);
    expect(mediaCalls.some((call) => call.fn === "concatSegments")).toBe(false);
  });
});

describe("RenderTimeline — format pass-through", () => {
  it("hands the resolved encoder arguments to the frame loop", async () => {
    await render(sequence(), { format: "webm", alpha: true });
    const opts = renderComposited.mock.calls[0][0];
    expect(opts.output).toMatchObject({
      format: "webm",
      alpha: true,
      encoderArgs: [
        "-c:v",
        "libvpx-vp9",
        "-pix_fmt",
        "yuva420p",
        "-vf",
        "scale=out_color_matrix=bt709:out_range=tv",
        "-colorspace",
        "bt709",
        "-color_primaries",
        "bt709",
        "-color_trc",
        "bt709"
      ]
    });
    expect(String(opts.outPath)).toMatch(/\.webm$/);
  });

  it("passes a codec override and a bitrate through to the encoder arguments", async () => {
    await render(sequence(), {
      format: "mp4",
      video_codec: "libx265",
      bitrate: 6_000_000
    });
    expect(renderComposited.mock.calls[0][0].output.encoderArgs).toEqual([
      "-c:v",
      "libx265",
      "-pix_fmt",
      "yuv420p",
      "-vf",
      "scale=out_color_matrix=bt709:out_range=tv",
      "-colorspace",
      "bt709",
      "-color_primaries",
      "bt709",
      "-color_trc",
      "bt709",
      "-b:v",
      "6000000"
    ]);
  });

  it("muxes a webm's audio as Opus, which is what the container carries", async () => {
    const seq = sequence();
    seq.clips.push(audioClip as never);
    await render(seq, { format: "webm" });
    const mux = mediaCalls.find((call) => call.fn === "muxAudioWithVideoCopy");
    expect(mux).toMatchObject({ codec: "libopus" });
    expect(mux && "outPath" in mux ? mux.outPath : "").toMatch(/mixed\.webm/);
  });

  it("forwards audio_sample_rate to muxAudioWithVideoCopy and refuses unsupported format/rate pairs", async () => {
    const seq = sequence();
    seq.clips.push(audioClip as never);
    await render(seq, { format: "mp4", audio_sample_rate: 96000 });
    const mux = mediaCalls.find((call) => call.fn === "muxAudioWithVideoCopy");
    expect(mux).toMatchObject({ codec: "aac", sampleRate: 96000 });

    await expect(
      render(seq, { format: "webm", audio_sample_rate: 96000 })
    ).rejects.toThrow(/sample rate/i);
  });

  it("reports the format and alpha it actually wrote", async () => {
    const out = await render(sequence(), { format: "mov", alpha: true });
    expect(out.output.format).toBe("mov");
    expect(out.output.metadata).toEqual({
      render_mode: "composited",
      format: "mov",
      alpha: true
    });
    expect(out.frames.data).toBeNull();
  });
});

describe("RenderTimeline — png_sequence", () => {
  it("puts the archive on the frames handle and leaves the video handle empty", async () => {
    const out = await render(sequence(), {
      format: "png_sequence",
      alpha: true
    });
    expect(out.output.data).toBeNull();
    expect(out.output.uri).toBe("");
    expect(out.frames.type).toBe("document");
    expect(typeof out.frames.data).toBe("string");
    expect(out.frames.metadata).toMatchObject({
      format: "png_sequence",
      alpha: true,
      content_type: "application/zip"
    });
  });

  it("says the audio was not mixed rather than dropping it silently", async () => {
    const seq = sequence();
    seq.clips.push(audioClip as never);
    await render(seq, { format: "png_sequence" });
    expect(logs("warning")).toMatch(/PNG sequence carries no audio/);
    expect(mediaCalls.some((call) => call.fn === "openFilterComplex")).toBe(false);
  });
});

describe("RenderTimeline — wav audio export", () => {
  it("skips video compositing, encodes WAV with bit depth and sample rate, and populates the audio handle", async () => {
    fakeEncoders.names = ["libx264", "aac", "pcm_s16le", "pcm_s24le", "pcm_f32le"];
    const seq = sequence();
    seq.clips.push(audioClip as never);
    const out = await render(seq, {
      format: "wav",
      audio_bit_depth: 32,
      audio_sample_rate: 192000
    });
    expect(renderComposited).not.toHaveBeenCalled();
    expect(mediaCalls.some((call) => call.fn === "muxAudioWithVideoCopy")).toBe(false);
    const encodeCall = mediaCalls.find((call) => call.fn === "encodeAudioToFile");
    expect(encodeCall).toMatchObject({ codec: "pcm_f32le", sampleRate: 192000 });
    expect(out.output.data).toBeNull();
    expect(out.output.uri).toBe("");
    expect(out.audio.type).toBe("audio");
    expect(typeof out.audio.data).toBe("string");
    expect(out.audio.metadata).toMatchObject({
      render_mode: "audio",
      format: "wav",
      audio_bit_depth: 32,
      audio_sample_rate: 192000,
      audio_codec: "pcm_f32le",
      content_type: "audio/wav"
    });
  });

  it("refuses WAV with include_audio disabled or unsupported bit depth", async () => {
    fakeEncoders.names = ["pcm_s16le", "pcm_s24le", "pcm_f32le"];
    const seq = sequence();
    seq.clips.push(audioClip as never);
    await expect(
      render(seq, { format: "wav", include_audio: false })
    ).rejects.toThrow(/include_audio/i);
    await expect(
      render(seq, { format: "wav", audio_bit_depth: 8 })
    ).rejects.toThrow(/bit depth/i);
  });
});
