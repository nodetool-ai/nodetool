/**
 * Characterization of every `media_generation` mode: the generation record
 * requested from the seam, the provider call, the frames sent, and where a
 * superseded or cancelled turn stops.
 */
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initTestDb, Message } from "@nodetool-ai/models";
import { ProcessingContext } from "@nodetool-ai/runtime";
import {
  makeChatTurnHarness,
  fakeProvider,
  type ChatTurnHarness
} from "./chat-turn-test-harness.js";
import type { ChatTurnDeps } from "../src/session/chat-turn.js";

beforeAll(() => {
  process.env.ASSET_FOLDER = mkdtempSync(
    join(tmpdir(), "chat-turn-media-char-")
  );
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IMAGE = new Uint8Array([1, 1, 1]);
const CLIP = new Uint8Array([3, 3, 3]);
const ENTITY = new Uint8Array([4, 4, 4]);

type Call = [method: string, ...args: unknown[]];

/** Drop the abort signal so a params object can be compared by value. */
function withoutSignal(value: unknown): unknown {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => key !== "signal")
  );
}

function recordingProvider(calls: Call[], during: () => void = () => {}) {
  const record =
    <T>(method: string, result: T) =>
    async (...args: unknown[]): Promise<T> => {
      calls.push([method, ...args.map(withoutSignal)]);
      during();
      return result;
    };
  const audio = { data: new Uint8Array([9, 9]), mimeType: "audio/mpeg" };
  return fakeProvider({
    textToImages: record("textToImages", [PNG]),
    imageToImages: record("imageToImages", [PNG, PNG]),
    textToVideo: record("textToVideo", PNG),
    imageToVideo: record("imageToVideo", PNG),
    referenceToVideo: record("referenceToVideo", PNG),
    textToSpeechEncoded: record("textToSpeechEncoded", audio),
    videoToVideo: record("videoToVideo", PNG),
    extendVideo: record("extendVideo", PNG),
    textToMusic: record("textToMusic", audio)
  });
}

interface Run {
  harness: ChatTurnHarness;
  calls: Call[];
  requests: Array<Record<string, unknown>>;
}

/** The generation records the current test asked the seam for. */
const requests: Array<Record<string, unknown>> = [];

async function run(
  mediaGeneration: Record<string, unknown>,
  options: {
    deps?: Partial<ChatTurnDeps>;
    during?: () => void;
    requestSeq?: number;
    signal?: AbortSignal;
    onHarness?: (harness: ChatTurnHarness) => void;
  } = {}
): Promise<Run> {
  const calls: Call[] = [];
  const harness = makeChatTurnHarness({
    session: {
      resolveProvider: async () => recordingProvider(calls, options.during)
    },
    deps: options.deps
  });
  options.onHarness?.(harness);
  await harness.handler.handleChatMessage(
    {
      thread_id: "t-char",
      content: "a fox",
      media_generation: {
        provider: "mock",
        model: "m-1",
        ...mediaGeneration
      }
    },
    options.requestSeq,
    options.signal
  );
  return { harness, calls, requests };
}

const model = { id: "m-1", name: "m-1", provider: "mock" };
const assetId = expect.any(String);
const imageBlock = {
  type: "image_url",
  image: { type: "image", asset_id: assetId, mimeType: "image/png" }
};
function videoBlock(extra: { duration?: number | null }) {
  return {
    type: "video",
    video: { type: "video", asset_id: assetId, format: "mp4", ...extra }
  };
}
const audioBlock = {
  type: "audio",
  audio: { type: "audio", asset_id: assetId, mimeType: "audio/mpeg" }
};

/** The media frames of a turn: progress chunk, reply, done chunk, errors. */
function frames(harness: ChatTurnHarness): Array<Record<string, unknown>> {
  return harness.session.messages.filter(
    (frame) =>
      frame.type === "chunk" ||
      frame.type === "error" ||
      (frame.type === "message" && frame.role === "assistant")
  );
}

