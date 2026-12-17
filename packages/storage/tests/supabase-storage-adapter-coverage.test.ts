import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SupabaseStorageAdapter } from "../src/supabase-storage-adapter.js";
import { UploadTooLargeError } from "../src/storage-limits.js";
import type {
  SupabaseBucketApi,
  SupabaseObjectEntry,
  SupabaseStorageApi
} from "../src/supabase-rest.js";

// A configurable fake Supabase client. Each op is a vi.fn so calls can be
// asserted; `from()` returns a single stable bucket object so spies survive.
function makeClient(
  overrides: Partial<SupabaseBucketApi> = {}
): { client: SupabaseStorageApi; bucket: SupabaseBucketApi } {
  const bucket: SupabaseBucketApi = {
    upload: vi.fn(async () => ({ error: null })),
    download: vi.fn(async () => ({ data: null, error: null })),
    remove: vi.fn(async () => ({ error: null })),
    copy: vi.fn(async () => ({ error: null })),
    list: vi.fn(async () => ({ data: [], error: null })),
    info: vi.fn(async () => ({ data: null, error: { message: "not found" } })),
    createSignedUrl: vi.fn(async () => ({ data: null, error: null })),
    getPublicUrl: (key: string) => ({
      data: { publicUrl: `https://x.supabase.co/pub/${key}` }
    }),
    ...overrides
  };
  const client: SupabaseStorageApi = {
    storage: { from: () => bucket }
  };
  return { client, bucket };
}

function makeAdapter(overrides: Partial<SupabaseBucketApi> = {}) {
  const { client, bucket } = makeClient(overrides);
  const adapter = new SupabaseStorageAdapter({
    url: "https://x.supabase.co",
    apiKey: "k",
    bucket: "uploads",
    client
  });
  return { adapter, bucket };
}

describe("SupabaseStorageAdapter store", () => {
  it("passes contentType and upsert to upload and returns the uri", async () => {
    const { adapter, bucket } = makeAdapter();
    const uri = await adapter.store(
      "dir/file.png",
      new Uint8Array([1, 2, 3]),
      "image/png"
    );
    expect(uri).toBe("supabase://uploads/dir/file.png");
    expect(bucket.upload).toHaveBeenCalledWith(
      "dir/file.png",
      expect.any(Uint8Array),
      {
        upsert: true,
        cacheControl: "max-age=604800",
        contentType: "image/png"
      }
    );
  });

  it("omits contentType when not provided", async () => {
    const { adapter, bucket } = makeAdapter();
    await adapter.store("file.bin", new Uint8Array([9]));
    expect(bucket.upload).toHaveBeenCalledWith("file.bin", expect.any(Uint8Array), {
      upsert: true,
      cacheControl: "max-age=604800"
    });
  });

  it("throws with the mapped error message when upload fails", async () => {
    const { adapter } = makeAdapter({
      upload: vi.fn(async () => ({ error: { message: "Bucket full" } }))
    });
    await expect(
      adapter.store("k.txt", new Uint8Array([1]))
    ).rejects.toThrow('Supabase upload failed for "k.txt": Bucket full');
  });

  it("raises UploadTooLargeError when the project size limit rejects it", async () => {
    const { adapter } = makeAdapter({
      upload: vi.fn(async () => ({
        error: {
          message: "The object exceeded the maximum allowed size",
          status: 413
        }
      }))
    });
    const failure = adapter.store("m.glb", new Uint8Array(3));
    await expect(failure).rejects.toBeInstanceOf(UploadTooLargeError);
    await expect(failure).rejects.toMatchObject({ byteLength: 3, maxBytes: null });
  });

  it("keeps other upload failures as plain errors", async () => {
    const { adapter } = makeAdapter({
      upload: vi.fn(async () => ({ error: { message: "Bucket full", status: 400 } }))
    });
    await expect(
      adapter.store("k.txt", new Uint8Array([1]))
    ).rejects.not.toBeInstanceOf(UploadTooLargeError);
  });
});

describe("SupabaseStorageAdapter uriForKey", () => {
  it("builds a supabase uri from a key", () => {
    const { adapter } = makeAdapter();
    expect(adapter.uriForKey("a/b.txt")).toBe("supabase://uploads/a/b.txt");
  });
});

