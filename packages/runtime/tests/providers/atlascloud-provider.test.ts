import { describe, it, expect, vi, afterEach } from "vitest";
import { AtlasCloudProvider } from "../../src/providers/atlascloud-provider.js";
import { runWithGenerationReceipt } from "../../src/generation-receipt.js";
import type { ImageModel, VideoModel } from "../../src/providers/types.js";

const imageModel = (id: string): ImageModel => ({
  id,
  name: id,
  provider: "atlascloud"
});
const videoModel = (id: string): VideoModel => ({
  id,
  name: id,
  provider: "atlascloud"
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

interface MockFetchOptions {
  /** Body shape sent to the submit endpoint, captured for assertions. */
  capture?: { submitUrl?: string; submitBody?: unknown; uploads?: FormData[] };
  outputUrl?: string;
  resultBytes?: Uint8Array;
  transcript?: string;
  /** Predicate to make the poll loop iterate before completing. */
  pollsUntilDone?: number;
}

function mockAtlasFetch(opts: MockFetchOptions = {}): void {
  const outputUrl = opts.outputUrl ?? "https://cdn.atlas/result.bin";
  const resultBytes = opts.resultBytes ?? Uint8Array.from([1, 2, 3]);
  let pollCalls = 0;
  let uploadCalls = 0;
  global.fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("/uploadMedia")) {
      uploadCalls++;
      // Bound here, not read inside `text()`. Concurrent uploads — `lipSync`
      // sends the video and the audio through one `Promise.all` — await their
      // bodies after both calls have landed, so a closure over the mutable
      // counter hands every one of them the last number and the caller cannot
      // tell the two uploads apart.
      const uploadIndex = uploadCalls;
      if (opts.capture && init?.body instanceof FormData) {
        opts.capture.uploads ??= [];
        opts.capture.uploads.push(init.body);
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            data: {
              download_url: `https://uploads.atlas/input-${uploadIndex}`
            }
          })
      } as Response;
    }
    if (
      u.endsWith("/generateImage") ||
      u.endsWith("/generateVideo") ||
      u.endsWith("/generateAudio")
    ) {
      if (opts.capture) {
        opts.capture.submitUrl = u;
        opts.capture.submitBody = JSON.parse(init!.body as string);
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ data: { id: "pred-x" } })
      } as Response;
    }
    if (u.includes("/prediction/pred-x")) {
      pollCalls++;
      const pendingPolls = opts.pollsUntilDone ?? 0;
      const status = pollCalls > pendingPolls ? "completed" : "running";
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () =>
          JSON.stringify({
            data: {
              status,
              outputs: [opts.transcript ?? outputUrl],
              ...(opts.transcript ? { stt_result: { text: opts.transcript } } : {})
            }
          })
      } as Response;
    }
    if (u === outputUrl) {
      return {
        ok: true,
        arrayBuffer: async () => resultBytes.buffer
      } as Response;
    }
    throw new Error(`unexpected fetch: ${u}`);
  }) as unknown as typeof fetch;
}

describe("AtlasCloudProvider — metadata", () => {
  it("reports provider id and required secrets", () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    expect(p.provider).toBe("atlascloud");
    expect(AtlasCloudProvider.requiredSecrets()).toEqual([
      "ATLASCLOUD_API_KEY"
    ]);
  });

  it("getContainerEnv exposes the API key", () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    expect(p.getContainerEnv()).toEqual({ ATLASCLOUD_API_KEY: "k" });
  });

  it("requires an API key", () => {
    expect(() => new AtlasCloudProvider({})).toThrow(
      "ATLASCLOUD_API_KEY is required"
    );
  });
});

