import { createServer } from "node:http";
import { describe, it, expect, vi } from "vitest";
import {
  MinimaxProvider,
  postJsonWithLongTimeout
} from "../../src/providers/minimax-provider.js";
import type {
  ImageModel,
  Message,
  VideoModel
} from "../../src/providers/types.js";
import {
  chatJsonResponse,
  chatSSEResponse,
  requestBodyOf,
  mockChatFetch
} from "./helpers/compat-fetch.js";

describe("MinimaxProvider", () => {
  it("throws if MINIMAX_API_KEY is missing", () => {
    expect(() => new MinimaxProvider({})).toThrow(
      "MINIMAX_API_KEY is required"
    );
  });

  it("reports provider id as minimax", () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any }
    );
    expect(provider.provider).toBe("minimax");
  });

  it("returns required secrets", () => {
    expect(MinimaxProvider.requiredSecrets()).toEqual(["MINIMAX_API_KEY"]);
  });

  it("returns container env with MINIMAX_API_KEY", () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "test-key" },
      { client: {} as any }
    );
    expect(provider.getContainerEnv()).toEqual({
      MINIMAX_API_KEY: "test-key"
    });
  });

  it("has tool support for all models", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any }
    );
    expect(await provider.hasToolSupport("MiniMax-M2.7")).toBe(true);
  });

  it("returns a static language model catalogue", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any }
    );
    const models = await provider.getAvailableLanguageModels();
    expect(models.map((m) => m.id)).toContain("MiniMax-M3.1-Flash");
    expect(models.map((m) => m.id)).toContain("MiniMax-M4");
    expect(models.map((m) => m.id)).toContain("MiniMax-M2.7");
    expect(models.every((m) => m.provider === "minimax")).toBe(true);
  });

  it("exposes image, video, and tts model catalogues", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any }
    );

    const images = await provider.getAvailableImageModels();
    expect(images.map((m) => m.id)).toContain("image-01");

    const videos = await provider.getAvailableVideoModels();
    expect(videos.map((m) => m.id)).toEqual(
      expect.arrayContaining([
        "MiniMax-Hailuo-2.3",
        "MiniMax-Hailuo-2.3-Fast",
        "MiniMax-Hailuo-02"
      ])
    );

    const tts = await provider.getAvailableTTSModels();
    expect(tts.map((m) => m.id)).toEqual(
      expect.arrayContaining(["speech-2.8-hd", "speech-2.6-turbo"])
    );
    expect(tts[0].voices?.length ?? 0).toBeGreaterThan(5);

    expect(await provider.getAvailableASRModels()).toEqual([]);
    expect(await provider.getAvailableEmbeddingModels()).toEqual([]);
  });

  it("rejects unsupported modalities explicitly", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any }
    );
    await expect(
      provider.automaticSpeechRecognition({
        audio: new Uint8Array([1, 2, 3]),
        model: "whisper"
      })
    ).rejects.toThrow(/automaticSpeechRecognition/);
    await expect(
      provider.generateEmbedding({ text: "hi", model: "embo-01" })
    ).rejects.toThrow(/generateEmbedding/);
  });

  it("generates images via the MiniMax REST endpoint", async () => {
    const base64Png = Buffer.from("abcd").toString("base64");
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: { image_base64: [base64Png, base64Png] },
        base_resp: { status_code: 0 }
      })
    });

    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    const model: ImageModel = {
      id: "image-01",
      name: "image-01",
      provider: "minimax"
    };
    const images = await provider.textToImages(
      { model, prompt: "a cat", width: 1024, height: 1024 },
      2
    );

    expect(images).toHaveLength(2);
    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.minimax.io/v1/image_generation",
      expect.objectContaining({ method: "POST" })
    );
    const body = JSON.parse(
      (mockFetch.mock.calls[0][1] as { body: string }).body
    );
    expect(body.model).toBe("image-01");
    expect(body.n).toBe(2);
    expect(body.aspect_ratio).toBe("1:1");
    expect(body.response_format).toBe("base64");
  });

  it.each([
    ["MiniMax-H3-Image", "international", "api.minimax.io"],
    ["MiniMax-H3-Image-Highspeed", "china", "api.minimax.cn"]
  ])("generates with %s in %s", async (id, region, host) => {
    const fetchFn = vi.fn().mockResolvedValue(Response.json({
      data: [{ b64_json: "AQI=" }], request_id: "h3-1"
    }));
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k", MINIMAX_IMAGE_REGION: region },
      { client: {} as any, fetchFn }
    );
    const model = (await provider.getAvailableImageModels()).find((item) => item.id === id)!;
    expect(model.supportedTasks).toEqual(["text_to_image"]);
    expect(await provider.textToImage({ model, prompt: "a lighthouse", width: 2720, height: 1536 }))
      .toEqual(Uint8Array.from([1, 2]));
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe(`https://${host}/v1/images/generations`);
    expect(JSON.parse(init.body)).toEqual({
      model: id, prompt: "a lighthouse", n: 1, response_format: "b64_json", size: "2720x1536"
    });
    await expect(provider.imageToImage([new Uint8Array([1])], { model, prompt: "edit" }))
      .rejects.toThrow(/reference images/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("posts H3 JSON via node:http without undici and honors timeout", async () => {
    const server = createServer((req, res) => {
      let raw = "";
      req.setEncoding("utf8");
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ echo: JSON.parse(raw), auth: req.headers.authorization }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw new Error("expected TCP address");
      const res = await postJsonWithLongTimeout(
        `http://127.0.0.1:${addr.port}/v1/images/generations`,
        { Authorization: "Bearer secret", "Content-Type": "application/json" },
        JSON.stringify({ model: "MiniMax-H3-Image" }),
        5_000,
        undefined,
        globalThis.fetch
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        echo: { model: "MiniMax-H3-Image" },
        auth: "Bearer secret"
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("returns the billed H3 images in a partially successful batch", async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(Response.json({
      data: [{ url: "https://8.8.8.8/image.jpg" }, { error: { message: "rejected" } }]
    })).mockResolvedValueOnce(new Response(new Uint8Array([9])));
    const provider = new MinimaxProvider({ MINIMAX_API_KEY: "k" }, { client: {} as any, fetchFn });
    const model: ImageModel = { id: "MiniMax-H3-Image", name: "MiniMax H3", provider: "minimax" };
    await expect(provider.textToImages({ model, prompt: "clouds" }, 10))
      .resolves.toEqual([Uint8Array.from([9])]);
    expect(JSON.parse(fetchFn.mock.calls[0][1].body).response_format).toBe("url");
  });

  it("forwards every reference image as a subject_reference entry for image-to-image", async () => {
    const base64Png = Buffer.from("abcd").toString("base64");
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: { image_base64: [base64Png] },
        base_resp: { status_code: 0 }
      })
    });

    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    const model: ImageModel = {
      id: "image-01",
      name: "image-01",
      provider: "minimax"
    };
    await provider.imageToImage(
      [new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3])],
      { model, prompt: "restyle" }
    );

    const body = JSON.parse(
      (mockFetch.mock.calls[0][1] as { body: string }).body
    );
    expect(body.subject_reference).toHaveLength(3);
    expect(body.subject_reference).toEqual([
      { type: "character", image_file: expect.stringContaining("data:image/png;base64,") },
      { type: "character", image_file: expect.stringContaining("data:image/png;base64,") },
      { type: "character", image_file: expect.stringContaining("data:image/png;base64,") }
    ]);
  });

  it("surfaces MiniMax base_resp errors", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        base_resp: { status_code: 1001, status_msg: "invalid api key" }
      })
    });
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );
    const model: ImageModel = {
      id: "image-01",
      name: "image-01",
      provider: "minimax"
    };
    await expect(
      provider.textToImage({ model, prompt: "cat" })
    ).rejects.toThrow(/invalid api key/);
  });

  it("submits a video task and polls until success", async () => {
    const responses: Array<() => Promise<any>> = [
      async () => ({
        ok: true,
        json: async () => ({
          task_id: "task-42",
          base_resp: { status_code: 0 }
        })
      }),
      async () => ({
        ok: true,
        json: async () => ({ status: "Processing" })
      }),
      async () => ({
        ok: true,
        json: async () => ({ status: "Success", file_id: "file-9" })
      }),
      async () => ({
        ok: true,
        json: async () => ({
          file: { download_url: "https://cdn.minimax.io/video.mp4" },
          base_resp: { status_code: 0 }
        })
      }),
      async () => ({
        ok: true,
        // The download now goes through safeFetch, which inspects response
        // headers for redirects; provide a no-op headers accessor.
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([7, 7, 7]).buffer
      })
    ];
    const mockFetch = vi.fn(async (..._args: unknown[]) => {
      const next = responses.shift();
      if (!next) throw new Error("unexpected fetch call");
      return next();
    });

    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    const model: VideoModel = {
      id: "MiniMax-Hailuo-02",
      name: "Hailuo 02",
      provider: "minimax"
    };

    // Patch the poll interval via a private method call – speed up test.
    // Monkey-patch setTimeout to fire immediately.
    const realSetTimeout = globalThis.setTimeout;
    (globalThis as any).setTimeout = (fn: () => void, _ms: number) =>
      realSetTimeout(fn, 0);

    try {
      const bytes = await provider.textToVideo({
        model,
        prompt: "a cat surfing",
        durationSeconds: 6,
        resolution: "768p"
      });
      expect(Array.from(bytes)).toEqual([7, 7, 7]);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }

    const urls = mockFetch.mock.calls.map((c) => c[0] as string);
    expect(urls[0]).toBe("https://api.minimax.io/v1/video_generation");
    expect(urls[1]).toContain("/v1/query/video_generation?task_id=task-42");
    expect(urls[3]).toContain("/v1/files/retrieve?file_id=file-9");
    expect(urls[4]).toBe("https://cdn.minimax.io/video.mp4");
  });

  it("rejects image requests for more than 9 images", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: vi.fn() as any }
    );
    const model: ImageModel = {
      id: "image-01",
      name: "image-01",
      provider: "minimax"
    };
    await expect(
      provider.textToImages({ model, prompt: "cat" }, 10)
    ).rejects.toThrow(/at most 9 images/);
  });

  it("marks Hailuo 2.3 Fast as image-to-video only", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any }
    );
    const models = await provider.getAvailableVideoModels();
    const fast = models.find((m) => m.id === "MiniMax-Hailuo-2.3-Fast");
    expect(fast?.supportedTasks).toEqual(["image_to_video"]);
  });

  it("sends a subject_reference instead of first_frame_image for S2V-01", async () => {
    const responses: Array<() => Promise<any>> = [
      async () => ({
        ok: true,
        json: async () => ({ task_id: "t", base_resp: { status_code: 0 } })
      }),
      async () => ({
        ok: true,
        json: async () => ({ status: "Success", file_id: "f" })
      }),
      async () => ({
        ok: true,
        json: async () => ({
          file: { download_url: "https://cdn.minimax.io/v.mp4" },
          base_resp: { status_code: 0 }
        })
      }),
      async () => ({
        ok: true,
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([1]).buffer
      })
    ];
    const mockFetch = vi.fn(async () => {
      const next = responses.shift();
      if (!next) throw new Error("unexpected fetch call");
      return next();
    });
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );
    const model: VideoModel = {
      id: "S2V-01",
      name: "Subject",
      provider: "minimax"
    };
    await provider.referenceToVideo({ images: [new Uint8Array([1, 2, 3])], videos: [] }, {
      model,
      prompt: "wave",
    });
    const body = JSON.parse(
      (mockFetch.mock.calls[0][1] as { body: string }).body
    );
    expect(body.first_frame_image).toBeUndefined();
    // S2V-01 is fixed at 6s/720P; the API rejects these parameters.
    expect(body.duration).toBeUndefined();
    expect(body.resolution).toBeUndefined();
    expect(body.subject_reference).toEqual([
      {
        type: "character",
        image: [expect.stringContaining("data:image/png;base64,")]
      }
    ]);
  });

  it("sends last_frame_image on Hailuo-02 and refuses an end frame elsewhere", async () => {
    const submitBodies: Array<Record<string, unknown>> = [];
    const mockFetch = vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.endsWith("/v1/video_generation")) {
        submitBodies.push(JSON.parse(init!.body!));
        return { ok: true, json: async () => ({ task_id: "t", base_resp: { status_code: 0 } }) };
      }
      if (url.includes("/v1/query/")) {
        return { ok: true, json: async () => ({ status: "Success", file_id: "f" }) };
      }
      if (url.includes("/v1/files/retrieve")) {
        return { ok: true, json: async () => ({ file: { download_url: "https://cdn.minimax.io/v.mp4" }, base_resp: { status_code: 0 } }) };
      }
      return { ok: true, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([1]).buffer };
    });
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await provider.imageToVideo(png, {
      model: { id: "MiniMax-Hailuo-02", name: "Hailuo 02", provider: "minimax" },
      prompt: "transition",
      endImage: png
    });
    expect(submitBodies[0].first_frame_image).toMatch(/^data:image\/png;base64,/);
    expect(submitBodies[0].last_frame_image).toMatch(/^data:image\/png;base64,/);

    await expect(provider.imageToVideo(png, {
      model: { id: "MiniMax-Hailuo-2.3", name: "Hailuo 2.3", provider: "minimax" },
      prompt: "transition",
      endImage: png
    })).rejects.toThrow("MiniMax model MiniMax-Hailuo-2.3 takes no end frame");
    expect(submitBodies).toHaveLength(1);
  });

  it("omits duration/resolution for 01-series models and clamps Hailuo combos", async () => {
    const submitBodies: Array<Record<string, unknown>> = [];
    const mockFetch = vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.endsWith("/v1/video_generation")) {
        submitBodies.push(JSON.parse(init!.body!));
        return {
          ok: true,
          json: async () => ({ task_id: "t", base_resp: { status_code: 0 } })
        };
      }
      if (url.includes("/v1/query/")) {
        return {
          ok: true,
          json: async () => ({ status: "Success", file_id: "f" })
        };
      }
      if (url.includes("/v1/files/retrieve")) {
        return {
          ok: true,
          json: async () => ({
            file: { download_url: "https://cdn.minimax.io/v.mp4" },
            base_resp: { status_code: 0 }
          })
        };
      }
      return {
        ok: true,
        headers: { get: () => null },
        arrayBuffer: async () => new Uint8Array([1]).buffer
      };
    });
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    const director: VideoModel = {
      id: "T2V-01-Director",
      name: "Director",
      provider: "minimax"
    };
    await provider.textToVideo({
      model: director,
      prompt: "x",
      durationSeconds: 10,
      resolution: "1080p"
    });
    expect(submitBodies[0].duration).toBeUndefined();
    expect(submitBodies[0].resolution).toBeUndefined();

    const hailuo23: VideoModel = {
      id: "MiniMax-Hailuo-2.3",
      name: "Hailuo 2.3",
      provider: "minimax"
    };
    // 10s clips only render at 768P → 1080P downgrades.
    await provider.textToVideo({
      model: hailuo23,
      prompt: "x",
      durationSeconds: 10,
      resolution: "1080p"
    });
    expect(submitBodies[1].duration).toBe(10);
    expect(submitBodies[1].resolution).toBe("768P");

    // 512P only exists on Hailuo-02 → falls back to 768P on 2.3.
    await provider.textToVideo({
      model: hailuo23,
      prompt: "x",
      durationSeconds: 6,
      resolution: "512p"
    });
    expect(submitBodies[2].resolution).toBe("768P");
  });

  it("aborts polling when the status query reports a base_resp error", async () => {
    const responses: Array<() => Promise<any>> = [
      async () => ({
        ok: true,
        json: async () => ({ task_id: "t", base_resp: { status_code: 0 } })
      }),
      async () => ({
        ok: true,
        json: async () => ({
          base_resp: { status_code: 1004, status_msg: "auth failed" }
        })
      })
    ];
    const mockFetch = vi.fn(async () => {
      const next = responses.shift();
      if (!next) throw new Error("unexpected fetch call");
      return next();
    });
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );
    const model: VideoModel = {
      id: "MiniMax-Hailuo-02",
      name: "Hailuo 02",
      provider: "minimax"
    };
    await expect(
      provider.textToVideo({ model, prompt: "x" })
    ).rejects.toThrow(/auth failed/);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("encodes MP3 audio via the t2a_v2 endpoint", async () => {
    const audioHex = "01020304";
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: { audio: audioHex },
        base_resp: { status_code: 0 }
      })
    });

    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    const encoded = await provider.textToSpeechEncoded({
      text: "hello",
      model: "speech-2.6-hd",
      voice: "English_Insightful_Speaker",
      audioFormat: "mp3"
    });

    expect(encoded).not.toBeNull();
    expect(encoded?.mimeType).toBe("audio/mpeg");
    expect(Array.from(encoded!.data)).toEqual([1, 2, 3, 4]);

    const body = JSON.parse(
      (mockFetch.mock.calls[0][1] as { body: string }).body
    );
    expect(body.model).toBe("speech-2.6-hd");
    expect(body.voice_setting.voice_id).toBe("English_Insightful_Speaker");
    expect(body.audio_setting.format).toBe("mp3");
  });

  it("advertises text_to_music and lists music models", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: vi.fn() as any }
    );
    expect(provider.getCapabilities()).toContain("text_to_music");
    const models = await provider.getAvailableMusicModels();
    expect(models.map((m) => m.id)).toContain("music-2.6");
    expect(models.every((m) => m.provider === "minimax")).toBe(true);
  });

  it("generates music via the music_generation endpoint", async () => {
    const audioHex = "0a0b0c";
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: { audio: audioHex },
        base_resp: { status_code: 0 }
      })
    });

    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );

    const encoded = await provider.textToMusic({
      model: { id: "music-2.6", name: "MiniMax Music 2.6", provider: "minimax" },
      prompt: "an upbeat pop song",
      lyrics: "[Verse]\nHello world"
    });

    expect(encoded.mimeType).toBe("audio/mpeg");
    expect(Array.from(encoded.data)).toEqual([10, 11, 12]);

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain("/v1/music_generation");
    const body = JSON.parse(
      (mockFetch.mock.calls[0][1] as { body: string }).body
    );
    expect(body.model).toBe("music-2.6");
    expect(body.prompt).toBe("an upbeat pop song");
    expect(body.lyrics).toBe("[Verse]\nHello world");
    expect(body.output_format).toBe("hex");
  });

  it("requests an instrumental when no lyrics are given", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: { audio: "00" },
        base_resp: { status_code: 0 }
      })
    });
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );
    await provider.textToMusic({
      model: { id: "music-2.6", name: "MiniMax Music 2.6", provider: "minimax" },
      prompt: "lofi beats"
    });
    const body = JSON.parse(
      (mockFetch.mock.calls[0][1] as { body: string }).body
    );
    expect(body.lyrics).toBeUndefined();
    expect(body.is_instrumental).toBe(true);
  });

  it("lists the cover model under music_cover only", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: vi.fn() as any }
    );
    expect(provider.getCapabilities()).toContain("music_cover");
    const models = await provider.getAvailableMusicModels();
    expect(models.find((m) => m.id === "music-cover")?.supportedTasks).toEqual([
      "music_cover"
    ]);
    expect(models.find((m) => m.id === "music-3.0")?.supportedTasks).toEqual([
      "text_to_music"
    ]);
  });

  it("covers a song with music-cover and the source as base64", async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: { audio: "0102" },
        base_resp: { status_code: 0 }
      })
    });
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );
    const encoded = await provider.musicCover(new Uint8Array([7, 8, 9]), {
      model: { id: "music-cover", name: "MiniMax Music Cover", provider: "minimax" },
      prompt: "acoustic folk cover, warm vocals",
      audioFormat: "wav"
    });
    expect(encoded.mimeType).toBe("audio/wav");
    expect(Array.from(encoded.data)).toEqual([1, 2]);
    expect(mockFetch.mock.calls[0][0]).toContain("/v1/music_generation");
    const body = JSON.parse(
      (mockFetch.mock.calls[0][1] as { body: string }).body
    );
    expect(body.model).toBe("music-cover");
    expect(body.prompt).toBe("acoustic folk cover, warm vocals");
    expect(body.audio_base64).toBe(Buffer.from([7, 8, 9]).toString("base64"));
    expect(body.lyrics).toBeUndefined();
    expect(body.is_instrumental).toBeUndefined();
    expect(body.audio_setting.format).toBe("wav");
  });

  it("refuses a cover without a style prompt", async () => {
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: vi.fn() as any }
    );
    await expect(
      provider.musicCover(new Uint8Array([1]), {
        model: { id: "music-cover", name: "c", provider: "minimax" }
      })
    ).rejects.toThrow("style prompt");
  });

  it.each([undefined, "low", "medium", "high", "xhigh", "max"] as const)(
    "sends M4 effort %s and the requested output budget",
    async (effort) => {
      const fetchFn = mockChatFetch(chatJsonResponse({ choices: [{ message: { content: "43" } }] }));
      const provider = new MinimaxProvider({ MINIMAX_API_KEY: "k" }, { fetchFn });
      const args = { model: "MiniMax-M4", messages: [], effort, maxTokens: 262_144 };
      expect((await provider.generateMessage(args)).content).toBe("43");
      const wire = requestBodyOf(fetchFn);
      expect(wire.max_tokens).toBe(262_144);
      expect(wire).not.toHaveProperty("max_completion_tokens");
      expect(wire.reasoning_effort).toBe(effort);
      await expect(provider.generateMessage({ ...args, maxTokens: 262_145 })).rejects.toThrow("262144");
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  );

  it("sends M4 video as video and keeps the existing Flash defaults", async () => {
    const fetchFn = mockChatFetch(chatJsonResponse({ choices: [{ message: { content: "ok" } }] }));
    const provider = new MinimaxProvider({ MINIMAX_API_KEY: "k" }, { fetchFn });
    const model = "MiniMax-M4";
    expect(await provider.getContextWindow(model)).toBe(1_000_000);
    expect(provider.supportsVideoInputForModel(model)).toBe(true);
    expect(provider.supportsVideoInputForModel("MiniMax-M3.1-Flash")).toBe(false);
    await provider.generateMessage({ model, messages: [{ role: "user", content: [
      { type: "video", video: { mimeType: "video/mp4", data: "AQI=" } }
    ] }] });
    expect(requestBodyOf(fetchFn).messages).toEqual([{ role: "user", content: [
      { type: "video_url", video_url: { url: "data:video/mp4;base64,AQI=" } }
    ] }]);
    await provider.generateMessage({ model: "MiniMax-M3.1-Flash", messages: [], effort: "max" });
    const flash = requestBodyOf(fetchFn, 1);
    expect(flash).toHaveProperty("max_completion_tokens");
    expect(flash).not.toHaveProperty("reasoning_effort");
  });

  it.each([false, true])("replays tool reasoning on its original model (stream=%s)", async (stream) => {
    const tool = { id: "call-1", type: "function", function: { name: "lookup_color", arguments: '{"slot":23}' } };
    const first = stream ? chatSSEResponse([
      { choices: [{ delta: { reasoning_content: "step " } }] },
      { choices: [{ delta: { reasoning_content: "one", tool_calls: [{ index: 0, ...tool }] }, finish_reason: "tool_calls" }] }
    ]) : chatJsonResponse({ choices: [{ message: { content: null, reasoning_content: "step one", tool_calls: [tool] } }] });
    const fetchFn = mockChatFetch(chatJsonResponse({ choices: [{ message: { content: "cobalt" } }] }));
    fetchFn.mockResolvedValueOnce(first);
    const provider = new MinimaxProvider({ MINIMAX_API_KEY: "k" }, { fetchFn });
    const args = { model: "MiniMax-M4", messages: [] };
    let assistant: Message;
    if (stream) {
      const calls = [];
      for await (const item of provider.generateMessages(args)) {
        if ("args" in item && "id" in item) calls.push(item);
      }
      assistant = { role: "assistant", content: null, toolCalls: calls };
    } else {
      assistant = await provider.generateMessage(args);
    }
    const call = assistant.toolCalls?.[0];
    expect(call?.args).toEqual({ slot: 23 });
    const messages: Message[] = [assistant, { role: "tool", content: "cobalt", toolCallId: call?.id }];
    await provider.generateMessage({ ...args, messages });
    expect(requestBodyOf(fetchFn, 1).messages).toMatchObject([
      { role: "assistant", reasoning_content: "step one", tool_calls: [{ id: "call-1" }] },
      { role: "tool", tool_call_id: "call-1" }
    ]);
    const other = await provider.convertMessage(assistant, "MiniMax-M3.1-Flash");
    expect(other).not.toHaveProperty("reasoning_content");
  });

  it("generates a chat completion via the compat chat client", async () => {
    const fetchMock = mockChatFetch(
      chatJsonResponse({
        choices: [{ message: { content: "hi", tool_calls: null } }]
      })
    );
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { fetchFn: fetchMock as unknown as typeof fetch }
    );
    const messages: Message[] = [{ role: "user", content: "hello" }];
    const result = await provider.generateMessage({
      messages,
      model: "MiniMax-M2.7"
    });
    expect(result.role).toBe("assistant");
    expect(result.content).toBe("hi");
  });
});

