/**
 * RenderTimeline's two render paths: the composited one (the GPU compositor
 * the editor uses) and the rough-cut fallback taken when no GPU device can be
 * acquired. `compositeRender` is mocked so the orchestration around it — what
 * gets rendered, what audio is mixed, what the fallback does — is what's under
 * test; the media module is faked the same way as `timeline-nodes.test.ts`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { createLocalWorkspace } from "@nodetool-ai/runtime";
import {
  concatCall,
  mediaCalls,
  resetFakeMedia
} from "./_fixtures/fake-media.js";

vi.mock("@nodetool-ai/runtime/media", async (importOriginal) =>
  (await import("./_fixtures/fake-media.js")).fakeMediaModule(await importOriginal())
);

const renderComposited = vi.fn();
const renderBrowser = vi.fn();

vi.mock("../src/nodes/timeline/browserRender.js", async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>;
  return {
    ...original,
    renderTimelineInBrowser: (opts: { outPath: string }) => {
      fsSync.writeFileSync(opts.outPath, Buffer.from("fake:browser"));
      return renderBrowser(opts);
    }
  };
});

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
    clips: [],
    transcript: [],
    ...overrides
  };
}

function videoClip(overrides: Record<string, unknown> = {}) {
  return {
    id: "clip-v",
    trackId: "t-video",
    name: "Shot",
    startMs: 0,
    durationMs: 4000,
    mediaType: "video",
    status: "generated",
    currentAssetId: "asset-v",
    ...overrides
  };
}

function audioClip(overrides: Record<string, unknown> = {}) {
  return {
    id: "clip-a",
    trackId: "t-audio",
    name: "Music",
    startMs: 1000,
    durationMs: 3000,
    mediaType: "audio",
    status: "generated",
    currentAssetId: "asset-a",
    ...overrides
  };
}

let posted: Array<Record<string, unknown>> = [];
const scratchDirs: string[] = [];

function contextFor(seq: unknown, settings: Record<string, string | null> = {}) {
  const getTimelineSequence = vi.fn().mockResolvedValue(seq);
  let scratch: ReturnType<typeof createLocalWorkspace> | null = null;
  return {
    host: {
      db: { timelineSequences: { get: getTimelineSequence } },
      secrets: {
        setting: async (key: string) =>
          key in settings ? settings[key] : (process.env[key] ?? null)
      },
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

async function render(
  seq: unknown,
  props: Record<string, unknown> = {},
  settings: Record<string, string | null> = {}
) {
  const node = new RenderTimelineNode();
  Object.assign(node, {
    timeline: { type: "timeline", id: "seq-1" },
    __node_id: "node-1",
    ...props
  });
  return node.process(contextFor(seq, settings) as never);
}

/** Log lines the node posted, joined for substring assertions. */
function logs(severity: string): string {
  return posted
    .filter((m) => m.type === "log_update" && m.severity === severity)
    .map((m) => String(m.content))
    .join(" ");
}

/** The mix graphs the render asked for. */
function mixGraphs(): string[] {
  return mediaCalls.flatMap((call) => (call.fn === "openFilterComplex" ? [call.graph] : []));
}

beforeEach(() => {
  resetFakeMedia();
  posted = [];
  renderComposited.mockReset();
  renderComposited.mockResolvedValue({
    totalFrames: 120,
    skippedClips: [],
    fontsUnavailable: []
  });
  renderBrowser.mockReset();
  renderBrowser.mockResolvedValue({
    frames: 120,
    browser: "Chromium",
    backend: "webgpu",
    adapter: "Mock GPU",
    webgpuUnusable: null,
    encoding: { kind: "video", codec: "avc1", container: "mp4" },
    transcoded: false,
    fontsUnavailable: [],
    convertedSources: 0,
    degradedBakes: 0
  });
});

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    fsSync.rmSync(dir, { recursive: true, force: true });
  }
});