describe("SupabaseStorageAdapter retrieve", () => {
  it("returns bytes for a valid uri", async () => {
    const bytes = new Uint8Array([4, 5, 6]);
    const { adapter } = makeAdapter({
      download: vi.fn(async () => ({
        data: { arrayBuffer: async () => bytes.buffer.slice(0) },
        error: null
      }))
    });
    expect(await adapter.retrieve("supabase://uploads/a.bin")).toEqual(bytes);
  });

  it("returns null for a non-supabase uri", async () => {
    const { adapter } = makeAdapter();
    expect(await adapter.retrieve("file:///x")).toBeNull();
  });

  it("returns null for a foreign bucket", async () => {
    const { adapter } = makeAdapter();
    expect(await adapter.retrieve("supabase://other/a.bin")).toBeNull();
  });

  it("returns null for a malformed uri (no key)", async () => {
    const { adapter } = makeAdapter();
    expect(await adapter.retrieve("supabase://uploads/")).toBeNull();
    expect(await adapter.retrieve("supabase:///key")).toBeNull();
  });

  it("returns null for a key with a dot segment and never downloads", async () => {
    const download = vi.fn(async () => ({ data: null, error: null }));
    const { adapter } = makeAdapter({ download });
    expect(
      await adapter.retrieve("supabase://uploads/projects/p/../../victim/a.png")
    ).toBeNull();
    expect(await adapter.retrieve("supabase://uploads/./a.png")).toBeNull();
    expect(download).not.toHaveBeenCalled();
  });

  it("returns null when download reports an error", async () => {
    const { adapter } = makeAdapter({
      download: vi.fn(async () => ({ data: null, error: { message: "nope" } }))
    });
    expect(await adapter.retrieve("supabase://uploads/a.bin")).toBeNull();
  });

  it("returns null when download data is missing", async () => {
    const { adapter } = makeAdapter({
      download: vi.fn(async () => ({ data: null, error: null }))
    });
    expect(await adapter.retrieve("supabase://uploads/a.bin")).toBeNull();
  });
});

describe("SupabaseStorageAdapter exists", () => {
  const found = {
    info: vi.fn(async () => ({ data: { size: 3 }, error: null }))
  };

  it("is true when the exact key has metadata", async () => {
    const { adapter, bucket } = makeAdapter(found);
    expect(await adapter.exists("supabase://uploads/dir/file.txt")).toBe(true);
    expect(bucket.info).toHaveBeenCalledWith("dir/file.txt");
  });

  it("asks about the key and never lists its directory", async () => {
    const { adapter, bucket } = makeAdapter(found);
    await adapter.exists("supabase://uploads/top.txt");
    expect(bucket.list).not.toHaveBeenCalled();
  });

  it("is false when the store answers 404", async () => {
    const { adapter } = makeAdapter({
      info: vi.fn(async () => ({ data: null, error: { message: "gone", status: 404 } }))
    });
    expect(await adapter.exists("supabase://uploads/file.txt")).toBe(false);
  });

  it("is false when the lookup fails", async () => {
    const { adapter } = makeAdapter({
      info: vi.fn(async () => ({ data: null, error: { message: "boom", status: 500 } }))
    });
    expect(await adapter.exists("supabase://uploads/file.txt")).toBe(false);
  });

  it("is false for a non-supabase / foreign uri", async () => {
    const { adapter } = makeAdapter();
    expect(await adapter.exists("file:///x")).toBe(false);
    expect(await adapter.exists("supabase://other/file.txt")).toBe(false);
  });
});

describe("SupabaseStorageAdapter retrieveRange", () => {
  it("asks the store for the inclusive range and returns those bytes", async () => {
    const download = vi.fn(async () => ({
      data: { arrayBuffer: async () => new Uint8Array([1, 2]).buffer },
      error: null
    }));
    const { adapter } = makeAdapter({ download });
    const bytes = await adapter.retrieveRange("supabase://uploads/v.mp4", {
      start: 0,
      end: 1
    });
    expect(bytes).toEqual(new Uint8Array([1, 2]));
    expect(download).toHaveBeenCalledWith("v.mp4", { start: 0, end: 1 });
  });

  it("is null when the object is missing", async () => {
    const { adapter } = makeAdapter({
      download: vi.fn(async () => ({ data: null, error: { message: "nope" } }))
    });
    expect(
      await adapter.retrieveRange("supabase://uploads/v.mp4", { start: 0, end: 9 })
    ).toBeNull();
  });
});

