import { afterEach, describe, expect, it, vi } from "vitest";
import { PixelDojoProvider } from "../../src/providers/pixeldojo-provider.js";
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

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const API = "https://pixeldojo.ai/api/v1";
const UPLOADED = "https://temp.pixeldojo.ai/uploads/source";
const OUTPUT = "https://temp.pixeldojo.ai/pixeldojo/temp/out";

/** An MP4 with `ftyp` and a version-0 `mvhd` that reads as `seconds` long. */
function mp4(seconds: number, padding = 0): Uint8Array {
  const box = (type: string, payload: number[]) => {
    const size = 8 + payload.length;
    return [(size >>> 24) & 255, (size >>> 16) & 255, (size >>> 8) & 255, size & 255, ...[...type].map((c) => c.charCodeAt(0)), ...payload];
  };
  const u32 = (value: number) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  const timescale = 1000;
  const mvhd = box("mvhd", [0, 0, 0, 0, ...u32(0), ...u32(0), ...u32(timescale), ...u32(Math.round(seconds * timescale)), ...new Array(80).fill(0)]);
  const bytes = [...box("ftyp", [..."isom"].map((c) => c.charCodeAt(0)).concat(u32(512))), ...box("moov", mvhd)];
  const out = new Uint8Array(bytes.length + padding);
  out.set(bytes);
  return out;
}

const provider = () => new PixelDojoProvider({ PIXELDOJO_API_KEY: "pd_test" });
const imageModel = (id: string) => ({ id, name: id, provider: "pixeldojo" as const });
const videoModel = (id: string) => ({ id, name: id, provider: "pixeldojo" as const });

function reply(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// Shapes from the p-video and p-image-edit pages on https://pixeldojo.ai/api-platform.
const submitted = () => reply({ jobId: "job_1", status: "pending", statusUrl: `${API}/jobs/job_1`, priceUsd: 0.2344, creditCost: 3.75 }, 202);
const job = (status: string, output: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  reply({ jobId: "job_1", status, output, ...extra });
const uploaded = () => reply({ url: UPLOADED });

function stubFetch(...responses: Array<Response | Error>): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn();
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(response);
  }
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function call(fetchMock: ReturnType<typeof vi.fn>, index: number): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
  return { url, init, body };
}

function result(bytes: Uint8Array): void {
  vi.mocked(safeFetch).mockResolvedValue(new Response(bytes));
}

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
  vi.mocked(recordGenerationReceipt).mockClear();
  vi.mocked(recordGenerationReceiptAsync).mockClear();
});

