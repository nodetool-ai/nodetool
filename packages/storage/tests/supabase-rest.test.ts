import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  createSupabaseStorageClient,
  hasDotSegment
} from "../src/supabase-rest.js";
import { createAssetUrlBuilder } from "../src/url-builder.js";
import { SIGNED_URL_TTL } from "@nodetool-ai/config";

// Fetch-layer tests for the in-house Supabase Storage REST client: exact
// request URLs/headers/bodies for list, createSignedUrl, upsert uploads, and
// error mapping. Upload/download/remove basics are covered through
// SupabaseStorageAdapter in supabase-storage-adapter-coverage.test.ts.

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function lastRequest(): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1];
  return { url: String(url), init: init ?? {} };
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const client = () =>
  createSupabaseStorageClient("https://xyz.supabase.co", "service-key");

describe("createSupabaseStorageClient", () => {
  it("upload with upsert sets the x-upsert header", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));

    await client()
      .storage.from("uploads")
      .upload("a/b.png", new Uint8Array([1]), {
        contentType: "image/png",
        upsert: true
      });

    const { url, init } = lastRequest();
    expect(url).toBe(
      "https://xyz.supabase.co/storage/v1/object/uploads/a/b.png"
    );
    expect(init.headers).toEqual({
      apikey: "service-key",
      Authorization: "Bearer service-key",
      "Content-Type": "image/png",
      "x-upsert": "true"
    });
  });

  it("upload sends the cache-control header Storage stores on the object", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));

    await client()
      .storage.from("uploads")
      .upload("a/b.png", new Uint8Array([1]), {
        upsert: true,
        cacheControl: "max-age=604800"
      });

    const { init } = lastRequest();
    expect(init.headers).toMatchObject({
      "cache-control": "max-age=604800"
    });
  });

  it("list POSTs prefix/limit/search with name-asc sorting", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse([
        {
          name: "b.png",
          id: "1",
          updated_at: "2026-01-01T00:00:00Z",
          metadata: { size: 5, mimetype: "image/png" }
        }
      ])
    );

    const { data, error } = await client()
      .storage.from("uploads")
      .list("dir", { search: "b.png", limit: 1 });

    expect(error).toBeNull();
    expect(data).toEqual([
      {
        name: "b.png",
        id: "1",
        updated_at: "2026-01-01T00:00:00Z",
        metadata: { size: 5, mimetype: "image/png" }
      }
    ]);

    const { url, init } = lastRequest();
    expect(url).toBe(
      "https://xyz.supabase.co/storage/v1/object/list/uploads"
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      prefix: "dir",
      limit: 1,
      offset: 0,
      sortBy: { column: "name", order: "asc" },
      search: "b.png"
    });
  });

  it("createSignedUrl POSTs expiresIn and resolves the absolute URL", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ signedURL: "/object/sign/uploads/a.png?token=tkn" })
    );

    const { data, error } = await client()
      .storage.from("uploads")
      .createSignedUrl("a.png", 900);

    expect(error).toBeNull();
    expect(data?.signedUrl).toBe(
      "https://xyz.supabase.co/storage/v1/object/sign/uploads/a.png?token=tkn"
    );

    const { url, init } = lastRequest();
    expect(url).toBe(
      "https://xyz.supabase.co/storage/v1/object/sign/uploads/a.png"
    );
    expect(JSON.parse(init.body as string)).toEqual({ expiresIn: 900 });
  });

  it("maps Storage error bodies on list and sign", async () => {
    // A fresh Response per call — bodies are single-use.
    fetchMock.mockImplementation(async () =>
      jsonResponse(
        { statusCode: 404, error: "Not found", message: "Bucket not found" },
        404
      )
    );

    const listResult = await client().storage.from("nope").list("");
    expect(listResult.data).toBeNull();
    expect(listResult.error?.message).toBe("Bucket not found");

    const signResult = await client()
      .storage.from("nope")
      .createSignedUrl("a.png", 60);
    expect(signResult.data).toBeNull();
    expect(signResult.error?.message).toBe("Bucket not found");
  });

  it("reports the body's statusCode when Storage answers HTTP 400", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        {
          statusCode: "413",
          error: "Payload too large",
          message: "The object exceeded the maximum allowed size"
        },
        400
      )
    );
    const { error } = await client()
      .storage.from("uploads")
      .upload("big.glb", new Uint8Array([1]));
    expect(error).toEqual({
      message: "The object exceeded the maximum allowed size",
      status: 413
    });
  });

  it("getPublicUrl builds the public object URL without fetching", () => {
    const { data } = client().storage.from("uploads").getPublicUrl("a/b.png");
    expect(data.publicUrl).toBe(
      "https://xyz.supabase.co/storage/v1/object/public/uploads/a/b.png"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("getPublicUrl percent-encodes segments and rejects dot segments", () => {
    const { data } = client()
      .storage.from("uploads")
      .getPublicUrl("u/my file #1?v=2.png");
    expect(data.publicUrl).toBe(
      "https://xyz.supabase.co/storage/v1/object/public/uploads/u/my%20file%20%231%3Fv%3D2.png"
    );
    expect(() =>
      client().storage.from("uploads").getPublicUrl("a/../b.png")
    ).toThrow("Invalid storage key");
    expect(() =>
      client().storage.from("uploads").getPublicUrl("a\\..\\b.png")
    ).toThrow("Invalid storage key");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("drains response bodies on successful upload, remove, and copy", async () => {
    const uploadRes = jsonResponse({ Key: "uploads/a.png" });
    fetchMock.mockResolvedValueOnce(uploadRes);
    const uploadResult = await client()
      .storage.from("uploads")
      .upload("a.png", new Uint8Array([1]));
    expect(uploadResult.error).toBeNull();
    expect(uploadRes.bodyUsed).toBe(true);

    const removeRes = jsonResponse([{ name: "a.png" }]);
    fetchMock.mockResolvedValueOnce(removeRes);
    const removeResult = await client().storage.from("uploads").remove(["a.png"]);
    expect(removeResult.error).toBeNull();
    expect(removeRes.bodyUsed).toBe(true);

    const copyRes = jsonResponse({ Key: "uploads/b.png" });
    fetchMock.mockResolvedValueOnce(copyRes);
    const copyResult = await client()
      .storage.from("uploads")
      .copy("a.png", "b.png");
    expect(copyResult.error).toBeNull();
    expect(copyRes.bodyUsed).toBe(true);
  });
});

describe("createSignedUrls", () => {
  it("POSTs every key to the bulk sign endpoint and maps each result", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse([
        {
          path: "u/a.png",
          signedURL: "/object/sign/assets/u/a.png?token=ta",
          error: null
        },
        {
          path: "u/gone.jpg",
          signedURL: null,
          error: "Either the object does not exist or you do not have access to it"
        }
      ])
    );

    const { data, error } = await client()
      .storage.from("assets")
      .createSignedUrls(["u/a.png", "u/gone.jpg"], 600);

    expect(error).toBeNull();
    expect(data).toEqual([
      {
        key: "u/a.png",
        signedUrl:
          "https://xyz.supabase.co/storage/v1/object/sign/assets/u/a.png?token=ta",
        error: null
      },
      {
        key: "u/gone.jpg",
        signedUrl: null,
        error: "Either the object does not exist or you do not have access to it"
      }
    ]);
    const { url, init } = lastRequest();
    expect(url).toBe("https://xyz.supabase.co/storage/v1/object/sign/assets");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      expiresIn: 600,
      paths: ["u/a.png", "u/gone.jpg"]
    });
  });

  it("maps a failed request to a top-level error", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ statusCode: 404, message: "Bucket not found" }, 404)
    );
    const { data, error } = await client()
      .storage.from("nope")
      .createSignedUrls(["a.png"], 60);
    expect(data).toBeNull();
    expect(error?.message).toBe("Bucket not found");
  });
});