function progressFrame(mediaGeneration: Record<string, unknown>) {
  return {
    type: "chunk",
    thread_id: "t-char",
    content: "",
    content_type: "text",
    content_metadata: {
      media_generation: { provider: "mock", model: "m-1", ...mediaGeneration }
    },
    done: false
  };
}

const doneFrame = {
  type: "chunk",
  thread_id: "t-char",
  content: "",
  done: true
};

function expectDelivered(
  result: Run,
  mediaGeneration: Record<string, unknown>,
  content: unknown[]
): void {
  const reply = {
    type: "message",
    role: "assistant",
    content,
    thread_id: "t-char",
    workflow_id: null,
    provider: "mock",
    model: "m-1",
    media_generation: { provider: "mock", model: "m-1", ...mediaGeneration }
  };
  const sent = frames(result.harness);
  expect(sent).toHaveLength(3);
  expect(sent[0]).toStrictEqual(progressFrame(mediaGeneration));
  expect(sent[1]).toEqual(reply);
  expect(sent[2]).toStrictEqual(doneFrame);
}

async function assistantRows(): Promise<unknown[]> {
  const [rows] = await Message.paginate("t-char", { limit: 10 });
  return rows.filter((row) => row.role === "assistant");
}

beforeEach(() => {
  initTestDb();
  requests.length = 0;
  const original = ProcessingContext.prototype.runGenerationWith;
  vi.spyOn(
    ProcessingContext.prototype,
    "runGenerationWith"
  ).mockImplementation(function (this: ProcessingContext, ...args) {
    const [request] = args;
    requests.push({
      capability: request.capability,
      params: request.params,
      // The mime of a seam-persisted result, `true` for the default, else false.
      persist: request.persist?.mime ?? Boolean(request.persist)
    });
    return original.apply(this, args);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("image mode", () => {
  it("generates from text with a clamped variation count", async () => {
    const media = {
      mode: "image",
      variations: "not a number",
      width: 64,
      aspect_ratio: "16:9"
    };
    const result = await run(media);
    expect(result.requests).toStrictEqual([
      {
        capability: "text_to_image",
        params: {
          prompt: "a fox",
          width: 64,
          height: undefined,
          num_images: 1
        },
        persist: true
      }
    ]);
    // Only a preset sets the aspect ratio in image mode.
    expect(result.calls).toStrictEqual([
      [
        "textToImages",
        { model, prompt: "a fox", width: 64, height: undefined },
        1
      ]
    ]);
    expectDelivered(result, media, [imageBlock]);
  });

  it("edits the attached and entity images", async () => {
    const media = { mode: "image", variations: 2, height: 32 };
    const result = await run(media, {
      deps: {
        resolveReferenceMediaBytes: async () => ({
          images: [new Uint8Array(0), IMAGE],
          videos: []
        }),
        resolveEntityReferenceImages: async () => [ENTITY]
      }
    });
    expect(result.requests).toStrictEqual([
      {
        capability: "image_to_image",
        params: {
          prompt: "a fox",
          target_width: null,
          target_height: 32,
          num_images: 2,
          images: [IMAGE, ENTITY]
        },
        persist: true
      }
    ]);
    expect(result.calls).toStrictEqual([
      [
        "imageToImages",
        [IMAGE, ENTITY],
        { model, prompt: "a fox", targetWidth: null, targetHeight: 32 },
        2
      ]
    ]);
    expectDelivered(result, media, [imageBlock, imageBlock]);
  });
});

describe("video mode", () => {
  it("generates from text", async () => {
    const media = { mode: "video" };
    const result = await run(media);
    expect(result.requests).toStrictEqual([
      {
        capability: "text_to_video",
        params: {
          prompt: "a fox",
          aspect_ratio: null,
          resolution: null,
          duration_seconds: null
        },
        persist: "video/mp4"
      }
    ]);
    expect(result.calls).toStrictEqual([
      [
        "textToVideo",
        {
          model,
          prompt: "a fox",
          references: undefined,
          aspectRatio: null,
          resolution: null,
          durationSeconds: null,
          numInferenceSteps: null
        }
      ]
    ]);
    expectDelivered(result, media, [videoBlock({ duration: null })]);
  });

  it("animates a source image", async () => {
    const media = {
      mode: "video",
      aspect_ratio: "9:16",
      resolution: "720p",
      duration: 4,
      num_inference_steps: 7
    };
    const result = await run(media, {
      deps: { resolveSourceImageBytes: async () => IMAGE }
    });
    // The record omits the step count in video mode.
    expect(result.requests).toStrictEqual([
      {
        capability: "image_to_video",
        params: {
          prompt: "a fox",
          aspect_ratio: "9:16",
          resolution: "720p",
          duration_seconds: 4,
          images: [IMAGE]
        },
        persist: "video/mp4"
      }
    ]);
    expect(result.calls).toStrictEqual([
      [
        "imageToVideo",
        IMAGE,
        {
          model,
          prompt: "a fox",
          references: undefined,
          aspectRatio: "9:16",
          resolution: "720p",
          durationSeconds: 4,
          numInferenceSteps: 7
        }
      ]
    ]);
    expectDelivered(result, media, [videoBlock({ duration: 4 })]);
  });
});

describe("image_to_video mode", () => {
  it("animates the source image and records the step count", async () => {
    const media = { mode: "image_to_video", num_inference_steps: 7 };
    const result = await run(media, {
      deps: { resolveSourceImageBytes: async () => IMAGE }
    });
    expect(result.requests).toStrictEqual([
      {
        capability: "image_to_video",
        params: {
          prompt: "a fox",
          aspect_ratio: null,
          resolution: null,
          duration_seconds: null,
          num_inference_steps: 7,
          images: [IMAGE]
        },
        persist: "video/mp4"
      }
    ]);
    expect(result.calls).toStrictEqual([
      [
        "imageToVideo",
        IMAGE,
        {
          model,
          prompt: "a fox",
          references: undefined,
          aspectRatio: null,
          resolution: null,
          durationSeconds: null,
          numInferenceSteps: 7
        }
      ]
    ]);
    expectDelivered(result, media, [videoBlock({ duration: null })]);
  });

  it("ignores attached references and refuses without a source image", async () => {
    const references = vi.fn(async () => ({ images: [IMAGE], videos: [] }));
    const result = await run(
      { mode: "image_to_video" },
      { deps: { resolveReferenceMediaBytes: references } }
    );
    expect(references).not.toHaveBeenCalled();
    expect(frames(result.harness)).toStrictEqual([
      {
        type: "error",
        message: "A source image is required — drop or attach an image first",
        thread_id: "t-char"
      }
    ]);
  });
});

describe("image_edit mode", () => {
  it("edits the single source when no reference is attached", async () => {
    const media = { mode: "image_edit", width: 16 };
    const result = await run(media, {
      deps: { resolveSourceImageBytes: async () => IMAGE }
    });
    expect(result.requests).toStrictEqual([
      {
        capability: "image_to_image",
        params: {
          prompt: "a fox",
          target_width: 16,
          target_height: null,
          strength: null,
          num_inference_steps: null,
          num_images: 1,
          images: [IMAGE]
        },
        persist: true
      }
    ]);
    expect(result.calls).toStrictEqual([
      [
        "imageToImages",
        [IMAGE],
        {
          model,
          prompt: "a fox",
          targetWidth: 16,
          targetHeight: null,
          strength: null,
          numInferenceSteps: null
        },
        1
      ]
    ]);
    expectDelivered(result, media, [imageBlock, imageBlock]);
  });
});

describe("reference_to_video mode", () => {
  const references = async () => ({ images: [IMAGE], videos: [CLIP] });

  it("conditions one clip on every reference", async () => {
    const media = {
      mode: "reference_to_video",
      duration: 6,
      use_reference_video_audio: false
    };
    const result = await run(media, {
      deps: { resolveReferenceMediaBytes: references }
    });
    expect(result.requests).toStrictEqual([
      {
        capability: "reference_to_video",
        params: {
          prompt: "a fox",
          aspect_ratio: null,
          resolution: null,
          duration_seconds: 6,
          reference_images: [IMAGE],
          reference_videos: [CLIP],
          use_reference_video_audio: false
        },
        persist: "video/mp4"
      }
    ]);
    expect(result.calls).toStrictEqual([
      [
        "referenceToVideo",
        { images: [IMAGE], videos: [CLIP] },
        {
          model,
          prompt: "a fox",
          aspectRatio: null,
          resolution: null,
          durationSeconds: 6,
          numInferenceSteps: null,
          useReferenceVideoAudio: false
        }
      ]
    ]);
    expectDelivered(result, media, [videoBlock({ duration: 6 })]);
  });

  it("refuses without any reference, with no progress or done frame", async () => {
    const result = await run({ mode: "reference_to_video" });
    expect(frames(result.harness)).toStrictEqual([
      {
        type: "error",
        message:
          "Reference to video needs at least one reference — attach an image or a video first",
        thread_id: "t-char"
      }
    ]);
  });
});

describe("retake and extend modes", () => {
  it("retakes without reference images", async () => {
    const media = { mode: "retake", duration: 9 };
    const result = await run(media, {
      deps: {
        resolveReferenceMediaBytes: async () => ({ images: [], videos: [CLIP] })
      }
    });
    expect(result.requests).toStrictEqual([
      {
        capability: "video_to_video",
        params: { prompt: "a fox", video: CLIP, reference_images: [] },
        persist: "video/mp4"
      }
    ]);
    expect(result.calls).toStrictEqual([
      [
        "videoToVideo",
        CLIP,
        { model, prompt: "a fox", referenceImages: undefined }
      ]
    ]);
    // A retake reply carries no duration key.
    expectDelivered(result, media, [videoBlock({})]);
    expect(
      (frames(result.harness)[1].content as Array<{ video: object }>)[0].video
    ).not.toHaveProperty("duration");
  });

  it("extends the end by three seconds by default", async () => {
    const media = { mode: "extend", duration: 0 };
    const result = await run(media, {
      deps: {
        resolveReferenceMediaBytes: async () => ({ images: [], videos: [CLIP] })
      }
    });
    expect(result.requests).toStrictEqual([
      {
        capability: "extend_video",
        params: {
          prompt: "a fox",
          video: CLIP,
          mode: "end",
          duration_seconds: 3
        },
        persist: "video/mp4"
      }
    ]);
    expect(result.calls).toStrictEqual([
      [
        "extendVideo",
        CLIP,
        { model, prompt: "a fox", mode: "end", durationSeconds: 3 }
      ]
    ]);
    expectDelivered(result, media, [videoBlock({})]);
  });

  it("refuses an empty source clip", async () => {
    const result = await run(
      { mode: "extend" },
      {
        deps: {
          resolveReferenceMediaBytes: async () => ({
            images: [],
            videos: [new Uint8Array(0)]
          })
        }
      }
    );
    expect(frames(result.harness)).toStrictEqual([
      {
        type: "error",
        message: "Extend needs a video — attach the clip to extend first",
        thread_id: "t-char"
      }
    ]);
  });
});

describe("audio and music modes", () => {
  it("synthesizes speech, dropping an unknown container", async () => {
    const media = { mode: "audio", voice: "v", audio_format: "MIDI" };
    const result = await run(media);
    expect(result.requests).toStrictEqual([
      {
        capability: "text_to_speech",
        params: {
          text: "a fox",
          voice: "v",
          speed: 1,
          audio_format: null
        },
        persist: false
      }
    ]);
    expectDelivered(result, media, [audioBlock]);
  });

  it("lower-cases a supported container", async () => {
    const result = await run({ mode: "audio", audio_format: "WAV" });
    expect(result.requests[0]).toMatchObject({
      params: { audio_format: "wav" }
    });
  });

  it("composes music", async () => {
    const media = { mode: "music", duration: 30 };
    const result = await run(media);
    expect(result.requests).toStrictEqual([
      {
        capability: "text_to_music",
        params: { prompt: "a fox", duration_seconds: 30 },
        persist: false
      }
    ]);
    expectDelivered(result, media, [audioBlock]);
  });
});

/** Modes paired with the dependencies that let each reach its provider call. */
const MODES: Array<[string, Partial<ChatTurnDeps>]> = [
  ["image", {}],
  ["video", {}],
  ["image_to_video", { resolveSourceImageBytes: async () => IMAGE }],
  ["image_edit", { resolveSourceImageBytes: async () => IMAGE }],
  [
    "reference_to_video",
    {
      resolveReferenceMediaBytes: async () => ({ images: [IMAGE], videos: [] })
    }
  ],
  [
    "retake",
    {
      resolveReferenceMediaBytes: async () => ({ images: [], videos: [CLIP] })
    }
  ],
  [
    "extend",
    {
      resolveReferenceMediaBytes: async () => ({ images: [], videos: [CLIP] })
    }
  ],
  ["audio", {}],
  ["music", {}]
];

describe("a turn that stops early", () => {
  it.each(MODES)(
    "delivers nothing when %s is aborted during the provider call",
    async (mode, deps) => {
      const controller = new AbortController();
      const result = await run(
        { mode },
        { deps, signal: controller.signal, during: () => controller.abort() }
      );
      expect(result.calls).toHaveLength(1);
      expect(frames(result.harness).map((frame) => frame.type)).toStrictEqual([
        "chunk"
      ]);
      expect(await assistantRows()).toHaveLength(0);
    }
  );

  /** Supersede the turn while it is still resolving its input media. */
  async function superseded(mode: string): Promise<Run> {
    let harness: ChatTurnHarness | undefined;
    const supersede = async () => {
      harness?.handler.bumpRequestSeq();
      return { images: [IMAGE], videos: [CLIP] };
    };
    return run(
      { mode },
      {
        requestSeq: 0,
        deps: { resolveReferenceMediaBytes: supersede },
        onHarness: (created) => {
          harness = created;
        }
      }
    );
  }

  it("makes no image_edit provider call once superseded", async () => {
    const result = await superseded("image_edit");
    expect(result.calls).toHaveLength(0);
    expect(await assistantRows()).toHaveLength(0);
  });

  it.each(["image", "reference_to_video", "retake", "extend"])(
    "still calls the provider for a superseded %s turn, then drops the result",
    async (mode) => {
      const result = await superseded(mode);
      expect(result.calls).toHaveLength(1);
      expect(frames(result.harness).map((frame) => frame.type)).toStrictEqual([
        "chunk"
      ]);
      expect(await assistantRows()).toHaveLength(0);
    }
  );

  /** Supersede the turn as its progress chunk goes out. */
  async function supersededAtProgress(mode: string): Promise<Run> {
    return run(
      { mode },
      {
        requestSeq: 0,
        deps: MODES.find(([name]) => name === mode)?.[1],
        onHarness: (harness) => {
          const send = harness.session.send.bind(harness.session);
          vi.spyOn(harness.session, "send").mockImplementation(
            async (frame) => {
              if (frame.type === "chunk") harness.handler.bumpRequestSeq();
              await send(frame);
            }
          );
        }
      }
    );
  }

  it.each(["image", "image_edit"])(
    "makes no %s provider call when superseded at the progress chunk",
    async (mode) => {
      const result = await supersededAtProgress(mode);
      expect(result.calls).toHaveLength(0);
    }
  );

  it.each(MODES.map(([mode]) => mode).filter((m) => !/^image(_edit)?$/.test(m)))(
    "still calls the provider for %s superseded at the progress chunk",
    async (mode) => {
      const result = await supersededAtProgress(mode);
      expect(result.calls).toHaveLength(1);
      expect(await assistantRows()).toHaveLength(0);
    }
  );
});