describe("SupabaseStorageAdapter copy", () => {
  it("copies inside the bucket and returns the new uri", async () => {
    const copy = vi.fn(async () => ({ error: null }));
    const { adapter } = makeAdapter({ copy });
    expect(await adapter.copy("supabase://uploads/a/b.mp4", "c/d.mp4")).toBe(
      "supabase://uploads/c/d.mp4"
    );
    expect(copy).toHaveBeenCalledWith("a/b.mp4", "c/d.mp4");
  });

  it("is null for a missing source so the caller reads and writes", async () => {
    const { adapter } = makeAdapter({
      copy: vi.fn(async () => ({ error: { message: "nf", status: 404 } }))
    });
    expect(await adapter.copy("supabase://uploads/a.mp4", "b.mp4")).toBeNull();
  });

  it("throws on another failure", async () => {
    const { adapter } = makeAdapter({
      copy: vi.fn(async () => ({ error: { message: "denied", status: 403 } }))
    });
    await expect(adapter.copy("supabase://uploads/a.mp4", "b.mp4")).rejects.toThrow(
      /copy failed/
    );
  });

  it("is null for another bucket", async () => {
    const { adapter } = makeAdapter();
    expect(await adapter.copy("supabase://other/a.mp4", "b.mp4")).toBeNull();
  });
});

describe("SupabaseStorageAdapter delete", () => {
  it("removes the key when it exists and returns true", async () => {
    const { adapter, bucket } = makeAdapter({
      info: vi.fn(async () => ({ data: { size: 1 }, error: null })),
      remove: vi.fn(async () => ({ error: null }))
    });
    expect(await adapter.delete("supabase://uploads/dir/file.txt")).toBe(true);
    expect(bucket.remove).toHaveBeenCalledWith(["dir/file.txt"]);
  });

  it("returns false when the key does not exist (no remove call)", async () => {
    const { adapter, bucket } = makeAdapter({
      info: vi.fn(async () => ({ data: null, error: { message: "gone", status: 404 } }))
    });
    expect(await adapter.delete("supabase://uploads/gone.txt")).toBe(false);
    expect(bucket.remove).not.toHaveBeenCalled();
  });

  it("returns false when remove reports an error", async () => {
    const { adapter } = makeAdapter({
      info: vi.fn(async () => ({ data: { size: 1 }, error: null })),
      remove: vi.fn(async () => ({ error: { message: "denied" } }))
    });
    expect(await adapter.delete("supabase://uploads/file.txt")).toBe(false);
  });

  it("returns false for a foreign / malformed uri", async () => {
    const { adapter } = makeAdapter();
    expect(await adapter.delete("supabase://other/file.txt")).toBe(false);
    expect(await adapter.delete("nope://x")).toBe(false);
  });
});

