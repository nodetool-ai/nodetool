import { afterEach, describe, expect, it, vi } from "vitest";
import { LooplingProvider } from "../../src/providers/loopling-provider.js";
import { recordGenerationReceipt, recordGenerationReceiptAsync } from "../../src/generation-receipt.js";
import { safeFetch } from "../../src/providers/safe-url.js";

vi.mock("../../src/generation-receipt.js", () => ({
  recordGenerationReceipt: vi.fn(),
  recordGenerationReceiptAsync: vi.fn(async () => {})
}));
vi.mock("../../src/providers/safe-url.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/providers/safe-url.js")>()),
  safeFetch: vi.fn()
}));

const API = "https://loopling.ai/v1";
const VIDEO_URL = "https://storage.example/clip.mp4?signature=abc";
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);

const provider = () => new LooplingProvider({ LOOPLING_API_KEY: "lp_test" });
// A node run passes the model's id, name and provider, and none of its limits.
const model = (id: string) => ({ id, name: id, provider: "loopling" as const });

function reply(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** A row of GET /v1/models, with the fields the provider reads. */
function row(id: string, label: string, constraints: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  return {
    id,
    object: "model",
    type: "video",
    label,
    available: true,
    availability: { resolutions: {} },
    constraints: {
      resolutions: ["480p", "720p", "1080p", "4k"],
      aspect_ratios: ["16:9", "9:16", "adaptive"],
      duration_seconds: { min: 4, max: 30 },
      frames: true,
      ...constraints
    },
    ...extra
  };
}

const MODELS = {
  object: "list",
  data: [
    row("seedance-2.6", "Seedance 2.6", {}, { availability: { resolutions: { "480p": false, "4k": true } } }),
    row("pixverse-v7", "PixVerse V7", { last_frame: false }),
    row("magi-2", "MAGI-2", { resolutions: ["1080p"], frames: false }),
    row("paused-model", "Paused", {}, { available: false }),
    row("paused-sizes", "Paused sizes", { resolutions: ["720p"] }, { availability: { resolutions: { "720p": false } } }),
    { id: "an-image-model", object: "model", type: "image", label: "Image", available: true }
  ]
};

const generation = (status: string, extra: Record<string, unknown> = {}, code = 200) =>
  reply({ id: "vgen_1", object: "video.generation", status, ...extra }, code);
const succeeded = () => generation("succeeded", { usd_payg_charged: 0.42, video: { url: VIDEO_URL } });
const failure = (status: number, message: string, type = "invalid_request_error") =>
  reply({ error: { type, code: "a_code", message, param: null, request_id: "req_1" } }, status);
const gatewayPage = () => new Response("<html>Bad gateway</html>", { status: 502 });

type Answer = Response | Error | (() => Response | Promise<Response>);

/** Answers by route, in order. The last answer of a route repeats. */
function stubApi(routes: Partial<Record<"models" | "files" | "submit" | "poll" | "cancel", Answer[]>>) {
  const answers = { models: [() => reply(MODELS)], ...routes };
  const calls: { route: string; url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = url.slice(API.length);
      const route =
        path === "/models" ? "models"
        : path === "/files" ? "files"
        : path === "/video/generations" ? "submit"
        : path.endsWith("/cancel") ? "cancel"
        : "poll";
      const seen = calls.filter((call) => call.route === route).length;
      calls.push({ route, url, init: { ...init, headers: new Headers(init.headers) } });
      const queue = answers[route] ?? [];
      const answer = queue[Math.min(seen, queue.length - 1)];
      if (!answer) throw new Error(`unexpected ${route} request`);
      if (answer instanceof Error) throw answer;
      return typeof answer === "function" ? answer() : answer.clone();
    })
  );
  const of = (route: string) => calls.filter((call) => call.route === route);
  return {
    calls,
    of,
    body: () => JSON.parse(String(of("submit")[0].init.body)) as Record<string, unknown>,
    keys: () => of("submit").map((call) => new Headers(call.init.headers).get("Idempotency-Key"))
  };
}

function stubDownload(...answers: (Response | Error)[]): void {
  for (const answer of answers) {
    if (answer instanceof Error) vi.mocked(safeFetch).mockRejectedValueOnce(answer);
    else vi.mocked(safeFetch).mockResolvedValueOnce(answer);
  }
}

const clip = () => new Response(new Uint8Array([1, 2, 3]));

/** Resolves to the error's message, or fails when the call succeeds. */
async function messageOf(promise: Promise<unknown>): Promise<string> {
  return settle(promise).then(
    () => expect.fail("expected an error"),
    (error: unknown) => String(error)
  );
}

async function settle<T>(promise: Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const settled = promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    );
    await vi.runAllTimersAsync();
    const result = await settled;
    if ("error" in result) throw result.error;
    return result.value;
  } finally {
    vi.useRealTimers();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(safeFetch).mockReset();
  vi.mocked(recordGenerationReceipt).mockClear();
  vi.mocked(recordGenerationReceiptAsync).mockClear();
});

