/**
 * Nano Banana 3 image tasks: the Gemini `generateContent` bodies, the fal
 * endpoint bodies and result parsing, and the dispatch of the new
 * capabilities.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { GeminiProvider } from "../../src/providers/gemini-provider.js";
import { FalProvider } from "../../src/providers/fal-provider.js";
import { dispatchCapability } from "../../src/node-context/provider-dispatch.js";
import type { ProviderCallHost } from "../../src/node-context/context-host.js";
import type { BaseProvider } from "../../src/providers/base-provider.js";
import {
  densePerceptionPrompt,
  layerDecompositionPrompt
} from "../../src/providers/gemini-image-tasks.js";

vi.mock("@fal-ai/client", () => ({
  createFalClient: vi.fn(() => ({ subscribe: vi.fn() }))
}));

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const MP4 = new Uint8Array([
  0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d
]);
const b64 = (bytes: Uint8Array | string) =>
  Buffer.from(bytes).toString("base64");

/** A solid PNG of the given size, standing in for the image to segment. */
async function sourceImage(width: number, height: number): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({
      create: { width, height, channels: 3, background: "#808080" }
    })
      .png()
      .toBuffer()
  );
}

/** A 4x2 RGBA PNG whose left half is opaque and right half transparent. */
async function halfCutout(): Promise<Uint8Array> {
  const raw = Buffer.alloc(4 * 2 * 4);
  for (let y = 0; y < 2; y++) {
    for (let x = 0; x < 4; x++) {
      const i = (y * 4 + x) * 4;
      raw[i] = 255;
      raw[i + 3] = x < 2 ? 255 : 0;
    }
  }
  return new Uint8Array(
    await sharp(raw, { raw: { width: 4, height: 2, channels: 4 } })
      .png()
      .toBuffer()
  );
}

function geminiResponse(parts: unknown[]): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({ candidates: [{ content: { parts } }] }),
    text: async () => ""
  } as unknown as Response;
}

const NB3 = {
  id: "gemini-nano-banana-3",
  name: "Nano Banana 3",
  provider: "gemini" as const
};

function gemini(...responses: unknown[][]) {
  const fetchFn = vi.fn();
  for (const parts of responses)
    fetchFn.mockResolvedValueOnce(geminiResponse(parts));
  const provider = new GeminiProvider({ GEMINI_API_KEY: "k" }, { fetchFn });
  const sent = (i = 0) =>
    JSON.parse(fetchFn.mock.calls[i][1].body as string) as {
      contents: Array<{ parts: Array<Record<string, unknown>> }>;
      generationConfig: Record<string, unknown>;
    };
  return { provider, fetchFn, sent };
}

