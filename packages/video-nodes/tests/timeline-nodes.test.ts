/**
 * Behavior tests for timeline nodes (RenderTimelineNode,
 * TimelineTranscriptNode, AddClipsToTimelineNode). The media module is faked:
 * probes answer a 4 s file with audio and the writers leave a placeholder, so
 * what is under test is what the render asks for.
 *
 * RenderTimeline's compositor is forced unavailable here, pinning these cases
 * to the rough-cut fallback they assert on — otherwise what they exercise
 * would depend on whether the host happens to have a GPU. The composited path
 * is covered by `timeline-composite.test.ts`.
 */
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createContextHost, createLocalWorkspace } from "@nodetool-ai/runtime";
import {
  concatCall,
  fakeProbe,
  mediaArgString,
  mixInputPaths,
  resetFakeMedia
} from "./_fixtures/fake-media.js";

vi.mock("@nodetool-ai/runtime/media", async (importOriginal) =>
  (await import("./_fixtures/fake-media.js")).fakeMediaModule(await importOriginal())
);

vi.mock("../src/nodes/timeline/compositeRender.js", async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>;
  const { CompositorUnavailableError } = original as {
    CompositorUnavailableError: new (cause: unknown) => Error;
  };
  return {
    ...original,
    renderTimelineComposited: () => {
      throw new CompositorUnavailableError(new Error("no adapter in tests"));
    }
  };
});

const {
  RenderTimelineNode,
  TimelineTranscriptNode,
  AddClipsToTimelineNode,
  extractedAudioLinkIds
} = await import("../src/nodes/timeline.js");

function baseSequence() {
  return {
    id: "seq-1",
    projectId: "default",
    name: "My cut",
    fps: 30,
    width: 1280,
    height: 720,
    durationMs: 5000,
    tracks: [
      { id: "t-video", name: "Video", type: "video", index: 0, visible: true, locked: false },
      { id: "t-audio", name: "Audio", type: "audio", index: 1, visible: true, locked: false }
    ],
    clips: [
      {
        id: "c1",
        trackId: "t-video",
        name: "Shot 1",
        startMs: 0,
        durationMs: 2000,
        mediaType: "video",
        sourceType: "imported",
        status: "generated",
        locked: false,
        versions: [],
        currentAssetId: "asset-v1"
      },
      {
        id: "c2",
        trackId: "t-video",
        name: "Still",
        startMs: 2000,
        durationMs: 3000,
        mediaType: "image",
        sourceType: "imported",
        status: "generated",
        locked: false,
        versions: [],
        currentAssetId: "asset-i1"
      },
      {
        id: "c3",
        trackId: "t-audio",
        name: "Voiceover",
        startMs: 500,
        durationMs: 4000,
        mediaType: "audio",
        sourceType: "imported",
        status: "generated",
        locked: false,
        versions: [],
        currentAssetId: "asset-a1",
        volumeDb: -3
      }
    ],
    markers: [],
    transcript: [
      { id: "tr1", text: "Hello there.", beatStartMs: 0, clipIds: [] },
      { id: "tr2", text: "Welcome to the cut.", beatStartMs: 2000, clipIds: [] }
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  };
}

const scratchDirs: string[] = [];

function stubContext(seq: ReturnType<typeof baseSequence> | null) {
  const getTimelineSequence = vi.fn(async () => seq);
  const createTimelineSequence = vi.fn(async (s: { id: string }) => s);
  const updateTimelineSequence = vi.fn(async (_id: string, s: { id: string }) => s);
  let scratch: ReturnType<typeof createLocalWorkspace> | null = null;
  const host = createContextHost({
    backend: "fake",
    getSignal: () => undefined,
    getUserId: () => "test-user",
    getProjectId: () => "default",
    getProjectWorkspace: () => null,
    getScratchWorkspace: () => {
      if (!scratch) {
        const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), "nodetool-test-scratch-"));
        scratchDirs.push(dir);
        scratch = createLocalWorkspace(dir);
      }
      return scratch;
    },
    getSetting: async (key) => process.env[key] ?? null,
    getTimelineSequence: async () =>
      getTimelineSequence() as Promise<{ id: string } | null>,
    createTimelineSequence: async (sequence) =>
      createTimelineSequence(sequence as { id: string }) as Promise<{ id: string }>,
    updateTimelineSequence: async (id, sequence) =>
      updateTimelineSequence(id, sequence as { id: string }) as Promise<{ id: string } | null>
  });
  return {
    host,
    getTimelineSequence,
    localPath: vi.fn(async (_assetId: string): Promise<string | null> => null),
    resolveAssetBytes: vi.fn(async (_assetId: string) => ({
      bytes: new Uint8Array([1, 2, 3, 4]),
      attempts: []
    })),
    createAsset: vi.fn(async () => ({ id: "created-asset" })),
    createTimelineSequence,
    updateTimelineSequence
  };
}

