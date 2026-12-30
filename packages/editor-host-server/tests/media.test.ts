import { describe, expect, it, vi } from "vitest";
import type { AssetResponse } from "@nodetool-ai/protocol/api-schemas/assets.js";
import { createServerHost } from "../src/index.js";

const baseUrl = "https://editor.example/team";
const expectedUpdatedAt = "2026-02-01T10:01:00.123456Z";
const asset: AssetResponse = {
  id: "0123456789abcdef0123456789abcdef",
  name: "voice.wav",
  user_id: "creator",
  project_id: "personal:creator",
  content_type: "audio/wav",
  get_url: "/api/storage/voice.wav",
  thumb_url: "https://cdn.example/voice.jpg",
  created_at: "2026-02-01T10:00:00Z",
  workflow_id: null,
  parent_id: null,
  metadata: null,
  sketch_document_id: null,
  node_id: null,
  job_id: null,
  duration: 1,
  size: 32
};

describe("media", () => {
  it("authenticates media bytes only at the server API, never at an external signer", async () => {
    const calls: (string | null)[] = [];
    const host = createServerHost({
      baseUrl,
      getToken: () => "token",
      fetch: async (_url, init) => {
        calls.push(new Headers(init?.headers).get("authorization"));
        return new Response(new Uint8Array([0, 1, 2]));
      }
    });
    const readBytes = host.media.readBytes;
    for (const uri of [
      "/api/storage/voice.wav",
      "https://cdn.example/voice.wav"
    ]) {
      expect(new Uint8Array(await readBytes(uri))).toEqual(
        new Uint8Array([0, 1, 2])
      );
    }
    expect(calls).toEqual(["Bearer token", null]);
    await expect(readBytes("file:///private/voice.wav")).rejects.toThrow(
      "Media"
    );
    host.dispose();
  });
  it("uses the asset from a search result to resolve media and preview URLs", async () => {
    const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (String(url).endsWith("assets.search?batch=1")) {
        expect(body).toEqual({ 0: { query: "voice" } });
        return Response.json([
          {
            result: {
              data: {
                assets: [asset],
                next_cursor: null,
                total_count: 1,
                is_global_search: true
              }
            }
          }
        ]);
      }
      expect(String(url)).toBe(baseUrl + "/trpc/assets.get?batch=1");
      expect(body).toEqual({ 0: { id: asset.id } });
      return Response.json([{ result: { data: asset } }]);
    });
    const host = createServerHost({ baseUrl, fetch });
    const [found] = await host.media.search("voice");
    const uri = `asset://${found.id}.wav`;
    expect(await host.media.resolve(uri)).toEqual(baseUrl + asset.get_url);
    expect(
      await host.media.resolve({ asset_id: found.id }, { thumbnail: true })
    ).toBe(asset.thumb_url);
    expect(
      await host.media.resolve("package://nodetool-base/voice over.wav")
    ).toBe(baseUrl + "/api/assets/packages/nodetool-base/voice%20over.wav");
    expect(await host.media.resolve("file:///private/voice.wav")).toBeNull();
    expect(await host.media.resolve("blob:https://editor.example/audio")).toBe(
      "blob:https://editor.example/audio"
    );
    expect(fetch).toHaveBeenCalledTimes(3);
    host.dispose();
  });

  it("sends authenticated multipart uploads and replacements with metadata before bytes", async () => {
    const calls: object[] = [];
    const host = createServerHost({
      baseUrl,
      getToken: () => "current-token",
      fetch: async (url, init) => {
        expect(init?.method).toBe("POST");
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer current-token");
        expect(headers.has("content-type")).toBe(false);
        const data = init?.body;
        if (!(data instanceof FormData)) {
          throw new Error("Missing multipart form");
        }
        const file = data.get("file");
        if (!(file instanceof File)) {
          throw new Error("Missing file");
        }
        expect([...data.keys()]).toEqual(["json", "file"]);
        expect(await file.text()).toBe("audio bytes");
        calls.push({ url, json: JSON.parse(String(data.get("json"))) });
        return Response.json(asset);
      }
    });
    const file = new File(["audio bytes"], asset.name, {
      type: asset.content_type
    });
    const uploaded = await host.media.upload(file, {
      projectId: asset.project_id,
      parentId: "folder"
    });
    await expect(
      host.media.replace(uploaded.id, file, { expectedUpdatedAt })
    ).resolves.toEqual(asset);
    expect(calls).toEqual([
      {
        url: baseUrl + "/api/assets",
        json: {
          name: asset.name,
          content_type: asset.content_type,
          parent_id: "folder",
          project_id: asset.project_id
        }
      },
      {
        url: baseUrl + "/api/assets/replace",
        json: {
          name: asset.name,
          content_type: asset.content_type,
          replace_id: asset.id,
          expected_updated_at: expectedUpdatedAt
        }
      }
    ]);
    host.dispose();
  });

  it("rejects unversioned replacement locally and reports a stale save without retrying", async () => {
    const fetch = vi.fn(
      async () => new Response(null, { status: 409, statusText: "Conflict" })
    );
    const host = createServerHost({ baseUrl, fetch });
    try {
      await expect(
        host.media.replace(asset.id, new Blob(), { expectedUpdatedAt: "" })
      ).rejects.toThrow(/revision/i);
      expect(fetch).not.toHaveBeenCalled();
      await expect(
        host.media.replace(asset.id, new Blob(), { expectedUpdatedAt })
      ).rejects.toMatchObject({
        conflictCode: "revision_conflict",
        status: 409
      });
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      host.dispose();
    }
  });

  it("surfaces an upload failure and aborts in-flight uploads on disposal", async () => {
    const started = Promise.withResolvers<void>();
    let first = true;
    const host = createServerHost({
      baseUrl,
      fetch: async (_url, init) => {
        if (first) {
          first = false;
          return new Response(null, { status: 413, statusText: "Too large" });
        }
        return new Promise((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
          started.resolve();
        });
      }
    });
    await expect(
      host.media.replace(asset.id, new Blob(), { expectedUpdatedAt })
    ).rejects.toThrow("413");
    const saving = host.media.replace(asset.id, new Blob(), {
      expectedUpdatedAt
    });
    await started.promise;
    host.dispose();
    await expect(saving).rejects.toMatchObject({ name: "AbortError" });
  });
});