describe("RenderTimeline — composited path", () => {
  it("composites the whole sequence at its resolution and rate", async () => {
    await render(sequence({ clips: [videoClip()] }));

    expect(renderComposited).toHaveBeenCalledTimes(1);
    const opts = renderComposited.mock.calls[0][0];
    expect(opts).toMatchObject({
      width: 1280,
      height: 720,
      fps: 30,
      durationMs: 4000
    });
    // No segment-per-clip encode: the rough cut is not involved.
    expect(concatCall()).toBeUndefined();
  });

  it("reports which path produced the bytes", async () => {
    const out = await render(sequence({ clips: [videoClip()] }));
    expect(out.output.metadata).toEqual({
      render_mode: "composited",
      format: "mp4",
      alpha: false
    });
  });

  it("passes the run's abort signal down to the frame loop", async () => {
    await render(sequence({ clips: [videoClip()] }));
    expect(renderComposited.mock.calls[0][0].signal).toBeInstanceOf(
      AbortSignal
    );
  });

  it("posts node_progress at most four times a second, last frame included", () => {
    const node = new RenderTimelineNode();
    Object.assign(node, { __node_id: "node-1" });
    const context = contextFor(null);
    const report = (
      node as unknown as {
        progressReporter: (
          c: unknown
        ) => (frame: number, total: number) => void;
      }
    ).progressReporter(context);

    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000);
    report(1, 4);
    now.mockReturnValue(1_100);
    report(2, 4);
    now.mockReturnValue(1_150);
    report(3, 4);
    now.mockReturnValue(1_160);
    report(4, 4);
    now.mockRestore();

    const progress = posted.filter((m) => m.type === "node_progress");
    // Frames 2 and 3 fall inside the 250 ms window; the final frame always posts.
    expect(progress.map((m) => m.progress)).toEqual([1, 4]);
    expect(progress[1]).toMatchObject({ node_id: "node-1", total: 4 });
  });

  it("renders a text-only timeline, which has no clip media at all", async () => {
    const seq = sequence({
      clips: [
        videoClip({
          id: "clip-t",
          mediaType: "text",
          currentAssetId: null,
          textStyle: { text: "Hello", fontSizePx: 64, color: "#fff" }
        })
      ]
    });
    await expect(render(seq)).resolves.toBeDefined();
    expect(renderComposited).toHaveBeenCalledTimes(1);
  });

  it("mixes audio-track clips only and leaves embedded video audio out", async () => {
    await render(
      sequence({
        clips: [
          videoClip(),
          audioClip({ id: "clip-a1" }),
          audioClip({ id: "clip-a2", startMs: 500 })
        ]
      })
    );

    const mix = mixGraphs().find((a) => a.includes("amix"));
    expect(mix).toBeDefined();
    // Only the two audio-track clips are mixed, not the video clip's embedded
    // audio and no `[0:a]` — the composited base video is silent.
    expect(mix).toContain("amix=inputs=2");
    expect(mix).not.toContain("[0:a]");
    // The mix is muxed beside the composited picture, which bounds its length.
    expect(mediaCalls.some((call) => call.fn === "muxAudioWithVideoCopy")).toBe(true);
  });

  it("leaves a video clip's audio out when it was extracted onto an audio track", async () => {
    const seq = sequence({
      clips: [
        videoClip({ linkId: "link-1" }),
        audioClip({ linkId: "link-1", trackId: "t-audio" })
      ]
    });
    await render(seq);

    const mix = mixGraphs().find((a) => a.includes("apad"));
    expect(mix).toBeDefined();
    // One source only: the extracted audio clip.
    expect(mix).not.toContain("amix");
  });

  it("skips audio entirely when include_audio is off", async () => {
    await render(sequence({ clips: [videoClip(), audioClip()] }), {
      include_audio: false
    });
    expect(mixGraphs().some((a) => a.includes("amix"))).toBe(false);
  });

  it("renders a timeline whose only picture is an overlay clip", async () => {
    const seq = sequence({
      clips: [videoClip({ id: "clip-o", mediaType: "overlay" })]
    });
    await expect(render(seq)).resolves.toBeDefined();
    expect(renderComposited).toHaveBeenCalledTimes(1);
  });

  it("renders a timeline whose only picture is a freshly baked 3D clip", async () => {
    const { computeModel3DBakeHash } = await import("@nodetool-ai/timeline");
    const clip = videoClip({
      id: "clip-3d",
      mediaType: "model3d",
      model3dStyle: {
        camera: { mode: "orbit", azimuthDeg: 0, elevationDeg: 0, fovDeg: 40, zoom: 1 },
        animation: { loop: true, speed: 1 },
        lighting: "studio",
        lightIntensity: 1,
        background: { transparent: true }
      }
    });
    const seq = sequence({ clips: [clip] });
    clip.model3dStyle = {
      ...(clip.model3dStyle as object),
      bake: {
        assetId: "asset-bake",
        dependencyHash: computeModel3DBakeHash(clip as never, seq as never)
      }
    };
    await expect(render(seq)).resolves.toBeDefined();
    expect(renderComposited).toHaveBeenCalledTimes(1);
  });

  it("routes a live 3D-only timeline to browser rendering instead of rejecting before selection (AF15)", async () => {
    const clip = videoClip({
      id: "clip-3d-live",
      mediaType: "model3d",
      currentAssetId: "asset-3d",
      model3dStyle: {
        camera: { mode: "orbit", azimuthDeg: 0, elevationDeg: 0, fovDeg: 40, zoom: 1 },
        animation: { loop: true, speed: 1 },
        lighting: "studio",
        lightIntensity: 1,
        background: { transparent: true }
      }
    });
    const out = await render(
      sequence({ clips: [clip] }),
      {},
      { NODETOOL_TIMELINE_RENDERER: "browser" }
    );
    expect(renderBrowser).toHaveBeenCalledTimes(1);
    expect(renderComposited).not.toHaveBeenCalled();
    expect(out.output.metadata).toMatchObject({ render_mode: "browser" });
  });

  it("routes a stale-bake 3D-only timeline to browser rendering instead of rejecting before selection (AF15)", async () => {
    const clip = videoClip({
      id: "clip-3d-stale",
      mediaType: "model3d",
      currentAssetId: "asset-3d",
      model3dStyle: {
        camera: { mode: "orbit", azimuthDeg: 0, elevationDeg: 0, fovDeg: 40, zoom: 1 },
        animation: { loop: true, speed: 1 },
        lighting: "studio",
        lightIntensity: 1,
        background: { transparent: true },
        bake: { assetId: "asset-bake", dependencyHash: "stale-hash" }
      }
    });
    const out = await render(
      sequence({ clips: [clip] }),
      {},
      { NODETOOL_TIMELINE_RENDERER: "browser" }
    );
    expect(renderBrowser).toHaveBeenCalledTimes(1);
    expect(renderComposited).not.toHaveBeenCalled();
    expect(out.output.metadata).toMatchObject({ render_mode: "browser" });
  });

  it("surfaces the compositor incomplete-export diagnostic for live 3D-only timelines when browser rendering is off (AF15)", async () => {
    renderComposited.mockResolvedValueOnce({
      totalFrames: 120,
      skippedClips: [],
      fontsUnavailable: [],
      complete: false,
      diagnostics: [
        {
          clipId: "clip-3d-live",
          startMs: 0,
          endMs: 4000,
          reason: "unsupported_layer",
          detail: "Live or stale-bake 3D requires a fresh bake before server export"
        }
      ]
    });
    const clip = videoClip({
      id: "clip-3d-live",
      mediaType: "model3d",
      currentAssetId: "asset-3d",
      model3dStyle: {
        camera: { mode: "orbit", azimuthDeg: 0, elevationDeg: 0, fovDeg: 40, zoom: 1 },
        animation: { loop: true, speed: 1 },
        lighting: "studio",
        lightIntensity: 1,
        background: { transparent: true }
      }
    });
    await expect(render(sequence({ clips: [clip] }))).rejects.toThrow(
      /Timeline export is incomplete.*Live or stale-bake 3D/
    );
    expect(renderComposited).toHaveBeenCalledTimes(1);
  });

  it("rejects a 3D-only timeline whose clip has no source model, draft status, or missing style (AF15)", async () => {
    const baseStyle = {
      camera: { mode: "orbit", azimuthDeg: 0, elevationDeg: 0, fovDeg: 40, zoom: 1 },
      animation: { loop: true, speed: 1 },
      lighting: "studio",
      lightIntensity: 1,
      background: { transparent: true }
    };
    const missingAsset = videoClip({
      id: "clip-3d-empty",
      mediaType: "model3d",
      currentAssetId: undefined,
      model3dStyle: baseStyle
    });
    const draftClip = videoClip({
      id: "clip-3d-draft",
      mediaType: "model3d",
      status: "draft",
      currentAssetId: "asset-3d",
      model3dStyle: baseStyle
    });
    const missingStyle = videoClip({
      id: "clip-3d-nostyle",
      mediaType: "model3d",
      currentAssetId: "asset-3d",
      model3dStyle: undefined
    });

    await expect(render(sequence({ clips: [missingAsset] }))).rejects.toThrow(
      /no renderable clips/
    );
    await expect(render(sequence({ clips: [draftClip] }))).rejects.toThrow(
      /no renderable clips/
    );
    await expect(render(sequence({ clips: [missingStyle] }))).rejects.toThrow(
      /no renderable clips/
    );
  });

  it("rejects a timeline with nothing to render", async () => {
    await expect(render(sequence())).rejects.toThrow(/no renderable clips/);
  });
});

describe("RenderTimeline — fallback when no GPU is available", () => {
  beforeEach(() => {
    renderComposited.mockRejectedValue(
      new CompositorUnavailableError(new Error("no adapter"))
    );
  });

  it("falls back to the rough cut and says so on the job log", async () => {
    const out = await render(sequence({ clips: [videoClip()] }));

    expect(concatCall()).toBeDefined();
    expect(logs("warning")).toBe(
      "The timeline compositor needs a WebGPU device and none is available: no adapter " +
      "Falling back to a rough cut — clip transforms, effects, transitions, captions and overlay tracks are not applied."
    );
    expect(out.output.metadata).toEqual({
      render_mode: "rough_cut",
      format: "mp4",
      alpha: false
    });
  });

  it("keeps the rough cut's own soundtrack in the mix", async () => {
    await render(sequence({ clips: [videoClip(), audioClip()] }));

    const mix = mixGraphs().find((a) => a.includes("amix"));
    expect(mix).toContain("[0:a]");
  });

  it("surfaces a non-GPU failure instead of silently degrading", async () => {
    renderComposited.mockRejectedValue(new Error("encoder exploded"));
    await expect(render(sequence({ clips: [videoClip()] }))).rejects.toThrow(
      /encoder exploded/
    );
  });
});
