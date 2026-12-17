/**
 * Focused unit tests for AddSubtitlesVideoNode's canvas overlay fallback and
 * subtitle helper edge cases.
 */
import { promises as fs } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamPlan, TransformInput } from "@nodetool-ai/runtime/media";

interface RecordedTransformCall {
  inputs: TransformInput[];
  outPath: string;
  video: StreamPlan | null;
  audio: StreamPlan | null;
  pngHeaders: Buffer[];
  pngSizes: Array<{ width: number; height: number }>;
}

const mockState = vi.hoisted(() => ({
  calls: [] as RecordedTransformCall[],
  failDrawtextWith: null as Error | null,
  probeWidth: 640,
  probeHeight: 360,
  probeDisplayWidth: undefined as number | undefined,
  probeDisplayHeight: undefined as number | undefined
}));

vi.mock("@nodetool-ai/runtime/media", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/runtime/media")>();
  return {
    ...actual,
    probeVideoStream: vi.fn(async () => ({
      width: mockState.probeWidth,
      height: mockState.probeHeight,
      displayWidth: mockState.probeDisplayWidth ?? mockState.probeWidth,
      displayHeight: mockState.probeDisplayHeight ?? mockState.probeHeight,
      codec: "h264",
      fps: 24,
      durationSec: 5
    })),
    transformMedia: vi.fn(async (opts: {
      inputs: TransformInput[];
      outPath: string;
      video: StreamPlan | null;
      audio: StreamPlan | null;
    }) => {
      const pngHeaders: Buffer[] = [];
      const pngSizes: Array<{ width: number; height: number }> = [];
      for (const input of opts.inputs.slice(1)) {
        const data = await fs.readFile(input.filePath);
        pngHeaders.push(data.subarray(0, 8));
        if (data.length >= 24) {
          pngSizes.push({
            width: data.readUInt32BE(16),
            height: data.readUInt32BE(20)
          });
        }
      }
      mockState.calls.push({
        inputs: opts.inputs,
        outPath: opts.outPath,
        video: opts.video,
        audio: opts.audio,
        pngHeaders,
        pngSizes
      });

      const isDrawtext =
        opts.video !== null &&
        "filter" in opts.video &&
        opts.video.filter.includes("drawtext=");

      if (isDrawtext && mockState.failDrawtextWith) {
        throw mockState.failDrawtextWith;
      }

      const payload = isDrawtext ? "drawtext-output" : `overlay-pass-${mockState.calls.length}`;
      await fs.writeFile(opts.outPath, Buffer.from(payload, "utf8"));
    })
  };
});

const {
  AddSubtitlesVideoNode,
  ffmpegColorToCss,
  isDrawtextUnavailableError,
  normalizeSubtitleFontWeight,
  parseSubtitleCues,
  wrapSubtitleLines
} = await import("../src/nodes/video.js");

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeVideoRef(bytes: number[]) {
  return {
    type: "video" as const,
    uri: "",
    data: Buffer.from(new Uint8Array(bytes)).toString("base64")
  };
}

function decodeVideoRef(ref: { data?: string | Uint8Array | null }): string {
  if (typeof ref.data === "string") {
    return Buffer.from(ref.data, "base64").toString("utf8");
  }
  return ref.data ? Buffer.from(ref.data).toString("utf8") : "";
}

beforeEach(() => {
  mockState.calls.length = 0;
  mockState.failDrawtextWith = null;
  mockState.probeWidth = 640;
  mockState.probeHeight = 360;
  mockState.probeDisplayWidth = undefined;
  mockState.probeDisplayHeight = undefined;
});

