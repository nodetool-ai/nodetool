import { afterEach, describe, expect, it, vi } from "vitest";
import { recordGenerationReceiptAsync } from "../../src/generation-receipt.js";
import { FlatkeyProvider } from "../../src/providers/flatkey-provider.js";
import { safeFetch } from "../../src/providers/safe-url.js";

vi.mock("../../src/generation-receipt.js", () => ({ recordGenerationReceiptAsync: vi.fn(async () => {}) }));
vi.mock("../../src/providers/safe-url.js", () => ({ safeFetch: vi.fn() }));

const API = "https://router.flatkey.ai";
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const PNG_BASE64 = Buffer.from(PNG).toString("base64");
const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
const RESULT = `${API}/v1/videos/task_1/content`;

const provider = () => new FlatkeyProvider({ FLATKEY_API_KEY: " sk-test " });
const model = (id: string) => ({ id, name: id, provider: "flatkey" as const });

function reply(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// Answers as in https://docs.flatkey.ai/api-reference/seedance-video-generation.
const created = () => reply({ id: "task_1", task_id: "task_1", object: "video", status: "queued", progress: 0 });
const task = (status: string, extra: object = {}) => reply({ id: "task_1", object: "video", status, ...extra });
const completed = () => task("completed", { metadata: { url: RESULT } });
const uploaded = (name: string) => reply({ success: true, data: { object_key: name, signed_url: `https://files.example.com/${name}` } });
const seedream = () => reply({ data: [{ b64_json: PNG_BASE64 }] });

function stubFetch(...responses: Array<Response | Error>): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn();
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(safeFetch).mockResolvedValue(new Response(MP4));
  return fetchMock;
}

function call(fetchMock: ReturnType<typeof vi.fn>, index: number): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
  return { url, init, body };
}