describe("AtlasCloudProvider — language models", () => {
  function mockModelsFetch(rows: unknown[]): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: 200, msg: "succeed", data: rows })
    })) as unknown as ReturnType<typeof vi.fn>;
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  it("lists chat models from the OpenAI-compatible /v1/models endpoint", async () => {
    const fetchMock = mockModelsFetch([
      { id: "deepseek-ai/DeepSeek-V3.1", name: "DeepSeek-V3.1" },
      { id: "openai/gpt-5.2" }
    ]);
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    expect(await p.getAvailableLanguageModels()).toEqual([
      {
        id: "deepseek-ai/DeepSeek-V3.1",
        name: "DeepSeek-V3.1",
        provider: "atlascloud"
      },
      { id: "openai/gpt-5.2", name: "openai/gpt-5.2", provider: "atlascloud" }
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.atlascloud.ai/v1/models",
      { headers: { Authorization: "Bearer k" } }
    );
  });

  it("reads tool support from the model's supported_features", async () => {
    mockModelsFetch([
      { id: "with-tools", supported_features: ["json_mode", "tools"] },
      { id: "no-tools", supported_features: ["json_mode"] }
    ]);
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    expect(await p.hasToolSupport("with-tools")).toBe(true);
    expect(await p.hasToolSupport("no-tools")).toBe(false);
    // An id the listing doesn't cover gets the benefit of the doubt.
    expect(await p.hasToolSupport("unlisted")).toBe(true);
  });

  it("returns no models when the listing fails", async () => {
    global.fetch = vi.fn(async () => ({
      ok: false,
      status: 500
    })) as unknown as typeof fetch;
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    expect(await p.getAvailableLanguageModels()).toEqual([]);
  });

  it("advertises AtlasCloud audio models and no embedding models", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    expect((await p.getAvailableTTSModels()).map((model) => model.id)).toContain(
      "elevenlabs/v3/text-to-speech"
    );
    expect((await p.getAvailableMusicModels()).map((model) => model.id)).toContain(
      "suno/chirp-v6"
    );
    expect((await p.getAvailableASRModels()).map((model) => model.id)).toEqual([
      "bytedance/seed-asr-2.0",
      "xai/stt-v1"
    ]);
    expect((await p.getAvailable3DModels()).map((model) => model.id)).toContain(
      "meshy-v7/multi-image-to-3d"
    );
    expect(await p.getAvailableEmbeddingModels()).toEqual([]);
  });
});

describe("AtlasCloudProvider — getAvailableImageModels", () => {
  it("exposes the expected image entries from the manifest", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    const models = await p.getAvailableImageModels();
    // Don't pin the count — the manifest grows over time, and pinning makes
    // every new model a brittle test failure. Pin known ids + invariants.
    expect(models.length).toBeGreaterThan(0);
    for (const m of models) expect(m.provider).toBe("atlascloud");
    const ids = models.map((m) => m.id);
    expect(ids).toContain("openai/gpt-image-2/text-to-image");
    expect(ids).toContain("google/nano-banana-2/edit");
    expect(ids).toContain("google/nano-banana-pro/text-to-image-ultra");
    expect(
      models.find((m) => m.id === "youchuan/v8.2/remove-background")
        ?.supportedTasks
    ).toContain("remove_background");
  });
});

describe("AtlasCloudProvider — getAvailableVideoModels", () => {
  it("exposes Seedance video entries with the right inferred tasks", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    const models = await p.getAvailableVideoModels();
    expect(models.length).toBeGreaterThan(0);
    for (const m of models) expect(m.provider).toBe("atlascloud");
    const byId = new Map(models.map((m) => [m.id, m]));
    expect(
      byId.get("bytedance/seedance-2.0/text-to-video")?.supportedTasks
    ).toEqual(["text_to_video"]);
    expect(
      byId.get("bytedance/seedance-2.0/image-to-video")?.supportedTasks
    ).toEqual(["image_to_video"]);
    expect(
      byId.get("bytedance/seedance-2.0/reference-to-video")?.supportedTasks
    ).toEqual(["reference_to_video"]);
    expect(
      byId.get("google/gemini-omni-1.1-flash/video-extend")?.supportedTasks
    ).toEqual(["extend_video", "extend_video_end"]);
    for (const id of [
      "alibaba/happyhorse-1.0/reference-to-video",
      "pixverse/c1/reference-to-video",
      "pixverse/v6/reference-to-video",
      "vidu/q2-pro/reference-to-video",
      "vidu/q2/reference-to-video",
      "vidu/q1/reference-to-video"
    ]) {
      expect(byId.get(id)?.supportedTasks).toContain("reference_to_video");
    }
    expect(p.getCapabilities()).toContain("extend_video");
  });
});