describe("AddSubtitlesVideoNode — canvas overlay fallback", () => {
  it("falls back to canvas overlay and succeeds when drawtext is missing", async () => {
    mockState.failDrawtextWith = new Error("No such filter: 'drawtext'");

    const node = new AddSubtitlesVideoNode();
    node.assign({
      video: makeVideoRef([1, 2, 3, 4]),
      chunks: [
        { text: "Hello, world!", timestamp: [0.5, 2.25] },
        { text: "Second line", timestamp: [2.5, 4] }
      ],
      font_size: 28,
      font_color: { type: "color", value: "#FFEE00" },
      font: { type: "font", name: "Inter", weight: "bold" },
      align: "bottom"
    });

    const { output } = await node.process();

    // First call tried drawtext, second call ran canvas overlay.
    expect(mockState.calls).toHaveLength(2);
    expect(mockState.calls[0]!.video).toMatchObject({ filter: expect.stringContaining("drawtext=") });

    const overlayCall = mockState.calls[1]!;
    expect(overlayCall.inputs).toHaveLength(3); // input video + 2 PNG overlays
    expect(overlayCall.pngHeaders).toHaveLength(2);
    for (const header of overlayCall.pngHeaders) {
      expect(header.equals(PNG_MAGIC)).toBe(true);
    }

    expect(overlayCall.video).toEqual({
      graph: expect.stringContaining("overlay="),
      output: "v2"
    });
    const graph = (overlayCall.video as { graph: string }).graph;
    expect(graph).toContain("[0:v][1:v]overlay=");
    expect(graph).toContain(":eof_action=repeat:shortest=0:enable='between(t,0.5,2.25)'[v1]");
    expect(graph).toContain("[v1][2:v]overlay=");
    expect(graph).toContain(":eof_action=repeat:shortest=0:enable='between(t,2.5,4)'[v2]");
    expect(overlayCall.audio).toEqual({ copy: 0, optional: true });
    expect(decodeVideoRef(output)).toBe("overlay-pass-2");
  });

  it("positions overlays according to top, center, and bottom alignment", async () => {
    mockState.failDrawtextWith = new Error("Filter is not granted: drawtext");

    const yForAlign = async (align: "top" | "center" | "bottom"): Promise<number> => {
      mockState.calls.length = 0;
      const node = new AddSubtitlesVideoNode();
      node.assign({
        video: makeVideoRef([1, 2, 3, 4]),
        chunks: [{ text: "Aligned cue", timestamp: [0, 1] }],
        font_size: 24,
        align
      });
      await node.process();
      const graph = (mockState.calls[1]!.video as { graph: string }).graph;
      const match = /overlay=\d+:(\d+):/.exec(graph);
      expect(match).not.toBeNull();
      return Number(match![1]);
    };

    const yTop = await yForAlign("top");
    const yCenter = await yForAlign("center");
    const yBottom = await yForAlign("bottom");

    expect(yTop).toBeLessThan(yCenter);
    expect(yCenter).toBeLessThan(yBottom);
  });

  it("uses displayWidth and displayHeight for rotated videos instead of coded dimensions", async () => {
    mockState.failDrawtextWith = new Error("No such filter: 'drawtext'");
    mockState.probeWidth = 1920;
    mockState.probeHeight = 1080;
    mockState.probeDisplayWidth = 1080;
    mockState.probeDisplayHeight = 1920;

    const node = new AddSubtitlesVideoNode();
    node.assign({
      video: makeVideoRef([1, 2, 3, 4]),
      chunks: [
        {
          text: "Portrait caption",
          timestamp: [0, 1]
        }
      ],
      font_size: 24,
      align: "bottom"
    });

    await node.process();

    const overlayCall = mockState.calls[1]!;
    const graph = (overlayCall.video as { graph: string }).graph;
    const match = /overlay=(\d+):(\d+):/.exec(graph);
    expect(match).not.toBeNull();
    const x = Number(match![1]);
    const y = Number(match![2]);
    const pngSize = overlayCall.pngSizes[0]!;

    // Centered horizontally within displayWidth (1080), not coded width (1920).
    expect(x).toBe(Math.max(0, Math.round((1080 - pngSize.width) / 2)));
    // Bottom-aligned within displayHeight (1920), well past coded height (1080).
    expect(y).toBeGreaterThan(1080);
    expect(y).toBeLessThan(1920);
  });

  it("batches more than 24 cues across multiple overlay passes", async () => {
    mockState.failDrawtextWith = new Error("No such filter: 'drawtext'");

    const chunks = Array.from({ length: 26 }, (_, i) => ({
      text: `Cue ${i + 1}`,
      timestamp: [i, i + 0.5]
    }));

    const node = new AddSubtitlesVideoNode();
    node.assign({
      video: makeVideoRef([1, 2, 3, 4]),
      chunks
    });

    const { output } = await node.process();

    // 1 failed drawtext attempt + 2 overlay passes (24 + 2).
    expect(mockState.calls).toHaveLength(3);
    expect(mockState.calls[1]!.inputs).toHaveLength(25);
    expect(mockState.calls[1]!.video).toMatchObject({ output: "v24" });
    expect(mockState.calls[2]!.inputs).toHaveLength(3);
    expect(mockState.calls[2]!.video).toMatchObject({ output: "v2" });
    expect(decodeVideoRef(output)).toBe("overlay-pass-3");
  });

  it("rethrows non-drawtext failures without falling back to canvas overlay", async () => {
    mockState.failDrawtextWith = new Error("Invalid data found when processing input");

    const node = new AddSubtitlesVideoNode();
    node.assign({
      video: makeVideoRef([1, 2, 3, 4]),
      chunks: [{ text: "Hello", timestamp: [0, 1] }]
    });

    await expect(node.process()).rejects.toThrow("Invalid data found when processing input");
    expect(mockState.calls).toHaveLength(1);
  });

  it("short-circuits without calling transformMedia for empty bytes or blank cues", async () => {
    const emptyVideo = new AddSubtitlesVideoNode();
    emptyVideo.assign({
      video: makeVideoRef([]),
      chunks: [{ text: "Hello", timestamp: [0, 1] }]
    });
    await emptyVideo.process();
    expect(mockState.calls).toHaveLength(0);

    const blankCues = new AddSubtitlesVideoNode();
    blankCues.assign({
      video: makeVideoRef([9, 8, 7]),
      chunks: [{ text: "   ", timestamp: [0, 1] }]
    });
    const { output } = await blankCues.process();
    expect(mockState.calls).toHaveLength(0);
    expect(Buffer.from(String(output.data), "base64")).toEqual(Buffer.from([9, 8, 7]));
  });
});

