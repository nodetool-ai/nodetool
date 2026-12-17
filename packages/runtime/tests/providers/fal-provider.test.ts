import { describe, it, expect, vi, beforeEach } from "vitest";
import { FalProvider } from "../../src/providers/fal-provider.js";
import type {
  TextToImageParams,
  ImageToImageParams
} from "../../src/providers/types.js";

// Mock the @fal-ai/client module
vi.mock("@fal-ai/client", () => ({
  createFalClient: vi.fn((_opts: { credentials: string }) => ({
    subscribe: vi.fn()
  }))
}));

function createProvider(apiKey = "test-key"): FalProvider {
  return new FalProvider({ FAL_API_KEY: apiKey });
}

describe("FalProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps ordered reference image URLs and rejects unsupported input before upload", async () => {
    const upload = vi.fn(async (blob: Blob) => `https://fal.test/${blob.type}-${upload.mock.calls.length}`);
    const subscribe = vi.fn().mockResolvedValue({ data: { video: { url: "https://fal.test/out.mp4" } } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, get body() { return new Response(new Uint8Array([1, 2])).body; }, headers: new Headers() }));
    const p = createProvider();
    (p as unknown as { _client: unknown })._client = { subscribe, storage: { upload } };
    await p.referenceToVideo({ images: [new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new Uint8Array([0x89, 0x50, 0x4e, 0x47])], videos: [] }, { model: { id: "fal-ai/veo3.1/reference-to-video", name: "veo", provider: "fal_ai" }, prompt: "keep subject" });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(subscribe.mock.calls[0]?.[1].input.image_urls).toHaveLength(2);
    await expect(p.referenceToVideo({ images: [], videos: [] }, { model: { id: "fal-ai/veo3.1/reference-to-video", name: "veo", provider: "fal_ai" }, prompt: "x" })).rejects.toThrow("at least one");
    expect(upload).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("does not upload or submit a pre-aborted reference request", async () => {
    const upload = vi.fn();
    const subscribe = vi.fn();
    const p = createProvider();
    (p as unknown as { _client: unknown })._client = { subscribe, storage: { upload } };
    const controller = new AbortController();
    controller.abort();
    await expect(p.referenceToVideo({ images: [new Uint8Array([1])], videos: [] }, { model: { id: "fal-ai/veo3.1/reference-to-video", name: "veo", provider: "fal_ai" }, prompt: "x", signal: controller.signal })).rejects.toThrow();
    expect(upload).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("passes the combined timeout signal to submission and output download", async () => {
    const subscribe = vi.fn().mockResolvedValue({ data: { video: { url: "https://fal.test/out.mp4" } } });
    const upload = vi.fn().mockResolvedValue("https://fal.test/ref.png");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, headers: new Headers(), get body() { return new Response(new Uint8Array([1])).body; } });
    vi.stubGlobal("fetch", fetchMock);
    const p = createProvider();
    (p as unknown as { _client: unknown })._client = { subscribe, storage: { upload } };
    await p.referenceToVideo({ images: [new Uint8Array([1])], videos: [] }, { model: { id: "fal-ai/veo3.1/reference-to-video", name: "veo", provider: "fal_ai" }, prompt: "x", timeoutSeconds: 5 });
    expect(subscribe.mock.calls[0]?.[1].abortSignal).toBeInstanceOf(AbortSignal);
    expect(fetchMock.mock.calls.at(-1)?.[1]).toEqual(expect.objectContaining({ signal: subscribe.mock.calls[0]?.[1].abortSignal }));
    vi.unstubAllGlobals();
  });

  // --- Construction ---

  // --- getAvailableImageModels ---

  it("returns a non-empty list of image models", async () => {
    const p = createProvider();
    const models = await p.getAvailableImageModels();
    expect(models.length).toBeGreaterThan(0);
    for (const m of models) {
      expect(m.provider).toBe("fal_ai");
      expect(m.id).toBeTruthy();
      expect(m.name).toBeTruthy();
    }
  });

  it("includes well-known models", async () => {
    const p = createProvider();
    const models = await p.getAvailableImageModels();
    const ids = models.map((m) => m.id);
    expect(ids).toContain("fal-ai/flux/dev");
    expect(ids).toContain("fal-ai/flux/schnell");
    expect(ids).toContain("fal-ai/fast-sdxl");
  });

  it("includes both GPT Image 2.5 variants for generation and editing", async () => {
    const models = await createProvider().getAvailableImageModels();
    expect(models.map((model) => model.id)).toEqual(
      expect.arrayContaining([
        "openai/gpt-image-2.5/flare/text-to-image",
        "openai/gpt-image-2.5/flare/edit",
        "openai/gpt-image-2.5/sunburst/text-to-image",
        "openai/gpt-image-2.5/sunburst/edit"
      ])
    );
  });

  // --- Language models ---

  function catalogFetch(rows: unknown[]): typeof fetch {
    return vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: rows })
    }) as unknown as typeof fetch;
  }

  it("lists language models from the catalog behind fal's LLM route", async () => {
    const fetchFn = catalogFetch([
      { id: "anthropic/claude-sonnet-4.5", name: "Claude Sonnet 4.5" },
      { id: "openai/gpt-5", name: "GPT-5" }
    ]);
    const p = new FalProvider({ FAL_API_KEY: "test-key" }, { fetchFn });

    const models = await p.getAvailableLanguageModels();

    expect(fetchFn).toHaveBeenCalledWith("https://openrouter.ai/api/v1/models");
    expect(models).toEqual([
      {
        id: "anthropic/claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        provider: "fal_ai"
      },
      { id: "openai/gpt-5", name: "GPT-5", provider: "fal_ai" }
    ]);
  });

  it("returns no language models when the catalog is unreachable", async () => {
    const fetchFn = vi
      .fn()
      .mockRejectedValue(new Error("offline")) as unknown as typeof fetch;
    const p = new FalProvider({ FAL_API_KEY: "test-key" }, { fetchFn });

    expect(await p.getAvailableLanguageModels()).toEqual([]);
  });

  it("reports tool support from what the catalog declared", async () => {
    const fetchFn = catalogFetch([
      { id: "with-tools", supported_parameters: ["tools", "temperature"] },
      { id: "without-tools", supported_parameters: ["temperature"] }
    ]);
    const p = new FalProvider({ FAL_API_KEY: "test-key" }, { fetchFn });

    // Before any listing there is nothing to answer from.
    expect(await p.hasToolSupport("without-tools")).toBe(true);

    await p.getAvailableLanguageModels();

    expect(await p.hasToolSupport("with-tools")).toBe(true);
    expect(await p.hasToolSupport("without-tools")).toBe(false);
  });

  // --- Chat generation ---

  it("chats over fal's OpenAI-compatible route with Key auth", async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({
        choices: [{ message: { role: "assistant", content: "hi" } }]
      })
    }) as unknown as typeof fetch;
    const p = new FalProvider({ FAL_API_KEY: "test-key" }, { fetchFn });

    const message = await p.generateMessage({
      messages: [{ role: "user", content: "hello" }],
      model: "openai/gpt-5"
    } as any);

    expect(message.content).toBe("hi");
    const [url, init] = (fetchFn as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0];
    expect(url).toBe(
      "https://fal.run/openrouter/router/openai/v1/chat/completions"
    );
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Key test-key"
    );
  });

  it("refuses chat generation without an API key", async () => {
    const p = new FalProvider({});
    await expect(
      p.generateMessage({ messages: [], model: "openai/gpt-5" } as any)
    ).rejects.toThrow("FAL_API_KEY is required");
  });

  // --- textToImage ---

  it("textToImage sends correct params to client.subscribe", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { images: [{ url: "https://fal.ai/result.png" }] }
    });

    // Replace fetch for image download
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      get body() { return new Response(fakePng).body; }
    });
    vi.stubGlobal("fetch", fetchMock);

    const p = createProvider("key-123");
    // Inject mock client
    (p as any)._client = { subscribe: subscribeMock };

    const params: TextToImageParams = {
      prompt: "a cat",
      model: { id: "fal-ai/flux/dev", name: "FLUX.1 Dev", provider: "fal_ai" },
      width: 1024,
      height: 768,
      negativePrompt: "blurry",
      guidanceScale: 7.5,
      numInferenceSteps: 30,
      seed: 42
    };

    const result = await p.textToImage(params);
    expect(result).toBeInstanceOf(Uint8Array);

    expect(subscribeMock).toHaveBeenCalledWith(
      "fal-ai/flux/dev",
      expect.objectContaining({
        input: expect.objectContaining({
          prompt: "a cat",
          guidance_scale: 7.5,
          num_inference_steps: 30,
          seed: 42,
          output_format: "png"
        }),
        logs: true
      })
    );

    vi.unstubAllGlobals();
  });

  it("textToImage skips seed when -1", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { images: [{ url: "https://fal.ai/result.png" }] }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );

    const p = createProvider();
    (p as any)._client = { subscribe: subscribeMock };

    await p.textToImage({
      prompt: "test",
      model: { id: "fal-ai/flux/schnell", name: "FLUX", provider: "fal_ai" },
      seed: -1
    });

    const input = subscribeMock.mock.calls[0][1].input;
    expect(input).not.toHaveProperty("seed");

    vi.unstubAllGlobals();
  });

  // --- imageToImage ---

  it("imageToImage uploads image via client.storage.upload", async () => {
    const uploadedUrl = "https://fal.media/files/uploaded-abc.png";
    const uploadMock = vi.fn().mockResolvedValue(uploadedUrl);
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { image: { url: "https://fal.ai/result.png" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );

    const p = createProvider();
    (p as any)._client = {
      subscribe: subscribeMock,
      storage: { upload: uploadMock }
    };

    const inputImage = new Uint8Array([1, 2, 3, 4]);
    const params: ImageToImageParams = {
      prompt: "enhance",
      model: { id: "fal-ai/kolors/image-to-image", name: "Kolors Image-to-Image", provider: "fal_ai" },
      strength: 0.8
    };

    await p.imageToImage([inputImage], params);

    // Verify the blob was uploaded via the FAL storage API
    expect(uploadMock).toHaveBeenCalledTimes(1);
    const uploadedBlob = uploadMock.mock.calls[0][0];
    expect(uploadedBlob).toBeInstanceOf(Blob);
    expect((uploadedBlob as Blob).type).toBe("image/png");

    const input = subscribeMock.mock.calls[0][1].input;
    expect(input.prompt).toBe("enhance");
    expect(input.image_url).toBe(uploadedUrl);
    expect(input.strength).toBe(0.8);

    vi.unstubAllGlobals();
  });

  it("imageToImage forwards multiple images as image_urls for list endpoints", async () => {
    const uploadMock = vi
      .fn()
      .mockResolvedValueOnce("https://fal.media/files/a.png")
      .mockResolvedValueOnce("https://fal.media/files/b.png");
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { image: { url: "https://fal.ai/result.png" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );

    const p = createProvider();
    (p as any)._client = {
      subscribe: subscribeMock,
      storage: { upload: uploadMock }
    };

    const params: ImageToImageParams = {
      prompt: "merge",
      // qwen-image-edit-2509 declares an `image_urls` (list[image]) input.
      model: {
        id: "fal-ai/qwen-image-edit-2509",
        name: "Qwen Image Edit",
        provider: "fal_ai"
      }
    };

    await p.imageToImage(
      [new Uint8Array([1, 2]), new Uint8Array([3, 4])],
      params
    );

    expect(uploadMock).toHaveBeenCalledTimes(2);
    const input = subscribeMock.mock.calls[0][1].input;
    expect(input.image_urls).toEqual([
      "https://fal.media/files/a.png",
      "https://fal.media/files/b.png"
    ]);
    expect(input.image_url).toBeUndefined();

    vi.unstubAllGlobals();
  });

  it("routes the source image to the primary field, not an auxiliary slot", async () => {
    // image-apps-v2/style-transfer declares `style_reference_image_url` BEFORE
    // `image_url`; the source must land in the primary `image_url`, never the
    // style-reference slot.
    const uploadMock = vi
      .fn()
      .mockResolvedValue("https://fal.media/files/src.png");
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { image: { url: "https://fal.ai/result.png" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );

    const p = createProvider();
    (p as any)._client = {
      subscribe: subscribeMock,
      storage: { upload: uploadMock }
    };

    await p.imageToImage([new Uint8Array([1, 2, 3, 4])], {
      prompt: "restyle",
      model: {
        id: "fal-ai/image-apps-v2/style-transfer",
        name: "Style Transfer",
        provider: "fal_ai"
      }
    });

    const input = subscribeMock.mock.calls[0][1].input;
    expect(input.image_url).toBe("https://fal.media/files/src.png");
    expect(input.style_reference_image_url).toBeUndefined();

    vi.unstubAllGlobals();
  });

  it("imageToVideo puts the frame in the first-frame field, not end_image_url", async () => {
    // luma-dream-machine/image-to-video declares `end_image_url` BEFORE
    // `image_url`; the single input frame must land in `image_url`.
    const uploadMock = vi
      .fn()
      .mockResolvedValue("https://fal.media/files/frame.png");
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { video: { url: "https://fal.ai/result.mp4" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );

    const p = createProvider();
    (p as any)._client = {
      subscribe: subscribeMock,
      storage: { upload: uploadMock }
    };

    await p.imageToVideo(new Uint8Array([1, 2, 3, 4]), {
      prompt: "animate",
      model: {
        id: "fal-ai/luma-dream-machine/image-to-video",
        name: "Luma i2v",
        provider: "fal_ai"
      }
    } as any);

    const input = subscribeMock.mock.calls[0][1].input;
    expect(input.image_url).toBe("https://fal.media/files/frame.png");
    expect(input.end_image_url).toBeUndefined();

    vi.unstubAllGlobals();
  });

  it("imageToVideo sends the end frame to the endpoint's end_image_url", async () => {
    const uploadMock = vi
      .fn()
      .mockResolvedValueOnce("https://fal.media/files/start.png")
      .mockResolvedValueOnce("https://fal.media/files/end.png");
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { video: { url: "https://fal.ai/result.mp4" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );
    const p = createProvider();
    (p as any)._client = { subscribe: subscribeMock, storage: { upload: uploadMock } };

    await p.imageToVideo(new Uint8Array([1, 2, 3, 4]), {
      prompt: "transition",
      endImage: new Uint8Array([5, 6, 7, 8]),
      model: { id: "fal-ai/luma-dream-machine/image-to-video", name: "Luma i2v", provider: "fal_ai" }
    } as any);

    const input = subscribeMock.mock.calls[0][1].input;
    expect(input.image_url).toBe("https://fal.media/files/start.png");
    expect(input.end_image_url).toBe("https://fal.media/files/end.png");
    vi.unstubAllGlobals();
  });

  it("imageToVideo refuses an end frame on an endpoint without one, before uploading it", async () => {
    const uploadMock = vi.fn().mockResolvedValue("https://fal.media/files/start.png");
    const subscribeMock = vi.fn();
    const p = createProvider();
    (p as any)._client = { subscribe: subscribeMock, storage: { upload: uploadMock } };

    await expect(
      p.imageToVideo(new Uint8Array([1, 2, 3, 4]), {
        prompt: "animate",
        endImage: new Uint8Array([5, 6, 7, 8]),
        model: { id: "fal-ai/ltx-video/image-to-video", name: "LTX", provider: "fal_ai" }
      } as any)
    ).rejects.toThrow("FAL model fal-ai/ltx-video/image-to-video takes no end frame");
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(subscribeMock).not.toHaveBeenCalled();
  });

  it("imageToVideo sends a numeric duration to an endpoint whose enum is numeric", async () => {
    // ltx-2.3/image-to-video/fast declares `duration: [6, 8, 10, ...]` as
    // numbers. A string comparison dropped every duration, so fal fell back
    // to its 6 s default whatever the caller asked for.
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { video: { url: "https://fal.ai/result.mp4" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );

    const p = createProvider();
    (p as any)._client = {
      subscribe: subscribeMock,
      storage: {
        upload: vi.fn().mockResolvedValue("https://fal.media/files/frame.png")
      }
    };

    await p.imageToVideo(new Uint8Array([1, 2, 3, 4]), {
      prompt: "spin",
      durationSeconds: 10,
      model: {
        id: "fal-ai/ltx-2.3/image-to-video/fast",
        name: "LTX 2.3 fast",
        provider: "fal_ai"
      }
    } as any);

    expect(subscribeMock.mock.calls[0][1].input.duration).toBe(10);

    vi.unstubAllGlobals();
  });

  // --- inpaint ---

  it("inpaint attaches the mask to the endpoint's declared mask field", async () => {
    const uploadMock = vi
      .fn()
      .mockResolvedValueOnce("https://fal.media/files/src.png")
      .mockResolvedValueOnce("https://fal.media/files/mask.png");
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { image: { url: "https://fal.ai/result.png" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );

    const p = createProvider();
    (p as any)._client = {
      subscribe: subscribeMock,
      storage: { upload: uploadMock }
    };

    // ideogram/v2/edit declares `image_url` (source) plus `mask_url`.
    await p.inpaint([new Uint8Array([1, 2, 3, 4])], {
      prompt: "fill",
      model: {
        id: "fal-ai/ideogram/v2/edit",
        name: "Ideogram Edit",
        provider: "fal_ai"
      },
      mask: new Uint8Array([5, 6, 7, 8])
    });

    expect(uploadMock).toHaveBeenCalledTimes(2);
    const input = subscribeMock.mock.calls[0][1].input;
    expect(input.image_url).toBe("https://fal.media/files/src.png");
    expect(input.mask_url).toBe("https://fal.media/files/mask.png");

    vi.unstubAllGlobals();
  });

  // --- extractImageUrl edge cases ---

  it("textToImage handles response with result.image.url format", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { image: { url: "https://fal.ai/single.png" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new ArrayBuffer(4)).body; }
      })
    );

    const p = createProvider();
    (p as any)._client = { subscribe: subscribeMock };

    const result = await p.textToImage({
      prompt: "test",
      model: { id: "fal-ai/recraft-v3", name: "Recraft", provider: "fal_ai" }
    });
    expect(result).toBeInstanceOf(Uint8Array);

    vi.unstubAllGlobals();
  });

  it("textToImage throws on unexpected response format", async () => {
    const subscribeMock = vi
      .fn()
      .mockResolvedValue({ data: { unexpected: true } });

    const p = createProvider();
    (p as any)._client = { subscribe: subscribeMock };

    await expect(
      p.textToImage({
        prompt: "test",
        model: { id: "fal-ai/flux/dev", name: "FLUX", provider: "fal_ai" }
      })
    ).rejects.toThrow("Unexpected FAL image response");
  });

  it("textToImage throws on failed download", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { images: [{ url: "https://fal.ai/result.png" }] }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 500, headers: new Headers() })
    );

    const p = createProvider();
    (p as any)._client = { subscribe: subscribeMock };

    await expect(
      p.textToImage({
        prompt: "test",
        model: { id: "fal-ai/flux/dev", name: "FLUX", provider: "fal_ai" }
      })
    ).rejects.toThrow("Failed to download FAL result: 500");

    vi.unstubAllGlobals();
  });
});