describe("createAssetUrlBuilder (supabase)", () => {
  it("returns the signed URL for a key", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse([
        { path: "k.png", signedURL: "/object/sign/assets/k.png?token=t" }
      ])
    );

    const build = createAssetUrlBuilder({
      kind: "supabase",
      url: "https://xyz.supabase.co",
      apiKey: "service-key",
      bucket: "assets"
    });
    const signed = await build("k.png");
    expect(signed).toBe(
      "https://xyz.supabase.co/storage/v1/object/sign/assets/k.png?token=t"
    );

    const { init } = lastRequest();
    expect(JSON.parse(init.body as string)).toEqual({
      expiresIn: SIGNED_URL_TTL,
      paths: ["k.png"]
    });
  });

  it("throws a mapped error when signing fails", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse([
        { path: "missing.png", signedURL: null, error: "Object not found" }
      ])
    );

    const build = createAssetUrlBuilder({
      kind: "supabase",
      url: "https://xyz.supabase.co",
      apiKey: "service-key",
      bucket: "assets"
    });
    await expect(build("missing.png")).rejects.toThrow(
      'Failed to create signed URL for "missing.png": Object not found'
    );
  });
});

describe("createSignedUploadUrl", () => {
  it("POSTs to the upload-sign endpoint and returns an absolute URL + token", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        url: "/object/upload/sign/assets/user-1/abc.png?token=tok-123"
      })
    );
    const { data, error } = await client()
      .storage.from("assets")
      .createSignedUploadUrl("user-1/abc.png");

    expect(error).toBeNull();
    expect(data).toEqual({
      signedUrl:
        "https://xyz.supabase.co/storage/v1/object/upload/sign/assets/user-1/abc.png?token=tok-123",
      token: "tok-123"
    });
    const { url, init } = lastRequest();
    expect(url).toBe(
      "https://xyz.supabase.co/storage/v1/object/upload/sign/assets/user-1/abc.png"
    );
    expect(init.method).toBe("POST");
  });

  it("percent-encodes each key segment but keeps slashes", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ url: "/object/upload/sign/assets/u/a%20b.png?token=t" })
    );
    await client().storage.from("assets").createSignedUploadUrl("u/a b.png");
    expect(lastRequest().url).toBe(
      "https://xyz.supabase.co/storage/v1/object/upload/sign/assets/u/a%20b.png"
    );
  });

  it("surfaces an API error instead of a URL", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: "denied" }, 403));
    const { data, error } = await client()
      .storage.from("assets")
      .createSignedUploadUrl("user-1/abc.png");
    expect(data).toBeNull();
    expect(error?.message).toBe("denied");
  });

  it("errors when the response carries no url", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    const { data, error } = await client()
      .storage.from("assets")
      .createSignedUploadUrl("user-1/abc.png");
    expect(data).toBeNull();
    expect(error?.message).toMatch(/missing url/);
  });

  it("errors when the signed url carries no token", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ url: "/object/upload/sign/assets/user-1/abc.png" })
    );
    const { data, error } = await client()
      .storage.from("assets")
      .createSignedUploadUrl("user-1/abc.png");
    expect(data).toBeNull();
    expect(error?.message).toMatch(/missing token/);
  });
});

