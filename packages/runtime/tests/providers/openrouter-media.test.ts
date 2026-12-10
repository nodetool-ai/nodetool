import { afterEach, describe, it, expect, vi } from "vitest";
import { OpenRouterProvider } from "../../src/providers/openrouter-provider.js";
import { BaseProvider } from "../../src/providers/base-provider.js";
import { runWithGenerationReceipt } from "../../src/generation-receipt.js";
import type { VideoModel } from "../../src/providers/types.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 9]);
const MP4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);

const VIDEO_MODEL: VideoModel = {
  id: "google/veo-3.1",
  name: "Veo 3.1",
  provider: "openrouter"
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

/** Routes each OpenRouter URL to a canned response and records every call. */
function routedFetch(routes: Record<string, () => Response>) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    const route = routes[url];
    if (!route) throw new Error(`unexpected fetch ${url}`);
    return route();
  });
}

function makeProvider(fetchFn: ReturnType<typeof routedFetch>) {
  return new OpenRouterProvider(
    { OPENROUTER_API_KEY: "or-key" },
    { client: {} as never, fetchFn: fetchFn as unknown as typeof fetch }
  );
}

function bodyOf(fetchFn: ReturnType<typeof routedFetch>, url: string) {
  const call = fetchFn.mock.calls.find(([u]) => String(u) === url);
  if (!call) throw new Error(`no call to ${url}`);
  return JSON.parse(String(call[1]?.body)) as Record<string, any>;
}

const BASE = "https://openrouter.ai/api/v1";

/** The `/videos/models` row a node run looks up for VIDEO_MODEL. */
const VEO_LISTING = {
  data: [
    {
      id: "google/veo-3.1",
      name: "Google: Veo 3.1",
      supported_durations: [4, 6, 8],
      supported_resolutions: ["720p", "1080p"]
    }
  ]
};

function videoRoutes(status: Record<string, unknown>) {
  return {
    [`${BASE}/videos/models`]: () => json(VEO_LISTING),
    [`${BASE}/videos`]: () =>
      json({ id: "job 1", polling_url: "https://evil.example/poll", status: "pending" }, 202),
    [`${BASE}/videos/job%201`]: () => json(status),
    [`${BASE}/videos/job%201/content?index=0`]: () => new Response(MP4)
  };
}