describe("FalProvider — TTS", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("discovers TTS models from the manifest", async () => {
    const p = createProvider();
    const models = await p.getAvailableTTSModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m.provider === "fal_ai")).toBe(true);
    expect(models.map((m) => m.id)).toContain("fal-ai/dia-tts");
  });

  it("does not stream PCM (uses the encoded path)", () => {
    expect(createProvider().supportsStreamingTextToSpeech()).toBe(false);
  });

  it("textToSpeechEncoded subscribes, downloads, and sniffs the mime", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { audio: { url: "https://fal.ai/out.mp3" } }
    });
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(mp3).body; }
      })
    );

    const p = createProvider("key");
    (p as any)._client = { subscribe: subscribeMock };

    const result = await p.textToSpeechEncoded({
      text: "hello world",
      model: "fal-ai/dia-tts"
    });
    expect(result?.mimeType).toBe("audio/mpeg");
    expect(result?.data).toEqual(mp3);
    expect(subscribeMock.mock.calls[0][1].input.text).toBe("hello world");

    vi.unstubAllGlobals();
  });

  it("routes the voice to the endpoint's enumerated speaker field", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { audio: { url: "https://fal.ai/out.mp3" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new Uint8Array([0xff, 0xfb])).body; }
      })
    );
    const p = createProvider("key");
    (p as any)._client = { subscribe: subscribeMock };

    await p.textToSpeechEncoded({
      text: "hi",
      model: "fal-ai/vibevoice/0.5b",
      voice: "Emma"
    });
    const input = subscribeMock.mock.calls[0][1].input;
    expect(input.speaker).toBe("Emma");
    expect(input.script).toBe("hi");

    vi.unstubAllGlobals();
  });

  it("fills a required speaker and rejects an unknown voice before the request", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { audio: { url: "https://fal.ai/out.mp3" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new Uint8Array([0xff, 0xfb])).body; }
      })
    );
    const p = createProvider("key");
    (p as any)._client = { subscribe: subscribeMock };

    await p.textToSpeechEncoded({ text: "hi", model: "fal-ai/vibevoice/0.5b" });
    expect(subscribeMock.mock.calls[0][1].input.speaker).toBe("Frank");

    await expect(
      p.textToSpeechEncoded({ text: "hi", model: "fal-ai/vibevoice/0.5b", voice: "Alice" })
    ).rejects.toThrow(/Frank, Wayne/);
    expect(subscribeMock).toHaveBeenCalledTimes(1);

    vi.unstubAllGlobals();
  });

  it("sends free voice ids to ElevenLabs and Kling's voice_id field", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { audio: { url: "https://fal.ai/out.mp3" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        arrayBuffer: () => Promise.resolve(new Uint8Array([0xff, 0xfb]).buffer)
      })
    );
    const p = createProvider("key");
    (p as any)._client = { subscribe: subscribeMock };
    const inputFor = async (model: string, voice: string) => {
      subscribeMock.mockClear();
      await p.textToSpeechEncoded({ text: "hi", model, voice });
      return subscribeMock.mock.calls[0][1].input as Record<string, unknown>;
    };

    expect((await inputFor("fal-ai/elevenlabs/tts/eleven-v3", "myClonedVoice01")).voice)
      .toBe("myClonedVoice01");
    // A NodeTool voice name and a retired Default voice become ElevenLabs ids.
    expect((await inputFor("fal-ai/elevenlabs/tts/eleven-v3", "Elara")).voice)
      .toBe("WQP7cQUF5aAS6Axh5yaa");
    expect((await inputFor("fal-ai/elevenlabs/tts/multilingual-v2", "Roger")).voice)
      .toBe("gOupLcAkjEnguROwi4oS");
    expect((await inputFor("fal-ai/kling-video/v1/tts", "AOT")).voice_id).toBe("AOT");

    vi.unstubAllGlobals();
  });

  it("offers the NodeTool ElevenLabs voices and Kling's voice_id presets", async () => {
    const models = await createProvider("key").getAvailableTTSModels();
    const byId = new Map(models.map((m) => [m.id, m]));
    expect(byId.get("fal-ai/elevenlabs/tts/eleven-v3")?.voices).toContain("Elara");
    expect(byId.get("fal-ai/kling-video/v1/tts")?.voices).toContain("AOT");
  });
});

