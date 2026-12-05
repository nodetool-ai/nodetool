import { afterEach, describe, expect, it, vi } from "vitest";
import { BflProvider, resolveBflPollingURL } from "../../src/providers/bfl-provider.js";
import { recordGenerationReceipt, recordGenerationReceiptAsync } from "../../src/generation-receipt.js";
import { safeFetch } from "../../src/providers/safe-url.js";

vi.mock("../../src/generation-receipt.js", () => ({
  recordGenerationReceipt: vi.fn(),
  recordGenerationReceiptAsync: vi.fn(async () => {})
}));
vi.mock("../../src/providers/safe-url.js", () => ({
  safeFetch: vi.fn(async () => new Response(new Uint8Array([1, 2, 3])))
}));

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const PNG_B64 = Buffer.from(PNG).toString("base64");
const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109]);
const API = "https://api.bfl.ai";
const POLL = "https://api.us1.bfl.ai/v1/get_result?id=task-1";
const SAMPLE = "https://delivery.us1.bfl.ai/results/abc/sample.jpeg";

const provider = () => new BflProvider({ BFL_API_KEY: "bfl_test" });
const model = (id: string) => ({ id, name: id, provider: "bfl" as const });

function reply(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

// Shapes from https://docs.bfl.ai/api-reference/utility/generate-an-image-with-flux-3-1.md
// and https://docs.bfl.ai/api-reference/utility/get-result.md
const submitted = (pollingUrl: string | null = POLL) =>
  reply({ id: "task-1", polling_url: pollingUrl, cost: 4.5, input_mp: 0, output_mp: 1.05 });
const status = (value: string, extra: Record<string, unknown> = {}) =>
  reply({ id: "task-1", status: value, result: null, progress: null, details: null, preview: null, ...extra });
const ready = () => status("Ready", { result: { sample: SAMPLE, prompt: "x", seed: 7 }, cost: 4.5 });

function stubFetch(...responses: Response[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function submitBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  return JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>;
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
  vi.mocked(safeFetch).mockClear();
  vi.mocked(recordGenerationReceipt).mockClear();
});

describe("BflProvider", () => {
  it("requires an API key", () => {
    expect(() => new BflProvider({})).toThrow("BFL_API_KEY");
    expect(BflProvider.requiredSecrets()).toEqual(["BFL_API_KEY"]);
  });

  it("lists the hand-maintained image and video models", async () => {
    const images = await provider().getAvailableImageModels();
    expect(images.map((entry) => entry.id)).toEqual([
      "flux-3.1-image",
      "flux-3.1-image-fast",
      "flux-3-image",
      "flux-3-image-klein",
      "flux-2-max",
      "flux-2-pro",
      "flux-2-flex",
      "flux-2-klein-9b",
      "flux-2-klein-4b",
      "flux-kontext-max",
      "flux-kontext-pro",
      "flux-pro-1.1-ultra"
    ]);
    expect(images[0].supportedTasks).toEqual(["text_to_image", "image_to_image", "inpainting"]);
    expect(images.at(-1)?.supportedTasks).toEqual(["text_to_image"]);
    const videos = await provider().getAvailableVideoModels();
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({ id: "flux-3-video", endFrame: "optional", resolutions: ["720p", "1080p", "1440p", "4k"] });
    expect(videos[0].durations?.[0]).toBe(5);
    expect(videos[0].durations?.at(-1)).toBe(20);
  });

  it("refuses chat", async () => {
    await expect(provider().generateMessage({ messages: [], model: "x" } as never)).rejects.toThrow("chat");
  });

  it("submits FLUX 3.1 text-to-image, polls the returned polling_url, and downloads result.sample", async () => {
    const fetchMock = stubFetch(submitted(), status("Pending"), status("Generating"), ready());
    const bytes = await settle(
      provider().textToImage({
        model: model("flux-3.1-image-fast"),
        prompt: "a lighthouse at dawn",
        negativePrompt: "people",
        aspectRatio: "16:9",
        resolution: "2K",
        seed: 3
      })
    );
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${API}/v1/flux-3.1-image`);
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "x-key": "bfl_test", Accept: "application/json", "Content-Type": "application/json" });
    // FLUX 3.1 Image has no seed field and rejects unknown fields.
    expect(submitBody(fetchMock)).toEqual({
      prompt: "a lighthouse at dawn\n\nDo not include: people",
      mode: "fast",
      aspect_ratio: "16:9",
      resolution: "2k"
    });
    const polls = fetchMock.mock.calls.slice(1);
    expect(polls).toHaveLength(3);
    expect(polls.every(([target]) => target === POLL)).toBe(true);
    expect((polls[0][1] as RequestInit).headers).toEqual({ "x-key": "bfl_test", Accept: "application/json" });
    expect(vi.mocked(safeFetch)).toHaveBeenCalledWith(SAMPLE, expect.anything());
    expect(recordGenerationReceiptAsync).toHaveBeenCalledWith({ provider_request_id: "task-1" });
    // The settled 4.5 credits are $0.045.
    expect(recordGenerationReceipt).toHaveBeenCalledWith({
      cost: { amount: 0.045, currency: "USD", billing_unit: "credits", quantity: 4.5, unit_price: 0.01 }
    });
  });

  it("sends FLUX 3 references as an images array", async () => {
    const fetchMock = stubFetch(submitted(), ready());
    await settle(provider().imageToImage([PNG, PNG], { model: model("flux-3-image-klein"), prompt: "merge them", seed: 9 }));
    expect(fetchMock.mock.calls[0][0]).toBe(`${API}/v1/flux-3-image-klein`);
    expect(submitBody(fetchMock)).toEqual({ prompt: "merge them", seed: 9, images: [PNG_B64, PNG_B64] });
  });

  it("sends FLUX.2 references as numbered input_image fields and sizes from ratio and megapixels", async () => {
    const fetchMock = stubFetch(submitted(), ready());
    await settle(
      provider().imageToImage([PNG, PNG, PNG], {
        model: model("flux-2-flex"),
        prompt: "restyle",
        aspectRatio: "16:9",
        resolution: "1MP",
        numInferenceSteps: 80,
        guidanceScale: 4
      })
    );
    expect(submitBody(fetchMock)).toEqual({
      prompt: "restyle",
      steps: 50,
      guidance: 4,
      width: 1328,
      height: 752,
      input_image: PNG_B64,
      input_image_2: PNG_B64,
      input_image_3: PNG_B64
    });
  });

  it("passes FLUX.2 pixel sizes through when no ratio or tier is chosen", async () => {
    const fetchMock = stubFetch(submitted(), ready());
    await settle(provider().textToImage({ model: model("flux-2-pro"), prompt: "x", width: 1024, height: 768 }));
    expect(submitBody(fetchMock)).toEqual({ prompt: "x", width: 1024, height: 768 });
  });

  it("maps a pixel size to the nearest Kontext aspect ratio", async () => {
    const fetchMock = stubFetch(submitted(), ready());
    await settle(provider().textToImage({ model: model("flux-kontext-pro"), prompt: "x", width: 1920, height: 1080 }));
    expect(submitBody(fetchMock)).toEqual({ prompt: "x", aspect_ratio: "16:9" });
  });

  it("caps references at the model's limit and refuses them on Ultra", async () => {
    stubFetch();
    await expect(
      provider().imageToImage([PNG, PNG, PNG, PNG, PNG], { model: model("flux-2-klein-4b"), prompt: "x" })
    ).rejects.toThrow("at most 4 reference images");
    await expect(provider().imageToImage([PNG], { model: model("flux-pro-1.1-ultra"), prompt: "x" })).rejects.toThrow(
      "does not take reference images"
    );
  });

  it("rejects unsupported options before spending", async () => {
    const fetchMock = stubFetch();
    await expect(provider().textToImage({ model: model("flux-3.1-image"), prompt: "x", aspectRatio: "5:1" })).rejects.toThrow(
      "aspect ratios"
    );
    await expect(provider().textToImage({ model: model("flux-3-image"), prompt: "x", resolution: "8k" })).rejects.toThrow(
      "resolutions"
    );
    await expect(provider().imageToImage([new Uint8Array([1, 2, 3])], { model: model("flux-2-pro"), prompt: "x" })).rejects.toThrow(
      "JPEG, PNG, or WebP"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("inpaints with FLUX 3.1 Image and a mask", async () => {
    const fetchMock = stubFetch(submitted(), ready());
    await settle(provider().inpaint([PNG], { model: model("flux-3.1-image"), prompt: "a red door", mask: PNG }));
    expect(submitBody(fetchMock)).toEqual({ prompt: "a red door", mode: "quality", images: [PNG_B64], mask: PNG_B64 });
    await expect(provider().inpaint([PNG], { model: model("flux-2-pro"), prompt: "x", mask: PNG })).rejects.toThrow(
      "does not take a mask"
    );
  });

  it("submits FLUX 3 text-to-video with mapped resolution and nearest duration", async () => {
    const fetchMock = stubFetch(submitted(), status("Reasoning"), ready());
    const bytes = await settle(
      provider().textToVideo({
        model: model("flux-3-video"),
        prompt: "a fox running through dawn mist",
        resolution: "1080p",
        aspectRatio: "9:16",
        durationSeconds: 27
      })
    );
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(fetchMock.mock.calls[0][0]).toBe(`${API}/v1/flux-3-video`);
    expect(submitBody(fetchMock)).toEqual({
      mode: "t2v",
      prompt: "a fox running through dawn mist",
      resolution: "fhd",
      aspect_ratio: "9:16",
      duration: 20
    });
  });

  it("sends first and last frames as i2v keyframes", async () => {
    const fetchMock = stubFetch(submitted(), ready());
    await settle(provider().imageToVideo(PNG, { model: model("flux-3-video"), prompt: "turn around", endImage: PNG }));
    expect(submitBody(fetchMock)).toEqual({ mode: "i2v", prompt: "turn around", keyframes: [PNG_B64, PNG_B64] });
  });

  it("extends a clip at the end through v2v", async () => {
    const fetchMock = stubFetch(submitted(), ready());
    await settle(
      provider().extendVideo(MP4, { model: model("flux-3-video"), prompt: "keep walking", mode: "end", durationSeconds: 30 })
    );
    expect(submitBody(fetchMock)).toEqual({
      mode: "v2v",
      prompt: "keep walking",
      start_video: Buffer.from(MP4).toString("base64"),
      duration: 15
    });
    await expect(
      provider().extendVideo(MP4, { model: model("flux-3-video"), prompt: "x", mode: "start", durationSeconds: 5 })
    ).rejects.toThrow("at the end only");
  });

  it("reports a moderated task with its status instead of timing out", async () => {
    stubFetch(submitted(), status("Content Moderated", { details: { "Moderation Reasons": ["Derivative Works Filter"] } }));
    await expect(settle(provider().textToImage({ model: model("flux-2-pro"), prompt: "x" }))).rejects.toThrow(
      /task-1 ended with status Content Moderated.*Derivative Works Filter/
    );
    expect(vi.mocked(safeFetch)).not.toHaveBeenCalled();
  });

  it("surfaces submit errors with the HTTP status and validation detail", async () => {
    stubFetch(reply({ detail: [{ loc: ["body", "prompt"], msg: "Field required", type: "missing" }] }, 422));
    await expect(provider().textToImage({ model: model("flux-2-pro"), prompt: "x" })).rejects.toThrow(
      "BFL image submission failed: HTTP 422: Field required"
    );
    stubFetch(reply({ detail: "Insufficient credits" }, 402));
    await expect(provider().textToImage({ model: model("flux-2-pro"), prompt: "x" })).rejects.toThrow(
      "HTTP 402 (insufficient credits): Insufficient credits"
    );
  });

  it("falls back to get_result on the global host when the polling_url is missing or off bfl.ai", async () => {
    const fetchMock = stubFetch(submitted("https://evil.example.com/poll"), ready());
    await settle(provider().textToImage({ model: model("flux-2-pro"), prompt: "x" }));
    expect(fetchMock.mock.calls[1][0]).toBe(`${API}/v1/get_result?id=task-1`);
    expect(resolveBflPollingURL(null, "a b")).toBe(`${API}/v1/get_result?id=a%20b`);
    expect(resolveBflPollingURL("http://api.bfl.ai/v1/get_result?id=1", "1")).toBe(`${API}/v1/get_result?id=1`);
    expect(resolveBflPollingURL("https://notbfl.ai/x", "1")).toBe(`${API}/v1/get_result?id=1`);
    expect(resolveBflPollingURL("https://api.eu2.bfl.ai/v1/get_result?id=1", "1")).toBe(
      "https://api.eu2.bfl.ai/v1/get_result?id=1"
    );
  });

  it("fails a ready task that carries no sample URL", async () => {
    stubFetch(submitted(), status("Ready", { result: {} }));
    await expect(settle(provider().textToImage({ model: model("flux-2-pro"), prompt: "x" }))).rejects.toThrow(
      "ready without a result URL"
    );
  });
});
