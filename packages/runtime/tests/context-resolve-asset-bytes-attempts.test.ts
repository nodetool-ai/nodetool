/**
 * Characterization of the `attempts` trail and lookup order of
 * ProcessingContext.resolveAssetBytes.
 */

import { describe, it, expect } from "vitest";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProcessingContext } from "../src/context.js";

const bytesOf = (b: Uint8Array | null): number[] | null =>
  b ? Array.from(b) : null;

function recordingFetch(
  routes: Record<string, () => Response>
): { calls: string[]; fetchFn: (input: string) => Promise<Response> } {
  const calls: string[] = [];
  return {
    calls,
    fetchFn: async (input: string) => {
      const url = String(input);
      calls.push(url);
      const route = Object.entries(routes).find(([suffix]) =>
        url.endsWith(suffix)
      );
      return route ? route[1]() : new Response("nope", { status: 404 });
    }
  };
}

describe("resolveAssetBytes attempts trail", () => {
  it("returns the host-scoped resolver result and short-circuits", async () => {
    const ctx = new ProcessingContext({
      jobId: "j",
      assetBytesResolver: async () => new Uint8Array([1])
    });
    const result = await ctx.resolveAssetBytes("asset://x.png");
    expect(bytesOf(result.bytes)).toEqual([1]);
    expect(result.attempts).toEqual(["host-scoped asset resolver"]);
  });

  it("records a package asset read from the configured dir", async () => {
    const root = await mkdtemp(join(tmpdir(), "nt-pkg-"));
    try {
      await mkdir(join(root, "pkg"), { recursive: true });
      await writeFile(join(root, "pkg", "a.bin"), new Uint8Array([4, 2]));
      const ctx = new ProcessingContext({
        jobId: "j",
        environment: { NODETOOL_PACKAGE_ASSETS_DIR: root }
      });
      const result = await ctx.resolveAssetBytes("package://pkg/a.bin");
      expect(bytesOf(result.bytes)).toEqual([4, 2]);
      expect(result.attempts).toHaveLength(1);
      expect(result.attempts[0]).toMatch(/^package asset: .*a\.bin$/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("records a miss for each package source then the HTTP download", async () => {
    const root = await mkdtemp(join(tmpdir(), "nt-pkg-"));
    try {
      const { calls, fetchFn } = recordingFetch({
        "/api/assets/packages/pkg/a.bin": () => new Response(new Uint8Array([8]))
      });
      const ctx = new ProcessingContext({
        jobId: "j",
        fetchFn,
        environment: {
          NODETOOL_PACKAGE_ASSETS_DIR: root,
          NODETOOL_API_URL: "http://srv.test//"
        }
      });
      const result = await ctx.resolveAssetBytes("package://pkg/a.bin");
      expect(bytesOf(result.bytes)).toEqual([8]);
      expect(result.attempts[0]).toMatch(/^package asset miss: .*a\.bin \(/);
      expect(result.attempts[result.attempts.length - 1]).toBe(
        "downloaded: http://srv.test/api/assets/packages/pkg/a.bin"
      );
      expect(calls).toEqual(["http://srv.test/api/assets/packages/pkg/a.bin"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns null with a package http miss when the package route fails", async () => {
    const { fetchFn } = recordingFetch({});
    const ctx = new ProcessingContext({
      jobId: "j",
      fetchFn,
      environment: { NODETOOL_API_URL: "http://srv.test" }
    });
    const result = await ctx.resolveAssetBytes("package://pkg/a.bin");
    expect(result.bytes).toBeNull();
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]).toMatch(
      /^package asset http miss: http:\/\/srv\.test\/api\/assets\/packages\/pkg\/a\.bin \(/
    );
  });

  it("reads a direct storage uri from the first adapter that has it", async () => {
    const storage = new InMemoryStorageAdapter();
    const uri = await storage.store("k/a.bin", new Uint8Array([3]));
    const ctx = new ProcessingContext({ jobId: "j", storage });
    const result = await ctx.resolveAssetBytes(uri);
    expect(bytesOf(result.bytes)).toEqual([3]);
    expect(result.attempts).toEqual([]);
  });

  it("records a storage miss then an http error for an unreachable url", async () => {
    const { fetchFn } = recordingFetch({});
    const ctx = new ProcessingContext({
      jobId: "j",
      fetchFn,
      storage: new InMemoryStorageAdapter()
    });
    const result = await ctx.resolveAssetBytes("http://203.0.113.9/x.png");
    expect(result.bytes).toBeNull();
    expect(result.attempts[0]).toBe("storage miss: http://203.0.113.9/x.png");
    expect(result.attempts[result.attempts.length - 1]).toMatch(
      /^http error: http:\/\/203\.0\.113\.9\/x\.png \(/
    );
  });

  it("does not try http for a non-http storage uri that misses", async () => {
    const { calls, fetchFn } = recordingFetch({});
    const ctx = new ProcessingContext({
      jobId: "j",
      fetchFn,
      storage: new InMemoryStorageAdapter()
    });
    const result = await ctx.resolveAssetBytes("s3://bucket/none.png");
    expect(result.bytes).toBeNull();
    expect(result.attempts[0]).toBe("storage miss: s3://bucket/none.png");
    expect(calls.some((c) => c.startsWith("s3://"))).toBe(false);
  });

  it("finds an extension-mismatched file through the owner listing", async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.store("u1/abc.jpg", new Uint8Array([7]));
    const ctx = new ProcessingContext({ jobId: "j", userId: "u1", storage });
    const result = await ctx.resolveAssetBytes("asset://abc.jpeg");
    expect(bytesOf(result.bytes)).toEqual([7]);
  });

  it("falls back to the keyed storage route, skipping extensionless ids", async () => {
    const { calls, fetchFn } = recordingFetch({
      "/api/storage/abc.png": () => new Response(new Uint8Array([9]))
    });
    const ctx = new ProcessingContext({
      jobId: "j",
      fetchFn,
      environment: { NODETOOL_API_URL: "http://srv.test/" }
    });
    const result = await ctx.resolveAssetBytes("asset://abc.png");
    expect(bytesOf(result.bytes)).toEqual([9]);
    expect(result.attempts[result.attempts.length - 1]).toBe(
      "downloaded: http://srv.test/api/storage/abc.png"
    );
    expect(calls).toEqual(["http://srv.test/api/storage/abc.png"]);
  });

  it("follows get_url from the asset api, absolutizing a relative one", async () => {
    const { calls, fetchFn } = recordingFetch({
      "/api/assets/abc": () =>
        new Response(JSON.stringify({ get_url: "/files/abc" })),
      "/files/abc": () => new Response(new Uint8Array([5]))
    });
    const ctx = new ProcessingContext({
      jobId: "j",
      fetchFn,
      environment: { NODETOOL_API_URL: "http://srv.test" }
    });
    const result = await ctx.resolveAssetBytes("abc");
    expect(bytesOf(result.bytes)).toEqual([5]);
    expect(result.attempts).toEqual(["downloaded: http://srv.test/files/abc"]);
    expect(calls).toEqual([
      "http://srv.test/api/assets/abc",
      "http://srv.test/files/abc"
    ]);
  });

  it("reads the metadata uri from storage when get_url is absent", async () => {
    const storage = new InMemoryStorageAdapter();
    const uri = await storage.store("elsewhere/z.bin", new Uint8Array([6]));
    const { fetchFn } = recordingFetch({
      "/api/assets/abc": () => new Response(JSON.stringify({ uri }))
    });
    const ctx = new ProcessingContext({
      jobId: "j",
      fetchFn,
      storage,
      environment: { NODETOOL_API_URL: "http://srv.test" }
    });
    const result = await ctx.resolveAssetBytes("abc");
    expect(bytesOf(result.bytes)).toEqual([6]);
  });

  it("records an api lookup error and returns null when everything misses", async () => {
    const { fetchFn } = recordingFetch({});
    const ctx = new ProcessingContext({
      jobId: "j",
      fetchFn,
      environment: { NODETOOL_API_URL: "http://srv.test" }
    });
    const result = await ctx.resolveAssetBytes("abc");
    expect(result.bytes).toBeNull();
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]).toMatch(/^api lookup error for abc: /);
  });

  it("refuses an unowned asset when requireOwnedAsset is set and a row lookup is available", async () => {
    const { calls, fetchFn } = recordingFetch({});
    const ctx = new ProcessingContext({
      jobId: "j",
      userId: "u1",
      fetchFn,
      modelInterfaces: { getAssetInfo: async () => null }
    });
    const result = await ctx.resolveAssetBytes("asset://abc.png", {
      requireOwnedAsset: true
    });
    expect(result.bytes).toBeNull();
    expect(result.attempts).toEqual([
      "asset unavailable or not owned: asset://abc.png"
    ]);
    expect(calls).toEqual([]);
  });

  it("reads the stored file named by the asset row and skips listing", async () => {
    const storage = new InMemoryStorageAdapter();
    await storage.store("u1/rowid.png", new Uint8Array([2]));
    const ctx = new ProcessingContext({
      jobId: "j",
      userId: "u1",
      storage,
      modelInterfaces: {
        getAssetInfo: async ({ assetId }) =>
          assetId === "rowid"
            ? ({ id: "rowid", content_type: "image/png" } as never)
            : null
      }
    });
    const result = await ctx.resolveAssetBytes("asset://u1/rowid");
    expect(bytesOf(result.bytes)).toEqual([2]);
  });
});
