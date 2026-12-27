import { describe, expect, it } from "vitest";
import { isHostError } from "@nodetool-ai/runtime-core";
import { createNodetoolClient } from "../src/client.js";
import { createServerHost } from "../src/host.js";

function trpcBatchOk(data: unknown): Response {
  return new Response(JSON.stringify([{ result: { data } }]), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

function readHeader(
  headers: HeadersInit | undefined,
  name: string
): string | null {
  if (!headers) return null;
  return new Headers(headers).get(name);
}

describe("createServerHost regressions", () => {
  describe("storage.assets.read cross-origin Authorization header handling", () => {
    it("omits Authorization header when asset.get_url is a cross-origin presigned S3/R2/Supabase URL", async () => {
      const presignedUrls = [
        "https://bucket.s3.us-east-1.amazonaws.com/assets/abc?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=deadbeef",
        "https://acct.r2.cloudflarestorage.com/assets/abc?X-Amz-Signature=cafebabe",
        "https://proj.supabase.co/storage/v1/object/sign/assets/abc?token=signed",
        "http://api.nodetool.local:9000/assets/abc?X-Amz-Signature=portdiff"
      ];

      for (const getUrl of presignedUrls) {
        const downloadCalls: Array<{ url: string; auth: string | null }> = [];
        const mockFetch: typeof fetch = async (input, init) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.includes("/trpc/assets.get")) {
            return trpcBatchOk({
              id: "asset-1",
              user_id: "1",
              parent_id: "1",
              name: "sample.bin",
              content_type: "application/octet-stream",
              size: 3,
              get_url: getUrl
            });
          }
          downloadCalls.push({
            url,
            auth: readHeader(init?.headers, "authorization")
          });
          return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
        };

        const client = createNodetoolClient({
          baseUrl: "http://api.nodetool.local:7777",
          authToken: "top-secret-bearer-token",
          fetch: mockFetch
        });
        const host = createServerHost(client);

        const bytes = await host.storage.assets.read("asset-1");
        expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
        expect(downloadCalls).toEqual([{ url: getUrl, auth: null }]);
      }
    });

    it("sends Authorization header when asset.get_url is same-origin (relative or absolute)", async () => {
      const sameOriginUrls = [
        {
          getUrl: "/api/assets/asset-1/download",
          expectedUrl: "http://api.nodetool.local:7777/api/assets/asset-1/download"
        },
        {
          getUrl: "http://api.nodetool.local:7777/api/assets/asset-1/download",
          expectedUrl: "http://api.nodetool.local:7777/api/assets/asset-1/download"
        }
      ];

      for (const { getUrl, expectedUrl } of sameOriginUrls) {
        const downloadCalls: Array<{ url: string; auth: string | null }> = [];
        const mockFetch: typeof fetch = async (input, init) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.includes("/trpc/assets.get")) {
            return trpcBatchOk({
              id: "asset-1",
              user_id: "1",
              parent_id: "1",
              name: "sample.bin",
              content_type: "application/octet-stream",
              size: 2,
              get_url: getUrl
            });
          }
          downloadCalls.push({
            url,
            auth: readHeader(init?.headers, "authorization")
          });
          return new Response(new Uint8Array([9, 8]), { status: 200 });
        };

        const client = createNodetoolClient({
          baseUrl: "http://api.nodetool.local:7777",
          authToken: "same-origin-token",
          fetch: mockFetch
        });
        const host = createServerHost(client);

        const bytes = await host.storage.assets.read("asset-1");
        expect(bytes).toEqual(new Uint8Array([9, 8]));
        expect(downloadCalls).toEqual([
          { url: expectedUrl, auth: "Bearer same-origin-token" }
        ]);
      }
    });
  });

  describe("AbortSignal custom reasons and TimeoutError cancellation mapping", () => {
    it("maps a custom Error AbortSignal reason during in-flight fetch to HostError('cancelled')", async () => {
      const controller = new AbortController();
      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/trpc/assets.get")) {
          return trpcBatchOk({
            id: "asset-1",
            user_id: "1",
            parent_id: "1",
            name: "sample.bin",
            content_type: "application/octet-stream",
            size: 2,
            get_url: "/api/assets/asset-1/download"
          });
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason);
          });
          controller.abort(new Error("user closed window"));
        });
      };

      const client = createNodetoolClient({
        baseUrl: "http://localhost:7777",
        fetch: mockFetch
      });
      const host = createServerHost(client, { signal: controller.signal });

      let caught: unknown = null;
      try {
        await host.storage.assets.read("asset-1");
      } catch (err) {
        caught = err;
      }

      expect(isHostError(caught)).toBe(true);
      if (isHostError(caught)) {
        expect(caught.code).toBe("cancelled");
        expect(caught.backend).toBe("server-client");
        expect(caught.message).toContain("user closed window");
      }
    });

    it("maps a non-Error string AbortSignal reason during in-flight fetch to HostError('cancelled')", async () => {
      const controller = new AbortController();
      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/trpc/assets.get")) {
          return trpcBatchOk({
            id: "asset-1",
            user_id: "1",
            parent_id: "1",
            name: "sample.bin",
            content_type: "application/octet-stream",
            size: 2,
            get_url: "/api/assets/asset-1/download"
          });
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason);
          });
          controller.abort("shutdown requested");
        });
      };

      const client = createNodetoolClient({
        baseUrl: "http://localhost:7777",
        fetch: mockFetch
      });
      const host = createServerHost(client, { signal: controller.signal });

      let caught: unknown = null;
      try {
        await host.storage.assets.read("asset-1");
      } catch (err) {
        caught = err;
      }

      expect(isHostError(caught)).toBe(true);
      if (isHostError(caught)) {
        expect(caught.code).toBe("cancelled");
        expect(caught.backend).toBe("server-client");
        expect(caught.message).toContain("shutdown requested");
      }
    });

    it("maps AbortSignal.timeout TimeoutError during in-flight fetch to HostError('cancelled')", async () => {
      const signal = AbortSignal.timeout(15);
      const mockFetch: typeof fetch = async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/trpc/assets.get")) {
          return trpcBatchOk({
            id: "asset-1",
            user_id: "1",
            parent_id: "1",
            name: "sample.bin",
            content_type: "application/octet-stream",
            size: 2,
            get_url: "/api/assets/asset-1/download"
          });
        }
        return new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(init.signal.reason);
            return;
          }
          init?.signal?.addEventListener("abort", () => {
            reject(init.signal?.reason);
          });
        });
      };

      const client = createNodetoolClient({
        baseUrl: "http://localhost:7777",
        fetch: mockFetch
      });
      const host = createServerHost(client, { signal });

      let caught: unknown = null;
      try {
        await host.storage.assets.read("asset-1");
      } catch (err) {
        caught = err;
      }

      expect(isHostError(caught)).toBe(true);
      if (isHostError(caught)) {
        expect(caught.code).toBe("cancelled");
        expect(caught.backend).toBe("server-client");
      }
    });

    it("maps TimeoutError thrown without an outer Host signal (including wrapped in TRPCClientError) to HostError('cancelled')", async () => {
      const mockFetch: typeof fetch = async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      };

      const client = createNodetoolClient({
        baseUrl: "http://localhost:7777",
        fetch: mockFetch
      });
      const host = createServerHost(client);

      let caught: unknown = null;
      try {
        await host.db.assets.get("asset-1");
      } catch (err) {
        caught = err;
      }

      expect(isHostError(caught)).toBe(true);
      if (isHostError(caught)) {
        expect(caught.code).toBe("cancelled");
        expect(caught.backend).toBe("server-client");
      }
    });
  });
});
