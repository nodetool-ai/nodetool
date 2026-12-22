import { describe, it, expect, vi, afterEach } from "vitest";
import { ImagineArtProvider } from "../../src/providers/imagineart-provider.js";
import type { ImageModel, VideoModel } from "../../src/providers/types.js";

// Mocked contract tests: no live ImagineArt generation runs here. The
// result download is stubbed so the signed output URL is never fetched.
vi.mock("../../src/providers/result-download.js", () => ({
  downloadResultMedia: vi.fn(async (url: string) =>
    new TextEncoder().encode(`bytes:${url}`)
  )
}));

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  vi.restoreAllMocks();
});

const IMAGE_MODEL: ImageModel = {
  id: "imagineart-2.0",
  name: "ImagineArt 2.0",
  provider: "imagineart"
};
const VIDEO_MODEL: VideoModel = {
  id: "happy-wan",
  name: "Happy Wan",
  provider: "imagineart"
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

/** Queue of mocked API replies, recording every request. */
function mockApi(replies: Response[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const next = replies.shift();
    if (!next) throw new Error(`unexpected fetch: ${url}`);
    return next;
  });
  global.fetch = fn as unknown as typeof fetch;
  return calls;
}

describe("ImagineArtProvider — metadata", () => {
  it("reports provider id and required secrets", () => {
    const p = new ImagineArtProvider({ IMAGINE_API_KEY: "k" });
    expect(p.provider).toBe("imagineart");
    expect(ImagineArtProvider.requiredSecrets()).toEqual(["IMAGINE_API_KEY"]);
    expect(p.getContainerEnv()).toEqual({ IMAGINE_API_KEY: "k" });
  });

  it("chat generation throws (not supported)", async () => {
    const p = new ImagineArtProvider({ IMAGINE_API_KEY: "k" });
    await expect(
      p.generateMessage({ messages: [], model: "x" } as never)
    ).rejects.toThrow("does not support chat generation");
  });

  it("returns no models without an API key", async () => {
    const p = new ImagineArtProvider({});
    expect(await p.getAvailableImageModels()).toEqual([]);
    expect(await p.getAvailableVideoModels()).toEqual([]);
  });

  it("exposes the image and video models with their constraints", async () => {
    const p = new ImagineArtProvider({ IMAGINE_API_KEY: "k" });
    const images = await p.getAvailableImageModels();
    expect(images.map((m) => m.id)).toEqual(["imagineart-2.0"]);
    expect(images[0].supportedTasks).toEqual(["text_to_image"]);
    expect(images[0].aspectRatios).toContain("16:9");
    const videos = await p.getAvailableVideoModels();
    expect(videos.map((m) => m.id)).toEqual(["happy-wan"]);
    expect(videos[0].supportedTasks).toEqual(["text_to_video"]);
    expect(videos[0].resolutions).toEqual(["480P", "720P", "1080P"]);
  });
});

describe("ImagineArtProvider — generation (mocked)", () => {
  it("textToImage submits, polls, and downloads the completed image", async () => {
    const calls = mockApi([
      jsonResponse(
        { status: "success", data: { id: "gen_1", status: "pending" } },
        202
      ),
      jsonResponse({
        status: "success",
        data: {
          id: "gen_1",
          status: "completed",
          images: [{ url: "https://cdn.example.com/a.png" }]
        }
      })
    ]);
    const p = new ImagineArtProvider({ IMAGINE_API_KEY: "secret" });
    const bytes = await p.textToImage({
      model: IMAGE_MODEL,
      prompt: "a fox in snow",
      aspectRatio: "16:9"
    });

    expect(Buffer.from(bytes).toString()).toBe(
      "bytes:https://cdn.example.com/a.png"
    );
    expect(calls[0].url).toBe("https://api.imagine.art/v1/image/generate");
    expect(calls[0].init.method).toBe("POST");
    expect(
      (calls[0].init.headers as Record<string, string>).Authorization
    ).toBe("Bearer secret");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      model: "imagineart-2.0",
      input: { prompt: "a fox in snow", aspect_ratio: "16:9" }
    });
    expect(calls[1].url).toBe(
      "https://api.imagine.art/v1/generations/gen_1/status"
    );
  });

  it("textToImage drops an aspect ratio the model does not list", async () => {
    const calls = mockApi([
      jsonResponse({ data: { id: "gen_2", status: "pending" } }, 202),
      jsonResponse({
        data: {
          id: "gen_2",
          status: "completed",
          images: [{ url: "https://cdn.example.com/b.png" }]
        }
      })
    ]);
    const p = new ImagineArtProvider({ IMAGINE_API_KEY: "k" });
    await p.textToImage({
      model: IMAGE_MODEL,
      prompt: "x",
      aspectRatio: "7:5"
    });
    expect(JSON.parse(calls[0].init.body as string).input).toEqual({
      prompt: "x"
    });
  });

  it("textToVideo sends only the inputs happy-wan lists, clamped", async () => {
    const calls = mockApi([
      jsonResponse({ data: { id: "gen_3", status: "pending" } }, 202),
      jsonResponse({
        data: {
          id: "gen_3",
          status: "completed",
          videos: [{ url: "https://cdn.example.com/c.mp4" }]
        }
      })
    ]);
    const p = new ImagineArtProvider({ IMAGINE_API_KEY: "k" });
    const bytes = await p.textToVideo({
      model: VIDEO_MODEL,
      prompt: "waves at dusk",
      aspectRatio: "9:16",
      resolution: "720P",
      durationSeconds: 90
    });
    expect(Buffer.from(bytes).toString()).toBe(
      "bytes:https://cdn.example.com/c.mp4"
    );
    expect(calls[0].url).toBe("https://api.imagine.art/v1/video/generate");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({
      model: "happy-wan",
      input: {
        prompt: "waves at dusk",
        aspect_ratio: "9:16",
        resolution: "720P",
        duration: 45
      }
    });
  });

  it("throws when submit is rejected", async () => {
    mockApi([jsonResponse({ status: "error" }, 401)]);
    const p = new ImagineArtProvider({ IMAGINE_API_KEY: "bad" });
    await expect(
      p.textToImage({ model: IMAGE_MODEL, prompt: "x" })
    ).rejects.toThrow("ImagineArt API error (401)");
  });

  it("throws when the generation fails", async () => {
    mockApi([
      jsonResponse({ data: { id: "gen_4", status: "pending" } }, 202),
      jsonResponse({ data: { id: "gen_4", status: "failed" } })
    ]);
    const p = new ImagineArtProvider({ IMAGINE_API_KEY: "k" });
    await expect(
      p.textToImage({ model: IMAGE_MODEL, prompt: "x" })
    ).rejects.toThrow("ImagineArt generation failed");
  });

  it("throws without a configured key before any request", async () => {
    const calls = mockApi([]);
    const p = new ImagineArtProvider({});
    await expect(
      p.textToImage({ model: IMAGE_MODEL, prompt: "x" })
    ).rejects.toThrow("IMAGINE_API_KEY is not configured");
    expect(calls).toEqual([]);
  });
});