beforeEach(() => {
  resetFakeMedia();
  // Every probed file is 10.5 s long.
  fakeProbe.durationSec = 10.5;
  // The fallback logs what the rough cut drops; not the subject of these tests.
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) {
    fsSync.rmSync(dir, { recursive: true, force: true });
  }
});

describe("RenderTimelineNode", () => {
  it.each([2, 3])("refuses version %s before any renderer or rough cut", async (workingColorSpaceVersion) => {
    const sequence = { ...baseSequence(), workingColorSpaceVersion };
    const saved = JSON.stringify(sequence);
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await expect(node.process(stubContext(sequence) as never)).rejects.toThrow(`Document workingColorSpaceVersion is ${workingColorSpaceVersion}. This build supports versions up to 1. Open it with a build that supports this value.`);
    expect(JSON.stringify(sequence)).toBe(saved);
  });

  it("normalizes clips, concatenates them, and mixes audio at offsets", async () => {
    const context = stubContext(baseSequence());
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });

    const result = (await node.process(context as never)) as {
      output: { type: string; format: string; data: string | null; asset_id: string | null };
    };

    expect(result.output.type).toBe("video");
    expect(result.output.format).toBe("mp4");
    // The render is stored as an asset and named by id: base64 of a real
    // render is past what a string can hold (B10).
    expect(result.output.asset_id).toBe("created-asset");
    expect(result.output.data).toBeNull();

    const args = mediaArgString();
    // Both clips normalized to the sequence frame and fps, then concatenated.
    expect(args).toContain("scale=1280:720");
    expect(args).toContain("fps=30");
    // The image clip is held for its clip duration.
    expect(concatCall()?.segments).toMatchObject([
      { kind: "video", durationSec: 2 },
      { kind: "image", durationSec: 3 }
    ]);
    // The audio clip is delayed and mixed over the cut's own soundtrack.
    expect(args).toContain("adelay=500|500");
    expect(args).toContain("volume=-3dB");
    expect(args).toContain("amix=inputs=2");
    expect(context.resolveAssetBytes).toHaveBeenCalledTimes(3);
  });

  it("reads an asset's local file in place instead of copying its bytes", async () => {
    const context = stubContext(baseSequence());
    const inPlace = "/media/library/shot one.mp4";
    context.localPath.mockImplementation(async (assetId: string) =>
      assetId === "asset-v1" ? inPlace : null
    );
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await node.process(context as never);

    const segmentPaths = (concatCall()?.segments ?? []).map((segment) =>
      "filePath" in segment ? segment.filePath : null
    );
    expect(segmentPaths).toContain(inPlace);
    // Only the two assets with no local file are read into memory.
    const materialized = context.resolveAssetBytes.mock.calls.map(
      ([id]) => id
    );
    expect(materialized).not.toContain("asset-v1");
    expect(materialized).toHaveLength(2);
  });

  it("fades a clip's audio along the curve the document authored", async () => {
    const seq = baseSequence();
    const audio = seq.clips[2] as Record<string, unknown>;
    audio.fadeInMs = 500;
    audio.fadeOutMs = 1000;
    audio.fadeInShape = "plus3dB";
    audio.fadeOutShape = "sCurve";
    const context = stubContext(seq);
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await node.process(context as never);

    const args = mediaArgString();
    // Times are measured from the clip's own start — the fades run before the
    // delay that puts the clip on the timeline.
    expect(args).toContain("afade=t=in:st=0.000:d=0.500:curve=qsin");
    expect(args).toContain("afade=t=out:st=3.000:d=1.000:curve=hsin");
    expect(args.indexOf("afade=t=out")).toBeLessThan(args.indexOf("adelay=500|500"));
  });

  it("leaves an unfaded clip's chain alone", async () => {
    const context = stubContext(baseSequence());
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await node.process(context as never);
    expect(mediaArgString()).not.toContain("afade");
  });

  it("fades a remapped clip over its whole span, not one stretch of it", async () => {
    const seq = baseSequence();
    const audio = seq.clips[2] as Record<string, unknown>;
    audio.startMs = 1000;
    audio.durationMs = 2000;
    audio.fadeInMs = 400;
    audio.timeRemap = {
      keyframes: [
        { t: 0, sourceMs: 0 },
        { t: 0.5, sourceMs: 2000 },
        { t: 1, sourceMs: 3000 }
      ]
    };
    const context = stubContext(seq);
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await node.process(context as never);

    const args = mediaArgString();
    // The stretches are summed back into one stream first, so the ramp spans
    // the clip; its start is the clip's own timeline position.
    expect(args).toContain("amix=inputs=2:duration=longest:normalize=0,afade=");
    expect(args).toContain("afade=t=in:st=1.000:d=0.400:curve=tri");
    expect(args).toContain("[a0_fade]");
  });

  it("mixes a time-remapped audio clip one constant-rate stretch at a time", async () => {
    // Two source seconds in the first timeline second, then a hold: the first
    // stretch sounds at 2×, the hold is silent (nothing to advance through).
    const seq = baseSequence();
    const audio = seq.clips[2] as Record<string, unknown>;
    audio.startMs = 0;
    audio.durationMs = 2000;
    audio.timeRemap = {
      keyframes: [
        { t: 0, sourceMs: 0 },
        { t: 0.5, sourceMs: 2000 },
        { t: 1, sourceMs: 2000 }
      ]
    };
    const context = stubContext(seq);
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await node.process(context as never);

    const args = mediaArgString();
    // The curve names the source span, and atempo carries it into the
    // stretch's own timeline length.
    expect(args).toContain("atrim=start=0:end=2,asetpts=PTS-STARTPTS,atempo=2");
    expect(args).toContain("volume=-3dB");
    expect(args).toContain("adelay=0|0");
    // One stretch mixed, not two: the hold is silent.
    expect(args).toContain("[a0_0]");
    expect(args).not.toContain("[a0_1]");
    // The un-remapped chain is not used for this clip.
    expect(args).not.toContain("[a0]");
  });

  it("retimes a sped-up clip's audio instead of playing it at 1x", async () => {
    // A 2x clip consumes two source seconds per timeline second: the window is
    // twice the clip's length and atempo carries it back.
    const seq = baseSequence();
    const audio = seq.clips[2] as Record<string, unknown>;
    audio.startMs = 0;
    audio.durationMs = 1000;
    audio.speedMultiplier = 2;
    delete audio.outPointMs;
    const context = stubContext(seq);
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await node.process(context as never);

    const args = mediaArgString();
    expect(args).toContain("atrim=start=0:end=2,asetpts=PTS-STARTPTS,atempo=2");
    expect(args).toContain("adelay=0|0");
  });

  it("suppresses a linked video clip's embedded audio so only the extracted audio clip plays", async () => {
    // A video clip and its extracted audio share a linkId. The audio comes
    // from the audio-track clip (amix'd); the video's own muxed audio must NOT
    // be mapped (that would double the audio / clip).
    const seq = baseSequence();
    seq.clips = [
      {
        id: "c1",
        trackId: "t-video",
        name: "Linked shot",
        startMs: 0,
        durationMs: 2000,
        mediaType: "video",
        sourceType: "imported",
        status: "generated",
        locked: false,
        versions: [],
        currentAssetId: "asset-v1",
        linkId: "link-1"
      } as never,
      {
        id: "c2",
        trackId: "t-audio",
        name: "Extracted audio",
        startMs: 0,
        durationMs: 2000,
        mediaType: "audio",
        sourceType: "imported",
        status: "generated",
        locked: false,
        versions: [],
        currentAssetId: "asset-a1",
        linkId: "link-1"
      } as never
    ];
    const context = stubContext(seq);
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await node.process(context as never);

    // The video segment carries silence, not its own sound, even though the
    // probe reports the source has audio.
    expect(concatCall()?.segments).toMatchObject([{ kind: "video", withAudio: false }]);
    // The extracted clip is mixed in.
    expect(mixInputPaths()).toHaveLength(2);
  });

  it("does not mix embedded audio from a standalone video clip (Premiere model)", async () => {
    const seq = baseSequence();
    seq.clips = [
      {
        id: "c1",
        trackId: "t-video",
        name: "Standalone shot",
        startMs: 0,
        durationMs: 2000,
        mediaType: "video",
        sourceType: "imported",
        status: "generated",
        locked: false,
        versions: [],
        currentAssetId: "asset-v1"
      } as never
    ];
    const context = stubContext(seq);
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await node.process(context as never);

    // Picture tracks never carry embedded sound; audio only comes from audio tracks.
    expect(concatCall()?.segments).toMatchObject([{ kind: "video", withAudio: false }]);
  });

  it("can skip the audio mix", async () => {
    const context = stubContext(baseSequence());
    const node = new RenderTimelineNode();
    node.assign({
      timeline: { type: "timeline", id: "seq-1" },
      include_audio: false
    });
    await node.process(context as never);
    expect(mediaArgString()).not.toContain("amix");
  });

  it("fails clearly when the timeline has no renderable clips", async () => {
    const seq = baseSequence();
    seq.clips = [];
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    await expect(
      node.process(stubContext(seq) as never)
    ).rejects.toThrow(/no renderable clips/);
  });

  it("fails clearly when the timeline input is empty", async () => {
    const node = new RenderTimelineNode();
    node.assign({ timeline: { type: "timeline", id: null } });
    await expect(node.process(stubContext(null) as never)).rejects.toThrow(
      /Timeline input is empty/
    );
  });
});