describe("OpenRouterProvider video", () => {
  it("lists prompt-driven video models from /videos/models", async () => {
    const fetchFn = routedFetch({
      [`${BASE}/videos/models`]: () =>
        json({
          data: [
            {
              id: "google/veo-3.1",
              name: "Google: Veo 3.1",
              supported_durations: [4, 6, 8],
              supported_resolutions: ["720p", "1080p"],
              supported_aspect_ratios: ["16:9", "9:16"],
              supported_frame_images: ["first_frame", "last_frame"],
              upscale_factor: null
            },
            {
              id: "openai/sora-2-pro",
              name: "OpenAI: Sora 2 Pro",
              supported_durations: [4, 8],
              supported_resolutions: null,
              supported_aspect_ratios: null,
              supported_frame_images: null,
              upscale_factor: null
            },
            {
              id: "black-forest-labs/flux-video-edit",
              name: "FLUX Video Edit",
              supported_durations: null
            },
            {
              id: "black-forest-labs/flux-video-upscale",
              name: "FLUX Video Upscale",
              supported_durations: [5],
              upscale_factor: { min: 1.5, max: 3 }
            }
          ]
        })
    });
    const provider = makeProvider(fetchFn);

    expect(await provider.getAvailableVideoModels()).toEqual([
      {
        id: "google/veo-3.1",
        name: "Google: Veo 3.1",
        provider: "openrouter",
        supportedTasks: ["text_to_video", "image_to_video"],
        durations: [4, 6, 8],
        resolutions: ["720p", "1080p"],
        aspectRatios: ["16:9", "9:16"]
      },
      {
        id: "openai/sora-2-pro",
        name: "OpenAI: Sora 2 Pro",
        provider: "openrouter",
        supportedTasks: ["text_to_video"],
        durations: [4, 8]
      }
    ]);
    const headers = fetchFn.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer or-key");
  });

  it("submits text-to-video, polls by job id and downloads the content", async () => {
    const fetchFn = routedFetch(
      videoRoutes({ id: "job 1", status: "completed", usage: { cost: 0.25 } })
    );
    const provider = makeProvider(fetchFn);

    const video = await provider.textToVideo({
      model: VIDEO_MODEL,
      prompt: "a fox in snow",
      negativePrompt: "text",
      durationSeconds: 6,
      resolution: "720p",
      aspectRatio: "16:9",
      seed: 7
    });

    expect(video).toEqual(MP4);
    expect(bodyOf(fetchFn, `${BASE}/videos`)).toEqual({
      model: "google/veo-3.1",
      prompt: "a fox in snow\n\nDo not include: text",
      duration: 6,
      resolution: "720p",
      aspect_ratio: "16:9",
      seed: 7
    });
    // The polling_url in the submit response is never followed.
    expect(fetchFn.mock.calls.map(([u]) => String(u))).not.toContain(
      "https://evil.example/poll"
    );
  });

  it("sends the start and end frames as data URIs in frame_images", async () => {
    const fetchFn = routedFetch(videoRoutes({ status: "completed" }));
    const provider = makeProvider(fetchFn);

    await provider.imageToVideo(PNG, {
      model: VIDEO_MODEL,
      prompt: "zoom in",
      endImage: JPEG
    });

    const body = bodyOf(fetchFn, `${BASE}/videos`);
    expect(body.frame_images).toEqual([
      {
        type: "image_url",
        image_url: {
          url: `data:image/png;base64,${Buffer.from(PNG).toString("base64")}`
        },
        frame_type: "first_frame"
      },
      {
        type: "image_url",
        image_url: {
          url: `data:image/jpeg;base64,${Buffer.from(JPEG).toString("base64")}`
        },
        frame_type: "last_frame"
      }
    ]);
  });

  it("reports the upstream error when the job fails", async () => {
    const fetchFn = routedFetch(
      videoRoutes({ status: "failed", error: { message: "content policy" } })
    );
    const provider = makeProvider(fetchFn);

    await expect(
      provider.textToVideo({ model: VIDEO_MODEL, prompt: "x" })
    ).rejects.toThrow("OpenRouter video job job 1 failed: content policy");
  });

  it("names the status when submission is rejected", async () => {
    const fetchFn = routedFetch({
      [`${BASE}/videos/models`]: () => json(VEO_LISTING),
      [`${BASE}/videos`]: () => json({ error: "bad duration" }, 400)
    });
    const provider = makeProvider(fetchFn);

    await expect(
      provider.textToVideo({ model: VIDEO_MODEL, prompt: "x" })
    ).rejects.toThrow("OpenRouter video submit failed: 400");
  });

  it("advertises video capabilities but not reference-to-video", () => {
    const provider = makeProvider(routedFetch({}));
    const caps = (provider as unknown as BaseProvider).getCapabilities();
    expect(caps).toContain("text_to_video");
    expect(caps).toContain("image_to_video");
    expect(caps).not.toContain("reference_to_video");
  });

  it("ends a job reported as expired instead of polling on", async () => {
    const fetchFn = routedFetch(videoRoutes({ status: "expired" }));
    const provider = makeProvider(fetchFn);
    await expect(
      provider.textToVideo({ model: VIDEO_MODEL, prompt: "x" })
    ).rejects.toThrow("OpenRouter video job job 1 failed");
  });

  it("rounds a duration up to one the listed model offers", async () => {
    const fetchFn = routedFetch(videoRoutes({ status: "completed" }));
    const controller = new AbortController();
    await makeProvider(fetchFn).textToVideo({
      model: VIDEO_MODEL,
      prompt: "x",
      durationSeconds: 5,
      signal: controller.signal
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).duration).toBe(6);
    const listing = fetchFn.mock.calls.find(
      ([u]) => String(u) === `${BASE}/videos/models`
    );
    expect(listing?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("falls back to the longest offered duration", async () => {
    const fetchFn = routedFetch(videoRoutes({ status: "completed" }));
    await makeProvider(fetchFn).textToVideo({
      model: VIDEO_MODEL,
      prompt: "x",
      durationSeconds: 12
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).duration).toBe(8);
  });

  it("uses the model's own durations without a listing", async () => {
    const fetchFn = routedFetch(videoRoutes({ status: "completed" }));
    await makeProvider(fetchFn).textToVideo({
      model: { ...VIDEO_MODEL, durations: [5, 10] },
      prompt: "x",
      durationSeconds: 7
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).duration).toBe(10);
    expect(fetchFn.mock.calls.map(([u]) => String(u))).not.toContain(
      `${BASE}/videos/models`
    );
  });

  it("sends the requested duration when the listing fails", async () => {
    const fetchFn = routedFetch({
      ...videoRoutes({ status: "completed" }),
      [`${BASE}/videos/models`]: () => json({ error: "down" }, 503)
    });
    await makeProvider(fetchFn).textToVideo({
      model: VIDEO_MODEL,
      prompt: "x",
      durationSeconds: 5
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).duration).toBe(5);
  });

  it("stops before submit when the job is cancelled during the lookup", async () => {
    const controller = new AbortController();
    const fetchFn = routedFetch({
      ...videoRoutes({ status: "completed" }),
      [`${BASE}/videos/models`]: () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      }
    });
    await expect(
      makeProvider(fetchFn).textToVideo({
        model: VIDEO_MODEL,
        prompt: "x",
        durationSeconds: 5,
        signal: controller.signal
      })
    ).rejects.toThrow();
    expect(fetchFn.mock.calls.map(([u]) => String(u))).not.toContain(
      `${BASE}/videos`
    );
  });
});

describe("OpenRouterProvider video resolution cap", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** Video routes plus a `/videos/models` listing with the given rows. */
  function cappedRoutes(listing: Record<string, unknown>[]) {
    return {
      ...videoRoutes({ status: "completed" }),
      [`${BASE}/videos/models`]: () => json({ data: listing })
    };
  }

  const VEO_ROW = {
    id: "google/veo-3.1",
    name: "Google: Veo 3.1",
    supported_durations: [4, 6, 8],
    supported_resolutions: ["720p", "1080p", "4K"]
  };

  it("sends the requested resolution when no cap is set", async () => {
    vi.stubEnv("OPENROUTER_VIDEO_MAX_RESOLUTION", "");
    const fetchFn = routedFetch(videoRoutes({ status: "completed" }));
    await makeProvider(fetchFn).textToVideo({
      model: VIDEO_MODEL,
      prompt: "x",
      resolution: "4K"
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).resolution).toBe("4K");
  });

  it("caps to the highest offered resolution at or below the cap", async () => {
    vi.stubEnv("OPENROUTER_VIDEO_MAX_RESOLUTION", "540p");
    const fetchFn = routedFetch(videoRoutes({ status: "completed" }));
    await makeProvider(fetchFn).textToVideo({
      model: { ...VIDEO_MODEL, resolutions: ["480p", "720p", "1080p"] },
      prompt: "x",
      resolution: "1080p"
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).resolution).toBe("480p");
  });

  it("caps a 4K request on a bare model from the /videos/models listing", async () => {
    vi.stubEnv("OPENROUTER_VIDEO_MAX_RESOLUTION", "720P");
    const fetchFn = routedFetch(cappedRoutes([VEO_ROW]));
    const controller = new AbortController();
    await makeProvider(fetchFn).textToVideo({
      model: { id: "google/veo-3.1" } as VideoModel,
      prompt: "x",
      resolution: "4K",
      signal: controller.signal
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).resolution).toBe("720p");
    const listing = fetchFn.mock.calls.find(
      ([u]) => String(u) === `${BASE}/videos/models`
    );
    expect(listing?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reads 1440p as an alias of 2K", async () => {
    vi.stubEnv("OPENROUTER_VIDEO_MAX_RESOLUTION", "1440p");
    const fetchFn = routedFetch(
      cappedRoutes([
        { ...VEO_ROW, supported_resolutions: ["720p", "1080p", "2K", "4K"] }
      ])
    );
    await makeProvider(fetchFn).textToVideo({
      model: VIDEO_MODEL,
      prompt: "x",
      resolution: "4K"
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).resolution).toBe("2K");
  });

  it("refuses to submit when the listing offers no resolutions", async () => {
    vi.stubEnv("OPENROUTER_VIDEO_MAX_RESOLUTION", "540p");
    const fetchFn = routedFetch(cappedRoutes([]));
    await expect(
      makeProvider(fetchFn).textToVideo({
        model: VIDEO_MODEL,
        prompt: "x",
        resolution: "1080p"
      })
    ).rejects.toThrow("OpenRouter lists no resolutions for google/veo-3.1");
    expect(fetchFn.mock.calls.map(([u]) => String(u))).not.toContain(
      `${BASE}/videos`
    );
  });

  it("ignores an unknown cap value", async () => {
    vi.stubEnv("OPENROUTER_VIDEO_MAX_RESOLUTION", "small");
    const fetchFn = routedFetch(videoRoutes({ status: "completed" }));
    await makeProvider(fetchFn).textToVideo({
      model: VIDEO_MODEL,
      prompt: "x",
      resolution: "1080p"
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).resolution).toBe("1080p");
  });

  it("prefers the stored setting over the environment", async () => {
    vi.stubEnv("OPENROUTER_VIDEO_MAX_RESOLUTION", "1080p");
    const fetchFn = routedFetch(videoRoutes({ status: "completed" }));
    const provider = new OpenRouterProvider(
      { OPENROUTER_API_KEY: "or-key", OPENROUTER_VIDEO_MAX_RESOLUTION: "480p" },
      { client: {} as never, fetchFn: fetchFn as unknown as typeof fetch }
    );
    await provider.textToVideo({
      model: { ...VIDEO_MODEL, resolutions: ["480p", "1080p"] },
      prompt: "x",
      resolution: "1080p"
    });
    expect(bodyOf(fetchFn, `${BASE}/videos`).resolution).toBe("480p");
  });

  it("records the cost OpenRouter states for the rendered clip", async () => {
    const fetchFn = routedFetch(
      videoRoutes({ status: "completed", usage: { cost: 0.25 } })
    );
    const { receipt } = await runWithGenerationReceipt(() =>
      makeProvider(fetchFn).textToVideo({ model: VIDEO_MODEL, prompt: "x" })
    );
    expect(receipt?.cost).toEqual({ amount: 0.25, currency: "USD" });
  });
});