describe("AddSubtitles helpers", () => {
  it("isDrawtextUnavailableError matches missing drawtext / filter errors only", () => {
    expect(isDrawtextUnavailableError(new Error("Video processing failed: No such filter: 'drawtext'"))).toBe(true);
    expect(isDrawtextUnavailableError(new Error("Error initializing filter 'drawtext'"))).toBe(true);
    expect(isDrawtextUnavailableError(new Error("no such filter"))).toBe(true);
    expect(isDrawtextUnavailableError("Filter is not granted")).toBe(true);

    expect(isDrawtextUnavailableError(new Error("Invalid data found when processing input"))).toBe(false);
    expect(isDrawtextUnavailableError(new Error("fake media: no real execution"))).toBe(false);
    expect(isDrawtextUnavailableError(new Error("predrawtext failed"))).toBe(false);
  });

  it("parseSubtitleCues normalizes timestamps, skips invalid entries, and clamps bounds", () => {
    expect(parseSubtitleCues(null)).toEqual([]);
    expect(parseSubtitleCues("not-an-array")).toEqual([]);

    expect(
      parseSubtitleCues([
        null,
        "bad",
        { text: "   ", timestamp: [0, 1] },
        { text: "  from timestamp  ", timestamp: [1.5, 3] },
        { content: "from content", start: -2, end: 1 },
        { text: "end before start", timestamp: [4, 2] },
        { text: "non-finite bounds", timestamp: [Number.NaN, Number.POSITIVE_INFINITY] }
      ])
    ).toEqual([
      { text: "from timestamp", start: 1.5, end: 3 },
      { text: "from content", start: 0, end: 1 },
      { text: "end before start", start: 4, end: 4 },
      { text: "non-finite bounds", start: 0, end: 5 }
    ]);
  });

  it("wrapSubtitleLines wraps words, preserves paragraphs, and splits long words", () => {
    // 10px per character makes width math deterministic.
    const measure = (s: string) => s.length * 10;

    expect(wrapSubtitleLines(measure, "hello world again", 110)).toEqual([
      "hello world",
      "again"
    ]);
    expect(wrapSubtitleLines(measure, "line one\n\nline two", 200)).toEqual([
      "line one",
      "line two"
    ]);
    expect(wrapSubtitleLines(measure, "abcdefghij", 40)).toEqual([
      "abcd",
      "efgh",
      "ij"
    ]);
    expect(wrapSubtitleLines(measure, "   ", 100)).toEqual(["   "]);
  });

  it("ffmpegColorToCss converts hex, alpha, and named colors", () => {
    expect(ffmpegColorToCss("0xFF8800")).toBe("#FF8800");
    expect(ffmpegColorToCss("0xFF880080")).toBe("rgba(255, 136, 0, 0.502)");
    expect(ffmpegColorToCss("0x112233@0.5")).toBe("rgba(17, 34, 51, 0.5)");
    expect(ffmpegColorToCss("0x112233@0xFF")).toBe("#112233");
    expect(ffmpegColorToCss("white")).toBe("white");
    expect(ffmpegColorToCss("not-a-color!")).toBe("#FFFFFF");
  });

  it("normalizeSubtitleFontWeight accepts bold and CSS numeric weights", () => {
    expect(normalizeSubtitleFontWeight("Bold")).toBe("bold");
    expect(normalizeSubtitleFontWeight("600")).toBe("600");
    expect(normalizeSubtitleFontWeight("regular")).toBe("");
    expect(normalizeSubtitleFontWeight("950")).toBe("");
    expect(normalizeSubtitleFontWeight(undefined)).toBe("");
  });
});