describe("TimelineTranscriptNode", () => {
  it("joins transcript lines into text", async () => {
    const context = stubContext(baseSequence());
    const node = new TimelineTranscriptNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    const result = (await node.process(context as never)) as {
      text: string;
      lines: string[];
    };
    expect(result.lines).toEqual(["Hello there.", "Welcome to the cut."]);
    expect(result.text).toBe("Hello there.\nWelcome to the cut.");
  });

  it("returns empty outputs for a timeline without a transcript", async () => {
    const seq = baseSequence();
    delete (seq as { transcript?: unknown }).transcript;
    const node = new TimelineTranscriptNode();
    node.assign({ timeline: { type: "timeline", id: "seq-1" } });
    const result = (await node.process(stubContext(seq) as never)) as {
      text: string;
      lines: string[];
    };
    expect(result.lines).toEqual([]);
    expect(result.text).toBe("");
  });
});

describe("AddClipsToTimelineNode", () => {
  const imageItem = {
    type: "image",
    data: Buffer.from([9, 9, 9]).toString("base64")
  };
  const videoItem = {
    type: "video",
    data: Buffer.from([8, 8, 8]).toString("base64")
  };
  const audioItem = {
    type: "audio",
    data: Buffer.from([7, 7, 7]).toString("base64")
  };

  it("creates a new timeline and appends clips per track", async () => {
    const context = stubContext(null);
    const node = new AddClipsToTimelineNode();
    node.assign({
      timeline: { type: "timeline", id: null },
      clips: [imageItem, videoItem, audioItem],
      name: "Storyboard",
      image_duration_ms: 2500
    });

    const result = (await node.process(context as never)) as {
      output: { type: string; id: string };
    };

    expect(result.output.type).toBe("timeline");
    expect(context.createTimelineSequence).toHaveBeenCalledTimes(1);
    const saved = context.createTimelineSequence.mock.calls[0][0] as {
      name: string;
      tracks: Array<{ type: string }>;
      clips: Array<{
        mediaType: string;
        startMs: number;
        durationMs: number;
        currentAssetId: string;
      }>;
      durationMs: number;
    };

    expect(saved.name).toBe("Storyboard");
    expect(saved.tracks.map((t) => t.type)).toEqual(["video", "audio"]);
    expect(saved.clips).toHaveLength(3);

    const [img, vid, aud] = saved.clips;
    // Image first on the video track, then the probed 10.5s video after it.
    expect(img).toMatchObject({ mediaType: "image", startMs: 0, durationMs: 2500 });
    expect(vid).toMatchObject({
      mediaType: "video",
      startMs: 2500,
      durationMs: 10500
    });
    // Audio starts at 0 on its own track.
    expect(aud).toMatchObject({ mediaType: "audio", startMs: 0, durationMs: 10500 });
    expect(saved.durationMs).toBe(13000);
    // Every inline media payload was persisted as an asset.
    expect(context.createAsset).toHaveBeenCalledTimes(3);
    expect(img.currentAssetId).toBe("created-asset");
  });

  it("appends to an existing timeline after its current content", async () => {
    const seq = baseSequence();
    const context = stubContext(seq);
    const node = new AddClipsToTimelineNode();
    node.assign({
      timeline: { type: "timeline", id: "seq-1" },
      clips: [imageItem],
      image_duration_ms: 1000
    });

    await node.process(context as never);

    expect(context.updateTimelineSequence).toHaveBeenCalledTimes(1);
    const [, saved] = context.updateTimelineSequence.mock.calls[0] as [
      string,
      { clips: Array<{ mediaType: string; startMs: number }> }
    ];
    const appended = saved.clips[saved.clips.length - 1];
    // Existing video track content ends at 5000ms (2000 + 3000).
    expect(appended).toMatchObject({ mediaType: "image", startMs: 5000 });
  });

  it("reuses an existing asset id without re-uploading", async () => {
    const context = stubContext(null);
    const node = new AddClipsToTimelineNode();
    node.assign({
      timeline: { type: "timeline", id: null },
      clips: [{ ...imageItem, asset_id: "already-there" }],
      name: "Reuse"
    });
    await node.process(context as never);
    expect(context.createAsset).not.toHaveBeenCalled();
    const saved = context.createTimelineSequence.mock.calls[0][0] as {
      clips: Array<{ currentAssetId: string }>;
    };
    expect(saved.clips[0].currentAssetId).toBe("already-there");
  });

  it("rejects when no usable media is given", async () => {
    const node = new AddClipsToTimelineNode();
    node.assign({ timeline: { type: "timeline", id: null }, clips: [] });
    await expect(node.process(stubContext(null) as never)).rejects.toThrow(
      /no image\/video\/audio clips/
    );
  });
});