describe("SupabaseStorageAdapter list", () => {
  it("returns sorted file entries with size/contentType/modifiedAt", async () => {
    const entries: SupabaseObjectEntry[] = [
      {
        name: "z.txt",
        id: "2",
        updated_at: "2021-01-01T00:00:00.000Z",
        metadata: { size: 20, mimetype: "text/plain" }
      },
      {
        name: "a.txt",
        id: "1",
        updated_at: "2020-01-01T00:00:00.000Z",
        metadata: { size: 10, mimetype: "text/plain" }
      }
    ];
    const { adapter, bucket } = makeAdapter({
      list: vi.fn(async () => ({ data: entries, error: null }))
    });
    const result = await adapter.list("dir");
    expect(bucket.list).toHaveBeenCalledWith("dir", { limit: 1000, offset: 0 });
    expect(result.entries.map((e) => e.key)).toEqual(["dir/a.txt", "dir/z.txt"]);
    expect(result.entries[0]).toMatchObject({
      key: "dir/a.txt",
      uri: "supabase://uploads/dir/a.txt",
      size: 10,
      contentType: "text/plain",
      modifiedAt: new Date("2020-01-01T00:00:00.000Z").getTime()
    });
    expect(result.commonPrefixes).toEqual([]);
  });

  it("collects pseudo-directories as commonPrefixes only with a '/' delimiter", async () => {
    const entries: SupabaseObjectEntry[] = [
      { name: "sub", id: null },
      { name: "file.txt", id: "1", metadata: { size: 3 } }
    ];
    // Only `root` has children, so the flat listing's walk into `root/sub`
    // finds it empty.
    const { adapter } = makeAdapter({
      list: vi.fn(async (dir: string) => ({
        data: dir === "root" ? entries : [],
        error: null
      }))
    });
    const withDelim = await adapter.list("root", { delimiter: "/" });
    expect(withDelim.commonPrefixes).toEqual(["root/sub/"]);
    expect(withDelim.entries.map((e) => e.key)).toEqual(["root/file.txt"]);

    const noDelim = await adapter.list("root");
    expect(noDelim.commonPrefixes).toEqual([]);
  });

  it("lists files in nested directories when no delimiter is given", async () => {
    // Supabase lists one level: a directory is an entry with no id.
    const tree: Record<string, SupabaseObjectEntry[]> = {
      "projects/a": [
        { name: ".nodetool", id: null },
        { name: "Generated", id: null },
        { name: "top.txt", id: "1", metadata: { size: 1 } }
      ],
      "projects/a/.nodetool": [
        { name: "project.json", id: "2", metadata: { size: 2 } }
      ],
      "projects/a/Generated": [
        { name: "clip.png", id: "3", metadata: { size: 3 } },
        { name: "Shots", id: null }
      ],
      "projects/a/Generated/Shots": [
        { name: "s1.png", id: "4", metadata: { size: 4 } }
      ]
    };
    const { adapter } = makeAdapter({
      list: vi.fn(async (dir: string) => ({ data: tree[dir] ?? [], error: null }))
    });
    const result = await adapter.list("projects/a/");
    expect(result.entries.map((e) => [e.key, e.size])).toEqual([
      ["projects/a/.nodetool/project.json", 2],
      ["projects/a/Generated/Shots/s1.png", 4],
      ["projects/a/Generated/clip.png", 3],
      ["projects/a/top.txt", 1]
    ]);
    expect(result.entries[1].uri).toBe(
      "supabase://uploads/projects/a/Generated/Shots/s1.png"
    );
    expect(result.commonPrefixes).toEqual([]);
  });

  it("throws when a nested directory cannot be listed (flat)", async () => {
    const { adapter } = makeAdapter({
      list: vi.fn(async (dir: string) =>
        dir === "p"
          ? { data: [{ name: "sub", id: null }], error: null }
          : { data: null, error: { message: "sub failed" } }
      )
    });
    await expect(adapter.list("p")).rejects.toThrow(/sub failed/);
  });

  it("defaults size to 0 and omits contentType when metadata absent", async () => {
    const { adapter } = makeAdapter({
      list: vi.fn(async () => ({
        data: [{ name: "x", id: "1" }],
        error: null
      }))
    });
    const before = Date.now();
    const result = await adapter.list("");
    expect(result.entries[0].key).toBe("x");
    expect(result.entries[0].size).toBe(0);
    expect(result.entries[0].contentType).toBeUndefined();
    expect(result.entries[0].modifiedAt).toBeGreaterThanOrEqual(before);
  });

  it("lists at the bucket root for empty prefix and '/'", async () => {
    const { adapter, bucket } = makeAdapter();
    await adapter.list("");
    await adapter.list("/");
    expect(bucket.list).toHaveBeenNthCalledWith(1, "", { limit: 1000, offset: 0 });
    expect(bucket.list).toHaveBeenNthCalledWith(2, "", { limit: 1000, offset: 0 });
  });

  it("strips a trailing slash left by normalization", async () => {
    const { adapter, bucket } = makeAdapter();
    await adapter.list("foo/");
    expect(bucket.list).toHaveBeenCalledWith("foo", { limit: 1000, offset: 0 });
  });

  it("returns empty result for path-traversal prefixes", async () => {
    const { adapter, bucket } = makeAdapter();
    const result = await adapter.list("../../etc");
    expect(result).toEqual({ entries: [], commonPrefixes: [] });
    expect(bucket.list).not.toHaveBeenCalled();
  });

  it("throws when list errors, so a failed listing is never read as empty", async () => {
    const { adapter } = makeAdapter({
      list: vi.fn(async () => ({ data: null, error: { message: "boom" } }))
    });
    await expect(adapter.list("dir")).rejects.toThrow(/boom/);
  });
});