describe("AtlasCloudProvider — audio predictions", () => {
  it("synthesizes speech through generateAudio and downloads the result", async () => {
    const capture: NonNullable<MockFetchOptions["capture"]> = {};
    mockAtlasFetch({ capture });
    const provider = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    expect(provider.supportsStreamingTextToSpeech()).toBe(false);

    const result = await provider.textToSpeechEncoded({
      model: "elevenlabs/v3/text-to-speech",
      text: "Hello from NodeTool",
      voice: "voice-id"
    });

    expect(capture.submitUrl).toBe(
      "https://api.atlascloud.ai/api/v1/model/generateAudio"
    );
    expect(capture.submitBody).toMatchObject({
      model: "elevenlabs/v3/text-to-speech",
      text: "Hello from NodeTool",
      voice: "voice-id"
    });
    expect(result?.data).toEqual(Uint8Array.from([1, 2, 3]));
  });

  it("sends the ElevenLabs id for a NodeTool voice name and lists voices", async () => {
    const capture: NonNullable<MockFetchOptions["capture"]> = {};
    mockAtlasFetch({ capture });
    const provider = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await provider.textToSpeechEncoded({
      model: "elevenlabs/v3/text-to-speech",
      text: "Hello",
      voice: "Elara"
    });
    expect(capture.submitBody).toMatchObject({ voice: "WQP7cQUF5aAS6Axh5yaa" });

    const models = await provider.getAvailableTTSModels();
    const byId = new Map(models.map((m) => [m.id, m]));
    expect(byId.get("elevenlabs/v3/text-to-speech")?.voices).toContain("Elara");
    expect(byId.get("minimax/speech-2.6-hd")?.voices).toContain(
      "English_expressive_narrator"
    );
    expect(byId.get("xai/tts-v1")?.voices).toEqual(["eve", "ara", "rex", "sal", "leo"]);
    expect(byId.get("bytedance/seed-audio-1.0")?.voices).toBeUndefined();
  });

  it("sends Suno custom lyrics through prompt mode", async () => {
    const capture: NonNullable<MockFetchOptions["capture"]> = {};
    mockAtlasFetch({ capture });
    const provider = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    const model = (await provider.getAvailableMusicModels()).find((item) =>
      item.id === "suno/chirp-v6"
    )!;

    await provider.textToMusic({
      model,
      prompt: "an upbeat song about summer",
      lyrics: "[Verse]\nDriving down the coast"
    });

    expect(capture.submitBody).toMatchObject({
      model: "suno/chirp-v6",
      prompt: "[Verse]\nDriving down the coast",
      custom: true
    });
    expect(capture.submitBody).not.toHaveProperty("lyrics");
  });

  it("transcribes Seed ASR audio and sends prompt as JSON hotwords", async () => {
    const capture: NonNullable<MockFetchOptions["capture"]> = {};
    mockAtlasFetch({ capture, transcript: "A transcript" });
    const provider = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    const result = await provider.automaticSpeechRecognition({
      model: "bytedance/seed-asr-2.0",
      audio: Uint8Array.from([1, 2, 3]),
      prompt: "NodeTool"
    });

    expect(capture.submitBody).toMatchObject({
      model: "bytedance/seed-asr-2.0",
      audio_url: "https://uploads.atlas/input-1",
      context: JSON.stringify({ hotwords: [{ word: "NodeTool" }] })
    });
    expect(result).toEqual({ text: "A transcript" });
  });
});

