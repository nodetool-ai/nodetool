import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComfyObjectInfo } from "@nodetool-ai/protocol";

const mockFetchComfyWorkerObjectInfo = vi.fn<
  (workerUrl: string, workerToken?: string) => Promise<Record<string, unknown>>
>();

vi.mock("../src/nodes/comfy-worker-transport.js", () => ({
  fetchComfyWorkerObjectInfo: (workerUrl: string, workerToken?: string) =>
    mockFetchComfyWorkerObjectInfo(workerUrl, workerToken)
}));

import {
  clearComfyObjectInfoCache,
  fetchComfyObjectInfo,
  fetchComfyServerObjectInfo,
  fetchComfyWorkerCatalog
} from "../src/nodes/comfy-graph-cloud.js";

const SAMPLE_INFO: ComfyObjectInfo = {
  EmptyImage: { output: ["IMAGE"], output_name: ["IMAGE"] }
};

function mockBodyResponse(
  status: number,
  bodyObj: unknown
): { response: Response; cancel: ReturnType<typeof vi.fn> } {
  const cancel = vi.fn(async () => undefined);
  const response = {
    ok: status >= 200 && status < 300,
    status,
    body: { cancel },
    json: async () => bodyObj
  } as unknown as Response;
  return { response, cancel };
}

beforeEach(() => {
  clearComfyObjectInfoCache();
  mockFetchComfyWorkerObjectInfo.mockReset();
});

describe("Comfy catalog caching and URL hardening", () => {
  it("isolates fetchComfyWorkerCatalog cache entries by token", async () => {
    mockFetchComfyWorkerObjectInfo.mockImplementation(async (_url, token) => {
      if (token === "valid-token") {
        return {
          AuthorizedNode: { output: ["IMAGE"], output_name: ["IMAGE"] }
        };
      }
      throw new Error("unauthorized");
    });

    const authed = await fetchComfyWorkerCatalog(
      "wss://worker.example.com/ws",
      "valid-token"
    );
    expect(authed).toHaveProperty("AuthorizedNode");

    await expect(
      fetchComfyWorkerCatalog("wss://worker.example.com/ws")
    ).rejects.toThrow("unauthorized");
    await expect(
      fetchComfyWorkerCatalog("wss://worker.example.com/ws", "wrong-token")
    ).rejects.toThrow("unauthorized");

    // Re-calling with the same valid token hits the cache.
    const cached = await fetchComfyWorkerCatalog(
      "wss://worker.example.com/ws",
      "valid-token"
    );
    expect(cached).toEqual(authed);
    expect(mockFetchComfyWorkerObjectInfo).toHaveBeenCalledTimes(3);
  });

  it("does not poison concurrent callers when one caller aborts its AbortSignal", async () => {
    let resolveFetch!: (res: Response) => void;
    let underlyingSignal: AbortSignal | undefined;
    const fetchImpl = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) => {
        underlyingSignal = init?.signal ?? undefined;
        return new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        });
      }
    ) as unknown as typeof fetch;

    const c1 = new AbortController();
    const c2 = new AbortController();

    const p1 = fetchComfyObjectInfo("ck_shared", {
      signal: c1.signal,
      fetchImpl
    });
    const p2 = fetchComfyObjectInfo("ck_shared", {
      signal: c2.signal,
      fetchImpl
    });

    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    c1.abort(new Error("caller 1 cancelled"));
    await expect(p1).rejects.toThrow("caller 1 cancelled");
    expect(underlyingSignal?.aborted).toBe(false);

    resolveFetch(mockBodyResponse(200, SAMPLE_INFO).response);
    await expect(p2).resolves.toEqual(SAMPLE_INFO);
  });

  it("aborts the underlying fetch and evicts cache when the sole caller aborts", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    let attempt = 0;
    const fetchImpl = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) => {
        attempt += 1;
        signals.push(init?.signal ?? undefined);
        if (attempt === 1) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => reject(new Error("aborted underlying")),
              { once: true }
            );
          });
        }
        return Promise.resolve(mockBodyResponse(200, SAMPLE_INFO).response);
      }
    ) as unknown as typeof fetch;

    const c1 = new AbortController();
    const p1 = fetchComfyObjectInfo("ck_sole", {
      signal: c1.signal,
      fetchImpl
    });

    await vi.waitFor(() => {
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    c1.abort(new Error("sole caller cancelled"));
    await expect(p1).rejects.toThrow("sole caller cancelled");
    expect(signals[0]?.aborted).toBe(true);

    // Subsequent caller gets a fresh fetch and succeeds.
    await expect(
      fetchComfyObjectInfo("ck_sole", { fetchImpl })
    ).resolves.toEqual(SAMPLE_INFO);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("bounds objectInfoCache retention and evicts oldest entries", async () => {
    const fetchImpl = vi.fn(async () =>
      mockBodyResponse(200, SAMPLE_INFO).response
    ) as unknown as typeof fetch;

    for (let i = 0; i < 35; i += 1) {
      await fetchComfyObjectInfo(`ck_key_${i}`, { fetchImpl });
    }
    expect(fetchImpl).toHaveBeenCalledTimes(35);

    // The newest key is still cached.
    await fetchComfyObjectInfo("ck_key_34", { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(35);

    // The oldest key was evicted and must refetch.
    await fetchComfyObjectInfo("ck_key_0", { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(36);
  });

  it("builds /object_info without breaking query/fragment URLs and sanitizes errors", async () => {
    const seenUrls: string[] = [];
    const { response: errResp, cancel: errCancel } = mockBodyResponse(503, {});
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      seenUrls.push(String(input));
      return errResp;
    }) as unknown as typeof fetch;

    const rawUrl = "https://alice:s3cr3t@comfy.example.com:8188/sub/?token=tok123#frag";
    const httpErr = await fetchComfyServerObjectInfo(rawUrl, {
      fetchImpl
    }).catch((err: unknown) => err as Error);

    expect(seenUrls[0]).toBe(
      "https://alice:s3cr3t@comfy.example.com:8188/sub/object_info?token=tok123"
    );
    expect(httpErr).toBeInstanceOf(Error);
    expect(httpErr.message).toContain("https://comfy.example.com:8188/sub");
    expect(httpErr.message).not.toContain("alice");
    expect(httpErr.message).not.toContain("s3cr3t");
    expect(httpErr.message).not.toContain("tok123");
    expect(httpErr.message).not.toContain("#frag");
    expect(errCancel).toHaveBeenCalledTimes(1);

    const netFetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const netErr = await fetchComfyServerObjectInfo(rawUrl, {
      fetchImpl: netFetch
    }).catch((err: unknown) => err as Error);

    expect(netErr).toBeInstanceOf(Error);
    expect(netErr.message).toContain("https://comfy.example.com:8188/sub");
    expect(netErr.message).not.toContain("s3cr3t");
    expect(netErr.message).not.toContain("tok123");
  });

  it("cancels unread response bodies on Comfy Cloud HTTP errors", async () => {
    const { response, cancel } = mockBodyResponse(401, {});
    const fetchImpl = vi.fn(async () => response) as unknown as typeof fetch;

    await expect(
      fetchComfyObjectInfo("ck_bad", { fetchImpl })
    ).rejects.toThrow("HTTP 401");
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