describe("LooplingProvider", () => {
  it("requires an API key and refuses chat", async () => {
    expect(() => new LooplingProvider({ LOOPLING_API_KEY: "  " })).toThrow("LOOPLING_API_KEY");
    expect(LooplingProvider.requiredSecrets()).toEqual(["LOOPLING_API_KEY"]);
    await expect(provider().generateMessage({ messages: [], model: "x" } as never)).rejects.toThrow("chat");
  });

  it("lists the video models on sale with the limits the API gives them", async () => {
    const api = stubApi({});
    const models = await provider().getAvailableVideoModels();
    expect(models.map(({ id, supportedTasks, resolutions, endFrame }) => ({ id, supportedTasks, resolutions, endFrame }))).toEqual([
      {
        id: "seedance-2.6",
        supportedTasks: ["text_to_video", "image_to_video"],
        resolutions: ["720p", "1080p", "4k"],
        endFrame: "optional"
      },
      {
        id: "pixverse-v7",
        supportedTasks: ["text_to_video", "image_to_video"],
        resolutions: ["480p", "720p", "1080p", "4k"],
        endFrame: "none"
      },
      { id: "magi-2", supportedTasks: ["text_to_video"], resolutions: ["1080p"], endFrame: "none" }
    ]);
    expect(models[0]).toMatchObject({ name: "Seedance 2.6", provider: "loopling", aspectRatios: ["16:9", "9:16", "adaptive"] });
    expect(models[0].durations).toEqual(Array.from({ length: 27 }, (_, index) => index + 4));
    expect(new Headers(api.of("models")[0].init.headers).has("Authorization")).toBe(false);
  });

  it("lists nothing when the model list cannot be read", async () => {
    stubApi({ models: [failure(404, "Not found")] });
    expect(await provider().getAvailableVideoModels()).toEqual([]);
  });

  it("submits text to video, records the clip's id and its charge, and downloads it without the key", async () => {
    const api = stubApi({ submit: [generation("queued", {}, 202)], poll: [generation("running"), succeeded()] });
    stubDownload(clip());
    const video = await settle(
      provider().textToVideo({
        model: model("seedance-2.6"),
        prompt: " A paper boat ",
        negativePrompt: "text",
        aspectRatio: "16:9",
        resolution: "4K",
        durationSeconds: 60,
        seed: 7
      })
    );
    expect(video).toEqual(new Uint8Array([1, 2, 3]));
    expect(api.body()).toEqual({
      model: "seedance-2.6",
      prompt: "A paper boat\n\nDo not include: text",
      aspect_ratio: "16:9",
      resolution: "4k",
      duration: 30,
      seed: 7,
      metadata: { client: "nodetool" }
    });
    expect(new Headers(api.of("submit")[0].init.headers).get("Authorization")).toBe("Bearer lp_test");
    expect(api.of("poll")[0].url).toBe(`${API}/video/generations/vgen_1`);
    expect(recordGenerationReceiptAsync).toHaveBeenCalledWith({ provider_request_id: "vgen_1" });
    expect(recordGenerationReceipt).toHaveBeenCalledExactlyOnceWith({
      cost: { amount: 0.42, currency: "USD", billing_unit: "usd", quantity: 0.42, unit_price: 1 }
    });
    const [url, init] = vi.mocked(safeFetch).mock.calls[0];
    expect(url).toBe(VIDEO_URL);
    expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  });

  it("uploads both frames and lets the clip take the first frame's shape", async () => {
    const api = stubApi({
      files: [reply({ id: "file_first", object: "file" }, 201), reply({ id: "file_last", object: "file" }, 201)],
      submit: [generation("queued", {}, 202)],
      poll: [succeeded()]
    });
    stubDownload(clip());
    await settle(provider().imageToVideo(PNG, { model: model("seedance-2.6"), endImage: JPEG }));
    expect(api.body()).toEqual({
      model: "seedance-2.6",
      aspect_ratio: "adaptive",
      resolution: "720p",
      duration: 5,
      first_frame_url: "file_first",
      last_frame_url: "file_last",
      metadata: { client: "nodetool" }
    });
    const files = api.of("files").map((call) => (call.init.body as FormData).get("file") as File);
    expect(new Uint8Array(await files[0].arrayBuffer())).toEqual(PNG);
    expect(new Uint8Array(await files[1].arrayBuffer())).toEqual(JPEG);
  });

  it("uploads one frame at a time and renders the clips together", async () => {
    let uploading = 0;
    let mostUploading = 0;
    const api = stubApi({
      files: [
        async () => {
          mostUploading = Math.max(mostUploading, ++uploading);
          await new Promise((resolve) => setTimeout(resolve, 1000));
          uploading--;
          return reply({ id: "file_1", object: "file" }, 201);
        }
      ],
      submit: [() => generation("queued", {}, 202)],
      poll: [() => generation("running"), () => generation("running"), () => generation("running"), succeeded]
    });
    stubDownload(clip(), clip(), clip());
    const run = provider();
    await settle(Promise.all([1, 2, 3].map(() => run.imageToVideo(PNG, { model: model("seedance-2.6"), prompt: "pan" }))));
    expect(mostUploading).toBe(1);
    expect(api.of("files")).toHaveLength(3);
    const routes = api.calls.map((call) => call.route);
    expect(routes.lastIndexOf("submit")).toBeLessThan(routes.indexOf("poll"));
  });

  it("refuses what the model does not take before it uploads or submits anything", async () => {
    const api = stubApi({});
    const run = provider();
    const prompt = "pan";
    await expect(run.textToVideo({ model: model("seedance-2.6"), prompt: "  " })).rejects.toThrow("requires a prompt");
    await expect(run.textToVideo({ model: model("paused-model"), prompt })).rejects.toThrow("does not offer the video model paused-model");
    await expect(run.textToVideo({ model: model("seedance-2.6"), prompt, resolution: "480p" })).rejects.toThrow(
      "loopling seedance-2.6 supports resolutions 720p, 1080p, 4k, not 480p"
    );
    await expect(run.textToVideo({ model: model("seedance-2.6"), prompt, aspectRatio: "4:3" })).rejects.toThrow("aspect ratios");
    await expect(run.imageToVideo(PNG, { model: model("magi-2"), prompt })).rejects.toThrow("from text only");
    await expect(run.imageToVideo(PNG, { model: model("pixverse-v7"), prompt, endImage: JPEG })).rejects.toThrow("pixverse-v7");
    expect(api.calls.every((call) => call.route === "models")).toBe(true);
  });

  it.each([
    ["is refused", failure(400, "Not an image")],
    ["brings no file id", reply({ object: "file" }, 201)]
  ])("orders nothing when the upload of a frame %s", async (_name, answer) => {
    const api = stubApi({ files: [answer] });
    const message = await messageOf(provider().imageToVideo(PNG, { model: model("seedance-2.6"), prompt: "pan" }));
    expect(message).toContain("loopling first frame upload failed: HTTP");
    expect(api.of("submit")).toHaveLength(0);
  });

  it("cuts a long message from the API", async () => {
    stubApi({ submit: [failure(400, "z".repeat(2000))] });
    const message = await messageOf(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(message.match(/z+/)?.[0]).toHaveLength(500);
  });

  it.each([400, 401, 402, 403, 422, 429, 502, 503])("takes a refusal in the API's own words as final (%i)", async (status) => {
    const api = stubApi({ submit: [failure(status, "The reason, in words.")] });
    const message = await messageOf(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(message).toContain(`loopling refused the video: HTTP ${status}: The reason, in words.`);
    expect(api.of("submit")).toHaveLength(1);
    expect(recordGenerationReceipt).not.toHaveBeenCalled();
  });

  it.each<[string, Answer]>([
    ["a lost connection", new TypeError("fetch failed")],
    ["a gateway page", gatewayPage()],
    ["a 500", failure(500, "Internal error", "api_error")],
    ["a 409", failure(409, "Still in progress", "idempotency_error")]
  ])("repeats the same request under the same key after %s", async (_name, answer) => {
    const api = stubApi({ submit: [answer, generation("queued", {}, 202)], poll: [succeeded()] });
    stubDownload(clip());
    await settle(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    const [first, second] = api.of("submit");
    expect(second.init.body).toBe(first.init.body);
    expect(api.keys()[0]).toMatch(/^[\w-]{36}$/);
    expect(api.keys()[1]).toBe(api.keys()[0]);
  });

  it("makes a new key for each clip", async () => {
    const api = stubApi({ submit: [generation("queued", {}, 202)], poll: [succeeded()] });
    stubDownload(clip(), clip());
    const run = provider();
    await settle(run.textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    await settle(run.textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(new Set(api.keys()).size).toBe(2);
  });

  it("says the outcome is unknown, and records no cost, when the submission is never confirmed", async () => {
    const api = stubApi({ submit: [new TypeError("fetch failed"), failure(402, "Top up")] });
    const message = await messageOf(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(message).toContain("did not confirm whether this video started");
    expect(message).toContain("may be rendering and billed");
    expect(api.of("submit")).toHaveLength(6);
    expect(new Set(api.keys()).size).toBe(1);
    expect(recordGenerationReceipt).not.toHaveBeenCalled();
  });

  it("polls past an hour while the API's deadline allows it, through failed status checks", async () => {
    const start = Date.now();
    const running = () => generation("running", { deadline_at: new Date(start + 3 * 3600_000).toISOString() });
    const api = stubApi({
      submit: [generation("queued", { deadline_at: new Date(start + 60_000).toISOString() }, 202)],
      poll: [
        running,
        new TypeError("fetch failed"),
        failure(503, "Try again"),
        gatewayPage(),
        ...Array.from({ length: 800 }, () => running),
        succeeded()
      ]
    });
    stubDownload(clip());
    await settle(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(api.of("poll")).toHaveLength(805);
    expect(api.of("cancel")).toHaveLength(0);
    expect(api.of("submit")).toHaveLength(1);
  });

  it("looks once more when the caller's own limit is reached", async () => {
    const api = stubApi({
      submit: [generation("queued", {}, 202)],
      poll: [generation("running"), generation("running"), succeeded()]
    });
    stubDownload(clip());
    await settle(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan", timeoutSeconds: 12 }));
    expect(api.of("poll")).toHaveLength(3);
    expect(api.of("cancel")).toHaveLength(0);
  });

  it.each([
    ["a minute after the deadline", undefined, 24, "was cancelled and is not billed", generation("cancelled")],
    ["at the caller's own limit", 12, 3, "may still finish and be billed", failure(409, "Already rendering")]
  ])("stops %s and says what becomes of the clip", async (_when, timeoutSeconds, polls, outcome, cancel) => {
    const deadline_at = new Date(Date.now() + 60_000).toISOString();
    const api = stubApi({
      submit: [generation("queued", { deadline_at }, 202)],
      poll: [() => generation("running", { deadline_at })],
      cancel: [cancel]
    });
    const message = await messageOf(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan", timeoutSeconds }));
    expect(message).toContain("vgen_1");
    expect(message).toContain(outcome);
    expect(api.of("poll")).toHaveLength(polls);
    expect(api.of("cancel")).toHaveLength(1);
    expect(recordGenerationReceipt).not.toHaveBeenCalled();
  });

  it("cancels the clip when the run is stopped", async () => {
    const controller = new AbortController();
    const api = stubApi({
      submit: [generation("queued", {}, 202)],
      poll: [
        () => {
          controller.abort();
          return generation("queued");
        }
      ],
      cancel: [generation("cancelled")]
    });
    const run = provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan", signal: controller.signal });
    await expect(settle(run)).rejects.toMatchObject({ name: "AbortError" });
    expect(api.of("cancel")[0].url).toBe(`${API}/video/generations/vgen_1/cancel`);
  });

  it("lets a submission finish when the run is stopped, and cancels the clip it started", async () => {
    const controller = new AbortController();
    const api = stubApi({
      submit: [
        () => {
          controller.abort();
          return generation("queued", {}, 202);
        }
      ],
      cancel: [generation("cancelled")]
    });
    const run = provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan", signal: controller.signal });
    await expect(settle(run)).rejects.toMatchObject({ name: "AbortError" });
    expect(api.of("submit")[0].init.signal?.aborted).toBe(false);
    expect(api.of("cancel")).toHaveLength(1);
  });

  it("stops asking when the API says the clip cannot be read", async () => {
    const api = stubApi({ submit: [generation("queued", {}, 202)], poll: [failure(404, "No clip with that id.")] });
    const message = await messageOf(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(message).toContain("loopling video vgen_1 could not be read: HTTP 404: No clip with that id.");
    expect(api.of("poll")).toHaveLength(1);
  });

  it("reports a failed clip in the API's own words", async () => {
    stubApi({
      submit: [generation("queued", {}, 202)],
      poll: [generation("failed", { usd_payg_charged: 0, error: { code: "content_policy", message: "The prompt was refused." } })]
    });
    const message = await messageOf(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(message).toContain("loopling video vgen_1 failed: The prompt was refused.");
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it("retries a download that breaks off and does not submit again", async () => {
    const api = stubApi({ submit: [generation("queued", {}, 202)], poll: [succeeded()] });
    const broken = new Response(new ReadableStream({ start: (controller) => controller.error(new Error("terminated")) }));
    stubDownload(broken, new Response("busy", { status: 503 }), clip());
    const video = await settle(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(video).toEqual(new Uint8Array([1, 2, 3]));
    expect(api.of("submit")).toHaveLength(1);
  });

  it("keeps the id and the charge of a clip that cannot be downloaded", async () => {
    stubApi({ submit: [generation("queued", {}, 202)], poll: [succeeded()] });
    stubDownload(new Response("gone", { status: 403 }));
    const message = await messageOf(provider().textToVideo({ model: model("seedance-2.6"), prompt: "pan" }));
    expect(message).toContain("finished and billed video vgen_1");
    expect(message).toContain("Do not run it again");
    expect(recordGenerationReceipt).toHaveBeenCalledOnce();
  });
});