describe("AtlasCloudProvider — textToImage", () => {
  it("rejects empty prompts", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.textToImage({
        model: imageModel("openai/gpt-image-2/text-to-image"),
        prompt: ""
      })
    ).rejects.toThrow("Prompt is required");
  });

  it("rejects unknown models", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.textToImage({
        model: imageModel("fictional/never/exists"),
        prompt: "x"
      })
    ).rejects.toThrow("Unknown AtlasCloud model");
  });

  it("rejects a video model used for textToImage", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.textToImage({
        model: imageModel("bytedance/seedance-2.0/text-to-video"),
        prompt: "x"
      })
    ).rejects.toThrow("is a video model, not image");
  });

  it("maps width+height to `size` for gpt-image-2", async () => {
    const capture: { submitBody?: unknown } = {};
    mockAtlasFetch({ capture, resultBytes: Uint8Array.from([0xff, 0xd8, 1]) });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    const out = await p.textToImage({
      model: imageModel("openai/gpt-image-2/text-to-image"),
      prompt: "a cat",
      width: 1024,
      height: 1536,
      quality: "high"
    });
    expect([...out]).toEqual([0xff, 0xd8, 1]);
    expect(capture.submitBody).toEqual({
      model: "openai/gpt-image-2/text-to-image",
      prompt: "a cat",
      quality: "high",
      size: "1024x1536"
    });
  });

  it("maps aspectRatio to `aspect_ratio` for nano-banana models", async () => {
    const capture: { submitBody?: unknown; submitUrl?: string } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.textToImage({
      model: imageModel("google/nano-banana-2/text-to-image"),
      prompt: "a cat",
      aspectRatio: "16:9",
      resolution: "2k"
    });
    expect(capture.submitUrl).toBe(
      "https://api.atlascloud.ai/api/v1/model/generateImage"
    );
    expect(capture.submitBody).toEqual({
      model: "google/nano-banana-2/text-to-image",
      prompt: "a cat",
      aspect_ratio: "16:9",
      resolution: "2k"
    });
  });

  it("renders `size` with the separator the model's own default uses", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    // Qwen declares a free-form `size` defaulting to "1024*1024" — asterisk,
    // not the "x" GPT Image uses.
    await p.textToImage({
      model: imageModel("qwen/qwen-image-2.0/text-to-image"),
      prompt: "a cat",
      width: 1280,
      height: 720
    });
    expect(capture.submitBody!.size).toBe("1280*720");
  });

  it("snaps a free-string `size` to a legal 16-pixel multiple", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    // FLUX Schnell takes a free-string `size`, but 1080 is not a multiple of
    // 16 and AtlasCloud rejects the submit with a bare "Invalid request
    // parameters". 1088 is the nearest size the model can actually render.
    await p.textToImage({
      model: imageModel("black-forest-labs/flux-schnell"),
      prompt: "a cat",
      width: 1920,
      height: 1080
    });
    expect(capture.submitBody!.size).toBe("1920*1088");
  });

  it("names the rejected parameters when a submit 400s", async () => {
    global.fetch = vi.fn(async (url: string | URL) => {
      if (String(url).endsWith("/generateImage")) {
        return {
          ok: false,
          status: 400,
          text: async () =>
            JSON.stringify({ message: "Invalid request parameters" })
        } as Response;
      }
      throw new Error(`unexpected fetch: ${String(url)}`);
    }) as unknown as typeof fetch;
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.textToImage({
        model: imageModel("black-forest-labs/flux-schnell"),
        prompt: "a cat",
        width: 1920,
        height: 1080
      })
    ).rejects.toThrow(
      /black-forest-labs\/flux-schnell.*Invalid request parameters.*size=1920\*1088/s
    );
  });

  it("snaps `size` to the nearest declared option on enum models", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    // Seedream only accepts a fixed list; 1600x1200 (4:3) is not on it.
    await p.textToImage({
      model: imageModel("bytedance/seedream-v5.0-pro/text-to-image"),
      prompt: "a cat",
      width: 1600,
      height: 1200
    });
    expect(capture.submitBody?.size).toBe("2368*1776");
  });

  it("drops a `size` request the model can't express", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    // Wan's `size` is a 1K/2K tier enum — pixel dimensions have no mapping, so
    // the model default stands rather than a body the API would reject.
    await p.textToImage({
      model: imageModel("alibaba/wan-2.7/text-to-image"),
      prompt: "a cat",
      width: 1024,
      height: 1024
    });
    expect(capture.submitBody!.size).toBeUndefined();
  });

  it("routes a resolution tier onto Wan's `size` enum", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.textToImage({
      model: imageModel("alibaba/wan-2.7/text-to-image"),
      prompt: "a cat",
      resolution: "1K"
    });
    expect(capture.submitBody!.size).toBe("1K");
  });

  it("keeps a resolution tier out of a free-string `size`", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    // FLUX 2 Pro's `size` is a free string of pixel dimensions, and AtlasCloud
    // parses its per-megapixel price out of it: a `size: "1K"` is rejected at
    // submit with "failed to evaluate price: … asFloat: cannot convert 1K".
    // The named tier belongs to the pixel pair the caller sent with it.
    await p.textToImage({
      model: imageModel("black-forest-labs/flux-2-pro/text-to-image"),
      prompt: "a cat",
      resolution: "1K",
      width: 1024,
      height: 1024
    });
    expect(capture.submitBody!.size).toBe("1024*1024");
  });

  it("renders a separator-less `size` default with `*`", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    // Qwen Image 3 declares `size` with an empty default, and rejects the `x`
    // form outright: `invalid qwen image size "1024x1024"; use width*height`.
    await p.textToImage({
      model: imageModel("qwen-image-3.0/text-to-image"),
      prompt: "a cat",
      width: 1024,
      height: 1024
    });
    expect(capture.submitBody!.size).toBe("1024*1024");
  });

  it("drops an aspect ratio the model does not declare", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.textToImage({
      model: imageModel("google/nano-banana-2/text-to-image"),
      prompt: "a cat",
      aspectRatio: "7:3"
    });
    expect(capture.submitBody!.aspect_ratio).toBeUndefined();
  });
});

describe("AtlasCloudProvider — imageToImage", () => {
  it("maps guidance, inference steps, and strength to their declared image fields", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.imageToImage([Uint8Array.from([1, 2, 3])], {
      model: imageModel("black-forest-labs/flux-dev"),
      prompt: "a cat",
      guidanceScale: 4.5,
      numInferenceSteps: 22,
      strength: 0.35
    });
    expect(capture.submitBody).toMatchObject({
      guidance_scale: 4.5,
      num_inference_steps: 22,
      strength: 0.35
    });
  });

  it("wraps bytes into a data: URI under `images: [...]` for /edit endpoints", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    // PNG magic bytes so the mime detector picks image/png.
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2]);
    await p.imageToImage([png], {
      model: imageModel("google/nano-banana-2/edit"),
      prompt: "make it pink",
      aspectRatio: "1:1"
    });
    const body = capture.submitBody!;
    expect(body.model).toBe("google/nano-banana-2/edit");
    expect(body.prompt).toBe("make it pink");
    expect(body.aspect_ratio).toBe("1:1");
    expect(Array.isArray(body.images)).toBe(true);
    expect((body.images as string[])[0]).toMatch(/^data:image\/png;base64,/);
  });

  it("sends the source images in reference_image_urls when that is the only image field", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2]);
    await p.imageToImage([png], {
      model: imageModel("qwen-image-3.0-pro/edit"),
      prompt: "make it pink"
    });
    const refs = capture.submitBody!.reference_image_urls as string[];
    expect(refs).toHaveLength(1);
    expect(refs[0]).toMatch(/^data:image\/png;base64,/);
  });

  it("downscales a source image above 4 MP before submitting it", async () => {
    const sharp = (await import("sharp")).default;
    const big = new Uint8Array(
      await sharp({
        create: { width: 4000, height: 3000, channels: 3, background: "#808080" }
      })
        .jpeg()
        .toBuffer()
    );
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.imageToImage([big], {
      model: imageModel("google/nano-banana-2/edit"),
      prompt: "x"
    });
    const uri = (capture.submitBody!.images as string[])[0];
    const sent = Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
    const { width, height } = await sharp(sent).metadata();
    expect(width! * height!).toBeLessThanOrEqual(2048 * 2048);
    expect(width! / height!).toBeCloseTo(4 / 3, 2);
  });

  it("rejects empty input bytes", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.imageToImage([new Uint8Array()], {
        model: imageModel("google/nano-banana-2/edit"),
        prompt: "x"
      })
    ).rejects.toThrow("image must not be empty");
  });
});

