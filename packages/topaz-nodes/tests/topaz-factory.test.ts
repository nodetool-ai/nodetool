import { describe, expect, it, vi, afterEach } from "vitest";

vi.mock("../src/topaz-base.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/topaz-base.js")>();
  return {
    ...actual,
    refToBytes: vi.fn(async () => Uint8Array.from([1, 2, 3])),
    probeVideoMetadata: vi.fn(async () => ({
      resolution: { width: 1920, height: 1080 },
      container: "mp4",
      size: 3,
      duration: 1,
      frameRate: 30,
      frameCount: 30
    })),
    topazExecuteImageTask: vi.fn(async () => Uint8Array.from([4, 5, 6])),
    topazExecuteVideoTask: vi.fn(async () => Uint8Array.from([7, 8, 9])),
    topazImageRef: vi.fn(async () => ({ type: "image", uri: "", data: "" }))
  };
});

import { ProcessingContext } from "@nodetool-ai/runtime";
import { createTopazNodeClass } from "../src/topaz-factory.js";
import type { TopazManifestEntry } from "../src/topaz-factory.js";
import {
  probeVideoMetadata,
  topazExecuteImageTask,
  topazExecuteVideoTask
} from "../src/topaz-base.js";

const spec: TopazManifestEntry = {
  className: "Upscale",
  moduleName: "image",
  modelId: "std-v2",
  title: "Upscale",
  description: "test",
  outputType: "image",
  submitEndpoint: "https://api.topazlabs.com/image/v1/enhance",
  statusEndpoint: "https://api.topazlabs.com/image/v1/status/{process_id}",
  downloadEndpoint: "https://api.topazlabs.com/image/v1/download/{process_id}",
  pollInterval: 10,
  maxAttempts: 3,
  fields: [
    { name: "image", type: "image", uploadField: true },
    { name: "model", type: "str", default: "Standard V2" },
    { name: "output_width", type: "int", default: 0 },
    { name: "sharpen", type: "float", default: 0 },
    { name: "face_enhancement", type: "bool", default: false },
    { name: "crop_to_fill", type: "bool", default: false }
  ]
};

const videoSpec: TopazManifestEntry = {
  className: "EnhanceVideo",
  moduleName: "video",
  modelId: "topaz/video/enhance",
  title: "Enhance Video",
  description: "test video",
  outputType: "video",
  videoKind: "upscale",
  submitEndpoint: "https://api.topazlabs.com/video/",
  acceptEndpoint: "https://api.topazlabs.com/video/{request_id}/accept",
  completeEndpoint: "https://api.topazlabs.com/video/{request_id}/complete-upload/",
  statusEndpoint: "https://api.topazlabs.com/video/{request_id}/status",
  pollInterval: 10,
  maxAttempts: 3,
  fields: [
    { name: "video", type: "video", uploadField: true },
    { name: "model", type: "str", default: "prob-4" },
    { name: "output_container", type: "enum", default: "mp4", values: ["mp4", "mov", "mkv"] }
  ]
};

describe("createTopazNodeClass scalar coercion", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("drops a numeric field that cannot be coerced instead of sending NaN", async () => {
    const NodeClass = createTopazNodeClass(spec) as unknown as new () => {
      image: unknown;
      output_width: unknown;
      process: (ctx: ProcessingContext) => Promise<Record<string, unknown>>;
    };
    const node = new NodeClass();
    node.image = { type: "image", uri: "", data: "AQID" };
    // A saved graph can carry a non-numeric string in a numeric slot.
    node.output_width = "auto";

    await node.process(new ProcessingContext({ jobId: "job-1" }));

    const fields = vi.mocked(topazExecuteImageTask).mock.calls[0][2];
    // String(NaN) is "NaN" — the submit form skips null, never the literal.
    expect(Number.isNaN(fields.output_width)).toBe(false);
    expect(fields.output_width).toBeNull();
  });

  it("coerces string booleans, blank numeric strings, and fractional ints via coerceManifestScalar", async () => {
    const NodeClass = createTopazNodeClass(spec) as unknown as new () => {
      image: unknown;
      output_width: unknown;
      sharpen: unknown;
      face_enhancement: unknown;
      crop_to_fill: unknown;
      process: (ctx: ProcessingContext) => Promise<Record<string, unknown>>;
    };
    const node = new NodeClass();
    node.image = { type: "image", uri: "", data: "AQID" };
    node.output_width = "1920.9";
    node.sharpen = "   ";
    node.face_enhancement = "false";
    node.crop_to_fill = "0";

    await node.process(new ProcessingContext({ jobId: "job-1" }));

    const fields = vi.mocked(topazExecuteImageTask).mock.calls[0][2];
    expect(fields.output_width).toBe(1920);
    expect(fields.sharpen).toBeNull();
    expect(fields.face_enhancement).toBe(false);
    expect(fields.crop_to_fill).toBe(false);
  });

  it("returns null for empty string int fields instead of coercing to 0", async () => {
    const NodeClass = createTopazNodeClass(spec) as unknown as new () => {
      image: unknown;
      output_width: unknown;
      process: (ctx: ProcessingContext) => Promise<Record<string, unknown>>;
    };
    const node = new NodeClass();
    node.image = { type: "image", uri: "", data: "AQID" };
    node.output_width = "";

    await node.process(new ProcessingContext({ jobId: "job-1" }));

    const fields = vi.mocked(topazExecuteImageTask).mock.calls[0][2];
    expect(fields.output_width).toBeNull();
  });
});

describe("createTopazNodeClass video output and signal handling", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("includes output container format on returned VideoRef and forwards context.signal to probeVideoMetadata", async () => {
    const NodeClass = createTopazNodeClass(videoSpec) as unknown as new () => {
      video: unknown;
      output_container: unknown;
      process: (ctx: ProcessingContext) => Promise<Record<string, unknown>>;
    };
    const node = new NodeClass();
    node.video = { type: "video", uri: "", data: "AQID", format: "mkv" };
    node.output_container = "mov";

    const controller = new AbortController();
    const ctx = new ProcessingContext({ jobId: "job-1" });
    ctx.signal = controller.signal;
    const result = await node.process(ctx);

    expect(vi.mocked(probeVideoMetadata)).toHaveBeenCalledWith(
      Uint8Array.from([1, 2, 3]),
      "mkv",
      controller.signal
    );
    expect(vi.mocked(topazExecuteVideoTask)).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      output: {
        type: "video",
        uri: "",
        data: Buffer.from([7, 8, 9]).toString("base64"),
        format: "mov"
      }
    });
  });

  it("falls back to mp4 format on returned VideoRef when output_container is empty", async () => {
    const NodeClass = createTopazNodeClass(videoSpec) as unknown as new () => {
      video: unknown;
      output_container: unknown;
      process: (ctx: ProcessingContext) => Promise<Record<string, unknown>>;
    };
    const node = new NodeClass();
    node.video = { type: "video", uri: "", data: "AQID" };
    node.output_container = "   ";

    const result = await node.process(new ProcessingContext({ jobId: "job-1" }));

    expect(result).toEqual({
      output: {
        type: "video",
        uri: "",
        data: Buffer.from([7, 8, 9]).toString("base64"),
        format: "mp4"
      }
    });
  });
});