describe("info", () => {
  it("HEADs the object key and reads size, type, and modification time", async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 200,
        headers: {
          "content-length": "298578",
          "content-type": "image/jpeg",
          "last-modified": "Mon, 05 Oct 2026 21:49:27 GMT"
        }
      })
    );
    const { data, error } = await client()
      .storage.from("assets")
      .info("user-1/abc.jpg");

    expect(error).toBeNull();
    expect(data).toEqual({
      size: 298578,
      contentType: "image/jpeg",
      modifiedAt: Date.parse("Mon, 05 Oct 2026 21:49:27 GMT")
    });
    const { url, init } = lastRequest();
    expect(url).toBe(
      "https://xyz.supabase.co/storage/v1/object/assets/user-1/abc.jpg"
    );
    expect(init.method).toBe("HEAD");
    expect(init.headers).toMatchObject({ Authorization: "Bearer service-key" });
  });

  it("returns no data when the object is missing", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 400 }));
    const { data, error } = await client()
      .storage.from("assets")
      .info("user-1/missing.jpg");
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });
});

describe("transient failures", () => {
  const tooManyConnections = () =>
    jsonResponse(
      {
        statusCode: "500",
        error: "internal",
        message: "Too many connections issued to the database"
      },
      500
    );
  const retrying = (maxAttempts?: number) =>
    createSupabaseStorageClient("https://xyz.supabase.co", "service-key", {
      maxAttempts,
      sleep: async () => {}
    });

  it("retries an upload the Storage service refused for an exhausted pool", async () => {
    fetchMock
      .mockResolvedValueOnce(tooManyConnections())
      .mockResolvedValueOnce(tooManyConnections())
      .mockResolvedValueOnce(jsonResponse({}));
    const { error } = await retrying()
      .storage.from("assets")
      .upload("assets/a.bin", new Uint8Array([1, 2]), { upsert: true });
    expect(error).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("retries a thrown network error on the upload-sign call", async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(
        jsonResponse({ url: "/object/upload/sign/assets/a.bin?token=tok" })
      );
    const { data, error } = await retrying()
      .storage.from("assets")
      .createSignedUploadUrl("a.bin");
    expect(error).toBeNull();
    expect(data?.token).toBe("tok");
  });

  it("reports the last error once the attempts run out", async () => {
    fetchMock.mockImplementation(async () => tooManyConnections());
    const { error } = await retrying(3)
      .storage.from("assets")
      .upload("assets/a.bin", new Uint8Array([1]), { upsert: true });
    expect(error?.message).toBe("Too many connections issued to the database");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops retrying a thrown network error after maxAttempts", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(
      retrying(3).storage.from("assets").createSignedUploadUrl("a.bin")
    ).rejects.toThrow("fetch failed");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("makes a single attempt when maxAttempts is 0", async () => {
    fetchMock.mockImplementation(async () => tooManyConnections());
    await retrying(0)
      .storage.from("assets")
      .upload("assets/a.bin", new Uint8Array([1]), { upsert: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("backs off exponentially with jitter, capped at four seconds", async () => {
    const sleeps: number[] = [];
    const random = vi.spyOn(Math, "random");
    fetchMock.mockImplementation(async () => tooManyConnections());
    const upload = (maxAttempts: number) =>
      createSupabaseStorageClient("https://xyz.supabase.co", "service-key", {
        maxAttempts,
        sleep: async (ms) => {
          sleeps.push(ms);
        }
      })
        .storage.from("assets")
        .upload("assets/a.bin", new Uint8Array([1]), { upsert: true });
    try {
      random.mockReturnValue(0);
      await upload(7);
      // Half of 250, 500, 1000, 2000, 4000, then the 4000 cap.
      expect(sleeps).toEqual([125, 250, 500, 1000, 2000, 2000]);

      sleeps.length = 0;
      random.mockReturnValue(1);
      await upload(3);
      expect(sleeps).toEqual([250, 500]);
    } finally {
      random.mockRestore();
    }
  });

  it("does not retry a client error", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ message: "denied" }, 403));
    const { error } = await retrying()
      .storage.from("assets")
      .upload("assets/a.bin", new Uint8Array([1]), { upsert: true });
    expect(error?.message).toBe("denied");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses a key with a dot segment instead of letting fetch collapse it", async () => {
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1])));
    await expect(
      client().storage.from("assets").download("projects/p/../../victim/a.png")
    ).rejects.toThrow("Invalid storage key");
    await expect(
      client().storage.from("assets").download("a/./b.png")
    ).rejects.toThrow("Invalid storage key");
    await expect(
      client().storage.from("assets").download("projects/p/..\\../victim/a.png")
    ).rejects.toThrow("Invalid storage key");
    expect(hasDotSegment("a\\..\\b")).toBe(true);
    expect(hasDotSegment("a\\.\\b")).toBe(true);
    expect(hasDotSegment("a\\b.png")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
