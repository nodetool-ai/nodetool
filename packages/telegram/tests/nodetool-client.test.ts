import { describe, expect, it } from "vitest";

import { assetIdOf, createAssetResolver } from "../src/nodetool-client.js";
import type { DeliveryContext } from "../src/turn-router.js";

const CONTEXT: DeliveryContext = {
  chatId: "55",
  telegramUserId: "12345",
  userId: "user-1",
  threadId: "telegram-55-abcd1234-1",
  token: "delegated-secret-token"
};

interface RecordedRequest {
  url: string;
  authorization: string | null;
  redirect: RequestRedirect | undefined;
}

function trpcAssetResponse(record: {
  id: string;
  name: string;
  content_type: string;
  get_url: string | null;
}): Response {
  return new Response(
    JSON.stringify([
      {
        result: {
          data: {
            id: record.id,
            user_id: "user-1",
            name: record.name,
            content_type: record.content_type,
            get_url: record.get_url,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            project_id: null,
            favorite: false
          }
        }
      }
    ]),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

describe("assetIdOf", () => {
  it("extracts bare ids from asset:// uris and rejects other schemes", () => {
    expect(assetIdOf("asset://abc123")).toBe("abc123");
    expect(assetIdOf("asset://abc123.png")).toBe("abc123");
    expect(assetIdOf("asset://")).toBeNull();
    expect(assetIdOf("https://example.com/a.png")).toBeNull();
    expect(assetIdOf("http://169.254.169.254/latest/meta-data/")).toBeNull();
  });
});

describe("createAssetResolver", () => {
  it("refuses non-asset:// uris without making any network requests", async () => {
    const requests: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return new Response("secret", { status: 200 });
    }) as typeof fetch;

    const resolve = createAssetResolver({ apiUrl: "http://server:7777", fetch: fetchImpl });

    for (const uri of [
      "http://169.254.169.254/latest/meta-data/",
      "https://attacker.example/steal",
      "http://127.0.0.1:6379/",
      "http://server:7777/api/secrets",
      "/api/storage/user-1/abc.png"
    ]) {
      expect(await resolve({ uri, name: null, contentType: null }, CONTEXT)).toBeNull();
    }
    expect(requests).toEqual([]);
  });

  it("resolves a relative get_url against apiUrl and sends the bearer token to the same origin", async () => {
    const requests: RecordedRequest[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      requests.push({
        url,
        authorization: headers.get("authorization"),
        redirect: init?.redirect
      });
      if (url.includes("/trpc/")) {
        return trpcAssetResponse({
          id: "abc",
          name: "chart.png",
          content_type: "image/png",
          get_url: "/api/storage/user-1/abc.png"
        });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as typeof fetch;

    const resolve = createAssetResolver({ apiUrl: "http://server:7777/", fetch: fetchImpl });
    const resolved = await resolve(
      { uri: "asset://abc", name: null, contentType: null },
      CONTEXT
    );

    expect(resolved).toEqual({
      bytes: new Uint8Array([1, 2, 3]),
      filename: "chart.png",
      contentType: "image/png"
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual({
      url: "http://server:7777/api/storage/user-1/abc.png",
      authorization: "Bearer delegated-secret-token",
      redirect: "manual"
    });
  });

  it("omits the bearer token when get_url points to a different origin such as presigned storage", async () => {
    const requests: RecordedRequest[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      requests.push({
        url,
        authorization: headers.get("authorization"),
        redirect: init?.redirect
      });
      if (url.includes("/trpc/")) {
        return trpcAssetResponse({
          id: "abc",
          name: "photo.jpg",
          content_type: "image/jpeg",
          get_url: "https://bucket.s3.amazonaws.com/user-1/abc.jpg?X-Amz-Signature=sig"
        });
      }
      return new Response(new Uint8Array([9, 8]), { status: 200 });
    }) as typeof fetch;

    const resolve = createAssetResolver({ apiUrl: "http://server:7777", fetch: fetchImpl });
    const resolved = await resolve(
      { uri: "asset://abc", name: null, contentType: null },
      CONTEXT
    );

    expect(resolved?.bytes).toEqual(new Uint8Array([9, 8]));
    expect(requests[1]).toEqual({
      url: "https://bucket.s3.amazonaws.com/user-1/abc.jpg?X-Amz-Signature=sig",
      authorization: null,
      redirect: "manual"
    });
  });

  it("drops the bearer token when a same-origin download redirects to another origin", async () => {
    const requests: RecordedRequest[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      requests.push({
        url,
        authorization: headers.get("authorization"),
        redirect: init?.redirect
      });
      if (url.includes("/trpc/")) {
        return trpcAssetResponse({
          id: "abc",
          name: "clip.mp4",
          content_type: "video/mp4",
          get_url: "/api/storage/user-1/abc.mp4"
        });
      }
      if (url === "http://server:7777/api/storage/user-1/abc.mp4") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://cdn.example.com/signed/abc.mp4" }
        });
      }
      return new Response(new Uint8Array([4, 5]), { status: 200 });
    }) as typeof fetch;

    const resolve = createAssetResolver({ apiUrl: "http://server:7777", fetch: fetchImpl });
    const resolved = await resolve(
      { uri: "asset://abc", name: null, contentType: null },
      CONTEXT
    );

    expect(resolved?.bytes).toEqual(new Uint8Array([4, 5]));
    expect(requests[1].authorization).toBe("Bearer delegated-secret-token");
    expect(requests[2]).toEqual({
      url: "https://cdn.example.com/signed/abc.mp4",
      authorization: null,
      redirect: "manual"
    });
  });

  it("rejects non-http and protocol-relative get_url values", async () => {
    for (const badUrl of ["file:///etc/passwd", "//evil.example/asset.png", "javascript:alert(1)"]) {
      const fetchCalls: string[] = [];
      const fetchImpl = (async (input: RequestInfo | URL) => {
        const url = String(input);
        fetchCalls.push(url);
        if (url.includes("/trpc/")) {
          return trpcAssetResponse({
            id: "abc",
            name: "bad.bin",
            content_type: "application/octet-stream",
            get_url: badUrl
          });
        }
        throw new Error(`Unexpected download fetch to ${url}`);
      }) as typeof fetch;

      const resolve = createAssetResolver({ apiUrl: "http://server:7777", fetch: fetchImpl });
      expect(
        await resolve({ uri: "asset://abc", name: null, contentType: null }, CONTEXT)
      ).toBeNull();
      expect(fetchCalls).toHaveLength(1);
    }
  });
});