describe("SupabaseStorageAdapter stat", () => {
  it("reads metadata for the exact key", async () => {
    const { adapter, bucket } = makeAdapter({
      info: vi.fn(async () => ({
        data: {
          size: 42,
          contentType: "text/plain",
          modifiedAt: new Date("2022-06-01T00:00:00.000Z").getTime()
        },
        error: null
      }))
    });
    const stat = await adapter.stat("supabase://uploads/dir/file.txt");
    expect(bucket.info).toHaveBeenCalledWith("dir/file.txt");
    expect(bucket.list).not.toHaveBeenCalled();
    expect(stat).toEqual({
      key: "dir/file.txt",
      size: 42,
      modifiedAt: new Date("2022-06-01T00:00:00.000Z").getTime(),
      contentType: "text/plain"
    });
  });

  it("defaults modifiedAt and omits contentType when the response lacks them", async () => {
    const { adapter } = makeAdapter({
      info: vi.fn(async () => ({ data: { size: 7 }, error: null }))
    });
    const before = Date.now();
    const stat = await adapter.stat("supabase://uploads/top.txt");
    expect(stat?.key).toBe("top.txt");
    expect(stat?.size).toBe(7);
    expect(stat?.contentType).toBeUndefined();
    expect(stat?.modifiedAt).toBeGreaterThanOrEqual(before);
  });

  it("returns null when the object is absent", async () => {
    const { adapter } = makeAdapter();
    expect(await adapter.stat("supabase://uploads/file.txt")).toBeNull();
  });

  it("returns null for foreign / malformed uris", async () => {
    const { adapter } = makeAdapter();
    expect(await adapter.stat("supabase://other/file.txt")).toBeNull();
    expect(await adapter.stat("http://x/y")).toBeNull();
  });
});

describe("SupabaseStorageAdapter getPublicUrl", () => {
  it("returns the client public url for a valid uri", () => {
    const { adapter } = makeAdapter();
    expect(adapter.getPublicUrl("supabase://uploads/foo.png")).toBe(
      "https://x.supabase.co/pub/foo.png"
    );
  });

  it("returns null for foreign / non-supabase uris", () => {
    const { adapter } = makeAdapter();
    expect(adapter.getPublicUrl("supabase://other/foo.png")).toBeNull();
    expect(adapter.getPublicUrl("file:///x")).toBeNull();
  });
});

describe("SupabaseStorageAdapter constructor validation", () => {
  it("requires url, apiKey, bucket", () => {
    expect(
      () => new SupabaseStorageAdapter({ url: "", apiKey: "k", bucket: "b" })
    ).toThrow(/URL is required/);
    expect(
      () => new SupabaseStorageAdapter({ url: "u", apiKey: "", bucket: "b" })
    ).toThrow(/API key is required/);
    expect(
      () => new SupabaseStorageAdapter({ url: "u", apiKey: "k", bucket: "" })
    ).toThrow(/bucket is required/);
  });
});

describe("SupabaseStorageAdapter lazy client (fetch-backed)", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds a real fetch-backed client when none is injected", async () => {
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    // No `client` option → getClient() lazily builds one via createSupabaseStorageClient.
    const adapter = new SupabaseStorageAdapter({
      url: "https://proj.supabase.co/",
      apiKey: "svc",
      bucket: "assets"
    });
    const uri = await adapter.store("f.txt", new Uint8Array([1]), "text/plain");
    expect(uri).toBe("supabase://assets/f.txt");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe("https://proj.supabase.co/storage/v1/object/assets/f.txt");
  });
});

describe("SupabaseStorageAdapter createUploadUrl", () => {
  it("has the browser send the Cache-Control a server upload stores", async () => {
    const { adapter } = makeAdapter({
      createSignedUploadUrl: vi.fn(async () => ({
        data: {
          signedUrl:
            "https://x.supabase.co/storage/v1/object/upload/sign/uploads/u/a.png?token=t",
          token: "t"
        },
        error: null
      }))
    });
    const target = await adapter.createUploadUrl("u/a.png", {
      contentType: "image/png"
    });
    expect(target?.headers).toEqual({
      "cache-control": "max-age=604800",
      "content-type": "image/png"
    });
  });
});
