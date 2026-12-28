import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioRouterProvider } from "../../src/providers/studiorouter-provider.js";

const recordGenerationReceipt = vi.fn();
const recordGenerationReceiptAsync = vi.fn(async () => {});
const safeFetch = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
vi.mock("../../src/generation-receipt.js", () => ({ recordGenerationReceipt, recordGenerationReceiptAsync }));
vi.mock("../../src/providers/safe-url.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/providers/safe-url.js")>()),
  safeFetch
}));

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const API = "https://api.studiorouter.com";
const OUTPUT = `${API}/files/out.mp4`;

// Trimmed from GET https://api.studiorouter.com/v1/models.
const resolution = (...values: string[]) => ({ name: "resolution", type: "string", values });
const ratio = (...values: string[]) => ({ name: "aspect_ratio", type: "string", values });
const duration = { name: "duration", type: "integer", min: 4, max: 30, default: 5 };
const seed = { name: "seed", type: "integer", min: 0, max: 2147483647 };
const CATALOG = {
  data: [
    {
      id: "seedance-2.6",
      name: "Seedance 2.6",
      type: "video",
      modes: [
        { mode: "text", inputs: [], options: [resolution("480p", "720p", "1080p"), duration, ratio("16:9", "9:16"), seed] },
        { mode: "first_frame", inputs: [{ name: "image" }], options: [resolution("480p", "720p", "1080p"), duration] },
        {
          mode: "first_last_frame",
          inputs: [{ name: "image" }, { name: "last_image" }],
          options: [resolution("480p", "720p", "1080p"), duration]
        }
      ]
    },
    {
      id: "wan-3.0",
      name: "Wan 3.0",
      type: "video",
      modes: [
        { mode: "text", inputs: [], options: [resolution("480p", "720p"), duration, { name: "negative_prompt", type: "string" }] },
        { mode: "first_frame", inputs: [{ name: "image" }], options: [resolution("480p", "720p"), duration] }
      ]
    },
    {
      id: "nano-banana-3",
      name: "Nano Banana 3",
      type: "image",
      modes: [
        {
          mode: "text_to_image",
          inputs: [],
          options: [resolution("1k", "2k", "4k"), ratio("1:1", "16:9", "9:16"), { name: "transparent_background", type: "boolean" }]
        },
        {
          mode: "image_edit",
          inputs: [{ name: "images", max: 2 }],
          options: [resolution("1k", "2k", "4k"), ratio("1:1", "16:9", "9:16")]
        }
      ]
    },
    {
      id: "gpt-image-2.6-flare",
      name: "GPT Image 2.6 Flare",
      type: "image",
      modes: [
        {
          mode: "text_to_image",
          inputs: [],
          options: [resolution("1k", "2k"), ratio("1:1", "16:9"), { name: "quality", type: "string", values: ["low", "medium", "high"] }]
        }
      ]
    },
    { id: "bytedance-video-upscaler", name: "Upscaler", type: "video", modes: [{ mode: "upscale", inputs: [{ name: "video" }], options: [] }] },
    { id: "seed-audio-1.5", name: "Seed Audio 1.5", type: "audio", modes: [{ mode: "text_to_audio", inputs: [], options: [] }] }
  ]
};

const reply = (body: object, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
const job = (status: string, extra: Record<string, unknown> = {}, code = 200) =>
  reply({ id: "job_1", object: "video", status, output: [], error: null, cost_usd: null, ...extra }, code);
const done = () => job("succeeded", { output: [{ url: OUTPUT, content_type: "video/mp4" }], cost_usd: 0.345 });
const uploaded = (name: string) => reply({ url: `${API}/files/${name}`, content_type: "image/png", size_bytes: 12 }, 201);
const apiError = (status: number, code: string, message: string) => reply({ error: { code, message } }, status);

let provider: StudioRouterProvider;
let fetchMock: ReturnType<typeof vi.fn>;

/** Answers the model list, then the given responses in order. */
function respond(...responses: Response[]): void {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === `${API}/v1/models`) return reply(CATALOG);
    const next = responses.shift();
    if (!next) throw new Error(`Unexpected request: ${url}`);
    return next;
  });
}