describe("MinimaxProvider endpoint calls", () => {
  const json = (body: unknown) => Response.json(body);
  const make = (fetchFn: unknown) =>
    new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: fetchFn as typeof fetch }
    );

  it("supports endpoint calls", () => {
    expect(make(vi.fn()).supportsEndpointCalls()).toBe(true);
  });

  it.each([
    ["tts", "t2a_v2"],
    ["music", "music_generation"],
    ["image", "image_generation"]
  ])("posts route %s to /v1/%s with the model in the body", async (route, path) => {
    const reply = {
      data: { audio: "0102" },
      trace_id: "trace-1",
      base_resp: { status_code: 0 }
    };
    const fetchFn = vi.fn(async () => json(reply));
    const controller = new AbortController();

    const result = await make(fetchFn).callEndpoint({
      model: "m-1",
      route,
      input: { model: "m-1", text: "hi", stream: false },
      signal: controller.signal
    });

    expect(result).toEqual({ output: reply, requestId: "trace-1" });
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.minimax.io/v1/${path}`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer k",
      "Content-Type": "application/json"
    });
    expect(init.body).toBe('{"model":"m-1","text":"hi","stream":false}');
    expect(init.signal).toBe(controller.signal);
  });

  it("sends the request model even when the input omits it", async () => {
    const fetchFn = vi.fn(async () => json({ base_resp: { status_code: 0 } }));
    const result = await make(fetchFn).callEndpoint({
      model: "image-01",
      route: "image",
      input: { prompt: "x" }
    });
    const init = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(init.body).toBe('{"prompt":"x","model":"image-01"}');
    expect(result.requestId).toBeNull();
  });

  it("rejects a missing or unknown route without calling MiniMax", async () => {
    const fetchFn = vi.fn();
    const provider = make(fetchFn);
    await expect(
      provider.callEndpoint({ model: "m", input: {} })
    ).rejects.toThrow(
      "minimax endpoint route must be one of tts, music, image, video, got none"
    );
    await expect(
      provider.callEndpoint({ model: "m", route: "voice_clone", input: {} })
    ).rejects.toThrow('got "voice_clone"');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("throws the pack's HTTP and base_resp messages", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response("no", { status: 401 }))
      .mockResolvedValueOnce(
        json({ base_resp: { status_code: 1004, status_msg: "invalid api key" } })
      );
    const provider = make(fetchFn);
    await expect(
      provider.callEndpoint({ model: "m", route: "tts", input: {} })
    ).rejects.toThrow("MiniMax t2a_v2 failed: 401 no");
    await expect(
      provider.callEndpoint({ model: "m", route: "music", input: {} })
    ).rejects.toThrow(
      "MiniMax music_generation failed: invalid api key (code 1004)"
    );
  });

  it("runs the video route through submit, poll and retrieve", async () => {
    const retrieve = {
      file: { download_url: "https://cdn.minimax.io/v.mp4" },
      base_resp: { status_code: 0 }
    };
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/v1/video_generation")) {
        return json({ task_id: "task-9", base_resp: { status_code: 0 } });
      }
      if (url.includes("/v1/query/video_generation")) {
        return json({ status: "Success", file_id: "file-3" });
      }
      return json(retrieve);
    });
    const progress: unknown[] = [];

    const result = await make(fetchFn).callEndpoint({
      model: "MiniMax-Hailuo-02",
      route: "video",
      input: { model: "MiniMax-Hailuo-02", prompt: "waves" },
      onProgress: (event) => progress.push(event)
    });

    expect(result).toEqual({
      output: retrieve,
      requestId: "task-9",
      metadata: { task_id: "task-9", file_id: "file-3" }
    });
    expect(progress).toEqual([{ message: "Success" }]);
    const urls = fetchFn.mock.calls.map((call) => call[0]);
    expect(urls).toEqual([
      "https://api.minimax.io/v1/video_generation",
      "https://api.minimax.io/v1/query/video_generation?task_id=task-9",
      "https://api.minimax.io/v1/files/retrieve?file_id=file-3"
    ]);
  });

  it("retries the file retrieve after a gateway error", async () => {
    vi.useFakeTimers();
    try {
      const fetchFn = vi.fn(async (url: string) => {
        if (url.endsWith("/v1/video_generation")) {
          return json({ task_id: "t", base_resp: { status_code: 0 } });
        }
        if (url.includes("/v1/query/video_generation")) {
          return json({ status: "Success", file_id: "f" });
        }
        return fetchFn.mock.calls.filter((c) => c[0].includes("retrieve"))
          .length === 1
          ? new Response("bad gateway", { status: 502 })
          : json({ file: { download_url: "https://cdn.minimax.io/v.mp4" } });
      });
      const pending = make(fetchFn).callEndpoint({
        model: "MiniMax-Hailuo-02",
        route: "video",
        input: {}
      });
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toMatchObject({ requestId: "t" });
      expect(
        fetchFn.mock.calls.filter((c) => c[0].includes("retrieve"))
      ).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("downloads result URLs through safeFetch on the provider fetch", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(Uint8Array.from([1, 2, 3])))
      .mockResolvedValueOnce(new Response("gone", { status: 404 }));
    const provider = make(fetchFn);
    const bytes = await provider.downloadMedia("https://cdn.minimax.io/a.mp3");
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(fetchFn.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
    await expect(
      provider.downloadMedia("https://cdn.minimax.io/b.mp3")
    ).rejects.toThrow(
      "Failed to download MiniMax file from https://cdn.minimax.io/b.mp3"
    );
  });

  it("refuses a private download URL before fetching it", async () => {
    const fetchFn = vi.fn();
    await expect(
      make(fetchFn).downloadMedia("http://169.254.169.254/latest")
    ).rejects.toThrow();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does not upload media, because MiniMax takes images inline", async () => {
    await expect(
      make(vi.fn()).uploadMedia({
        bytes: Uint8Array.from([1]),
        mimeType: "image/png"
      })
    ).rejects.toThrow("minimax does not support media uploads");
  });
});

describe("MinimaxProvider region", () => {
  const INTL = "https://api.minimax.io";
  const CN = "https://api.minimax.cn";
  const urlOf = (input: unknown) =>
    input instanceof Request ? input.url : String(input);

  /** One reply that satisfies every MiniMax endpoint family the provider calls. */
  const reply = (url: string): Response => {
    if (url.endsWith("/chat/completions")) {
      return chatJsonResponse({
        choices: [{ message: { content: "ok", tool_calls: null } }]
      });
    }
    if (url.includes("/v1/query/video_generation")) {
      return Response.json({ status: "Success", file_id: "file-1" });
    }
    if (url.includes("/v1/files/retrieve")) {
      return Response.json({
        file: { download_url: "https://cdn.minimax.io/v.mp4" },
        base_resp: { status_code: 0 }
      });
    }
    if (url.endsWith("/v1/images/generations")) {
      return Response.json({ data: [{ b64_json: "AQI=" }] });
    }
    return Response.json({
      task_id: "task-1",
      data: { audio: "0102" },
      base_resp: { status_code: 0 }
    });
  };

  async function hostsFor(secrets: Record<string, string | undefined>) {
    const fetchFn = vi.fn(async (input: unknown) => reply(urlOf(input)));
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k", ...secrets },
      { fetchFn: fetchFn as unknown as typeof fetch }
    );
    await provider.generateMessage({
      messages: [{ role: "user", content: "hi" }],
      model: "MiniMax-M2"
    });
    for (const route of ["tts", "music", "image", "video"]) {
      await provider.callEndpoint({ model: "m", route, input: {} });
    }
    const h3: ImageModel = { id: "MiniMax-H3-Image", name: "H3", provider: "minimax" };
    await provider.textToImage({ model: h3, prompt: "p", width: 1024, height: 1024 });
    return fetchFn.mock.calls.map((call) => urlOf(call[0]));
  }

  const paths = (base: string, h3Base = base) => [
    `${base}/v1/chat/completions`,
    `${base}/v1/t2a_v2`,
    `${base}/v1/music_generation`,
    `${base}/v1/image_generation`,
    `${base}/v1/video_generation`,
    `${base}/v1/query/video_generation?task_id=task-1`,
    `${base}/v1/files/retrieve?file_id=file-1`,
    `${h3Base}/v1/images/generations`
  ];

  it.each([[undefined], [""], ["mars"], ["international"]])(
    "keeps every endpoint on the international host for MINIMAX_REGION=%j",
    async (region) => {
      expect(await hostsFor({ MINIMAX_REGION: region })).toEqual(paths(INTL));
    }
  );

  it("moves chat, speech, music, image, video and H3 to the China host", async () => {
    expect(await hostsFor({ MINIMAX_REGION: "china" })).toEqual(paths(CN));
  });

  it("lets MINIMAX_IMAGE_REGION override MINIMAX_REGION for H3 only", async () => {
    expect(
      await hostsFor({ MINIMAX_REGION: "china", MINIMAX_IMAGE_REGION: "international" })
    ).toEqual(paths(CN, INTL));
    expect(await hostsFor({ MINIMAX_IMAGE_REGION: "china" })).toEqual(paths(INTL, CN));
  });
});

describe("MinimaxProvider reference-to-video audio", () => {
  it("refuses reference audio instead of dropping it", async () => {
    const mockFetch = vi.fn();
    const provider = new MinimaxProvider(
      { MINIMAX_API_KEY: "k" },
      { client: {} as any, fetchFn: mockFetch as any }
    );
    await expect(
      provider.referenceToVideo(
        { images: [new Uint8Array([1, 2, 3])], videos: [], audios: [new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])] },
        { model: { id: "S2V-01", name: "Subject", provider: "minimax" }, prompt: "wave" }
      )
    ).rejects.toThrow("MiniMax model S2V-01 does not support reference audio");
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
