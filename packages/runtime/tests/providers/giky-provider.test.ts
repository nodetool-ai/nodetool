import { afterEach, describe, expect, it, vi } from "vitest";
import { GikyProvider } from "../../src/providers/giky-provider.js";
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
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
const API = "https://gikyapi.com";
const FIRST_URL = "https://gikyapi.com/u/first.png?sig=a";
const LAST_URL = "https://gikyapi.com/u/last.jpg?sig=b";
const OUTPUT = "https://cdn.gikyapi.com/out/task-1.mp4";

const provider = () => new GikyProvider({ GIKY_API_KEY: "gk_test" });
const model = { id: "seedance-2-5", name: "Seedance 2.5", provider: "giky" as const };

function reply(body: object, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

// Shapes from the Task and UploadResult schemas in https://gikyapi.com/openapi.json.
const uploaded = (url: string) => reply({ url, expires_at: "2026-12-07T21:00:00Z", content_type: "image/png", size_bytes: 12 }, 201);
const task = (status: string, extra: Record<string, unknown> = {}, code = 200) =>
  reply(
    {
      id: "task-1",
      model: "seedance-2-5",
      status,
      outputs: [],
      error_code: null,
      error_message: null,
      billed_usd: null,
      created_at: "2026-12-06T21:00:00Z",
      updated_at: "2026-12-06T21:00:00Z",
      ...extra
    },
    code
  );

function stubFetch(...responses: Response[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn();
  for (const response of responses) fetchMock.mockResolvedValueOnce(response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function call(fetchMock: ReturnType<typeof vi.fn>, index: number): { url: string; init: RequestInit; body: Record<string, unknown> } {
  const [url, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  return { url, init, body };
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
  vi.mocked(recordGenerationReceiptAsync).mockClear();
});

describe("GikyProvider", () => {
  it("requires an API key", () => {
    expect(() => new GikyProvider({})).toThrow("GIKY_API_KEY");
    expect(GikyProvider.requiredSecrets()).toEqual(["GIKY_API_KEY"]);
  });

  it("lists only Seedance 2.5 image-to-video with an optional last frame", async () => {
    const models = await provider().getAvailableVideoModels();
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({
      id: "seedance-2-5",
      supportedTasks: ["image_to_video"],
      resolutions: ["480p", "720p", "1080p"],
      endFrame: "optional"
    });
    expect(models[0].durations?.[0]).toBe(4);
    expect(models[0].durations?.at(-1)).toBe(30);
  });

  it("refuses chat", async () => {
    await expect(provider().generateMessage({ messages: [], model: "x" } as never)).rejects.toThrow("chat");
  });

  it("uploads both frames, creates the task with an Idempotency-Key, polls, records the bill, and downloads the output", async () => {
    const fetchMock = stubFetch(
      uploaded(FIRST_URL),
      uploaded(LAST_URL),
      task("queued", {}, 202),
      task("running"),
      task("succeeded", { outputs: [OUTPUT], billed_usd: "2.439000" })
    );
    const video = await settle(
      provider().imageToVideo(PNG, {
        model,
        prompt: "Move from a clean product silhouette to the final packshot.",
        endImage: JPEG,
        resolution: "720p",
        durationSeconds: 5,
        aspectRatio: "16:9"
      })
    );
    expect(video).toEqual(new Uint8Array([1, 2, 3]));

    const first = call(fetchMock, 0);
    expect(first.url).toBe(`${API}/v1/uploads`);
    expect(first.init.headers).toMatchObject({ Authorization: "Bearer gk_test" });
    expect(first.body).toEqual({ data: Buffer.from(PNG).toString("base64"), content_type: "image/png" });
    expect(call(fetchMock, 1).body.content_type).toBe("image/jpeg");

    const create = call(fetchMock, 2);
    expect(create.url).toBe(`${API}/v1/tasks`);
    expect(create.init.method).toBe("POST");
    const key = (create.init.headers as Record<string, string>)["Idempotency-Key"];
    expect(key).toMatch(/^[A-Za-z0-9._:-]{8,128}$/);
    expect(create.body).toEqual({
      model: "seedance-2-5",
      operation: "image-to-video",
      input: {
        prompt: "Move from a clean product silhouette to the final packshot.",
        resolution: "720p",
        duration_seconds: 5,
        aspect_ratio: "16:9",
        image_urls: [FIRST_URL],
        last_image_urls: [LAST_URL]
      }
    });

    expect(call(fetchMock, 3).url).toBe(`${API}/v1/tasks/task-1`);
    expect(recordGenerationReceiptAsync).toHaveBeenCalledWith({ provider_request_id: "task-1" });
    expect(recordGenerationReceipt).toHaveBeenCalledWith({
      cost: { amount: 2.439, currency: "USD", billing_unit: "usd", quantity: 2.439, unit_price: 1 }
    });
    expect(safeFetch).toHaveBeenCalledWith(OUTPUT, expect.anything());
  });

  it("sends no last frame when none is given and snaps the duration to the catalog range", async () => {
    const fetchMock = stubFetch(uploaded(FIRST_URL), task("succeeded", { outputs: [OUTPUT] }, 202));
    await settle(provider().imageToVideo(PNG, { model, prompt: "pan", durationSeconds: 45 }));
    const input = call(fetchMock, 1).body.input as Record<string, unknown>;
    expect(input).toEqual({ prompt: "pan", resolution: "720p", duration_seconds: 30, image_urls: [FIRST_URL] });
  });

  it("keeps the same Idempotency-Key when a rate-limited creation is retried", async () => {
    const fetchMock = stubFetch(
      uploaded(FIRST_URL),
      reply({ error: { code: "rate_limited", retryable: true } }, 429, { "Retry-After": "2" }),
      task("succeeded", { outputs: [OUTPUT] }, 202)
    );
    await settle(provider().imageToVideo(PNG, { model, prompt: "pan" }));
    const keys = [1, 2].map((index) => (call(fetchMock, index).init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys[0]).toBe(keys[1]);
    expect(call(fetchMock, 1).init.body).toBe(call(fetchMock, 2).init.body);
  });

  it("reports an insufficient balance and an idempotency conflict as explicit errors", async () => {
    stubFetch(uploaded(FIRST_URL), reply({ error: { code: "insufficient_balance", message: "Top up" } }, 402));
    await expect(settle(provider().imageToVideo(PNG, { model, prompt: "pan" }))).rejects.toThrow(
      "HTTP 402 (insufficient Giky balance): insufficient_balance: Top up"
    );
    stubFetch(uploaded(FIRST_URL), reply({ error: { code: "idempotency_conflict" } }, 409));
    await expect(settle(provider().imageToVideo(PNG, { model, prompt: "pan" }))).rejects.toThrow(
      "HTTP 409 (configuration changed or idempotency conflict)"
    );
  });

  it("fails a failed task with its error code and message", async () => {
    stubFetch(
      uploaded(FIRST_URL),
      task("queued", {}, 202),
      task("failed", { error_code: "content_rejected", error_message: "Blocked", billed_usd: "0.000000" })
    );
    await expect(settle(provider().imageToVideo(PNG, { model, prompt: "pan" }))).rejects.toThrow(
      "Giky video task task-1 failed: content_rejected: Blocked"
    );
  });

  it("keeps polling a needs_review task and reports it on its own when the wait ends", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/v1/uploads")) return uploaded(FIRST_URL);
      if (url.endsWith("/v1/tasks")) return task("queued", {}, 202);
      if (url.endsWith("/cancel")) return reply({ error: { code: "already_submitted" } }, 409);
      return task("needs_review", { error_message: "Upstream outcome unknown" });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(settle(provider().imageToVideo(PNG, { model, prompt: "pan", timeoutSeconds: 20 }))).rejects.toThrow(
      "is still in needs_review. It was not resubmitted"
    );
    const creates = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/v1/tasks"));
    expect(creates).toHaveLength(1);
  });

  it("validates options and frames before uploading anything", async () => {
    const fetchMock = stubFetch();
    await expect(provider().imageToVideo(PNG, { model, prompt: "pan", resolution: "4k" })).rejects.toThrow(
      "supports resolutions 480p, 720p, 1080p, not 4k"
    );
    await expect(provider().imageToVideo(PNG, { model, prompt: "pan", aspectRatio: "2:1" })).rejects.toThrow("aspect ratios");
    await expect(provider().imageToVideo(PNG, { model, prompt: "  " })).rejects.toThrow("requires a prompt");
    await expect(provider().imageToVideo(PNG, { model, prompt: "pan", endImage: new Uint8Array([1, 2, 3, 4]) })).rejects.toThrow(
      "last frame must be a JPEG, PNG, or WebP image"
    );
    await expect(provider().imageToVideo(PNG, { model: { ...model, id: "kling-4-0" }, prompt: "pan" })).rejects.toThrow(
      "Unknown Giky video model"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails a succeeded task without outputs", async () => {
    stubFetch(uploaded(FIRST_URL), task("succeeded", { outputs: [] }, 202));
    await expect(settle(provider().imageToVideo(PNG, { model, prompt: "pan" }))).rejects.toThrow("without an output URL");
  });
});
