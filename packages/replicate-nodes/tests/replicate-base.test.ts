import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { vi, describe, it, expect } from "vitest";

import {
  removeNulls,
  isRefSet,
  assetToUrl,
  outputToImageRef,
  outputToVideoRef,
  outputToAudioRef,
  outputToString
} from "../src/replicate-base.js";

/** An upload context whose provider uploads return `url`. */
function uploadContext(url: string, bytes = Uint8Array.from([137, 80, 78, 71])) {
  return {
    storage: { retrieve: vi.fn().mockResolvedValue(null) },
    resolveAssetBytes: vi.fn().mockResolvedValue({ bytes }),
    uploadProviderMedia: vi.fn().mockResolvedValue(url)
  };
}

/* ================================================================== */
/*  removeNulls                                                         */
/* ================================================================== */

describe("removeNulls", () => {
  it("removes null values from top-level keys", () => {
    const obj: Record<string, unknown> = { a: 1, b: null, c: "hello" };
    removeNulls(obj);
    expect(obj).toEqual({ a: 1, c: "hello" });
    expect("b" in obj).toBe(false);
  });

  it("removes undefined values from top-level keys", () => {
    const obj: Record<string, unknown> = { a: 1, b: undefined };
    removeNulls(obj);
    expect(obj).toEqual({ a: 1 });
    expect("b" in obj).toBe(false);
  });

  it("does not recurse into nested objects (preserves pass-through dicts)", () => {
    const obj: Record<string, unknown> = {
      a: 1,
      nested: { x: "keep", y: null, z: "" }
    };
    removeNulls(obj);
    expect(obj.a).toBe(1);
    // Nested values are left untouched — dict[...] inputs must keep their shape.
    expect(obj.nested).toEqual({ x: "keep", y: null, z: "" });
  });

  it("keeps zero and false values", () => {
    const obj: Record<string, unknown> = { a: 0, b: false };
    removeNulls(obj);
    expect(obj).toEqual({ a: 0, b: false });
  });

  it("removes empty strings", () => {
    const obj: Record<string, unknown> = { a: "keep", b: "", c: 1 };
    removeNulls(obj);
    expect(obj).toEqual({ a: "keep", c: 1 });
    expect("b" in obj).toBe(false);
  });

  it("does not recurse into arrays", () => {
    const obj: Record<string, unknown> = { arr: [null, 1, 2] };
    removeNulls(obj);
    expect(obj.arr).toEqual([null, 1, 2]);
  });

  it("handles empty object without throwing", () => {
    const obj: Record<string, unknown> = {};
    expect(() => removeNulls(obj)).not.toThrow();
    expect(obj).toEqual({});
  });
});

/* ================================================================== */
/*  isRefSet                                                            */
/* ================================================================== */

describe("isRefSet", () => {
  it("returns false for null", () => expect(isRefSet(null)).toBe(false));
  it("returns false for undefined", () =>
    expect(isRefSet(undefined)).toBe(false));
  it("returns false for empty object", () => expect(isRefSet({})).toBe(false));
  it("returns false for non-object (string)", () =>
    expect(isRefSet("hello")).toBe(false));
  it("returns true for { data: 'abc' }", () =>
    expect(isRefSet({ data: "abc" })).toBe(true));
  it("returns true for { uri: 'https://...' }", () =>
    expect(isRefSet({ uri: "https://example.com/img.png" })).toBe(true));
  it("returns true for asset_id-only refs (resolved via the context)", () =>
    expect(isRefSet({ asset_id: "123" })).toBe(true));
  it("returns false for a null asset_id", () =>
    expect(isRefSet({ uri: "", data: null, asset_id: null })).toBe(false));
  it("returns false for an empty-string asset_id", () =>
    expect(isRefSet({ asset_id: "" })).toBe(false));
  it("returns true for non-empty Uint8Array data", () =>
    expect(isRefSet({ data: Uint8Array.from([1, 2, 3]) })).toBe(true));
  it("returns false for empty Uint8Array data", () =>
    expect(isRefSet({ data: new Uint8Array(0) })).toBe(false));
});

/* ================================================================== */
/*  assetToUrl                                                          */
/* ================================================================== */