describe("AtlasCloudProvider — removeBackground", () => {
  it("submits the image to Youchuan v8.2 remove-background", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    await p.removeBackground(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), {
      model: imageModel("youchuan/v8.2/remove-background")
    });

    expect(capture.submitBody).toEqual({
      model: "youchuan/v8.2/remove-background",
      image: expect.stringMatching(/^data:image\/png;base64,/)
    });
  });

  it("rejects empty input bytes", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.removeBackground(new Uint8Array(), {
        model: imageModel("youchuan/v8.2/remove-background")
      })
    ).rejects.toThrow("image must not be empty");
  });

  it("rejects an image model without remove-background support", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.removeBackground(Uint8Array.from([1]), {
        model: imageModel("google/nano-banana-2/edit")
      })
    ).rejects.toThrow("does not support remove_background");
  });
});

describe("AtlasCloudProvider — textToVideo", () => {
  it("maps frame count and resolution to each model's declared video field", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.textToVideo({
      model: videoModel("ltx-2.3-quality/text-to-video"),
      prompt: "a flying cat",
      numFrames: 41,
      resolution: "portrait_9_16"
    });
    expect(capture.submitBody).toMatchObject({
      num_frames: 41,
      resolution: "portrait_9_16"
    });
  });

  it("maps resolution to PixVerse's quality field", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.textToVideo({
      model: videoModel("pixverse/v6/text-to-video"),
      prompt: "a flying cat",
      resolution: "1080p"
    });
    expect(capture.submitBody).toMatchObject({ quality: "1080p" });
  });

  it("maps aspectRatio to `ratio` and clamps durationSeconds to int", async () => {
    const capture: { submitBody?: unknown; submitUrl?: string } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.textToVideo({
      model: videoModel("bytedance/seedance-2.0/text-to-video"),
      prompt: "a flying cat",
      aspectRatio: "9:16",
      resolution: "1080p",
      durationSeconds: 6.7
    });
    expect(capture.submitUrl).toBe(
      "https://api.atlascloud.ai/api/v1/model/generateVideo"
    );
    expect(capture.submitBody).toEqual({
      model: "bytedance/seedance-2.0/text-to-video",
      prompt: "a flying cat",
      ratio: "9:16",
      resolution: "1080p",
      duration: 6
    });
  });

  it("snaps a duration the model does not offer to the nearest one it does", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    // Veo 3.1 only accepts 4, 6 or 8 seconds.
    await p.textToVideo({
      model: videoModel("google/veo3.1/text-to-video"),
      prompt: "a flying cat",
      durationSeconds: 10,
      seed: 42
    });
    expect(capture.submitBody!.duration).toBe(8);
    expect(capture.submitBody!.seed).toBe(42);
  });

  it("rejects an image model used for textToVideo", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.textToVideo({
        model: videoModel("google/nano-banana-2/text-to-image"),
        prompt: "x"
      })
    ).rejects.toThrow("is a image model, not video");
  });
});

describe("AtlasCloudProvider — lipSync", () => {
  it("uploads video and audio before submitting their temporary URLs", async () => {
    const capture: {
      submitBody?: Record<string, unknown>;
      uploads?: FormData[];
    } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    await p.lipSync(Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]), {
      model: videoModel("sync/lipsync-v3"),
      audio: Uint8Array.from([0x49, 0x44, 0x33])
    });

    expect(capture.uploads).toHaveLength(2);
    expect(capture.submitBody).toEqual({
      model: "sync/lipsync-v3",
      video_url: "https://uploads.atlas/input-1",
      audio_url: "https://uploads.atlas/input-2",
      sync_mode: "cut_off"
    });
  });
});