describe("extractedAudioLinkIds", () => {
  it("collects linkIds of audio-track audio clips that carry a linkId", () => {
    const seq = baseSequence();
    seq.clips = [
      { ...seq.clips[0], trackId: "t-audio", mediaType: "audio", linkId: "L1" },
      { ...seq.clips[1], trackId: "t-audio", mediaType: "audio", linkId: "L2" }
    ] as never;
    expect(extractedAudioLinkIds(seq as never)).toEqual(
      new Set(["L1", "L2"])
    );
  });

  it("ignores audio clips without a linkId and non-audio-track clips", () => {
    const seq = baseSequence();
    seq.clips = [
      // audio on audio track but no link -> ignored
      { ...seq.clips[0], trackId: "t-audio", mediaType: "audio" },
      // video clip with a linkId on the video track -> ignored (not the audio rep)
      { ...seq.clips[0], trackId: "t-video", mediaType: "video", linkId: "L3" },
      // audio mediaType but sitting on a video track -> ignored
      { ...seq.clips[0], trackId: "t-video", mediaType: "audio", linkId: "L4" }
    ] as never;
    expect(extractedAudioLinkIds(seq as never)).toEqual(new Set());
  });

  it("includes muted/hidden linked audio clips (presence still suppresses video audio)", () => {
    const seq = baseSequence();
    seq.clips = [
      {
        ...seq.clips[0],
        trackId: "t-audio",
        mediaType: "audio",
        linkId: "L5",
        muted: true
      },
      {
        ...seq.clips[0],
        trackId: "t-audio",
        mediaType: "audio",
        linkId: "L6",
        hidden: true
      }
    ] as never;
    expect(extractedAudioLinkIds(seq as never)).toEqual(
      new Set(["L5", "L6"])
    );
  });
});