describe("assetToUrl", () => {
  it("returns uri when present", async () => {
    expect(await assetToUrl({ uri: "https://example.com/img.png" })).toBe(
      "https://example.com/img.png"
    );
  });

  it("returns data URL when data is present", async () => {
    const b64 = Buffer.from("fake-image").toString("base64");
    const url = await assetToUrl({ data: b64, type: "image" });
    expect(url).toBe(`data:image/png;base64,${b64}`);
  });

  it("returns null when no uri and no data", async () => {
    expect(await assetToUrl({})).toBeNull();
  });

  it("prefers uri over data", async () => {
    expect(await assetToUrl({ uri: "https://x.com/a.png", data: "abc" })).toBe(
      "https://x.com/a.png"
    );
  });

  it("passes through replicate delivery URLs", async () => {
    const url = "https://replicate.delivery/xezq/abc/img.webp";
    expect(await assetToUrl({ uri: url })).toBe(url);
  });

  it("passes through data URIs", async () => {
    const dataUri = "data:image/png;base64,abc123";
    expect(await assetToUrl({ uri: dataUri })).toBe(dataUri);
  });

  it("resolves asset:// refs via context.resolveAssetBytes with requireOwnedAsset and uploads them", async () => {
    const ctx = uploadContext("https://replicate.delivery/uploaded/asset-123.png");

    const result = await assetToUrl(
      { type: "image", uri: "asset://asset-123" },
      ctx
    );

    expect(ctx.resolveAssetBytes).toHaveBeenCalledWith("asset://asset-123", {
      requireOwnedAsset: true
    });
    expect(ctx.uploadProviderMedia).toHaveBeenCalledWith({
      provider: "replicate",
      bytes: Uint8Array.from([137, 80, 78, 71]),
      mimeType: "image/png",
      filename: "upload.png"
    });
    expect(result).toBe("https://replicate.delivery/uploaded/asset-123.png");
  });

  it("resolves an asset_id-only ref (empty uri) via context.resolveAssetBytes with requireOwnedAsset", async () => {
    const ctx = uploadContext("https://replicate.delivery/uploaded/asset-456.png");

    const result = await assetToUrl(
      { type: "image", uri: "", asset_id: "asset-456" },
      ctx
    );

    expect(ctx.resolveAssetBytes).toHaveBeenCalledWith("asset://asset-456", {
      requireOwnedAsset: true
    });
    expect(result).toBe("https://replicate.delivery/uploaded/asset-456.png");
  });

  it("resolves package:// refs via context.resolveAssetBytes with requireOwnedAsset", async () => {
    const ctx = uploadContext("https://replicate.delivery/uploaded/pkg.png");

    const result = await assetToUrl(
      { type: "image", uri: "package://@nodetool-ai/demo/sample.png" },
      ctx
    );

    expect(ctx.resolveAssetBytes).toHaveBeenCalledWith(
      "package://@nodetool-ai/demo/sample.png",
      { requireOwnedAsset: true }
    );
    expect(result).toBe("https://replicate.delivery/uploaded/pkg.png");
  });

  it("returns null for unresolved asset:// and package:// refs instead of leaking the internal URI", async () => {
    const ctx = uploadContext("https://replicate.delivery/unused");
    ctx.resolveAssetBytes.mockResolvedValue({ bytes: null });

    expect(
      await assetToUrl({ type: "image", uri: "asset://unowned-id" }, ctx)
    ).toBeNull();
    expect(
      await assetToUrl({ type: "image", uri: "package://@nodetool-ai/demo/missing.png" }, ctx)
    ).toBeNull();
    expect(ctx.uploadProviderMedia).not.toHaveBeenCalled();
  });

  it("resolves /api/storage/ refs via resolveAssetBytes with requireOwnedAsset and does not bypass via raw storage", async () => {
    const ctx = uploadContext(
      "https://replicate.delivery/uploaded/clip.wav",
      Uint8Array.from([1, 2])
    );
    ctx.storage.retrieve.mockResolvedValue(Uint8Array.from([9, 9]));

    const result = await assetToUrl(
      { type: "audio", uri: "/api/storage/clip.wav" },
      ctx
    );

    expect(ctx.resolveAssetBytes).toHaveBeenCalledWith("/api/storage/clip.wav", {
      requireOwnedAsset: true
    });
    expect(ctx.storage.retrieve).not.toHaveBeenCalled();
    expect(ctx.uploadProviderMedia).toHaveBeenCalledWith({
      provider: "replicate",
      bytes: Uint8Array.from([1, 2]),
      mimeType: "audio/wav",
      filename: "upload.wav"
    });
    expect(result).toBe("https://replicate.delivery/uploaded/clip.wav");
  });

  it("returns null for unowned /api/storage/ refs even when raw storage has bytes", async () => {
    const ctx = uploadContext("https://replicate.delivery/unused");
    ctx.resolveAssetBytes.mockResolvedValue({ bytes: null });
    ctx.storage.retrieve.mockResolvedValue(Uint8Array.from([1, 2, 3]));

    expect(
      await assetToUrl({ type: "image", uri: "/api/storage/victim.png" }, ctx)
    ).toBeNull();
    expect(
      await assetToUrl(
        { type: "image", uri: "/api/storage/projects/other/secret.png" },
        ctx
      )
    ).toBeNull();
    expect(ctx.storage.retrieve).not.toHaveBeenCalled();
    expect(ctx.uploadProviderMedia).not.toHaveBeenCalled();
  });

  it("omits requireOwnedAsset for safe /api/storage/temp/ handles but enforces it on traversal paths", async () => {
    const ctx = uploadContext("https://replicate.delivery/uploaded/temp.png");

    await assetToUrl({ type: "image", uri: "/api/storage/temp/run-1.png" }, ctx);
    expect(ctx.resolveAssetBytes).toHaveBeenLastCalledWith(
      "/api/storage/temp/run-1.png",
      undefined
    );

    await assetToUrl(
      { type: "image", uri: "/api/storage/temp/../victim.png" },
      ctx
    );
    expect(ctx.resolveAssetBytes).toHaveBeenLastCalledWith(
      "/api/storage/temp/../victim.png",
      { requireOwnedAsset: true }
    );
  });

  it("resolves memory://, s3://, and supabase:// storage URIs via context storage and returns null on miss", async () => {
    const bytes = Uint8Array.from([137, 80, 78, 71]);
    for (const uri of [
      "memory://assets/a.png",
      "s3://bucket/assets/a.png",
      "supabase://bucket/assets/a.png"
    ]) {
      const ctx = uploadContext("https://replicate.delivery/uploaded/storage.png");
      ctx.storage.retrieve.mockResolvedValueOnce(bytes);

      const url = await assetToUrl({ type: "image", uri }, ctx);
      expect(ctx.storage.retrieve).toHaveBeenCalledWith(uri);
      expect(ctx.uploadProviderMedia).toHaveBeenCalledWith({
        provider: "replicate",
        bytes,
        mimeType: "image/png",
        filename: "upload.png"
      });
      expect(url).toBe("https://replicate.delivery/uploaded/storage.png");

      const missCtx = uploadContext("https://replicate.delivery/unused");
      expect(await assetToUrl({ type: "image", uri }, missCtx)).toBeNull();
      expect(missCtx.uploadProviderMedia).not.toHaveBeenCalled();
    }
  });

  it("resolves file:// URIs on local installs and blocks them under cloud profile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "replicate-base-test-"));
    const filePath = join(dir, "sample.png");
    const pngBytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
    writeFileSync(filePath, pngBytes);
    const fileUri = pathToFileURL(filePath).href;
    const prevProfile = process.env.NODETOOL_NODE_PROFILE;

    try {
      process.env.NODETOOL_NODE_PROFILE = "full";
      const ctx = uploadContext("https://replicate.delivery/uploaded/local.png");
      const url = await assetToUrl({ type: "image", uri: fileUri }, ctx);
      expect(url).toBe("https://replicate.delivery/uploaded/local.png");
      expect(ctx.uploadProviderMedia).toHaveBeenCalledTimes(1);
      const call = ctx.uploadProviderMedia.mock.calls[0]![0];
      expect(call.provider).toBe("replicate");
      expect(call.mimeType).toBe("image/png");
      expect(call.filename).toBe("upload.png");
      expect(Array.from(call.bytes)).toEqual(Array.from(pngBytes));

      process.env.NODETOOL_NODE_PROFILE = "cloud";
      const cloudCtx = uploadContext("https://replicate.delivery/unused");
      expect(await assetToUrl({ type: "image", uri: fileUri }, cloudCtx)).toBeNull();
      expect(cloudCtx.uploadProviderMedia).not.toHaveBeenCalled();
    } finally {
      if (prevProfile === undefined) {
        delete process.env.NODETOOL_NODE_PROFILE;
      } else {
        process.env.NODETOOL_NODE_PROFILE = prevProfile;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uploads Uint8Array ref.data when upload context is present and encodes data URL without one", async () => {
    const bytes = Uint8Array.from([137, 80, 78, 71]);
    const ctx = uploadContext("https://replicate.delivery/uploaded/raw.png");

    const uploaded = await assetToUrl({ type: "image", data: bytes }, ctx);
    expect(uploaded).toBe("https://replicate.delivery/uploaded/raw.png");
    expect(ctx.uploadProviderMedia).toHaveBeenCalledWith({
      provider: "replicate",
      bytes,
      mimeType: "image/png",
      filename: "upload.png"
    });

    const dataUrl = await assetToUrl({ type: "image", data: bytes });
    expect(dataUrl).toBe(
      `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`
    );

    expect(await assetToUrl({ type: "image", data: new Uint8Array(0) }, ctx)).toBeNull();
  });

  it("encodes raw-RGBA ref.data to PNG before uploading", async () => {
    // 1x1 red pixel in straight-alpha RGBA8
    const rgba = Uint8Array.from([255, 0, 0, 255]);
    const ctx = uploadContext("https://replicate.delivery/uploaded/rgba.png");

    const result = await assetToUrl(
      {
        type: "image",
        uri: "",
        data: rgba,
        mimeType: "image/x-raw-rgba",
        width: 1,
        height: 1
      },
      ctx
    );

    expect(result).toBe("https://replicate.delivery/uploaded/rgba.png");
    expect(ctx.uploadProviderMedia).toHaveBeenCalledTimes(1);
    const call = ctx.uploadProviderMedia.mock.calls[0]![0];
    expect(call.mimeType).toBe("image/png");
    expect(call.filename).toBe("upload.png");
    // PNG magic signature: 89 50 4E 47
    expect(Array.from(call.bytes.subarray(0, 4))).toEqual([137, 80, 78, 71]);
  });

  it("returns data: strings in ref.data verbatim without double-prefixing", async () => {
    const dataUri = "data:image/jpeg;base64,abc123";
    expect(await assetToUrl({ type: "image", data: dataUri })).toBe(dataUri);
  });

  it("leaves asset:// refs alone without an upload context", async () => {
    expect(await assetToUrl({ type: "image", uri: "asset://asset-1" })).toBe(
      "asset://asset-1"
    );
  });
});

/* ================================================================== */
/*  Output converters                                                   */
/* ================================================================== */

describe("outputToImageRef", () => {
  it("extracts URL from string output", () => {
    expect(outputToImageRef("https://replicate.com/img.png")).toEqual({
      type: "image",
      uri: "https://replicate.com/img.png"
    });
  });

  it("extracts first URL from array output", () => {
    expect(
      outputToImageRef([
        "https://replicate.com/img1.png",
        "https://replicate.com/img2.png"
      ])
    ).toEqual({
      type: "image",
      uri: "https://replicate.com/img1.png"
    });
  });

  it("returns ref without uri for null output", () => {
    expect(outputToImageRef(null)).toEqual({ type: "image" });
  });

  it("extracts URL from object with url field", () => {
    expect(outputToImageRef({ url: "https://replicate.com/img.png" })).toEqual({
      type: "image",
      uri: "https://replicate.com/img.png"
    });
  });

  it("extracts URL from object with a named asset field", () => {
    expect(
      outputToImageRef({ image: "https://replicate.com/img.png" })
    ).toEqual({ type: "image", uri: "https://replicate.com/img.png" });
  });

  it("extracts URL from a nested FileOutput-like object", () => {
    expect(
      outputToImageRef({ output: { url: "https://replicate.com/img.png" } })
    ).toEqual({ type: "image", uri: "https://replicate.com/img.png" });
  });

  it("ignores non-URL string fields when scanning objects", () => {
    expect(
      outputToImageRef({
        status: "succeeded",
        image: "https://replicate.com/img.png"
      })
    ).toEqual({ type: "image", uri: "https://replicate.com/img.png" });
  });
});

describe("outputToVideoRef", () => {
  it("extracts URL from string output", () => {
    expect(outputToVideoRef("https://replicate.com/vid.mp4")).toEqual({
      type: "video",
      uri: "https://replicate.com/vid.mp4"
    });
  });

  it("returns ref without uri for null output", () => {
    expect(outputToVideoRef(null)).toEqual({ type: "video" });
  });
});

describe("outputToAudioRef", () => {
  it("extracts URL from string output", () => {
    expect(outputToAudioRef("https://replicate.com/audio.wav")).toEqual({
      type: "audio",
      uri: "https://replicate.com/audio.wav"
    });
  });

  it("returns ref without uri for null output", () => {
    expect(outputToAudioRef(null)).toEqual({ type: "audio" });
  });
});

describe("outputToString", () => {
  it("returns string output as-is", () => {
    expect(outputToString("hello world")).toBe("hello world");
  });

  it("joins array output", () => {
    expect(outputToString(["hello", " ", "world"])).toBe("hello world");
  });

  it("returns empty string for null", () => {
    expect(outputToString(null)).toBe("");
  });

  it("returns empty string for undefined", () => {
    expect(outputToString(undefined)).toBe("");
  });

  it("JSON-stringifies object output", () => {
    expect(outputToString({ key: "value" })).toBe('{"key":"value"}');
  });
});
