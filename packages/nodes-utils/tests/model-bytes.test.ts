import { describe, it, expect, afterEach, vi } from "vitest";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { MAX_MODEL_BYTES, resolveModelBytes } from "../src/model-bytes.js";

const ASSET_ID = "7a5835f86af44d878e875730d37b05ca";
const GLB = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);

/** A context whose only byte source is the asset resolver. */
function assetContext(): ProcessingContext {
  return {
    storage: { retrieve: async () => null },
    resolveAssetBytes: async (uri: string) => ({
      bytes: uri === `asset://${ASSET_ID}` ? GLB : null,
      attempts: []
    })
  } as unknown as ProcessingContext;
}

describe("resolveModelBytes", () => {
  const originalAllowPrivate = process.env.NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalAllowPrivate === undefined) {
      delete process.env.NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH;
    } else {
      process.env.NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH = originalAllowPrivate;
    }
  });

  it("resolves an asset:// uri, the shape the Model 3D constant stores", async () => {
    const bytes = await resolveModelBytes(
      { uri: `asset://${ASSET_ID}`, asset_id: ASSET_ID },
      assetContext()
    );
    expect(bytes).toEqual(GLB);
  });

  it("resolves a ref that carries only an asset_id", async () => {
    const bytes = await resolveModelBytes({ asset_id: ASSET_ID }, assetContext());
    expect(bytes).toEqual(GLB);
  });

  it("prefers inline base64 data", async () => {
    const bytes = await resolveModelBytes({ data: "Z2xURg==" });
    expect(bytes).toEqual(GLB);
  });

  it("returns empty bytes for an empty ref", async () => {
    expect(await resolveModelBytes({})).toHaveLength(0);
    expect(await resolveModelBytes(null)).toHaveLength(0);
  });

  it("cancels the response body when an HTTP model fetch fails", async () => {
    process.env.NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH = "1";
    const onCancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
      },
      cancel() {
        onCancel();
      }
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, { status: 404 })
    );

    await expect(
      resolveModelBytes({ uri: "https://example.test/missing.glb" })
    ).rejects.toThrow("Failed to fetch model (404)");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("rejects and cancels responses whose content-length exceeds 100 MB", async () => {
    process.env.NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH = "1";
    const onCancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
      },
      cancel() {
        onCancel();
      }
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "content-length": String(MAX_MODEL_BYTES + 1) }
      })
    );

    await expect(
      resolveModelBytes({ uri: "https://example.test/huge.glb" })
    ).rejects.toThrow(`${MAX_MODEL_BYTES}-byte limit`);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("stops streaming and cancels when body exceeds 100 MB without content-length", async () => {
    process.env.NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH = "1";
    const onCancel = vi.fn();
    const oneMb = new Uint8Array(1024 * 1024);
    let emitted = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          emitted += 1;
          controller.enqueue(oneMb);
        },
        cancel() {
          onCancel();
        }
      },
      { highWaterMark: 0 }
    );
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(stream, { status: 200 })
    );

    await expect(
      resolveModelBytes({ uri: "https://example.test/stream-huge.glb" })
    ).rejects.toThrow(`${MAX_MODEL_BYTES}-byte limit`);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(emitted).toBe(101);
  });

  it("streams valid HTTP model bytes within the limit", async () => {
    process.env.NODETOOL_ALLOW_PRIVATE_MEDIA_FETCH = "1";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(GLB, { status: 200 })
    );

    const bytes = await resolveModelBytes({
      uri: "https://example.test/cube.glb"
    });
    expect(bytes).toEqual(GLB);
  });
});