describe("AtlasCloudProvider — imageToVideo", () => {
  it("requires and sends the required end frame for Veo start/end generation", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.imageToVideo(Uint8Array.from([1, 2, 3]), {
        model: videoModel("google/veo3.1-lite/start-end-frame-to-video"),
        prompt: "move between frames"
      })
    ).rejects.toThrow(/requires last_image; pass it as endImage/);

    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    await p.imageToVideo(Uint8Array.from([1, 2, 3]), {
      model: videoModel("google/veo3.1-lite/start-end-frame-to-video"),
      prompt: "move between frames",
      endImage: Uint8Array.from([0x89, 0x50, 0x4e, 0x47])
    });
    expect(capture.submitBody).toMatchObject({
      image: "data:image/png;base64,AQID",
      last_image: "data:image/png;base64,iVBORw=="
    });
  });

  it("sets `image` (singular) on the Seedance i2v endpoint", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.imageToVideo(
      Uint8Array.from([0xff, 0xd8, 0xff]), // JPEG magic
      {
        model: videoModel("bytedance/seedance-2.0/image-to-video"),
        prompt: "drift forward"
      }
    );
    const body = capture.submitBody!;
    expect(body.model).toBe("bytedance/seedance-2.0/image-to-video");
    expect(body.image).toMatch(/^data:image\/jpeg;base64,/);
    expect(body.images).toBeUndefined();
  });

  it("rejects models without an input image field (e.g. text-to-video)", async () => {
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await expect(
      p.imageToVideo(Uint8Array.from([1]), {
        model: videoModel("bytedance/seedance-2.0/text-to-video"),
        prompt: "x"
      })
    ).rejects.toThrow("does not support image_to_video");
  });

  it("maps `reference_images` through referenceToVideo", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.referenceToVideo(
      { images: [Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], videos: [] },
      {
        model: videoModel("bytedance/seedance-2.0/reference-to-video"),
        prompt: "spin it"
      }
    );
    const body = capture.submitBody!;
    expect(Array.isArray(body.reference_images)).toBe(true);
    expect((body.reference_images as string[])[0]).toMatch(
      /^data:image\/png;base64,/
    );
  });

  it("sends one `refers` array on a model whose manifest wraps its references", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    await p.referenceToVideo(
      { images: [Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], videos: [] },
      {
        model: videoModel("minimax/h3/reference-to-video"),
        prompt: "anchor on this"
      }
    );
    const body = capture.submitBody!;
    // MiniMax H3 takes `refers: [{url, type}]`, not per-kind lists — posting
    // `reference_images` would be rejected by the endpoint.
    expect(body.reference_images).toBeUndefined();
    expect(body.refers).toEqual([
      { url: expect.stringMatching(/^data:image\/png;base64,/), type: "image" }
    ]);
  });

  it.each([
    ["pixverse/c1/reference-to-video", "pixverse"],
    ["pixverse/v6/reference-to-video", "pixverse"],
    ["vidu/q2-pro/reference-to-video", "vidu"],
    ["vidu/q2/reference-to-video", "vidu"],
    ["vidu/q1/reference-to-video", "vidu"]
  ])("maps %s image references to its API shape", async (modelId, family) => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    const image = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);

    await p.referenceToVideo(
      { images: [image], videos: [] },
      { model: videoModel(modelId), prompt: "keep the subject consistent" }
    );

    if (family === "pixverse") {
      expect(capture.submitBody?.images).toEqual([
        { image: "data:image/png;base64,iVBORw==" }
      ]);
    } else {
      expect(capture.submitBody?.subjects).toEqual([
        { id: "1", images: ["data:image/png;base64,iVBORw=="] }
      ]);
    }
  });

  it("uses the model default when a persisted resolution is unsupported", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    await p.referenceToVideo(
      { images: [Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], videos: [] },
      {
        model: videoModel("minimax/h3-fast/reference-to-video"),
        prompt: "anchor on this",
        resolution: "2K"
      }
    );

    expect(capture.submitBody?.resolution).toBe("480P");
  });
});

