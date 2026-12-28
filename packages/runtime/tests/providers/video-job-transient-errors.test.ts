/**
 * A video job is billed when it is submitted. One transient answer to a status
 * check or to the download must not discard the job or submit it again.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { EvolinkProvider } from "../../src/providers/evolink-provider.js";
import { GeminiProvider } from "../../src/providers/gemini-provider.js";
import { GeminiVertexProvider } from "../../src/providers/gemini-vertex-provider.js";
import { downloadWithRetry } from "../../src/providers/http-transport.js";
import { safeFetch, UnsafeUrlError } from "../../src/providers/safe-url.js";
import { TogetherProvider } from "../../src/providers/together-provider.js";
import { XAIProvider } from "../../src/providers/xai-provider.js";

const URL = "https://media.example.com/clip.mp4";
const operation = (response: unknown) => ({ name: "operations/job", done: true, response });

/** Provider, model, submit answer, status request, finished answer. */
const CASES = [
  ["xAI", (fetchFn: typeof fetch) => new XAIProvider({ XAI_API_KEY: "k" }, { fetchFn }),
    "grok-imagine-video", { request_id: "job" }, /\/videos\/job$/, { status: "done", video: { url: URL } }],
  ["Evolink", (fetchFn: typeof fetch) => new EvolinkProvider({ EVOLINK_API_KEY: "k" }, { fetchFn }),
    "seedance-2.0-text-to-video", { id: "job" }, /\/tasks\/job$/, { status: "completed", results: [URL] }],
  ["Together", (fetchFn: typeof fetch) => new TogetherProvider({ TOGETHER_API_KEY: "k" }, { fetchFn }),
    "minimax/hailuo-02", { id: "job" }, /\/videos\/job$/, { status: "completed", outputs: { video_url: URL } }],
  ["Gemini", (fetchFn: typeof fetch) => new GeminiProvider({ GEMINI_API_KEY: "k" }, { fetchFn }),
    "veo-3.1-generate-preview", { name: "operations/job" }, /\/operations\/job$/,
    operation({ generateVideoResponse: { generatedSamples: [{ video: { uri: URL } }] } })],
  ["Vertex AI", (fetchFn: typeof fetch) =>
    new GeminiVertexProvider({ GOOGLE_CLOUD_PROJECT: "p", GOOGLE_VERTEX_API_KEY: "k" }, { fetchFn }),
    "veo-3.1-generate-preview", { name: "operations/job" }, /:fetchPredictOperation$/,
    operation({ videos: [{ bytesBase64Encoded: btoa("clip") }] })]
] as const;

const FAULTS = {
  "a 503": () => new Response("unavailable", { status: 503 }),
  "a dropped connection": () => {
    throw new TypeError("fetch failed");
  },
  "a body that breaks off": () =>
    new Response(new ReadableStream({ start: (body) => body.error(new TypeError("terminated")) }))
};

const TABLE = CASES.flatMap((testCase) =>
  (["status", "download"] as const)
    .filter((step) => step === "status" || testCase[0] !== "Vertex AI") // Vertex answers with the bytes.
    .flatMap((step) =>
      (Object.keys(FAULTS) as (keyof typeof FAULTS)[])
        .filter((fault) => step === "download" || fault !== "a body that breaks off")
        .map((fault) => ({ name: testCase[0], testCase, step, fault }))
    )
);

