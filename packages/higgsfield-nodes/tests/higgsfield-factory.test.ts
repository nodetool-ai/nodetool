import { describe, expect, it, vi } from "vitest";
import { getDeclaredPropertiesForClass, isPropertyRequired } from "@nodetool-ai/node-sdk";
import type { Prediction } from "@nodetool-ai/protocol";
import { ProcessingContext, runWithGenerationReceipt, ScriptedProvider } from "@nodetool-ai/runtime";
import manifest from "../src/higgsfield-manifest.json";
import { resolveHiggsfieldMedia } from "../src/higgsfield-base.js";
import { createHiggsfieldNodeClass, type HiggsfieldManifestEntry } from "../src/higgsfield-factory.js";

const CINEMA = "higgsfield/cinema-studio/4.0";
const SOUL = "higgsfield-ai/soul/v2/standard";

function spec(modelId: string): HiggsfieldManifestEntry {
  const entry = (manifest as HiggsfieldManifestEntry[]).find((candidate) => candidate.modelId === modelId);
  if (!entry) throw new Error(`${modelId} is missing from the manifest`);
  return entry;
}

function contextWith(provider: ScriptedProvider): { ctx: ProcessingContext; store: ReturnType<typeof vi.fn> } {
  const store = vi.fn(async (key: string) => `memory://${key}`);
  const storage = { store, retrieve: async () => null, delete: async () => undefined, list: async () => ({ entries: [] }) };
  const ctx = new ProcessingContext({ jobId: "job-1", storage: storage as never });
  ctx.setProviderResolver(() => provider);
  return { ctx, store };
}