/** Runs a call to its end on fake timers, so polls and retries do not wait. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  vi.useFakeTimers();
  try {
    const settled = promise.then(
      (value) => ({ value }),
      (error: unknown) => ({ error })
    );
    await vi.runAllTimersAsync();
    const outcome = await settled;
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  } finally {
    vi.useRealTimers();
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(safeFetch).mockReset();
  vi.mocked(recordGenerationReceiptAsync).mockClear();
});

describe("FlatkeyProvider", () => {
  it("requires a key and lists its image and video models", async () => {
    expect(() => new FlatkeyProvider({ FLATKEY_API_KEY: " " })).toThrow("FLATKEY_API_KEY is required");
    expect((await provider().getAvailableImageModels()).map((m) => [m.id, m.resolutions])).toEqual([
      ["seedream-5-0-pro", ["1K", "1.5K", "2K"]],
      ["seedream-5-0", ["2K", "3K", "4K"]],
      ["seedream-4-5", ["2K", "4K"]],
      ["gemini-nano-banana-3", ["1K", "2K", "4K"]],
      ["gemini-3-pro-image", ["1K", "2K", "4K"]],
      ["gemini-3.1-flash-image", ["1K", "2K", "4K"]]
    ]);
    const videos = await provider().getAvailableVideoModels();
    expect(videos.map((m) => [m.id, m.durations?.[0], m.durations?.at(-1)])).toEqual([
      ["seedance-2.5", 4, 30],
      ["seedance-2.0", 4, 15],
      ["seedance-2.0-fast", 4, 15],
      ["seedance-2.0-mini", 4, 15],
      ["MiniMax-H3", 4, 15],
      ["wan3.0-video", 2, 30],
      ["wan3.0-video-prime", 2, 30],
      ["happywan", 2, 45],
      ["happywan-prime", 2, 45]
    ]);
  });

  describe("images", () => {
    it("asks Seedream for an unmarked image in the picked shape, not the node's width and height", async () => {
      const fetchMock = stubFetch(seedream());
      const params = { model: model("seedream-5-0"), prompt: "a balloon", negativePrompt: "text", aspectRatio: "16:9", resolution: "2K", width: 3641, height: 2048 };
      expect(await provider().textToImage(params)).toEqual(PNG);
      const { url, init, body } = call(fetchMock, 0);
      expect(url).toBe(`${API}/v1/images/generations`);
      expect(init.headers).toMatchObject({ Authorization: "Bearer sk-test" });
      expect(body).toEqual({
        model: "seedream-5-0",
        prompt: "a balloon\n\nDo not include: text",
        size: "2720x1536",
        response_format: "b64_json",
        watermark: false
      });
    });

    it("keeps every Seedream size within the pixel range of its model", async () => {
      const range: Record<string, [number, number]> = {
        "seedream-5-0-pro": [921_600, 4_624_220],
        "seedream-5-0": [3_686_400, 16_777_216],
        "seedream-4-5": [3_686_400, 16_777_216]
      };
      for (const { id, aspectRatios = [], resolutions = [] } of await provider().getAvailableImageModels()) {
        if (!range[id]) continue;
        for (const aspectRatio of aspectRatios) {
          for (const resolution of resolutions) {
            const fetchMock = stubFetch(seedream());
            await provider().textToImage({ model: model(id), prompt: "x", aspectRatio, resolution });
            const [width, height] = String(call(fetchMock, 0).body.size).split("x").map(Number);
            const [wide, high] = aspectRatio.split(":").map(Number);
            expect(width * height).toBeGreaterThanOrEqual(range[id][0]);
            expect(width * height).toBeLessThanOrEqual(range[id][1]);
            expect(Math.abs((width * high) / (height * wide) - 1)).toBeLessThan(0.03);
          }
        }
      }
    });

    it("uploads the source images of a Seedream edit and leaves its shape to the model", async () => {
      const fetchMock = stubFetch(uploaded("a.png"), uploaded("b.png"), seedream());
      await provider().imageToImage([PNG, PNG], { model: model("seedream-5-0-pro"), prompt: "make it red", resolution: "2k" });
      const upload = call(fetchMock, 0);
      expect(upload.url).toBe(`${API}/v1/temp-media/images`);
      expect(upload.init.body).toBeInstanceOf(FormData);
      expect(call(fetchMock, 2).body).toMatchObject({ size: "2K", image: ["https://files.example.com/a.png", "https://files.example.com/b.png"] });
    });

    it("sends Gemini its images inline and returns the final image, not a draft", async () => {
      const draft = { thought: true, inlineData: { mimeType: "image/png", data: "AAAA" } };
      const parts = [draft, { text: "Here it is" }, { inlineData: { mimeType: "image/png", data: PNG_BASE64 } }];
      const fetchMock = stubFetch(reply({ candidates: [{ content: { parts } }] }));
      const params = { model: model("gemini-3.1-flash-image"), prompt: "make it red", aspectRatio: "4:5", resolution: "2K" };
      expect(await provider().imageToImage([PNG], params)).toEqual(PNG);
      const { url, body } = call(fetchMock, 0);
      expect(url).toBe(`${API}/v1beta/models/gemini-3.1-flash-image:generateContent`);
      expect(body).toEqual({
        contents: [{ role: "user", parts: [{ text: "make it red" }, { inlineData: { mimeType: "image/png", data: PNG_BASE64 } }] }],
        generationConfig: { responseModalities: ["IMAGE", "TEXT"], imageConfig: { aspectRatio: "4:5", imageSize: "2K" } }
      });
    });

    it("reports what Gemini wrote when it returns no image", async () => {
      stubFetch(reply({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "I cannot draw that." }] } }] }));
      await expect(provider().textToImage({ model: model("gemini-3-pro-image"), prompt: "x" })).rejects.toThrow("returned no image: I cannot draw that.");
      stubFetch(reply({ candidates: [{ finishReason: "IMAGE_SAFETY" }] }));
      await expect(provider().textToImage({ model: model("gemini-3-pro-image"), prompt: "x" })).rejects.toThrow("returned no image: IMAGE_SAFETY");
    });
  });

  describe("video", () => {
    it("creates one task, polls it and downloads the video without the key", async () => {
      const fetchMock = stubFetch(created(), task("in_progress"), completed());
      const params = { model: model("seedance-2.0-mini"), prompt: "a balloon", aspectRatio: "9:16", resolution: "480p", durationSeconds: 60 };
      expect(await settle(provider().textToVideo(params))).toEqual(MP4);
      const { url, body } = call(fetchMock, 0);
      expect(url).toBe(`${API}/v1/videos`);
      expect(body).toEqual({
        model: "seedance-2.0-mini",
        content: [{ type: "text", text: "a balloon" }],
        resolution: "480p",
        duration: 15,
        ratio: "9:16"
      });
      expect(call(fetchMock, 1).url).toBe(`${API}/v1/videos/task_1`);
      expect(vi.mocked(safeFetch).mock.calls[0]?.[0]).toBe(RESULT);
      expect(vi.mocked(safeFetch).mock.calls[0]?.[1]?.headers).toBeUndefined();
      expect(recordGenerationReceiptAsync).toHaveBeenCalledWith({ provider_request_id: "task_1" });
    });

    it("sends the first and last frame, and lets Seedance 2.5 take its shape from them", async () => {
      const fetchMock = stubFetch(uploaded("first.png"), uploaded("last.png"), created(), completed());
      await settle(provider().imageToVideo(PNG, { model: model("seedance-2.5"), prompt: "it rises", endImage: PNG, aspectRatio: "16:9" }));
      expect(call(fetchMock, 2).body).toEqual({
        model: "seedance-2.5",
        content: [
          { type: "text", text: "it rises" },
          { type: "image_url", image_url: { url: "https://files.example.com/first.png" }, role: "first_frame" },
          { type: "image_url", image_url: { url: "https://files.example.com/last.png" }, role: "last_frame" }
        ],
        resolution: "720p",
        duration: 5,
        ratio: "adaptive"
      });
    });

    it("sends reference images and videos and names the task for Seedance 2.5", async () => {
      const fetchMock = stubFetch(uploaded("a.png"), uploaded("b.mp4"), created(), completed());
      const params = { model: model("seedance-2.5"), prompt: "image 1 moves like video 1", aspectRatio: "16:9", durationSeconds: 10 };
      await settle(provider().referenceToVideo({ images: [PNG], videos: [MP4] }, params));
      expect(call(fetchMock, 1).url).toBe(`${API}/v1/temp-media/videos`);
      expect(call(fetchMock, 2).body).toMatchObject({
        content: [
          { type: "text", text: "image 1 moves like video 1" },
          { type: "image_url", image_url: { url: "https://files.example.com/a.png" }, role: "reference_image" },
          { type: "video_url", video_url: { url: "https://files.example.com/b.mp4" }, role: "reference_video" }
        ],
        duration: 10,
        ratio: "16:9",
        omni_reference_task_type: "reference"
      });
    });

    it("gives MiniMax H3 the ratio and resolution it needs", async () => {
      const fetchMock = stubFetch(created(), completed());
      await settle(provider().textToVideo({ model: model("MiniMax-H3"), prompt: "a balloon" }));
      expect(call(fetchMock, 0).body).toMatchObject({ resolution: "768P", ratio: "16:9", duration: 5 });
    });

    it("refuses what the model cannot take before it uploads anything", async () => {
      const fetchMock = stubFetch();
      const wan = { model: model("wan3.0-video"), prompt: "x" };
      await expect(provider().referenceToVideo({ images: new Array(11).fill(PNG), videos: [] }, wan)).rejects.toThrow("at most 10 reference images");
      await expect(provider().referenceToVideo({ images: [PNG], videos: [], audios: [PNG] }, wan)).rejects.toThrow("not audio");
      await expect(provider().referenceToVideo({ images: [PNG], videos: [PNG] }, wan)).rejects.toThrow("reference video 1 must be an MP4 or MOV file");
      await expect(provider().imageToVideo(PNG, { ...wan, endImage: MP4 })).rejects.toThrow("last frame must be a JPEG, PNG, or WebP image");
      await expect(provider().imageToVideo(PNG, { ...wan, resolution: "4k" })).rejects.toThrow("supports resolutions 480p, 720p, 1080p, not 4k");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("never creates a second task after a failed request, and passes on the reason", async () => {
      for (const [status, body, message] of [
        [500, { error: { message: "try later", code: "server_error" } }, "HTTP 500: try later"],
        [402, { error: "balance is 0" }, "HTTP 402 (Flatkey balance used up): balance is 0"],
        [400, { code: "invalid_request", message: "prompt is required" }, "HTTP 400: prompt is required"]
      ] as const) {
        const fetchMock = stubFetch(reply(body, status));
        await expect(settle(provider().textToVideo({ model: model("happywan"), prompt: "x" }))).rejects.toThrow(message);
        expect(fetchMock).toHaveBeenCalledTimes(1);
      }
    });

    it("keeps polling through failed status checks instead of abandoning a billed task", async () => {
      const fetchMock = stubFetch(created(), reply({ message: "bad gateway" }, 502), new TypeError("fetch failed"), completed());
      expect(await settle(provider().textToVideo({ model: model("happywan"), prompt: "x" }))).toEqual(MP4);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it("reports why a task failed, and which task is still running at the timeout", async () => {
      stubFetch(created(), task("failed", { error: { message: "The video generation task failed.", code: "" } }));
      await expect(settle(provider().textToVideo({ model: model("happywan"), prompt: "x" }))).rejects.toThrow(
        "Flatkey task task_1 failed: The video generation task failed."
      );
      stubFetch(created(), task("queued"), task("in_progress"), task("in_progress"));
      await expect(settle(provider().textToVideo({ model: model("happywan"), prompt: "x", timeoutSeconds: 30 }))).rejects.toThrow(
        "Flatkey task task_1 is still running after 30 seconds"
      );
    });
  });
});