describe("AtlasCloudProvider — referenceToVideo", () => {
  it("uploads audio references and includes them in the multimodal refers group", async () => {
    const capture: NonNullable<MockFetchOptions["capture"]> = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    await p.referenceToVideo(
      {
        images: [Uint8Array.from([0xff, 0xd8, 0xff])],
        videos: [],
        audios: [Uint8Array.from([0x49, 0x44, 0x33])]
      },
      {
        model: videoModel("minimax/h3-fast/reference-to-video"),
        prompt: "use the image and audio"
      }
    );

    expect(capture.submitBody).toMatchObject({
      refers: [
        { type: "image", url: expect.stringMatching(/^data:image\//) },
        { type: "audio", url: "https://uploads.atlas/input-1" }
      ]
    });
    expect(capture.uploads).toHaveLength(1);
  });

  it("splits Vidu references into subjects of at most three images and caps total images", async () => {
    const capture: NonNullable<MockFetchOptions["capture"]> = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });
    const images = Array.from({ length: 4 }, () => Uint8Array.from([1, 2, 3]));

    await p.referenceToVideo(
      { images, videos: [] },
      {
        model: videoModel("vidu/q2-pro/reference-to-video"),
        prompt: "keep the subject consistent"
      }
    );

    expect(capture.submitBody).toMatchObject({
      subjects: [
        { id: "1", images: expect.arrayContaining([expect.stringMatching(/^data:/)]) },
        { id: "2", images: expect.arrayContaining([expect.stringMatching(/^data:/)]) }
      ]
    });
    expect((capture.submitBody?.subjects as Array<{ images: string[] }>).map((subject) => subject.images.length)).toEqual([3, 1]);

    const noUploadCapture: NonNullable<MockFetchOptions["capture"]> = {};
    mockAtlasFetch({ capture: noUploadCapture });
    await expect(
      p.referenceToVideo(
        { images: Array.from({ length: 8 }, () => Uint8Array.from([1])), videos: [] },
        {
          model: videoModel("vidu/q2-pro/reference-to-video"),
          prompt: "too many images"
        }
      )
    ).rejects.toThrow("accepts at most 7 reference images");
    expect(noUploadCapture.submitBody).toBeUndefined();
  });
});

describe("AtlasCloudProvider — videoToVideo", () => {
  it("allows Gemini Omni video edits without optional reference images", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    await p.videoToVideo(Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]), {
      model: videoModel("google/gemini-omni-1.1-flash/video-edit"),
      prompt: "make it more ad friendly",
      durationSeconds: 0.75
    });

    expect(capture.submitBody).toEqual({
      model: "google/gemini-omni-1.1-flash/video-edit",
      prompt: "make it more ad friendly",
      video: "https://uploads.atlas/input-1"
    });
  });

  it("submits Gemini Omni video edits through the declared video field", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    expect(p.getCapabilities()).toContain("video_to_video");

    await p.videoToVideo(Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]), {
      model: videoModel("google/gemini-omni-1.1-flash/video-edit"),
      prompt: "remove people and focus on product",
      durationSeconds: 2.5,
      referenceImages: [Uint8Array.from([0x89, 0x50, 0x4e, 0x47])]
    });

    expect(capture.submitBody).toEqual({
      model: "google/gemini-omni-1.1-flash/video-edit",
      prompt: "remove people and focus on product",
      video: "https://uploads.atlas/input-1",
      reference_images: [expect.stringMatching(/^data:image\/png;base64,/)]
    });
  });
});

describe("AtlasCloudProvider — extendVideo", () => {
  it("submits an end extension to Gemini Omni", async () => {
    const capture: { submitBody?: Record<string, unknown> } = {};
    mockAtlasFetch({ capture });
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    await p.extendVideo(Uint8Array.from([0, 0, 0, 24, 102, 116, 121, 112]), {
      model: videoModel("google/gemini-omni-1.1-flash/video-extend"),
      prompt: "continue the product shot",
      mode: "end",
      durationSeconds: 4
    });

    expect(capture.submitBody).toEqual({
      model: "google/gemini-omni-1.1-flash/video-extend",
      prompt: "continue the product shot",
      video: "https://uploads.atlas/input-1",
      duration: 4
    });
  });

  it("rejects unsupported start extensions before submission", async () => {
    mockAtlasFetch();
    const p = new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "k" });

    await expect(
      p.extendVideo(Uint8Array.from([1]), {
        model: videoModel("google/gemini-omni-1.1-flash/video-extend"),
        prompt: "lead into the product shot",
        mode: "start",
        durationSeconds: 4
      })
    ).rejects.toThrow(/end extensions/);
  });
});

