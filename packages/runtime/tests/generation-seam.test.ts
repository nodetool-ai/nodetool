/**
 * `runGeneration` is the one seam every media generation goes through
 * (docs/media-generation-tracking-design.md § 5): one id on every message,
 * origin on `running`, the receipt and the assets on the terminal message,
 * `cancelled` on abort, and never bytes on the wire.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prediction } from "@nodetool-ai/protocol";
import { ProcessingContext } from "../src/context.js";
import {
  BaseProvider,
  type ProviderCapability
} from "../src/providers/base-provider.js";
import type {
  Message,
  EncodedAudioResult,
  ProviderStreamItem,
  TextToImageParams,
  VideoModel,
  VideoToVideoParams
} from "../src/providers/types.js";
import { recordGenerationReceipt } from "../src/generation-receipt.js";
import { generationRegistry } from "../src/generation-registry.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

class ImageProvider extends BaseProvider {
  constructor(
    private readonly behavior: (params: TextToImageParams) => Promise<Uint8Array>
  ) {
    super("fake");
  }
  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    return this.behavior(params);
  }
  async generateMessage(): Promise<Message> {
    throw new Error("not used");
  }
  async *generateMessages(): AsyncGenerator<ProviderStreamItem> {
    throw new Error("not used");
  }
}

class VideoAudioProvider extends ImageProvider {
  constructor(private readonly audio: EncodedAudioResult) {
    super(async () => PNG);
  }

  protected override declaredCapabilities(): readonly ProviderCapability[] {
    return ["video_to_audio"];
  }
  override async videoToAudio(): Promise<EncodedAudioResult> {
    recordGenerationReceipt({ provider_request_id: "audio-request" });
    return this.audio;
  }

  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return [
      {
        id: "sound-model",
        name: "Sound model",
        provider: "fake",
        supportedTasks: ["video_to_audio"]
      }
    ];
  }
}

class VideoProvider extends ImageProvider {
  video?: Uint8Array;
  videoParams?: VideoToVideoParams;

  constructor() {
    super(async () => PNG);
  }

  override async videoToVideo(
    video: Uint8Array,
    params: VideoToVideoParams
  ): Promise<Uint8Array> {
    this.video = video;
    this.videoParams = params;
    return PNG;
  }
}

const VIDEO_AUDIO_REQUEST = {
  provider: "fake",
  capability: "video_to_audio",
  model: "sound-model",
  params: {
    video: new Uint8Array([1, 2, 3]),
    source: {
      assetId: "source-video",
      durationSeconds: 60,
      startSeconds: 40,
      endSeconds: 44
    },
    sceneContext: "Footsteps cross a quiet room."
  }
} as const;

function predictions(ctx: ProcessingContext): Prediction[] {
  return ctx
    .getMessages()
    .filter((m): m is Prediction => m.type === "prediction");
}

beforeEach(() => generationRegistry.reset());

describe("runGeneration", () => {
  it.each(["runGeneration", "runProviderPrediction", "videoToAudio"] as const)(
    "%s persists encoded video audio with its MIME and emits only asset IDs",
    async (method) => {
      const terminal = vi.fn();
      const ctx = new ProcessingContext({
        jobId: "job-audio",
        generationLifecycle: { onGenerationTerminal: terminal }
      });
      const audio = { data: new Uint8Array([4, 5, 6]), mimeType: "audio/wav" };
      const created: Array<Record<string, unknown>> = [];
      ctx.setModelInterfaces({
        createAsset: async (args) => {
          created.push({ ...args });
          return { id: "audio-asset", content_type: args.contentType };
        }
      });
      ctx.registerProvider("fake", new VideoAudioProvider(audio));
      const request = {
        ...VIDEO_AUDIO_REQUEST,
        id: "audio-generation",
        persist: {}
      };
      if (method === "runGeneration") {
        const result = await ctx.runGeneration(request);
        expect(result.output).toBe(audio);
        expect(result.assets).toEqual([
          expect.objectContaining({
            type: "audio",
            uri: "asset://audio-asset.wav",
            asset_id: "audio-asset"
          })
        ]);
      } else {
        expect(await ctx[method](request)).toBe(audio);
      }
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({
        content: audio.data,
        contentType: "audio/wav",
        metadata: {
          generation_id: request.id,
          generation: {
            provider: "fake",
            model: "sound-model",
            capability: "video_to_audio"
          }
        }
      });
      expect(created[0].name).toMatch(/\.wav$/);
      const messages = predictions(ctx);
      expect(messages.map((message) => message.status)).toEqual([
        "running",
        "completed"
      ]);
      expect(messages.map((message) => message.id)).toEqual([
        request.id,
        request.id
      ]);
      expect(messages.map((message) => message.data)).toEqual([null, null]);
      expect(messages[1].asset_ids).toEqual(["audio-asset"]);
      expect(messages[1].receipt).toEqual({
        provider_request_id: "audio-request"
      });
      expect(terminal).toHaveBeenCalledExactlyOnceWith({
        generationId: request.id,
        request,
        status: "completed",
        output: audio,
        receipt: { provider_request_id: "audio-request" },
        assetIds: ["audio-asset"]
      });
      expect(await generationRegistry.wait(request.id, 10)).toMatchObject({
        status: "completed",
        asset_ids: ["audio-asset"]
      });
    }
  );

  it("keeps encoded video audio off prediction messages without persistence", async () => {
    const ctx = new ProcessingContext({ jobId: "job-audio" });
    const audio = { data: new Uint8Array([4, 5, 6]), mimeType: "audio/flac" };
    ctx.registerProvider("fake", new VideoAudioProvider(audio));
    const result = await ctx.runGeneration(VIDEO_AUDIO_REQUEST);
    expect(result.output).toBe(audio);
    expect(result.assets).toEqual([]);
    expect(predictions(ctx)[1].data).toBeNull();
    expect(predictions(ctx)[1].asset_ids).toEqual([]);
  });

  it("honors an explicit persistence MIME for encoded video audio", async () => {
    const ctx = new ProcessingContext({ jobId: "job-audio" });
    const created: Array<Record<string, unknown>> = [];
    ctx.setModelInterfaces({
      createAsset: async (args) => {
        created.push({ ...args });
        return { id: "audio-asset" };
      }
    });
    ctx.registerProvider(
      "fake",
      new VideoAudioProvider({
        data: new Uint8Array([4, 5, 6]),
        mimeType: "audio/wav"
      })
    );
    await ctx.runGeneration({
      ...VIDEO_AUDIO_REQUEST,
      persist: { mime: "audio/flac" }
    });
    expect(created).toHaveLength(1);
    expect(created[0].contentType).toBe("audio/flac");
    expect(created[0].name).toMatch(/\.flac$/);
  });

  it("emits running then completed with one id and a job origin", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    ctx.registerProvider("fake", new ImageProvider(async () => PNG));
    const result = await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "m",
      nodeId: "n1",
      params: { prompt: "a fox" }
    });
    const [running, completed] = predictions(ctx);
    expect(running.status).toBe("running");
    expect(completed.status).toBe("completed");
    expect(running.id).toBe(result.id);
    expect(completed.id).toBe(result.id);
    expect(running.origin).toEqual({
      surface: "workflow",
      job_id: "job-1",
      node_id: "n1"
    });
    expect(completed.asset_ids).toEqual([]);
    expect(completed.data).toBeNull();
    expect(result.output).toBe(PNG);
    expect(result.assets).toEqual([]);
  });

  it("defaults the origin to the chat thread and lets the caller override", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1", threadId: "t-9" });
    ctx.registerProvider("fake", new ImageProvider(async () => PNG));
    await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "m",
      params: { prompt: "x" },
      origin: { surface: "capability", tool_call_id: "call-3" }
    });
    expect(predictions(ctx)[0].origin).toEqual({
      surface: "capability",
      thread_id: "t-9",
      job_id: "job-1",
      node_id: null,
      tool_call_id: "call-3"
    });
  });

  it("gives a request with no id a resource id of 32 lowercase hexadecimal characters", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    ctx.registerProvider(
      "fake",
      new VideoAudioProvider({ data: new Uint8Array([4, 5, 6]), mimeType: "audio/wav" })
    );
    const image = await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "m",
      params: { prompt: "a fox" }
    });
    await ctx.videoToAudio(VIDEO_AUDIO_REQUEST);
    const stream = ctx.streamProviderPrediction({
      provider: "fake",
      capability: "generate_messages",
      model: "m",
      params: { messages: [] }
    });
    await expect(stream.next()).rejects.toThrow("not used");

    const ids = [...new Set(predictions(ctx).map((message) => message.id))];
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(image.id);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{32}$/);
    // The provider's own request id is not a resource id and stays as given.
    expect(predictions(ctx)[3].receipt).toEqual({ provider_request_id: "audio-request" });
  });

  it("never puts bytes on the wire", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    ctx.registerProvider("fake", new ImageProvider(async () => PNG));
    await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "m",
      params: { prompt: "x", images: [new Uint8Array(40)] }
    });
    for (const msg of predictions(ctx)) {
      expect(JSON.stringify(msg)).not.toContain("Uint8Array");
      expect(msg.params).toEqual({ prompt: "x", images: [{ bytes: 40 }] });
      expect(msg.data).toBeNull();
    }
  });

  it("persists the output through createAsset and names the asset", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    const created: Array<Record<string, unknown>> = [];
    ctx.setModelInterfaces({
      createAsset: async (args) => {
        created.push({ ...args });
        return { id: "asset-1", content_type: args.contentType };
      }
    });
    ctx.registerProvider("fake", new ImageProvider(async () => PNG));
    const result = await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "m",
      params: { prompt: "x" },
      persist: { name: "fox.png" }
    });
    expect(created).toHaveLength(1);
    expect(created[0].name).toBe("fox.png");
    expect(created[0].contentType).toBe("image/png");
    expect(created[0].metadata).toEqual({
      generation_id: result.id,
      prompt: "x",
      generation: { provider: "fake", model: "m", capability: "text_to_image" }
    });
    expect(result.assets).toEqual([
      {
        type: "image",
        uri: "asset://asset-1.png",
        asset_id: "asset-1",
        metadata: {
          generation_id: result.id,
          prompt: "x",
          generation: { provider: "fake", model: "m", capability: "text_to_image" }
        }
      }
    ]);
    expect(predictions(ctx)[1].asset_ids).toEqual(["asset-1"]);
  });

  it("persists the output through createAssetFromStream when the store has no createAsset", async () => {
    // The daemon store of a local app sends no bytes in a request: it stages a stream.
    const ctx = new ProcessingContext({ jobId: "job-1" });
    const streamed: Array<{ name: string; metadata: unknown; bytes: number[] }> = [];
    ctx.setModelInterfaces({
      createAssetFromStream: async (args) => {
        const bytes: number[] = [];
        for await (const chunk of args.stream) bytes.push(...chunk);
        streamed.push({ name: args.name, metadata: args.metadata, bytes });
        return { id: "asset-s", content_type: args.contentType, name: args.name, metadata: args.metadata ?? null };
      }
    });
    ctx.registerProvider("fake", new ImageProvider(async () => PNG));
    const result = await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "m",
      params: { prompt: "x" },
      persist: { name: "fox.png" }
    });
    expect(streamed).toHaveLength(1);
    expect(streamed[0].name).toBe("fox.png");
    expect(streamed[0].bytes).toEqual([...PNG]);
    expect(streamed[0].metadata).toEqual({
      generation_id: result.id,
      prompt: "x",
      generation: { provider: "fake", model: "m", capability: "text_to_image" }
    });
    expect(result.assets.map((asset) => asset.asset_id)).toEqual(["asset-s"]);
    expect(predictions(ctx)[1].asset_ids).toEqual(["asset-s"]);
  });

  it("gives a bare persist name the extension its uri carries", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    const created: Array<Record<string, unknown>> = [];
    ctx.setModelInterfaces({
      createAsset: async (args) => {
        created.push({ ...args });
        return { id: "asset-1", content_type: args.contentType };
      }
    });
    ctx.registerProvider("fake", new ImageProvider(async () => PNG));
    const result = await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "m",
      params: { prompt: "x" },
      persist: { name: "shot-1-still" }
    });
    expect(created[0].name).toBe("shot-1-still.png");
    expect(result.assets[0].uri).toBe("asset://asset-1.png");
  });

  it("keeps the prompt and settings on the asset, without the input bytes", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    const created: Array<Record<string, unknown>> = [];
    ctx.setModelInterfaces({
      createAsset: async (args) => {
        created.push({ ...args });
        return { id: "asset-1", content_type: args.contentType };
      }
    });
    ctx.registerProvider("fake", new ImageProvider(async () => PNG));
    await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "flux-dev",
      params: {
        prompt: "  a fox in snow  ",
        negative_prompt: "blurry",
        width: 1024,
        seed: 42,
        images: [new Uint8Array(40)]
      },
      persist: { name: "fox.png" }
    });
    // What it takes to ask for another one like this, and nothing that cannot
    // be re-run: the conditioning bytes are not a setting.
    expect(created[0].metadata).toEqual({
      generation_id: expect.any(String),
      prompt: "a fox in snow",
      generation: {
        provider: "fake",
        model: "flux-dev",
        capability: "text_to_image",
        params: { negative_prompt: "blurry", width: 1024, seed: 42 }
      }
    });
  });

  it("tracks a local generation without resolving a provider", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    const result = await ctx.runGenerationWith(
      {
        provider: "blender",
        capability: "render_model3d",
        model: "render_image",
        params: { model_id: "model-1" }
      },
      async (provider) => {
        expect(provider).toBeNull();
        return PNG;
      },
      { withoutProvider: true }
    );

    expect(result.output).toBe(PNG);
    expect(predictions(ctx).map((message) => message.status)).toEqual([
      "running",
      "completed"
    ]);
  });

  it("carries the provider's receipt on the completed message", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    ctx.registerProvider(
      "fake",
      new ImageProvider(async () => {
        recordGenerationReceipt({ provider_request_id: "req-7" });
        recordGenerationReceipt({
          cost: { amount: 0.02, currency: "USD" }
        });
        return PNG;
      })
    );
    const result = await ctx.runGeneration({
      provider: "fake",
      capability: "text_to_image",
      model: "m",
      params: { prompt: "x" }
    });
    expect(result.receipt).toEqual({
      provider_request_id: "req-7",
      cost: { amount: 0.02, currency: "USD" }
    });
    expect(predictions(ctx)[1].receipt).toEqual(result.receipt);
  });

  it("keeps the receipt on a failed message and rethrows the cause", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    const boom = new Error("provider exploded");
    ctx.registerProvider(
      "fake",
      new ImageProvider(async () => {
        recordGenerationReceipt({ provider_request_id: "req-8" });
        throw boom;
      })
    );
    await expect(
      ctx.runGeneration({
        provider: "fake",
        capability: "text_to_image",
        model: "m",
        params: { prompt: "x" }
      })
    ).rejects.toBe(boom);
    const failed = predictions(ctx)[1];
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe("provider exploded");
    expect(failed.receipt).toEqual({ provider_request_id: "req-8" });
  });

  it("emits cancelled when the registry aborts it, and only for the owner", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1", userId: "u1" });
    ctx.registerProvider(
      "fake",
      new ImageProvider(
        (params) =>
          new Promise((_, reject) => {
            params.signal?.addEventListener("abort", () =>
              reject(params.signal?.reason ?? new Error("aborted"))
            );
          })
      )
    );
    const pending = ctx
      .runGeneration({
        provider: "fake",
        capability: "text_to_image",
        model: "m",
        params: { prompt: "x" }
      })
      .catch((error: unknown) => error);
    await new Promise((r) => setTimeout(r, 0));
    const id = predictions(ctx)[0].id;
    expect(generationRegistry.cancel(id, "someone-else")).toBe(false);
    expect(generationRegistry.cancel(id, "u1")).toBe(true);
    expect(await pending).toBeInstanceOf(Error);
    expect(predictions(ctx)[1].status).toBe("cancelled");
    expect((await generationRegistry.wait(id, 10))?.status).toBe("cancelled");
  });

  it("keeps concurrent receipts apart", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    ctx.registerProvider(
      "fake",
      new ImageProvider(async (params) => {
        await new Promise((r) => setTimeout(r, params.prompt === "a" ? 5 : 1));
        recordGenerationReceipt({ provider_request_id: `req-${params.prompt}` });
        return PNG;
      })
    );
    const [a, b] = await Promise.all([
      ctx.runGeneration({
        provider: "fake",
        capability: "text_to_image",
        model: "m",
        params: { prompt: "a" }
      }),
      ctx.runGeneration({
        provider: "fake",
        capability: "text_to_image",
        model: "m",
        params: { prompt: "b" }
      })
    ]);
    expect(a.receipt?.provider_request_id).toBe("req-a");
    expect(b.receipt?.provider_request_id).toBe("req-b");
  });

  it("runProviderPrediction still returns the raw output", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    ctx.registerProvider("fake", new ImageProvider(async () => PNG));
    expect(
      await ctx.runProviderPrediction({
        provider: "fake",
        capability: "text_to_image",
        model: "m",
        params: { prompt: "x" }
      })
    ).toBe(PNG);
  });

  it("forwards video-to-video references and cancellation through the public seam", async () => {
    const ctx = new ProcessingContext({ jobId: "job-1" });
    const provider = new VideoProvider();
    const callerController = new AbortController();
    const sourceVideo = new Uint8Array([1, 2, 3]);
    const referenceImages = [new Uint8Array([4, 5, 6])];
    const referenceAssetIds = ["reference-asset"];
    ctx.registerProvider("fake", provider);

    const result = await ctx.runGeneration({
      provider: "fake",
      capability: "video_to_video",
      model: "video-model",
      signal: callerController.signal,
      params: {
        video: sourceVideo,
        prompt: "keep the subject consistent",
        reference_images: referenceImages,
        reference_asset_ids: referenceAssetIds
      }
    });

    expect(result.output).toBe(PNG);
    expect(provider.video).toBe(sourceVideo);
    expect(provider.videoParams).toMatchObject({
      referenceImages,
      referenceAssetIds
    });
    expect(provider.videoParams?.signal).toBeInstanceOf(AbortSignal);
    expect(provider.videoParams?.signal?.aborted).toBe(false);

    callerController.abort();
    expect(provider.videoParams?.signal?.aborted).toBe(true);
  });
});
