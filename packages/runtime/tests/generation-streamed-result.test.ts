/**
 * A live fal result streams into its asset: the seam installs a media sink
 * when the request asks for it (`persist.stream`) and the host has
 * `createAssetFromStream`, the provider pipes the download body into it, and
 * the seam reports the saved asset without a `createAsset` call. Without the
 * sink the download reads chunk by chunk into memory, bounded.
 */
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Prediction } from "@nodetool-ai/protocol";
import { ProcessingContext } from "../src/context.js";
import { FalProvider } from "../src/providers/fal-provider.js";
import { downloadResultBytes } from "../src/providers/result-download.js";
import type { TextToImageParams } from "../src/providers/types.js";

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG signature plus `size` bytes of a counting pattern. */
function pngBytes(size: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(PNG_HEAD.length + size);
  bytes.set(PNG_HEAD);
  for (let i = 0; i < size; i++) bytes[PNG_HEAD.length + i] = (i + seed) % 251;
  return bytes;
}

const FILES: Record<string, Uint8Array> = {
  "/a.png": pngBytes(256 * 1024, 1),
  "/b.png": pngBytes(96 * 1024, 7)
};
const CHUNK = 16 * 1024;

let server: Server;
let origin = "";
const realFetch = globalThis.fetch;

beforeAll(async () => {
  server = createServer((req, res) => {
    const file = FILES[req.url ?? ""];
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    // No content-length: the body arrives as several chunks.
    res.writeHead(200, { "content-type": "image/png" });
    let offset = 0;
    const next = (): void => {
      if (offset >= file.length) {
        res.end();
        return;
      }
      res.write(file.subarray(offset, offset + CHUNK));
      offset += CHUNK;
      setImmediate(next);
    };
    next();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Route fal's public result URLs to the loopback server. */
function routeResultsToLoopback(): void {
  vi.stubGlobal("fetch", (url: string | URL, init?: RequestInit) =>
    realFetch(`${origin}${new URL(String(url)).pathname}`, init)
  );
}

function falWithImages(paths: string[]): FalProvider {
  const provider = new FalProvider({ FAL_API_KEY: "test-key" });
  const subscribe = vi.fn().mockResolvedValue({
    data: { images: paths.map((path) => ({ url: `https://fal.test${path}` })) }
  });
  (provider as unknown as { _client: unknown })._client = { subscribe };
  return provider;
}

const IMAGE_PARAMS: TextToImageParams = {
  prompt: "fox",
  model: { id: "fal-ai/flux/dev", name: "Flux", provider: "fal_ai" }
};

interface StreamedCall {
  name: string;
  contentType: string;
  metadata: Record<string, unknown> | null | undefined;
  chunks: number;
  bytes: Uint8Array;
}

async function collect(stream: AsyncIterable<Uint8Array>): Promise<{
  chunks: number;
  bytes: Uint8Array;
}> {
  const parts: Uint8Array[] = [];
  for await (const part of stream) parts.push(part);
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return { chunks: parts.length, bytes };
}

function streamingContext(options: { failStream?: boolean } = {}) {
  const onGenerationTerminal = vi.fn();
  const ctx = new ProcessingContext({
    jobId: "job-stream",
    generationLifecycle: { onGenerationTerminal }
  });
  const streamed: StreamedCall[] = [];
  const createAsset = vi.fn(async (args: { contentType: string }) => ({
    id: "asset-bytes",
    content_type: args.contentType
  }));
  ctx.setModelInterfaces({
    createAsset,
    createAssetFromStream: async (args) => {
      if (options.failStream) {
        throw new Error("store unavailable");
      }
      const { chunks, bytes } = await collect(args.stream);
      streamed.push({
        name: args.name,
        contentType: args.contentType,
        metadata: args.metadata,
        chunks,
        bytes
      });
      return {
        id: `asset-${streamed.length}`,
        content_type: args.contentType,
        name: args.name,
        metadata: args.metadata ?? null,
        workspace_path: null
      };
    }
  });
  return { ctx, streamed, createAsset, onGenerationTerminal };
}

function predictions(ctx: ProcessingContext): Prediction[] {
  return ctx
    .getMessages()
    .filter((m): m is Prediction => m.type === "prediction");
}

describe("streamed fal results", () => {
  it("streams the download into createAssetFromStream and reports the asset", async () => {
    routeResultsToLoopback();
    const { ctx, streamed, createAsset, onGenerationTerminal } =
      streamingContext();
    ctx.registerProvider("fal_ai", falWithImages(["/a.png"]));

    const result = await ctx.runGeneration({
      provider: "fal_ai",
      capability: "text_to_image",
      model: "fal-ai/flux/dev",
      params: { prompt: "fox" },
      persist: { name: "fox", stream: true }
    });

    expect(createAsset).not.toHaveBeenCalled();
    expect(streamed).toHaveLength(1);
    expect(streamed[0].bytes).toEqual(FILES["/a.png"]);
    expect(streamed[0].chunks).toBeGreaterThan(1);
    expect(streamed[0].name).toBe("fox.png");
    expect(streamed[0].contentType).toBe("image/png");
    expect(streamed[0].metadata).toEqual({
      generation_id: result.id,
      prompt: "fox",
      generation: {
        provider: "fal_ai",
        model: "fal-ai/flux/dev",
        capability: "text_to_image"
      }
    });
    expect(result.assets).toEqual([
      {
        type: "image",
        uri: "asset://asset-1.png",
        asset_id: "asset-1",
        metadata: streamed[0].metadata
      }
    ]);
    // The output is the empty marker, never the file.
    expect(result.output).toBeInstanceOf(Uint8Array);
    expect((result.output as Uint8Array).byteLength).toBe(0);
    expect(onGenerationTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ status: "completed", assetIds: ["asset-1"] })
    );
    expect(predictions(ctx).at(-1)?.asset_ids).toEqual(["asset-1"]);
  });

  it("numbers several streamed results as the byte path names them", async () => {
    routeResultsToLoopback();
    const { ctx, streamed, createAsset } = streamingContext();
    const fal = falWithImages(["/a.png", "/b.png"]);

    const result = await ctx.runGenerationWith(
      {
        provider: "fal_ai",
        capability: "text_to_image",
        model: "fal-ai/flux/dev",
        params: { prompt: "fox" },
        persist: { name: "shot.png", stream: true }
      },
      () => fal.textToImages(IMAGE_PARAMS, 2)
    );

    expect(createAsset).not.toHaveBeenCalled();
    expect(streamed.map((call) => call.name).sort()).toEqual([
      "shot-1.png",
      "shot-2.png"
    ]);
    const byName = Object.fromEntries(streamed.map((c) => [c.name, c.bytes]));
    expect(byName["shot-1.png"]).toEqual(FILES["/a.png"]);
    expect(byName["shot-2.png"]).toEqual(FILES["/b.png"]);
    expect(result.assets.map((asset) => asset.asset_id).sort()).toEqual([
      "asset-1",
      "asset-2"
    ]);
  });

  it("keeps the bytes in memory when the request does not ask to stream", async () => {
    routeResultsToLoopback();
    const { ctx, streamed, createAsset } = streamingContext();
    ctx.registerProvider("fal_ai", falWithImages(["/a.png"]));

    const result = await ctx.runGeneration({
      provider: "fal_ai",
      capability: "text_to_image",
      model: "fal-ai/flux/dev",
      params: { prompt: "fox" },
      persist: { name: "fox.png" }
    });

    expect(streamed).toHaveLength(0);
    expect(createAsset).toHaveBeenCalledTimes(1);
    expect(result.output).toEqual(FILES["/a.png"]);
    expect(result.assets[0]?.asset_id).toBe("asset-bytes");
  });

  it("reads the result into memory again when the stream store fails", async () => {
    routeResultsToLoopback();
    const { ctx, createAsset } = streamingContext({ failStream: true });
    ctx.registerProvider("fal_ai", falWithImages(["/a.png"]));

    const result = await ctx.runGeneration({
      provider: "fal_ai",
      capability: "text_to_image",
      model: "fal-ai/flux/dev",
      params: { prompt: "fox" },
      persist: { name: "fox.png", stream: true }
    });

    expect(result.output).toEqual(FILES["/a.png"]);
    expect(createAsset).toHaveBeenCalledTimes(1);
    expect(result.assets[0]?.asset_id).toBe("asset-bytes");
  });

  it("returns the whole file outside a generation seam", async () => {
    routeResultsToLoopback();
    const bytes = await falWithImages(["/a.png"]).textToImage(IMAGE_PARAMS);
    expect(bytes).toEqual(FILES["/a.png"]);
  });

  it("refuses a result larger than the in-memory bound", async () => {
    await expect(
      downloadResultBytes(`${origin}/a.png`, {
        fetch: realFetch,
        label: "FAL",
        maxBytes: 64 * 1024
      })
    ).rejects.toThrow("FAL result is larger than 65536 bytes");
  });

  it("fal-provider.ts reads no result download with arrayBuffer()", async () => {
    const source = await readFile(
      new URL("../src/providers/fal-provider.ts", import.meta.url),
      "utf8"
    );
    expect(source).toContain("downloadResultMedia(");
    expect(source).not.toMatch(/\.arrayBuffer\(\)/);
  });
});