describe("FalProvider — music", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("advertises text_to_music and discovers music models", async () => {
    const p = createProvider();
    expect(p.getCapabilities()).toContain("text_to_music");
    const models = await p.getAvailableMusicModels();
    expect(models.length).toBeGreaterThan(0);
    expect(models.every((m) => m.provider === "fal_ai")).toBe(true);
    // Generators list text_to_music; the song editors list their edit task.
    const generators = models.filter((m) =>
      m.supportedTasks?.includes("text_to_music")
    );
    expect(generators.length).toBeGreaterThan(0);
    const editors = models.filter((m) => !generators.includes(m));
    expect(editors.map((m) => m.supportedTasks?.[0]).sort()).toEqual([
      "music_cover",
      "music_extend",
      "music_inpaint",
      "music_inpaint",
      "music_inpaint"
    ]);
  });

  it("sends ElevenLabs Music duration in milliseconds", async () => {
    const subscribe = vi.fn().mockResolvedValue({
      data: { audio: { url: "https://fal.ai/song.mp3" } }
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(new Uint8Array([0xff, 0xfb])).body; }
      })
    );
    try {
      const { createFalClient } = await import("@fal-ai/client");
      vi.mocked(createFalClient).mockReturnValueOnce({
        subscribe
      } as ReturnType<typeof createFalClient>);
      await createProvider().textToMusic({
        model: {
          id: "fal-ai/elevenlabs/music",
          name: "ElevenLabs Music",
          provider: "fal_ai"
        },
        prompt: "Warm ambient piano",
        durationSeconds: 60
      });
      expect(subscribe).toHaveBeenCalledWith(
        "fal-ai/elevenlabs/music",
        expect.objectContaining({
          input: expect.objectContaining({
            prompt: "Warm ambient piano",
            music_length_ms: 60000
          })
        })
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("textToMusic subscribes with the prompt and downloads the audio", async () => {
    const subscribeMock = vi.fn().mockResolvedValue({
      data: { audio: { url: "https://fal.ai/song.mp3" } }
    });
    const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        get body() { return new Response(mp3).body; }
      })
    );

    const p = createProvider("key");
    (p as any)._client = { subscribe: subscribeMock };

    const signal = new AbortController().signal;
    const result = await p.textToMusic({
      signal,
      model: {
        id: "cassetteai/music-generator",
        name: "Cassette",
        provider: "fal_ai"
      },
      prompt: "upbeat synthwave",
      durationSeconds: 12
    });
    expect(result.mimeType).toBe("audio/mpeg");
    expect(result.data).toEqual(mp3);
    expect(subscribeMock.mock.calls[0][1].abortSignal).toBe(signal);
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.signal).toBe(signal);
    expect(subscribeMock.mock.calls[0][1].input.prompt).toBe("upbeat synthwave");

    vi.unstubAllGlobals();
  });

  it("refuses reference audio before upload instead of dropping it", async () => {
    const upload = vi.fn();
    const subscribe = vi.fn();
    const p = createProvider();
    (p as unknown as { _client: unknown })._client = { subscribe, storage: { upload } };
    await expect(p.referenceToVideo({ images: [new Uint8Array([0x89, 0x50, 0x4e, 0x47])], videos: [], audios: [new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])] }, { model: { id: "minimax/h3/reference-to-video", name: "h3", provider: "fal_ai" }, prompt: "x" })).rejects.toThrow("FAL model minimax/h3/reference-to-video does not support reference audio");
    expect(upload).not.toHaveBeenCalled();
    expect(subscribe).not.toHaveBeenCalled();
  });
});