describe("PixelDojoProvider", () => {
  it("requires a key and lists image and video models by task", async () => {
    expect(() => new PixelDojoProvider({})).toThrow("PIXELDOJO_API_KEY is required");
    const images = await provider().getAvailableImageModels();
    expect(images.map((m) => [m.id, m.supportedTasks])).toEqual([
      ["p-image", ["text_to_image"]],
      ["p-image-edit", ["image_to_image"]]
    ]);
    const videos = await provider().getAvailableVideoModels();
    expect(videos.map((m) => [m.id, m.supportedTasks])).toEqual([
      ["p-video", ["text_to_video", "image_to_video"]],
      ["p-video-edit", ["video_to_video"]],
      ["grok-video-extend", ["extend_video"]],
      ["p-video-upscale", ["upscale_video"]]
    ]);
  });

  it("submits a text-to-image job once, polls it and downloads the image without the key", async () => {
    const fetchMock = stubFetch(submitted(), job("processing"), job("completed", { images: [OUTPUT] }));
    result(PNG);
    const bytes = await settle(provider().textToImage({ model: imageModel("p-image"), prompt: "a balloon", aspectRatio: "16:9" }));
    expect(bytes).toEqual(PNG);
    const submit = call(fetchMock, 0);
    expect(submit.url).toBe(`${API}/models/p-image/run`);
    expect(submit.body).toEqual({ prompt: "a balloon", aspect_ratio: "16:9" });
    const headers = submit.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer pd_test");
    expect(headers["Idempotency-Key"]).toMatch(/^nodetool-/);
    expect(call(fetchMock, 1).url).toBe(`${API}/jobs/job_1`);
    expect(vi.mocked(safeFetch).mock.calls[0]?.[0]).toBe(OUTPUT);
    expect(vi.mocked(safeFetch).mock.calls[0]?.[1]?.headers).toBeUndefined();
    expect(recordGenerationReceiptAsync).toHaveBeenCalledWith({ provider_request_id: "job_1" });
    expect(recordGenerationReceipt).toHaveBeenCalledWith(expect.objectContaining({ cost: expect.objectContaining({ amount: 0.2344, currency: "USD" }) }));
  });

  it("keeps polling through a failed status check instead of abandoning the billed job", async () => {
    const fetchMock = stubFetch(
      submitted(),
      reply({ error: "internal_error" }, 502),
      new TypeError("fetch failed"),
      job("completed", { images: [OUTPUT] })
    );
    result(PNG);
    await settle(provider().textToImage({ model: imageModel("p-image"), prompt: "a balloon" }));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/run"))).toHaveLength(1);
  });

  it("never resubmits a job after a 5xx submission", async () => {
    const fetchMock = stubFetch(reply({ error: { code: "submission_failed", message: "Failed to submit job" } }, 500));
    await expect(settle(provider().textToImage({ model: imageModel("p-image"), prompt: "x" }))).rejects.toThrow(
      "PixelDojo p-image submission failed: HTTP 500: submission_failed: Failed to submit job"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports a failed job with its reason and an unknown state as a failure, not a timeout", async () => {
    stubFetch(submitted(), job("failed", {}, { error: { message: "content policy" } }));
    await expect(settle(provider().textToImage({ model: imageModel("p-image"), prompt: "x" }))).rejects.toThrow(
      "PixelDojo job job_1 failed: content policy"
    );
    stubFetch(submitted(), job("cancelled"));
    await expect(settle(provider().textToImage({ model: imageModel("p-image"), prompt: "x" }))).rejects.toThrow("job_1 cancelled");
  });

  it("uploads every edit image and sends their URLs", async () => {
    const fetchMock = stubFetch(uploaded(), uploaded(), submitted(), job("completed", { images: [OUTPUT] }));
    result(PNG);
    await settle(provider().imageToImage([PNG, PNG], { model: imageModel("p-image-edit"), prompt: "make it red" }));
    const upload = call(fetchMock, 0);
    expect(upload.url).toBe(`${API}/upload`);
    expect((upload.init.body as FormData).get("file")).toBeInstanceOf(File);
    expect(call(fetchMock, 2).body).toEqual({ prompt: "make it red", images: [UPLOADED, UPLOADED] });
  });

  it("refuses an edit with too many images before uploading", async () => {
    const fetchMock = stubFetch();
    await expect(provider().imageToImage(new Array(6).fill(PNG), { model: imageModel("p-image-edit"), prompt: "x" })).rejects.toThrow(
      "at most 5 images"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends p-video settings and first and last frames", async () => {
    const fetchMock = stubFetch(uploaded(), uploaded(), submitted(), job("completed", { video: OUTPUT }));
    result(mp4(5));
    await settle(
      provider().imageToVideo(PNG, {
        model: videoModel("p-video"),
        prompt: "drift",
        endImage: PNG,
        durationSeconds: 7.4,
        resolution: "1080P",
        aspectRatio: "9:16"
      })
    );
    expect(call(fetchMock, 2).body).toEqual({
      prompt: "drift",
      resolution: "1080p",
      aspect_ratio: "9:16",
      duration: 7,
      image: UPLOADED,
      last_frame_image: UPLOADED
    });
  });

  it("refuses an unsupported resolution before spending", async () => {
    const fetchMock = stubFetch();
    await expect(
      provider().textToVideo({ model: videoModel("p-video"), prompt: "x", resolution: "4K" })
    ).rejects.toThrow("supports resolutions 720p, 1080p, not 4K");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("extends a clip at the end with grok-video-extend", async () => {
    const fetchMock = stubFetch(uploaded(), submitted(), job("completed", { video: OUTPUT }));
    result(mp4(5));
    await settle(provider().extendVideo(mp4(3), { model: videoModel("grok-video-extend"), prompt: "keep walking", mode: "end", durationSeconds: 12 }));
    expect(call(fetchMock, 1).body).toEqual({ prompt: "keep walking", extension_duration: 10, video_url: UPLOADED });
  });

  it.each([
    ["a 15 second clip", mp4(15), "under 15 seconds long"],
    ["a 1 second clip", mp4(1), "at least 2 seconds long"]
  ])("refuses to extend %s before uploading", async (_label, clip, message) => {
    const fetchMock = stubFetch();
    await expect(
      provider().extendVideo(clip, { model: videoModel("grok-video-extend"), prompt: "x", mode: "end", durationSeconds: 4 })
    ).rejects.toThrow(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to extend at the start or a WebM clip", async () => {
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]);
    await expect(
      provider().extendVideo(mp4(3), { model: videoModel("grok-video-extend"), prompt: "x", mode: "start", durationSeconds: 4 })
    ).rejects.toThrow("at the end only");
    await expect(
      provider().extendVideo(webm, { model: videoModel("grok-video-extend"), prompt: "x", mode: "end", durationSeconds: 4 })
    ).rejects.toThrow("must be an MP4 or MOV file");
  });

  it("edits a clip up to 15 seconds with reference images", async () => {
    const fetchMock = stubFetch(uploaded(), uploaded(), submitted(), job("completed", { video: OUTPUT }));
    result(mp4(15));
    await settle(provider().videoToVideo(mp4(15), { model: videoModel("p-video-edit"), prompt: "sunset", referenceImages: [PNG] }));
    expect(call(fetchMock, 2).body).toEqual({ prompt: "sunset", video: UPLOADED, images: [UPLOADED] });
    await expect(provider().videoToVideo(mp4(16), { model: videoModel("p-video-edit"), prompt: "sunset" })).rejects.toThrow(
      "up to 15 seconds long"
    );
  });

  it("maps upscale rungs and enforces the per-target length and size limits", async () => {
    const fetchMock = stubFetch(uploaded(), submitted(), job("completed", { video: OUTPUT }));
    result(mp4(8));
    await settle(provider().upscaleVideo(mp4(8), { model: videoModel("p-video-upscale"), targetResolution: "2160p" }));
    expect(call(fetchMock, 1).body).toEqual({ target: "4k", video: UPLOADED });
    await expect(provider().upscaleVideo(mp4(12), { model: videoModel("p-video-upscale"), targetResolution: "4K" })).rejects.toThrow(
      "up to 10 seconds long for 4k"
    );
    await expect(
      provider().upscaleVideo(mp4(5, 51 * 1024 * 1024), { model: videoModel("p-video-upscale"), targetResolution: "720p" })
    ).rejects.toThrow("exceeds the 50 MB limit");
  });

  it("rejects a model used for the wrong task", async () => {
    await expect(provider().textToImage({ model: imageModel("p-image-edit"), prompt: "x" })).rejects.toThrow(
      "PixelDojo has no text_to_image image model p-image-edit"
    );
  });
});