describe("Higgsfield node factory", () => {
  it("omits unset optional presets from the submitted payload", async () => {
    const provider = new ScriptedProvider([], { providerId: "higgsfield", endpoints: { [CINEMA]: new Error("stop after submit") } });
    const { ctx } = contextWith(provider);
    const Node = createHiggsfieldNodeClass(spec(CINEMA));
    const node = new Node({ prompt: "A detective walks through rain", genre: "noir" });

    await expect(node.process(ctx)).rejects.toThrow("stop after submit");

    expect(provider.endpointCalls).toHaveLength(1);
    expect(provider.endpointCalls[0]).toMatchObject({
      model: CINEMA,
      input: {
        prompt: "A detective walks through rain",
        duration: 5,
        resolution: "720p",
        aspect_ratio: "16:9",
        generate_audio: true,
        genre: "noir"
      }
    });
    expect(provider.endpointCalls[0]?.route).toBeUndefined();
  });

  it("runs through the generation seam and records a prediction for the model", async () => {
    const provider = new ScriptedProvider([], {
      providerId: "higgsfield",
      endpoints: { [CINEMA]: { output: { status: "completed", video: { url: "https://cdn.example/out.mp4" } }, requestId: "req-1" } },
      downloads: { "https://cdn.example/out.mp4": Uint8Array.from([1, 2]) }
    });
    const { ctx, store } = contextWith(provider);
    const node = new (createHiggsfieldNodeClass(spec(CINEMA)))({ prompt: "Rain" });

    const out = await node.process(ctx);

    const predictions = ctx.getMessages().filter((message): message is Prediction => message.type === "prediction");
    expect(predictions.at(-1)).toMatchObject({ status: "completed", provider: "higgsfield", capability: "text_to_video", model: CINEMA });
    expect(provider.downloadCalls.map((call) => call.url)).toEqual(["https://cdn.example/out.mp4"]);
    expect(store).toHaveBeenCalledWith("higgsfield-video-req-1-0", Uint8Array.from([1, 2]), "video/mp4");
    expect(out).toEqual({ output: { type: "video", uri: "memory://higgsfield-video-req-1-0" } });
  });

  it("uploads inline media through the provider and passes public URLs through", async () => {
    const provider = new ScriptedProvider([], {
      providerId: "higgsfield",
      endpoints: { "alibaba/qwen-image-3/edit": { output: { status: "completed", images: [{ url: "https://cdn.example/out.png" }] } } },
      uploadUrl: (_upload, index) => `https://cdn.example/upload-${index}`,
      downloads: { "https://cdn.example/out.png": Uint8Array.from([3]) }
    });
    const { ctx } = contextWith(provider);
    const node = new (createHiggsfieldNodeClass(spec("alibaba/qwen-image-3/edit")))({
      prompt: "Edit",
      image_urls: [
        { type: "image", uri: "", data: Uint8Array.from([9, 9]), asset_id: null },
        { type: "image", uri: "https://public.example/ref.png", data: null, asset_id: null }
      ]
    });

    await node.process(ctx);

    expect(provider.uploadCalls).toMatchObject([{ bytes: Uint8Array.from([9, 9]), mimeType: "image/png" }]);
    expect(provider.endpointCalls[0]?.input.image_urls).toEqual(["https://cdn.example/upload-1", "https://public.example/ref.png"]);
  });

  it("returns every output of a many-output model, downloaded through the provider", async () => {
    const provider = new ScriptedProvider([], {
      providerId: "higgsfield",
      endpoints: {
        [SOUL]: { output: { status: "completed", images: [{ url: "https://cdn.example/a.png" }, { url: "https://cdn.example/b.png" }] }, requestId: "req-2" }
      },
      downloads: { "https://cdn.example/a.png": Uint8Array.from([1]), "https://cdn.example/b.png": Uint8Array.from([2]) }
    });
    const { ctx } = contextWith(provider);
    const node = new (createHiggsfieldNodeClass(spec(SOUL)))({ prompt: "Portrait" });

    const out = await node.process(ctx);

    expect(out).toEqual({
      output: [
        { type: "image", uri: "memory://higgsfield-image-req-2-0" },
        { type: "image", uri: "memory://higgsfield-image-req-2-1" }
      ]
    });
  });

  it("fails without a processing context instead of reading a key itself", async () => {
    const node = new (createHiggsfieldNodeClass(spec(CINEMA)))({ prompt: "Rain" });
    await expect(node.process()).rejects.toThrow("a processing context is required");
  });

  it("rejects empty required media-list fields instead of submitting an empty list", async () => {
    const provider = new ScriptedProvider([], {
      providerId: "higgsfield",
      endpoints: { "alibaba/qwen-image-3/edit": { output: { status: "completed", images: [{ url: "https://cdn.example/out.png" }] } } }
    });
    const { ctx } = contextWith(provider);
    const node = new (createHiggsfieldNodeClass(spec("alibaba/qwen-image-3/edit")))({
      prompt: "Edit",
      image_urls: []
    });

    await expect(node.process(ctx)).rejects.toThrow("image_urls is required");
    expect(provider.endpointCalls).toHaveLength(0);
  });

  it("preserves field.required on declared properties while marking optional media fields not required", () => {
    const SeedanceI2V = createHiggsfieldNodeClass(spec("bytedance/seedance-2.5/image-to-video"));
    const seedanceProps = new Map(getDeclaredPropertiesForClass(SeedanceI2V).map((prop) => [prop.name, prop.options]));
    expect(seedanceProps.get("image_url")?.required).toBe(true);
    expect(isPropertyRequired(seedanceProps.get("image_url")!)).toBe(true);
    expect(seedanceProps.get("end_image_url")?.required).toBe(false);
    expect(isPropertyRequired(seedanceProps.get("end_image_url")!)).toBe(false);
    expect(isPropertyRequired(seedanceProps.get("duration")!)).toBe(false);

    const QwenEdit = createHiggsfieldNodeClass(spec("alibaba/qwen-image-3/edit"));
    const qwenProps = new Map(getDeclaredPropertiesForClass(QwenEdit).map((prop) => [prop.name, prop.options]));
    expect(qwenProps.get("prompt")?.required).toBe(true);
    expect(isPropertyRequired(qwenProps.get("prompt")!)).toBe(true);
    expect(qwenProps.get("image_urls")?.required).toBe(true);
    expect(isPropertyRequired(qwenProps.get("image_urls")!)).toBe(true);
  });

  it("coerces scalar and numeric enum inputs and rejects NaN or non-finite numeric values", async () => {
    const provider = new ScriptedProvider([], {
      providerId: "higgsfield",
      endpoints: {
        [SOUL]: { output: { status: "completed", images: [{ url: "https://cdn.example/out.png" }] }, requestId: "req-3" },
        "kling-video/v3.0/std/text-to-video": { output: { status: "completed", video: { url: "https://cdn.example/out.mp4" } }, requestId: "req-4" },
        [CINEMA]: { output: { status: "completed", video: { url: "https://cdn.example/out.mp4" } }, requestId: "req-5" }
      },
      downloads: {
        "https://cdn.example/out.png": Uint8Array.from([1]),
        "https://cdn.example/out.mp4": Uint8Array.from([2])
      }
    });
    const { ctx } = contextWith(provider);

    const soulNode = new (createHiggsfieldNodeClass(spec(SOUL)))({
      prompt: "Portrait",
      batch_size: "4"
    });
    await soulNode.process(ctx);
    expect(provider.endpointCalls[0]?.input).toMatchObject({ batch_size: 4 });

    const klingNode = new (createHiggsfieldNodeClass(spec("kling-video/v3.0/std/text-to-video")))({
      prompt: "Waves",
      duration: "7.9",
      cfg_scale: "0.75",
      multi_shots: "true"
    });
    await klingNode.process(ctx);
    expect(provider.endpointCalls[1]?.input).toMatchObject({
      duration: 7,
      cfg_scale: 0.75,
      multi_shots: true
    });

    const cinemaNode = new (createHiggsfieldNodeClass(spec(CINEMA)))({
      prompt: "Rain",
      generate_audio: "false"
    });
    await cinemaNode.process(ctx);
    expect(provider.endpointCalls[2]?.input).toMatchObject({
      generate_audio: false
    });

    const nanNode = new (createHiggsfieldNodeClass(spec("kling-video/v3.0/std/text-to-video")))({
      prompt: "Waves",
      duration: Number.NaN
    });
    await expect(nanNode.process(ctx)).rejects.toThrow("duration must be a finite number");

    const infFloatNode = new (createHiggsfieldNodeClass(spec("kling-video/v3.0/std/text-to-video")))({
      prompt: "Waves",
      cfg_scale: Number.POSITIVE_INFINITY
    });
    await expect(infFloatNode.process(ctx)).rejects.toThrow("cfg_scale must be a finite number");

    const badNumStringNode = new (createHiggsfieldNodeClass(spec("kling-video/v3.0/std/text-to-video")))({
      prompt: "Waves",
      duration: "not-a-number"
    });
    await expect(badNumStringNode.process(ctx)).rejects.toThrow("duration must be a finite number");

    const outOfRangeStringNode = new (createHiggsfieldNodeClass(spec("kling-video/v3.0/std/text-to-video")))({
      prompt: "Waves",
      duration: "1"
    });
    await expect(outOfRangeStringNode.process(ctx)).rejects.toThrow("duration must be at least");

    const badEnumNode = new (createHiggsfieldNodeClass(spec(SOUL)))({
      prompt: "Portrait",
      batch_size: "auto"
    });
    await expect(badEnumNode.process(ctx)).rejects.toThrow("batch_size has an unsupported value");
  });

  it("refuses private, loopback, and malformed https URLs instead of passing them through", async () => {
    const provider = new ScriptedProvider([], {
      providerId: "higgsfield",
      uploadUrl: (_upload, index) => `https://cdn.example/upload-${index}`
    });
    const { ctx } = contextWith(provider);

    await expect(
      resolveHiggsfieldMedia({ type: "image", uri: "https://public.example/ok.png", data: null, asset_id: null }, ctx, "image/png")
    ).resolves.toBe("https://public.example/ok.png");

    for (const unsafeUrl of [
      "https://127.0.0.1/secret.png",
      "https://localhost/internal.png",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.5/private.png",
      "https://[::1]/loopback.png",
      "https://not a valid url"
    ]) {
      await expect(
        resolveHiggsfieldMedia({ type: "image", uri: unsafeUrl, data: null, asset_id: null }, ctx, "image/png")
      ).rejects.toThrow("Could not resolve Higgsfield media input");
    }
    expect(provider.uploadCalls).toHaveLength(0);

    await expect(
      resolveHiggsfieldMedia(
        { type: "image", uri: "https://127.0.0.1/local.png", data: Uint8Array.from([4, 5]), asset_id: null },
        ctx,
        "image/png"
      )
    ).resolves.toBe("https://cdn.example/upload-1");
    expect(provider.uploadCalls).toHaveLength(1);
  });

  it("forwards context.signal to uploads, nested endpoint calls, and result downloads", async () => {
    const controller = new AbortController();
    const provider = new ScriptedProvider([], {
      providerId: "higgsfield",
      endpoints: {
        "bytedance/seedance-2.5/image-to-video": {
          output: { status: "completed", video: { url: "https://cdn.example/out.mp4" } },
          requestId: "req-sig-1"
        },
        "alibaba/qwen-image-3/edit": {
          output: { status: "completed", images: [{ url: "https://cdn.example/out.png" }] },
          requestId: "req-sig-2"
        }
      },
      uploadUrl: (_upload, index) => `https://cdn.example/upload-${index}`,
      downloads: {
        "https://cdn.example/out.mp4": Uint8Array.from([1, 2]),
        "https://cdn.example/out.png": Uint8Array.from([3, 4])
      }
    });
    const { ctx } = contextWith(provider);
    ctx.signal = controller.signal;

    const videoNode = new (createHiggsfieldNodeClass(spec("bytedance/seedance-2.5/image-to-video")))({
      prompt: "Push in",
      image_url: { type: "image", uri: "", data: Uint8Array.from([7, 8]), asset_id: null }
    });
    await runWithGenerationReceipt(async () => videoNode.process(ctx));

    expect(provider.uploadCalls[0]?.signal).toBe(controller.signal);
    expect(provider.endpointCalls[0]?.signal).toBe(controller.signal);
    expect(provider.downloadCalls[0]?.signal).toBe(controller.signal);

    const editNode = new (createHiggsfieldNodeClass(spec("alibaba/qwen-image-3/edit")))({
      prompt: "Edit",
      image_urls: [{ type: "image", uri: "", data: Uint8Array.from([9, 10]), asset_id: null }]
    });
    await runWithGenerationReceipt(async () => editNode.process(ctx));

    expect(provider.uploadCalls[1]?.signal).toBe(controller.signal);
    expect(provider.endpointCalls[1]?.signal).toBe(controller.signal);
    expect(provider.downloadCalls[1]?.signal).toBe(controller.signal);
  });
});