/**
 * The stored content type decides both the asset's file extension and the
 * `Content-Type` the browser is served, so a WAV voiceover labelled
 * `audio/mpeg` reaches the chat player as a `.mp3` it cannot decode. That is
 * what happened to a generated voiceover: `AddClips` labelled every audio clip
 * `audio/mpeg` regardless of the bytes.
 */
describe("AddClipsToTimelineNode clip content types", () => {
  const base64 = (bytes: number[]): string =>
    Buffer.from(bytes).toString("base64");

  const wavBytes = [
    0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45
  ];
  const webmBytes = [0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00];
  const jpegBytes = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46];

  const contentTypesFor = async (
    clips: Array<Record<string, unknown>>
  ): Promise<string[]> => {
    const context = stubContext(null);
    const node = new AddClipsToTimelineNode();
    node.assign({ timeline: { type: "timeline", id: null }, clips });
    await node.process(context as never);
    return context.createAsset.mock.calls.map(
      (call) => (call[0] as { contentType: string }).contentType
    );
  };

  it("reads the container out of the bytes instead of the media kind", async () => {
    const types = await contentTypesFor([
      { type: "audio", data: base64(wavBytes) },
      { type: "video", data: base64(webmBytes) },
      { type: "image", data: base64(jpegBytes) }
    ]);

    expect(types).toEqual(["audio/wav", "video/webm", "image/jpeg"]);
  });

  it("falls back to the source URI's extension for unrecognized bytes", async () => {
    const types = await contentTypesFor([
      { type: "audio", data: base64([1, 2, 3, 4]), uri: "https://x.test/a.ogg" }
    ]);

    expect(types).toEqual(["audio/ogg"]);
  });

  it("falls back to the media kind when nothing else says", async () => {
    const types = await contentTypesFor([
      { type: "audio", data: base64([1, 2, 3, 4]) },
      { type: "video", data: base64([1, 2, 3, 4]) }
    ]);

    expect(types).toEqual(["audio/wav", "video/mp4"]);
  });
});