describe("AtlasCloudProvider endpoint calls", () => {
  type Route = (init: RequestInit | undefined) => Response;
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status });

  /** Answer by `METHOD url`, record each request, and fail on anything else. */
  function mockRoutes(routes: Record<string, Route>) {
    const calls: Array<{ key: string; init: RequestInit | undefined }> = [];
    global.fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${String(url)}`;
      calls.push({ key, init });
      const route = routes[key];
      if (!route) throw new Error(`unexpected fetch: ${key}`);
      return route(init);
    }) as unknown as typeof fetch;
    return calls;
  }

  function provider(): AtlasCloudProvider {
    return new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "  ak  " });
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("claims endpoint support", () => {
    expect(provider().supportsEndpointCalls()).toBe(true);
  });

  it("submits a flat body on the manifest model's route and returns the finished prediction", async () => {
    vi.stubEnv("NODETOOL_PUBLIC_URL", "");
    const calls = mockRoutes({
      "POST https://api.atlascloud.ai/api/v1/model/generateVideo": () =>
        json({ data: { id: "pred-1" } }),
      "GET https://api.atlascloud.ai/api/v1/model/prediction/pred-1": () =>
        json({ data: { status: "completed", outputs: ["https://cdn.atlas/out.mp4"] } })
    });

    const { value: result, receipt } = await runWithGenerationReceipt(() =>
      provider().callEndpoint({
        model: "google/gemini-omni-1.1-flash/video-edit",
        input: { prompt: "night", video: "https://uploads.atlas/v.mp4" }
      })
    );

    expect(result).toEqual({
      output: { status: "completed", outputs: ["https://cdn.atlas/out.mp4"] },
      requestId: "pred-1"
    });
    expect(receipt?.provider_request_id).toBe("pred-1");
    expect(JSON.parse(calls[0]?.init?.body as string)).toEqual({
      model: "google/gemini-omni-1.1-flash/video-edit",
      prompt: "night",
      video: "https://uploads.atlas/v.mp4"
    });
    expect(new Headers(calls[0]?.init?.headers).get("Authorization")).toBe("Bearer ak");
  });

  it("takes an explicit route for a model outside the manifest", async () => {
    vi.stubEnv("NODETOOL_PUBLIC_URL", "");
    const calls = mockRoutes({
      "POST https://api.atlascloud.ai/api/v1/model/generateAudio": () =>
        json({ data: { id: "pred-a" } }),
      "GET https://api.atlascloud.ai/api/v1/model/prediction/pred-a": () =>
        json({ data: { status: "done", output: "https://cdn.atlas/a.mp3" } })
    });

    const result = await provider().callEndpoint({
      model: "vendor/new-audio-model",
      route: "audio",
      input: { text: "hi" }
    });

    expect(result.requestId).toBe("pred-a");
    expect(calls.map((c) => c.key)[0]).toBe(
      "POST https://api.atlascloud.ai/api/v1/model/generateAudio"
    );
  });

  it("rejects a missing, unknown or mismatched route before any request", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      provider().callEndpoint({ model: "vendor/unknown", input: {} })
    ).rejects.toThrow('not in the manifest: pass route "image", "video" or "audio"');
    await expect(
      provider().callEndpoint({ model: "vendor/unknown", input: {}, route: "music" })
    ).rejects.toThrow('got "music"');
    await expect(
      provider().callEndpoint({
        model: "google/gemini-omni-1.1-flash/video-edit",
        input: {},
        route: "image"
      })
    ).rejects.toThrow("is a video model, not image");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not retry a failed submission", async () => {
    vi.stubEnv("NODETOOL_PUBLIC_URL", "");
    const calls = mockRoutes({
      "POST https://api.atlascloud.ai/api/v1/model/generateImage": () =>
        new Response("overloaded", { status: 503 })
    });

    await expect(
      provider().callEndpoint({ model: "bytedance/seedream-v5.0-lite/edit", input: { prompt: "x" } })
    ).rejects.toThrow("AtlasCloud submit 503");
    expect(calls).toHaveLength(1);
  });

  it("uploads bytes with the given type and filename and returns the URL", async () => {
    const calls = mockRoutes({
      "POST https://api.atlascloud.ai/api/v1/model/uploadMedia": () =>
        json({ data: { download_url: "https://uploads.atlas/in.mp4" } })
    });

    const url = await provider().uploadMedia({
      bytes: Uint8Array.from([1, 2]),
      mimeType: "video/mp4",
      filename: "input-video"
    });

    expect(url).toBe("https://uploads.atlas/in.mp4");
    const body = calls[0]?.init?.body;
    expect(body).toBeInstanceOf(FormData);
    const file = (body as FormData).get("file") as File;
    expect(file.name).toBe("input-video");
    expect(file.type).toBe("video/mp4");
  });

  it("downloads a result URL, retrying a transient failure, and refuses internal hosts", async () => {
    let attempts = 0;
    mockRoutes({
      "GET https://cdn.atlas/out.png": () => {
        attempts += 1;
        return attempts === 1
          ? new Response("busy", { status: 503, headers: { "Retry-After": "0" } })
          : new Response(Uint8Array.from([3, 4]), { status: 200 });
      }
    });

    await expect(provider().downloadMedia("https://cdn.atlas/out.png")).resolves.toEqual(
      Uint8Array.from([3, 4])
    );
    expect(attempts).toBe(2);
    await expect(provider().downloadMedia("https://169.254.169.254/x")).rejects.toThrow();
  });

  it("rejects a blank API key", () => {
    expect(() => new AtlasCloudProvider({ ATLASCLOUD_API_KEY: "   " })).toThrow(
      "ATLASCLOUD_API_KEY is required"
    );
  });
});