describe("Gemini Nano Banana 3", () => {
  it("lists Nano Banana 3 with every task it serves", async () => {
    const provider = new GeminiProvider(
      { GEMINI_API_KEY: "k" },
      { fetchFn: async () => new Response("denied", { status: 403 }) }
    );
    const nb3 = (await provider.getAvailableImageModels()).find(
      (m) => m.id === NB3.id
    );
    expect(nb3?.supportedTasks).toEqual([
      "text_to_image",
      "image_to_image",
      "inpainting",
      "upscale",
      "svg_layering",
      "video_to_image",
      "layer_decomposition",
      "segment",
      "dense_perception"
    ]);
    expect(nb3?.resolutions).toContain("8K");
  });

  it("sends background and thinking level and skips thought images", async () => {
    const { provider, sent } = gemini([
      {
        inlineData: { mimeType: "image/png", data: b64("draft") },
        thought: true
      },
      { inlineData: { mimeType: "image/png", data: b64("final") } }
    ]);
    const out = await provider.textToImage({
      model: NB3,
      prompt: "a sticker",
      aspectRatio: "1:1",
      resolution: "2K",
      background: "transparent",
      thinkingLevel: "high"
    });
    expect(Buffer.from(out).toString()).toBe("final");
    expect(sent().generationConfig).toEqual({
      responseModalities: ["IMAGE", "TEXT"],
      imageConfig: {
        aspectRatio: "1:1",
        imageSize: "2K",
        background: "TRANSPARENT"
      },
      thinkingConfig: { thinkingLevel: "HIGH" }
    });
  });

  it("tags the base image and the mask on a mask edit", async () => {
    const { provider, sent } = gemini([
      { inlineData: { mimeType: "image/png", data: b64(PNG) } }
    ]);
    await provider.inpaint([PNG], {
      model: NB3,
      prompt: "swap the mug",
      mask: PNG
    });
    const parts = sent().contents[0].parts;
    expect(parts[0].imageMetadata).toEqual({ referenceType: "BASE_IMAGE" });
    expect(parts[1].imageMetadata).toEqual({ referenceType: "MASK" });
    expect(parts[2]).toEqual({ text: "swap the mug" });
  });

  it("upscales with task UPSCALE and no text part", async () => {
    const { provider, sent } = gemini([
      { inlineData: { mimeType: "image/png", data: b64(PNG) } }
    ]);
    await provider.upscaleImage(PNG, { model: NB3, resolution: "4K" });
    const body = sent();
    expect(body.contents[0].parts).toHaveLength(1);
    expect(body.contents[0].parts[0].text).toBeUndefined();
    expect(body.generationConfig).toEqual({
      responseModalities: ["IMAGE"],
      imageConfig: { task: "UPSCALE", imageSize: "4K" }
    });
  });

  it("returns the SVG part and the PNG preview of SVG layering", async () => {
    const { provider, sent } = gemini([
      { text: "poster" },
      { inlineData: { mimeType: "image/svg+xml", data: b64("<svg/>") } },
      { inlineData: { mimeType: "image/png", data: b64(PNG) } }
    ]);
    const out = await provider.svgLayering({
      model: NB3,
      prompt: "a poster",
      thinkingLevel: "medium"
    });
    expect(Buffer.from(out.data).toString()).toBe("<svg/>");
    expect(out.mimeType).toBe("image/svg+xml");
    expect(out.previewMimeType).toBe("image/png");
    expect(out.description).toBe("poster");
    expect(
      (sent().generationConfig.imageConfig as Record<string, unknown>).task
    ).toBe("SVG_LAYERING");
  });

  it("reads svg_code from a tool call when no SVG part comes back", async () => {
    const { provider } = gemini([
      { toolCall: { args: { svg_code: "<svg id='a'/>" } } }
    ]);
    const out = await provider.svgLayering({ model: NB3, prompt: "x" });
    expect(Buffer.from(out.data).toString()).toBe("<svg id='a'/>");
  });

  it("sends the video inline for video to image", async () => {
    const { provider, sent } = gemini([
      { inlineData: { mimeType: "image/png", data: b64(PNG) } }
    ]);
    await provider.videoToImage(MP4, {
      model: NB3,
      prompt: "the best frame as a poster"
    });
    const parts = sent().contents[0].parts;
    expect((parts[0].inlineData as { mimeType: string }).mimeType).toBe(
      "video/mp4"
    );
    expect(parts.at(-1)).toEqual({ text: "the best frame as a poster" });
  });

  it("returns every non-thought image as a layer", async () => {
    const { provider, sent } = gemini([
      {
        inlineData: { mimeType: "image/png", data: b64("draft") },
        thought: true
      },
      { inlineData: { mimeType: "image/jpeg", data: b64("bg") } },
      { inlineData: { mimeType: "image/png", data: b64("sun") } },
      { inlineData: { mimeType: "image/png", data: b64("text") } }
    ]);
    const layers = await provider.decomposeLayers(PNG, {
      model: NB3,
      layers: ["background", "the sun", "the text"]
    });
    expect(layers.map((l) => Buffer.from(l).toString())).toEqual([
      "bg",
      "sun",
      "text"
    ]);
    expect(sent().generationConfig.thinkingConfig).toEqual({
      thinkingLevel: "HIGH"
    });
    expect(sent().contents[0].parts[1].text).toContain(
      "3 separate full-canvas"
    );
  });

  it("makes one cutout per object and reads the mask off its alpha", async () => {
    const cutout = await halfCutout();
    const { provider, fetchFn, sent } = gemini(
      [{ inlineData: { mimeType: "image/png", data: b64(cutout) } }],
      [{ inlineData: { mimeType: "image/png", data: b64(cutout) } }]
    );
    const masks = await provider.segmentImage(await sourceImage(4, 2), {
      model: NB3,
      objects: ["mug", "spoon"]
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(masks.map((m) => m.label)).toEqual(["mug", "spoon"]);
    expect(sent().generationConfig.imageConfig).toEqual({
      background: "TRANSPARENT"
    });
    const { data, info } = await sharp(Buffer.from(masks[0].mask))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([4, 2]);
    expect(data[0]).toBe(255);
    expect(data[info.channels * 3]).toBe(0);
    expect(masks[0].cutout).toEqual(cutout);
  });

  it("draws segment tool clicks and box onto a marked image", async () => {
    const cutout = await halfCutout();
    const { provider, sent } = gemini([
      { inlineData: { mimeType: "image/png", data: b64(cutout) } }
    ]);
    const source = await sourceImage(80, 40);
    const masks = await provider.segmentImage(source, {
      model: NB3,
      prompt: "cat",
      points: [
        { x: 20, y: 20, include: true },
        { x: 60, y: 20, include: false }
      ],
      box: { x: 5, y: 5, width: 30, height: 30 }
    });
    const parts = sent().contents[0].parts;
    expect(parts).toHaveLength(3);
    const marked = Buffer.from((parts[1].inlineData as { data: string }).data, "base64");
    const { data, info } = await sharp(marked)
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([80, 40]);
    const at = (x: number, y: number) =>
      Array.from(data.subarray((y * 80 + x) * info.channels, (y * 80 + x) * info.channels + 3));
    expect(at(20, 20)).toEqual([0, 224, 0]);
    expect(at(5, 20)).toEqual([255, 0, 0]);
    expect(parts[2].text).toContain("the cat");
    expect(parts[2].text).toContain("green dots");
    // The model answered at 4x2; the mask is stretched back onto the source.
    expect([masks[0].width, masks[0].height]).toEqual([80, 40]);
    expect(masks[0].label).toBe("cat");
  });

  it("extracts the main subject when the segment tool sends no prompt", async () => {
    const cutout = await halfCutout();
    const { provider, sent } = gemini([
      { inlineData: { mimeType: "image/png", data: b64(cutout) } }
    ]);
    const masks = await provider.segmentImage(await sourceImage(4, 2), {
      model: NB3
    });
    expect(sent().contents[0].parts).toHaveLength(2);
    expect(sent().contents[0].parts[1].text).toContain("the main subject");
    expect(masks).toHaveLength(1);
  });

  it("returns the perception map with its task", async () => {
    const { provider, sent } = gemini([
      { inlineData: { mimeType: "image/png", data: b64(PNG) } }
    ]);
    const out = await provider.densePerception(PNG, {
      model: NB3,
      task: "surface_normals"
    });
    expect(out.task).toBe("surface_normals");
    expect(out.mimeType).toBe("image/png");
    expect(sent().contents[0].parts[1].text).toContain("surface normals");
  });

  it("refuses the Nano Banana 3 tasks on other Gemini models before calling", async () => {
    const { provider, fetchFn } = gemini();
    await expect(
      provider.densePerception(PNG, {
        model: { ...NB3, id: "gemini-3-pro-image" },
        task: "metric_depth"
      })
    ).rejects.toThrow("gemini-nano-banana-3");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("Nano Banana 3 prompts", () => {
  it("rejects a layer list outside 3 to 6", () => {
    expect(() => layerDecompositionPrompt({ layers: ["a", "b"] })).toThrow(
      "3 to 6"
    );
  });

  it("clamps the layer count", () => {
    expect(layerDecompositionPrompt({ numLayers: 9 })).toContain("6 separate");
  });

  it("names the target of instance segmentation", () => {
    expect(
      densePerceptionPrompt({ task: "instance_segmentation", target: "car" })
    ).toContain("every car");
  });
});

describe("fal Nano Banana 3", () => {
  let upload: ReturnType<typeof vi.fn>;
  let subscribe: ReturnType<typeof vi.fn>;
  let provider: FalProvider;

  function stubDownloads(files: Record<string, Uint8Array>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL) => {
        const bytes = files[String(url)] ?? PNG;
        return new Response(bytes, { status: 200 });
      })
    );
  }

  beforeEach(() => {
    upload = vi.fn(
      async (blob: Blob) =>
        `https://v3.fal.media/in-${upload.mock.calls.length}-${blob.type}`
    );
    subscribe = vi.fn();
    provider = new FalProvider({ FAL_API_KEY: "k" });
    (provider as unknown as { _client: unknown })._client = {
      subscribe,
      storage: { upload }
    };
    stubDownloads({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const input = () =>
    subscribe.mock.calls[0][1].input as Record<string, unknown>;
  const model = (id: string) => ({ id, name: id, provider: "fal_ai" as const });

  it("lists each endpoint once, with its own tasks over the manifest's", async () => {
    const models = await provider.getAvailableImageModels();
    const nb3 = models.filter((m) => m.id.startsWith("google/nano-banana-3"));
    expect(nb3).toHaveLength(8);
    const tasks = (id: string) =>
      nb3.find((m) => m.id === `google/nano-banana-3${id}`)?.supportedTasks;
    expect(tasks("/svg-layering")).toEqual(["svg_layering"]);
    expect(tasks("/dense-perception")).toEqual(["dense_perception"]);
    expect(tasks("/video-to-image")).toEqual(["video_to_image"]);
  });

  it("lists the eight endpoints", async () => {
    const ids = (await provider.getAvailableImageModels()).map((m) => m.id);
    for (const task of [
      "",
      "/edit",
      "/upsample",
      "/svg-layering",
      "/video-to-image",
      "/layer-decomposition",
      "/segment",
      "/dense-perception"
    ]) {
      expect(ids).toContain(`google/nano-banana-3${task}`);
    }
  });

  it("writes the text-to-image body", async () => {
    subscribe.mockResolvedValue({
      data: { images: [{ url: "https://v3.fal.media/o.png" }] }
    });
    await provider.textToImage({
      model: model("google/nano-banana-3"),
      prompt: "a fox",
      aspectRatio: "16:9",
      resolution: "4K",
      background: "transparent",
      thinkingLevel: "high",
      negativePrompt: "blur",
      seed: 7
    });
    expect(input()).toEqual({
      prompt: "a fox",
      aspect_ratio: "16:9",
      resolution: "4K",
      thinking_level: "high",
      seed: 7,
      background: "transparent",
      output_format: "png"
    });
  });

  it("sends the mask as mask_url on the edit endpoint", async () => {
    subscribe.mockResolvedValue({
      data: { images: [{ url: "https://v3.fal.media/o.png" }] }
    });
    await provider.inpaint([PNG], {
      model: model("google/nano-banana-3/edit"),
      prompt: "teapot",
      mask: PNG
    });
    expect(input().image_urls).toEqual([expect.stringContaining("in-1")]);
    expect(input().mask_url).toEqual(expect.stringContaining("in-2"));
  });

  it("upsamples to a tier", async () => {
    subscribe.mockResolvedValue({
      data: { images: [{ url: "https://v3.fal.media/o.png" }] }
    });
    await provider.upscaleImage(PNG, {
      model: model("google/nano-banana-3/upsample"),
      resolution: "8K",
      scale: 4
    });
    expect(input()).toEqual({
      image_urls: [expect.any(String)],
      resolution: "8K",
      output_format: "png"
    });
  });

  it("downloads the svg and its preview", async () => {
    stubDownloads({
      "https://v3.fal.media/o.svg": new TextEncoder().encode("<svg/>")
    });
    subscribe.mockResolvedValue({
      data: {
        svg: { url: "https://v3.fal.media/o.svg" },
        preview_image: { url: "https://v3.fal.media/p.png" },
        description: "poster"
      }
    });
    const out = await provider.svgLayering({
      model: model("google/nano-banana-3/svg-layering"),
      prompt: "poster"
    });
    expect(Buffer.from(out.data).toString()).toBe("<svg/>");
    expect(out.preview).toEqual(PNG);
    expect(out.description).toBe("poster");
  });

  it("uploads the video for video to image", async () => {
    subscribe.mockResolvedValue({
      data: { images: [{ url: "https://v3.fal.media/o.png" }] }
    });
    await provider.videoToImage(MP4, {
      model: model("google/nano-banana-3/video-to-image"),
      prompt: "a still"
    });
    expect(input().video_url).toEqual(expect.stringContaining("video/mp4"));
    expect(input().prompt).toBe("a still");
  });

  it("returns the layers in z-order", async () => {
    stubDownloads({
      "https://v3.fal.media/0.png": new Uint8Array([0]),
      "https://v3.fal.media/1.png": new Uint8Array([1])
    });
    subscribe.mockResolvedValue({
      data: {
        layers: [
          { url: "https://v3.fal.media/0.png" },
          { url: "https://v3.fal.media/1.png" }
        ]
      }
    });
    const layers = await provider.decomposeLayers(PNG, {
      model: model("google/nano-banana-3/layer-decomposition"),
      layers: ["bg", "sun", "text"],
      numLayers: 5
    });
    expect(layers).toEqual([new Uint8Array([0]), new Uint8Array([1])]);
    expect(input().layers).toEqual(["bg", "sun", "text"]);
    expect(input().num_layers).toBeUndefined();
  });

  it("returns segment cutouts with alpha masks", async () => {
    const cutout = await halfCutout();
    stubDownloads({ "https://v3.fal.media/c.png": cutout });
    subscribe.mockResolvedValue({
      data: { images: [{ url: "https://v3.fal.media/c.png" }], description: "" }
    });
    const masks = await provider.segmentImage(PNG, {
      model: model("google/nano-banana-3/segment"),
      objects: ["mug"],
      placement: "centered"
    });
    expect(input()).toEqual({
      image_url: expect.any(String),
      objects: ["mug"],
      placement: "centered"
    });
    expect(masks).toHaveLength(1);
    expect(masks[0].label).toBe("mug");
    expect(masks[0].width).toBe(4);
  });

  it("asks for the main subject when the segment tool sends no prompt", async () => {
    const cutout = await halfCutout();
    stubDownloads({ "https://v3.fal.media/c.png": cutout });
    subscribe.mockResolvedValue({
      data: { images: [{ url: "https://v3.fal.media/c.png" }] }
    });
    const masks = await provider.segmentImage(await sourceImage(8, 4), {
      model: model("google/nano-banana-3/segment")
    });
    expect(input()).toEqual({
      image_url: expect.any(String),
      objects: ["main subject"]
    });
    expect([masks[0].width, masks[0].height]).toEqual([8, 4]);
  });

  it("sends segment tool clicks as a marked image", async () => {
    const cutout = await halfCutout();
    stubDownloads({ "https://v3.fal.media/c.png": cutout });
    subscribe.mockResolvedValue({
      data: { images: [{ url: "https://v3.fal.media/c.png" }] }
    });
    await provider.segmentImage(await sourceImage(8, 4), {
      model: model("google/nano-banana-3/segment"),
      points: [{ x: 2, y: 2, include: true }]
    });
    expect(input()).toEqual({
      image_url: expect.any(String),
      marked_image_url: expect.any(String),
      prompt: expect.stringContaining("green dots")
    });
  });

  it("sends the perception task", async () => {
    subscribe.mockResolvedValue({
      data: {
        image: { url: "https://v3.fal.media/d.png" },
        task: "metric_depth"
      }
    });
    const out = await provider.densePerception(PNG, {
      model: model("google/nano-banana-3/dense-perception"),
      task: "metric_depth"
    });
    expect(input().task).toBe("metric_depth");
    expect(out.task).toBe("metric_depth");
  });

  it("refuses a perception call on another endpoint", async () => {
    await expect(
      provider.densePerception(PNG, {
        model: model("google/nano-banana-3"),
        task: "metric_depth"
      })
    ).rejects.toThrow("google/nano-banana-3/dense-perception");
  });
});

describe("dispatchCapability Nano Banana 3 tasks", () => {
  const host = { signal: undefined } as unknown as ProviderCallHost;

  it("routes dense_perception", async () => {
    const densePerception = vi.fn(async () => ({
      data: PNG,
      mimeType: "image/png",
      task: "metric_depth"
    }));
    await dispatchCapability(
      host,
      { densePerception } as unknown as BaseProvider,
      {
        provider: "gemini",
        capability: "dense_perception",
        model: "gemini-nano-banana-3",
        params: {
          image: PNG,
          task: "metric_depth",
          resolution: "2K",
          thinking_level: "medium"
        }
      }
    );
    expect(densePerception).toHaveBeenCalledWith(
      PNG,
      expect.objectContaining({
        task: "metric_depth",
        resolution: "2K",
        thinkingLevel: "medium"
      })
    );
  });

  it("rejects an unknown perception task", async () => {
    await expect(
      dispatchCapability(host, {} as BaseProvider, {
        provider: "gemini",
        capability: "dense_perception",
        model: "m",
        params: { image: PNG, task: "optical_flow" }
      })
    ).rejects.toThrow("metric_depth");
  });

  it("rejects an unknown background", async () => {
    await expect(
      dispatchCapability(host, {} as BaseProvider, {
        provider: "gemini",
        capability: "text_to_image",
        model: "m",
        params: { prompt: "x", background: "checkerboard" }
      })
    ).rejects.toThrow("background must be one of");
  });

  it("routes layer_decomposition and svg_layering", async () => {
    const decomposeLayers = vi.fn(async () => [PNG]);
    const svgLayering = vi.fn(async () => ({
      data: PNG,
      mimeType: "image/svg+xml"
    }));
    const provider = {
      decomposeLayers,
      svgLayering
    } as unknown as BaseProvider;
    await dispatchCapability(host, provider, {
      provider: "fal_ai",
      capability: "layer_decomposition",
      model: "google/nano-banana-3/layer-decomposition",
      params: { image: PNG, layers: ["bg", "fg", "text"] }
    });
    await dispatchCapability(host, provider, {
      provider: "fal_ai",
      capability: "svg_layering",
      model: "google/nano-banana-3/svg-layering",
      params: { prompt: "poster", aspect_ratio: "3:4" }
    });
    expect(decomposeLayers).toHaveBeenCalledWith(
      PNG,
      expect.objectContaining({ layers: ["bg", "fg", "text"] })
    );
    expect(svgLayering).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "poster", aspectRatio: "3:4" })
    );
  });
});