describe("a submitted video job survives a transient error", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(TABLE)("$name: $fault on the $step request", async ({ testCase, step, fault }) => {
    const [, create, model, submitted, status, finished] = testCase;
    const calls = { submit: 0, status: 0, download: 0 };
    const answers = {
      submit: () => Response.json(submitted),
      status: () => Response.json(finished),
      download: () => new Response("clip")
    };
    const fetchFn = async (input: unknown) => {
      const kind = input === URL ? "download" : status.test(String(input)) ? "status" : "submit";
      calls[kind]++;
      return kind === step && calls[kind] === 1 ? FAULTS[fault]() : answers[kind]();
    };
    vi.useFakeTimers();
    const result = create(fetchFn as typeof fetch)
      .textToVideo({ model: { id: model, name: model, provider: "test" }, prompt: "a paper boat" })
      .then((bytes) => new TextDecoder().decode(bytes), String);
    await vi.runAllTimersAsync();
    expect(await result).toBe("clip");
    expect(calls).toMatchObject({ submit: 1, [step]: 2 });
  });

  it.each(Object.keys(FAULTS) as (keyof typeof FAULTS)[])(
    "Together downloadMedia retries %s",
    async (fault) => {
      let calls = 0;
      const fetchFn = async () => {
        calls++;
        return calls === 1 ? FAULTS[fault]() : new Response("clip");
      };
      vi.useFakeTimers();
      const provider = new TogetherProvider(
        { TOGETHER_API_KEY: "k" },
        { fetchFn: fetchFn as typeof fetch }
      );
      const result = provider
        .downloadMedia(URL)
        .then((bytes) => new TextDecoder().decode(bytes), String);
      await vi.runAllTimersAsync();
      expect(await result).toBe("clip");
      expect(calls).toBe(2);
    }
  );

  it.each(Object.keys(FAULTS) as (keyof typeof FAULTS)[])(
    "Gemini downloadMedia retries %s and scopes auth headers to the API host",
    async (fault) => {
      let calls = 0;
      const seenHeaders: Array<HeadersInit | undefined> = [];
      const fetchFn = async (_input: unknown, init?: RequestInit) => {
        calls++;
        seenHeaders.push(init?.headers);
        return calls === 1 ? FAULTS[fault]() : new Response("clip");
      };
      vi.useFakeTimers();
      const provider = new GeminiProvider(
        { GEMINI_API_KEY: "secret-key" },
        { fetchFn: fetchFn as typeof fetch }
      );
      const apiFileUrl = "https://generativelanguage.googleapis.com/v1beta/files/clip:download";
      const result = provider
        .downloadMedia(apiFileUrl)
        .then((bytes) => new TextDecoder().decode(bytes), String);
      await vi.runAllTimersAsync();
      expect(await result).toBe("clip");
      expect(calls).toBe(2);
      expect(seenHeaders[0]).toEqual({ "x-goog-api-key": "secret-key" });
    }
  );

  it("refuses unsafe video result URLs immediately on Together and xAI without retrying", async () => {
    const unsafeUrl = "http://127.0.0.1/internal.mp4";
    const togetherFetch = vi.fn(async (input: unknown) => {
      const target = String(input);
      if (target.endsWith("/v2/videos")) return Response.json({ id: "job" });
      if (target.endsWith("/v2/videos/job")) {
        return Response.json({ status: "completed", outputs: { video_url: unsafeUrl } });
      }
      throw new Error(`unexpected fetch to ${target}`);
    });
    const xaiFetch = vi.fn(async (input: unknown) => {
      const target = String(input);
      if (target.endsWith("/videos/generations")) return Response.json({ request_id: "job" });
      if (target.endsWith("/videos/job")) {
        return Response.json({ status: "done", video: { url: unsafeUrl } });
      }
      throw new Error(`unexpected fetch to ${target}`);
    });

    vi.useFakeTimers();
    const togetherPromise = new TogetherProvider(
      { TOGETHER_API_KEY: "k" },
      { fetchFn: togetherFetch as unknown as typeof fetch }
    )
      .textToVideo({
        model: { id: "minimax/hailuo-02", name: "minimax/hailuo-02", provider: "together" },
        prompt: "a paper boat"
      })
      .then(() => null, (err) => err);
    const xaiPromise = new XAIProvider(
      { XAI_API_KEY: "k" },
      { fetchFn: xaiFetch as unknown as typeof fetch }
    )
      .textToVideo({
        model: { id: "grok-imagine-video", name: "grok-imagine-video", provider: "xai" },
        prompt: "a paper boat"
      })
      .then(() => null, (err) => err);

    await vi.runAllTimersAsync();
    expect(await togetherPromise).toBeInstanceOf(UnsafeUrlError);
    expect(await xaiPromise).toBeInstanceOf(UnsafeUrlError);
    expect(togetherFetch).toHaveBeenCalledTimes(2);
    expect(xaiFetch).toHaveBeenCalledTimes(2);
  });

  it("fails fast in downloadWithRetry when safeFetch refuses an initial URL or redirect hop", async () => {
    const initialFetch = vi.fn();
    await expect(
      downloadWithRetry("http://127.0.0.1/private.mp4", {}, (input, init) =>
        safeFetch(String(input), init, 5, initialFetch as unknown as typeof fetch)
      )
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(initialFetch).not.toHaveBeenCalled();

    const redirectFetch = vi.fn(async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" }
      })
    );
    await expect(
      downloadWithRetry(URL, {}, (input, init) =>
        safeFetch(String(input), init, 5, redirectFetch as unknown as typeof fetch)
      )
    ).rejects.toBeInstanceOf(UnsafeUrlError);
    expect(redirectFetch).toHaveBeenCalledTimes(1);
  });
});