interface Call { url: string; init: RequestInit; headers: Record<string, string> }
const calls = (path: string): Call[] =>
  fetchMock.mock.calls
    .map(([url, init]) => ({ url: String(url), init: init as RequestInit, headers: (init?.headers ?? {}) as Record<string, string> }))
    .filter(({ url }) => url.startsWith(`${API}${path}`));
const createdBody = () => JSON.parse(String(calls("/v1/generations")[0]?.init.body)) as Record<string, unknown>;

async function settle<T>(promise: Promise<T>): Promise<T> {
  const settled = promise.then((value) => ({ value }), (error: unknown) => ({ error }));
  await vi.runAllTimersAsync();
  const result = await settled;
  if ("error" in result) throw result.error;
  return result.value;
}

const model = (id: string) => ({ id, name: id, provider: "studiorouter" as const });

beforeEach(async () => {
  vi.useFakeTimers();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  // A fresh module per test, because the model list is cached at module level.
  vi.resetModules();
  const module = await import("../../src/providers/studiorouter-provider.js");
  provider = new module.StudioRouterProvider({ STUDIOROUTER_API_KEY: " sr_test " });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("StudioRouterProvider models", () => {
  it("requires an API key", async () => {
    const module = await import("../../src/providers/studiorouter-provider.js");
    expect(() => new module.StudioRouterProvider({})).toThrow("STUDIOROUTER_API_KEY");
    expect(module.StudioRouterProvider.requiredSecrets()).toEqual(["STUDIOROUTER_API_KEY"]);
  });

  it("lists video models from the catalog with their limits", async () => {
    respond();
    const models = await provider.getAvailableVideoModels();
    expect(models.map(({ id }) => id)).toEqual(["seedance-2.6", "wan-3.0"]);
    expect(models[0]).toMatchObject({
      name: "Seedance 2.6",
      provider: "studiorouter",
      supportedTasks: ["text_to_video", "image_to_video"],
      resolutions: ["480p", "720p", "1080p"],
      aspectRatios: ["16:9", "9:16"],
      endFrame: "optional"
    });
    expect(models[0]?.durations).toHaveLength(27);
    expect(models[1]?.endFrame).toBe("none");
  });

  it("lists image models with picker-style resolutions, and editing only where offered", async () => {
    respond();
    const models = await provider.getAvailableImageModels();
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({ supportedTasks: ["text_to_image", "image_to_image"], resolutions: ["1K", "2K", "4K"] });
    expect(models[1]?.supportedTasks).toEqual(["text_to_image"]);
  });

  it("shares one catalog request for ten minutes and does not keep a failed one", async () => {
    fetchMock.mockResolvedValueOnce(reply({}, 404));
    await expect(provider.getAvailableImageModels()).rejects.toThrow("HTTP 404");
    respond();
    await Promise.all([provider.getAvailableImageModels(), provider.getAvailableVideoModels()]);
    expect(calls("/v1/models")).toHaveLength(2);
    vi.advanceTimersByTime(10 * 60 * 1000);
    await provider.getAvailableImageModels();
    expect(calls("/v1/models")).toHaveLength(3);
  });

  it("refuses chat", async () => {
    await expect(provider.generateMessage({ messages: [], model: "x" } as never)).rejects.toThrow("chat");
  });
});

describe("StudioRouterProvider generation", () => {
  it("creates a video job, polls it, records its cost, and downloads the result", async () => {
    respond(job("queued", {}, 202), job("running"), done());
    const video = await settle(
      provider.textToVideo({ model: model("seedance-2.6"), prompt: "A kite", resolution: "720p", durationSeconds: 5, aspectRatio: "9:16", seed: 7 })
    );
    expect(video).toEqual(new Uint8Array([1, 2, 3]));
    expect(createdBody()).toEqual({
      model: "seedance-2.6",
      mode: "text",
      prompt: "A kite",
      inputs: {},
      options: { resolution: "720p", duration: 5, aspect_ratio: "9:16", seed: 7 }
    });
    const [create] = calls("/v1/generations");
    expect(create?.headers).toMatchObject({ Authorization: "Bearer sr_test" });
    expect(create?.headers["Idempotency-Key"]).toMatch(/^nodetool-/);
    expect(calls("/v1/jobs/")[0]?.url).toBe(`${API}/v1/jobs/job_1?wait=30`);
    expect(recordGenerationReceiptAsync).toHaveBeenCalledWith({ provider_request_id: "job_1" });
    expect(recordGenerationReceipt).toHaveBeenCalledWith({
      cost: { amount: 0.345, currency: "USD", billing_unit: "usd", quantity: 0.345, unit_price: 1 }
    });
    // The key stays with the API.
    expect(safeFetch.mock.calls[0]).toEqual([OUTPUT, { signal: undefined }]);
  });

  it("uploads the first and last frame, and leaves out an aspect ratio the frames decide", async () => {
    respond(uploaded("a.png"), uploaded("b.jpg"), done());
    await settle(
      provider.imageToVideo(PNG, { model: model("seedance-2.6"), prompt: "Fly", endImage: JPEG, aspectRatio: "16:9", durationSeconds: 90 })
    );
    expect(calls("/v1/files").map(({ headers }) => headers["Content-Type"])).toEqual(["image/png", "image/jpeg"]);
    expect(calls("/v1/files")[0]?.init.body).toEqual(PNG);
    expect(createdBody()).toMatchObject({
      mode: "first_last_frame",
      inputs: { image: `${API}/files/a.png`, last_image: `${API}/files/b.jpg` },
      options: { duration: 30 }
    });
    expect(createdBody().options).not.toHaveProperty("aspect_ratio");
  });

  it("refuses a last frame the model cannot use before uploading anything", async () => {
    respond();
    await expect(
      settle(provider.imageToVideo(PNG, { model: model("wan-3.0"), prompt: "Fly", endImage: JPEG }))
    ).rejects.toThrow("does not support first last frame");
    expect(calls("/v1/files")).toHaveLength(0);
  });

  it("edits images in order, up to the model's limit", async () => {
    respond(uploaded("a.png"), uploaded("b.jpg"), done());
    await settle(provider.imageToImage([PNG, JPEG], { model: model("nano-banana-3"), prompt: "Merge", resolution: "2K" }));
    expect(createdBody()).toMatchObject({
      mode: "image_edit",
      inputs: { images: [`${API}/files/a.png`, `${API}/files/b.jpg`] },
      options: { resolution: "2k" }
    });
    await expect(
      settle(provider.imageToImage([PNG, PNG, PNG], { model: model("nano-banana-3"), prompt: "Merge" }))
    ).rejects.toThrow("at most 2 images");
    await expect(
      settle(provider.imageToImage([new Uint8Array([1, 2])], { model: model("nano-banana-3"), prompt: "Merge" }))
    ).rejects.toThrow("JPEG, PNG, WebP, or GIF");
  });

  it.each([
    ["the nearest resolution", "wan-3.0", { resolution: "1080p" }, { resolution: "720p" }],
    ["an uppercase 4K", "seedance-2.6", { resolution: "4K" }, { resolution: "1080p" }],
    ["the shortest duration", "seedance-2.6", { durationSeconds: 1 }, { duration: 4 }]
  ])("sends %s a video model supports", async (_name, id, params, options) => {
    respond(done());
    await settle(provider.textToVideo({ model: model(id), prompt: "A kite", ...params }));
    expect(createdBody().options).toEqual(options);
  });

  it("maps image size, quality and transparency to what the model offers", async () => {
    respond(done());
    await settle(provider.textToImage({ model: model("gpt-image-2.6-flare"), prompt: "A cup", width: 1344, height: 768, quality: "High" }));
    expect(createdBody().options).toEqual({ aspect_ratio: "16:9", quality: "high" });
    fetchMock.mockClear();
    respond(done());
    await settle(provider.textToImage({ model: model("nano-banana-3"), prompt: "A cup", background: "transparent", quality: "high" }));
    expect(createdBody().options).toEqual({ transparent_background: true });
    await expect(
      settle(provider.textToImage({ model: model("gpt-image-2.6-flare"), prompt: "A cup", background: "transparent" }))
    ).rejects.toThrow("transparent background");
  });

  it("refuses an unsupported aspect ratio, an unknown model and an empty prompt without creating a job", async () => {
    respond();
    await expect(settle(provider.textToVideo({ model: model("seedance-2.6"), prompt: "A", aspectRatio: "4:3" }))).rejects.toThrow("16:9, 9:16, not 4:3");
    await expect(settle(provider.textToVideo({ model: model("nope"), prompt: "A" }))).rejects.toThrow("Unknown Studio Router model");
    await expect(settle(provider.textToVideo({ model: model("wan-3.0"), prompt: " " }))).rejects.toThrow("prompt");
    expect(calls("/v1/generations")).toHaveLength(0);
  });

  it("sends a negative prompt as an option where there is one, else in the prompt", async () => {
    respond(done());
    await settle(provider.textToVideo({ model: model("wan-3.0"), prompt: "A kite", negativePrompt: "text" }));
    expect(createdBody()).toMatchObject({ prompt: "A kite", options: { negative_prompt: "text" } });
    fetchMock.mockClear();
    respond(done());
    await settle(provider.textToVideo({ model: model("seedance-2.6"), prompt: "A kite", negativePrompt: "text" }));
    expect(createdBody().prompt).toBe("A kite\n\nDo not include: text");
  });
});

describe("StudioRouterProvider failures", () => {
  const generate = (signal?: AbortSignal, timeoutSeconds?: number) =>
    provider.textToVideo({ model: model("seedance-2.6"), prompt: "A kite", signal, timeoutSeconds });

  it("retries job creation with one Idempotency-Key", async () => {
    respond(reply({}, 503), done());
    await settle(generate());
    const keys = calls("/v1/generations").map(({ headers }) => headers["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
  });

  it("waits for a free slot while the account runs its maximum number of jobs", async () => {
    const full = Array.from({ length: 9 }, () => apiError(429, "too_many_jobs", "Too many generations are running."));
    respond(...full, done());
    await expect(settle(generate())).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(new Set(calls("/v1/generations").map(({ headers }) => headers["Idempotency-Key"])).size).toBe(1);
  });

  it("reports a refused request with the API's reason", async () => {
    respond(apiError(402, "insufficient_credits", "Add credit to continue."));
    await expect(settle(generate())).rejects.toThrow("HTTP 402: insufficient_credits: Add credit to continue.");
  });

  it.each(["failed", "blocked", "canceled"])("reports a %s job and records no cost", async (status) => {
    respond(job("queued", {}, 202), job(status, { error: { code: "provider_error", message: "Try again." } }));
    await expect(settle(generate())).rejects.toThrow(`job_1 ${status}: provider_error: Try again.`);
    expect(recordGenerationReceipt).not.toHaveBeenCalled();
  });

  it("retries the download of a finished job without creating another", async () => {
    safeFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    respond(done());
    await expect(settle(generate())).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(calls("/v1/generations")).toHaveLength(1);
  });

  it("names the job when the wait runs out", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url === `${API}/v1/models` ? reply(CATALOG) : job("running")
    );
    await expect(settle(generate(undefined, 20))).rejects.toThrow("job_1 was still running after 20 seconds");
  });

  it("stops polling when the run is stopped", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation(async (url: string) => {
      if (url === `${API}/v1/models`) return reply(CATALOG);
      if (url.includes("/v1/jobs/")) controller.abort(new Error("Stopped"));
      return job("running");
    });
    await expect(settle(generate(controller.signal))).rejects.toThrow("Stopped");
    expect(calls("/v1/jobs/")).toHaveLength(1);
  });
});
