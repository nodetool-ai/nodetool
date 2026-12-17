/**
 * The `generations` capability module and `background: true` on the media
 * capabilities (docs/media-generation-tracking-design.md § 10): every read is
 * the caller's own rows, a background call returns the id at once and the
 * row settles without anyone awaiting, cancel stops the call, and reconcile
 * asks the provider now.
 *
 * The last two capabilities read the provider's own record instead, so the
 * provider here is a fake that answers the `BaseProvider.listGenerations` /
 * `getGeneration` contract — what the real clients return is checked in
 * `packages/runtime/tests/providers/provider-generations.test.ts`.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { Prediction, initTestDb } from "@nodetool-ai/models";
import {
  BaseProvider,
  ProcessingContext,
  generationRegistry,
  providerGeneration,
  registerCostReconciler,
  type ImageToImageParams,
  type ImageToVideoParams,
  type Message,
  type ProviderGeneration,
  type ProviderGenerationPage,
  type ProviderGenerationQuery,
  type ProviderStreamItem,
  type ReferenceToVideoInputs,
  type ReferenceToVideoParams,
  type SegmentImageParams,
  type TextToImageParams,
  type TextToMusicParams,
  type TextToSpeechParams,
  type TextToVideoParams
} from "@nodetool-ai/runtime";
import { attachRunCostLedger } from "@nodetool-ai/execution";
import { UNGATED, createCapabilityRun, ungatedCapabilityRun } from "../src/capabilities/invoke.js";
import { module as generations } from "../src/capabilities/generations.js";
import { module as media } from "../src/capabilities/media.js";
import type { CapabilityExport } from "../src/capabilities/types.js";

const USER = "u1";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

function capability(
  mod: { exports: readonly CapabilityExport[] },
  name: string
): CapabilityExport {
  const found = mod.exports.find((c) => c.spec.name === name);
  if (!found) throw new Error(`no capability ${name}`);
  return found;
}

const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 1]);
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);

class SlowImageProvider extends BaseProvider {
  readonly startedCapabilities: string[] = [];
  constructor(private readonly delayMs: number) {
    super("fake");
  }
  private async pause(signal: AbortSignal | undefined): Promise<void> {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("aborted");
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, this.delayMs);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(signal.reason ?? new Error("aborted"));
        },
        { once: true }
      );
    });
  }
  override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
    this.startedCapabilities.push("text_to_image");
    await this.pause(params.signal);
    return PNG;
  }
  override async imageToImage(
    _images: Uint8Array[],
    params: ImageToImageParams
  ): Promise<Uint8Array> {
    this.startedCapabilities.push("image_to_image");
    await this.pause(params.signal);
    return PNG;
  }
  override async segmentImage(
    _image: Uint8Array,
    params: SegmentImageParams
  ): Promise<Array<{ mask: Uint8Array; mimeType: string; label?: string }>> {
    this.startedCapabilities.push("segment_image");
    await this.pause(params.signal);
    return [{ mask: PNG, mimeType: "image/png", label: "subject" }];
  }
  override async textToVideo(params: TextToVideoParams): Promise<Uint8Array> {
    this.startedCapabilities.push("text_to_video");
    await this.pause(params.signal);
    return MP4;
  }
  override async imageToVideo(
    _image: Uint8Array,
    params: ImageToVideoParams
  ): Promise<Uint8Array> {
    this.startedCapabilities.push("image_to_video");
    await this.pause(params.signal);
    return MP4;
  }
  override async referenceToVideo(
    _inputs: ReferenceToVideoInputs,
    params: ReferenceToVideoParams
  ): Promise<Uint8Array> {
    this.startedCapabilities.push("reference_to_video");
    await this.pause(params.signal);
    return MP4;
  }
  override async textToMusic(params: TextToMusicParams): Promise<{
    data: Uint8Array;
    mimeType: string;
  }> {
    this.startedCapabilities.push("text_to_music");
    await this.pause(params.signal);
    return { data: MP3, mimeType: "audio/mpeg" };
  }
  override async textToSpeechEncoded(params: TextToSpeechParams): Promise<{
    data: Uint8Array;
    mimeType: string;
  }> {
    this.startedCapabilities.push("text_to_speech");
    await this.pause(params.signal);
    return { data: MP3, mimeType: "audio/mpeg" };
  }
  async generateMessage(): Promise<Message> {
    throw new Error("not used");
  }
  async *generateMessages(): AsyncGenerator<ProviderStreamItem> {
    throw new Error("not used");
  }
}

function contextWithAssets(delayMs = 5): ProcessingContext {
  const ctx = new ProcessingContext({ jobId: "job-1", userId: USER });
  ctx.registerProvider("fake", new SlowImageProvider(delayMs));
  let n = 0;
  ctx.setModelInterfaces({
    createAsset: async (args) => ({
      id: `asset-${++n}`,
      content_type: args.contentType
    })
  });
  attachRunCostLedger(ctx, { userId: USER, workflowId: null });
  return ctx;
}

async function settled(): Promise<void> {
  await new Promise((r) => setTimeout(r, 60));
}

describe("generate_music schema", () => {
  it("points the length check at a probe the belt has", () => {
    const schema = capability(media, "generate_music").spec.inputSchema as {
      properties: Record<string, { description?: string }>;
    };
    const hint = schema.properties["duration_seconds"]!.description!;
    // The belt has no ffprobe: a model told to use one has nothing to call.
    expect(hint).toContain("media_probe");
    expect(media.exports.some((c) => c.spec.name === "media_probe")).toBe(true);
  });
});

describe("generations capabilities", () => {
  beforeEach(() => {
    initTestDb();
    generationRegistry.reset();
  });

  it("lists and reads only the caller's generations", async () => {
    await Prediction.create<Prediction>({
      id: "mine",
      user_id: USER,
      provider: "fal",
      model: "m",
      capability: "text_to_image",
      status: "completed",
      cost: 0.1,
      asset_ids: ["a1"],
      created_at: new Date().toISOString()
    });
    await Prediction.create<Prediction>({
      id: "theirs",
      user_id: "u2",
      provider: "fal",
      model: "m",
      status: "completed",
      cost: 0.1,
      created_at: new Date().toISOString()
    });
    const run = ungatedCapabilityRun(
      new ProcessingContext({ jobId: "j", userId: USER })
    );

    const listed = (await capability(generations, "list_generations").impl(
      run,
      {}
    )) as {
      generations: Array<{ generation_id: string; asset_uris: string[] }>;
    };
    expect(listed.generations.map((g) => g.generation_id)).toEqual(["mine"]);
    expect(listed.generations[0].asset_uris).toEqual(["asset://a1"]);

    const got = (await capability(generations, "get_generation").impl(run, {
      generation_id: "mine"
    })) as { generation_id: string; cost: number };
    expect(got.generation_id).toBe("mine");
    expect(got.cost).toBe(0.1);
    const foreign = await capability(generations, "get_generation").impl(run, {
      generation_id: "theirs"
    });
    expect(foreign).toEqual({ error: "Generation theirs was not found." });
  });

  it.each(["get_generation", "await_generation"])(
    "%s reports stored workspace delivery failure beside the asset",
    async (name) => {
      const delivery = {
        status: "failed",
        path: "audio/bed.wav",
        error: "workspace unavailable"
      };
      await Prediction.create({
        id: "delivery",
        user_id: USER,
        provider: "fake",
        model: "music",
        status: "completed",
        asset_ids: ["audio-asset"],
        metadata: { delivery }
      });
      generationRegistry.reset();
      const run = ungatedCapabilityRun(
        new ProcessingContext({ jobId: "delivery", userId: USER })
      );
      expect(
        await capability(generations, name).impl(run, {
          generation_id: "delivery"
        })
      ).toMatchObject({
        status: "completed",
        asset_ids: ["audio-asset"],
        delivery
      });
    }
  );

  it("exposes durable lifecycle dimensions and only completes when output is ready", async () => {
    await Prediction.create<Prediction>({
      id: "durable",
      user_id: USER,
      provider: "fal",
      model: "m",
      status: "completed",
      lifecycle_owner: "durable",
      submission_status: "submitted",
      provider_status: "succeeded",
      output_status: "saving",
      attachment_status: "pending",
      metadata: { output_error: "write is retryable" },
      created_at: new Date().toISOString()
    });
    const run = ungatedCapabilityRun(
      new ProcessingContext({ jobId: "j", userId: USER })
    );
    const result = (await capability(generations, "get_generation").impl(run, {
      generation_id: "durable"
    })) as Record<string, unknown>;

    expect(result).toMatchObject({
      status: "recovering",
      submission_status: "submitted",
      provider_status: "succeeded",
      output_status: "saving",
      attachment_status: "pending",
      output_error: "write is retryable"
    });
  });

  it("generate_image with background returns the id at once and the row settles on its own", async () => {
    const ctx = contextWithAssets(10);
    const run = ungatedCapabilityRun(ctx);
    const started = (await capability(media, "generate_image").impl(run, {
      provider: "fake",
      model: "m",
      prompt: "a fox",
      background: true
    })) as { generation_id: string; status: string; background: boolean };
    expect(started.status).toBe("running");
    expect(started.background).toBe(true);
    expect(generationRegistry.isRunning(started.generation_id)).toBe(true);

    const awaited = (await capability(generations, "await_generation").impl(
      run,
      {
        generation_id: started.generation_id,
        timeout_seconds: 5
      }
    )) as { status: string; asset_ids: string[]; cost: number | null };
    expect(awaited.status).toBe("completed");
    expect(awaited.asset_ids).toEqual(["asset-1"]);
  });

  it("generate_image without background returns the asset and the generation id", async () => {
    const ctx = contextWithAssets(1);
    const run = ungatedCapabilityRun(ctx);
    const result = (await capability(media, "generate_image").impl(run, {
      provider: "fake",
      model: "m",
      prompt: "a fox"
    })) as {
      generation_id: string;
      asset_id: string;
      asset_uri: string;
      mime_type: string;
    };
    expect(result.asset_id).toBe("asset-1");
    expect(result.asset_uri).toBe("asset://asset-1.png");
    expect(result.mime_type).toBe("image/png");
    await settled();
    const row = await Prediction.find(result.generation_id);
    expect(row?.status).toBe("completed");
    expect(row?.asset_ids).toEqual(["asset-1"]);
    expect(row?.surface).toBe("capability");
  });

  it("cancel_generation aborts a running call and refuses a foreign one", async () => {
    const ctx = contextWithAssets(5_000);
    const run = ungatedCapabilityRun(ctx);
    const started = (await capability(media, "generate_image").impl(run, {
      provider: "fake",
      model: "m",
      prompt: "slow",
      background: true
    })) as { generation_id: string };
    await settled();
    const other = ungatedCapabilityRun(
      new ProcessingContext({ jobId: "j", userId: "u2" })
    );
    const refused = (await capability(generations, "cancel_generation").impl(
      other,
      { generation_id: started.generation_id }
    )) as { cancelled?: boolean };
    expect(refused.cancelled).toBe(false);
    const cancelled = (await capability(generations, "cancel_generation").impl(
      run,
      { generation_id: started.generation_id }
    )) as { status: string; aborted: boolean };
    expect(cancelled).toMatchObject({ status: "cancelled", aborted: true });
    await settled();
    expect((await Prediction.find(started.generation_id))?.status).toBe(
      "cancelled"
    );
  });

  it("requests cancellation for durable work without closing its row", async () => {
    await Prediction.create<Prediction>({
      id: "durable-running",
      user_id: USER,
      provider: "fal",
      model: "m",
      status: "running",
      lifecycle_owner: "durable",
      submission_status: "submitted",
      provider_status: "running",
      output_status: "pending",
      attachment_status: "pending",
      created_at: new Date().toISOString()
    });
    const run = ungatedCapabilityRun(
      new ProcessingContext({ jobId: "j", userId: USER })
    );
    const result = (await capability(generations, "cancel_generation").impl(
      run,
      {
        generation_id: "durable-running"
      }
    )) as Record<string, unknown>;

    expect(result).toMatchObject({
      status: "running",
      cancelled: false,
      cancellation_requested: true
    });
    const row = await Prediction.find("durable-running");
    expect(row?.status).toBe("running");
    expect(row?.cancel_requested_at).toEqual(expect.any(String));
  });

  it("cancel_generation closes a row whose call runs elsewhere", async () => {
    await Prediction.create<Prediction>({
      id: "remote",
      user_id: USER,
      status: "running",
      cost: null,
      created_at: new Date().toISOString()
    });
    const run = ungatedCapabilityRun(
      new ProcessingContext({ jobId: "j", userId: USER })
    );
    const result = (await capability(generations, "cancel_generation").impl(
      run,
      { generation_id: "remote" }
    )) as { status: string; aborted: boolean };
    expect(result).toMatchObject({ status: "cancelled", aborted: false });
    expect((await Prediction.find("remote"))?.status).toBe("cancelled");
  });

  it("reconcile_generation asks the provider now", async () => {
    registerCostReconciler("acme", async () => ({
      cost: 2.5,
      currency: "USD"
    }));
    await Prediction.create<Prediction>({
      id: "r1",
      user_id: USER,
      provider: "acme",
      model: "m",
      status: "completed",
      cost: 1,
      provider_request_id: "req",
      created_at: new Date().toISOString()
    });
    const run = ungatedCapabilityRun(
      new ProcessingContext({ jobId: "j", userId: USER })
    );
    const result = await capability(generations, "reconcile_generation").impl(
      run,
      { generation_id: "r1" }
    );
    expect(result).toMatchObject({
      generation_id: "r1",
      before: 1,
      after: 2.5,
      reconciled: true
    });
  });

  it("every generation capability returns a generation id and accepts background", async () => {
    const ctx = contextWithAssets(1);
    ctx.setModelInterfaces({
      createAsset: async (args) => ({
        id: `asset-${args.contentType.split("/")[0]}`,
        content_type: args.contentType
      })
    });
    Object.assign(ctx, {
      resolveAssetBytes: async () => ({ bytes: PNG, contentType: "image/png" })
    });
    const run = ungatedCapabilityRun(ctx);
    const base = { provider: "fake", model: "m" };
    const cases: Array<[string, Record<string, unknown>, string]> = [
      [
        "edit_image",
        { ...base, prompt: "bluer", input_file: "asset://seed.png" },
        "image"
      ],
      ["generate_video", { ...base, prompt: "a fox running" }, "video"],
      ["animate_image", { ...base, input_file: "asset://seed.png" }, "video"],
      ["generate_music", { ...base, prompt: "calm piano" }, "audio"],
      ["generate_speech", { ...base, text: "hello there" }, "audio"]
    ];
    for (const [name, params, type] of cases) {
      const sync = (await capability(media, name).impl(run, params)) as {
        type: string;
        generation_id?: string;
        asset_id?: string;
        error?: string;
      };
      expect(sync.error, name).toBeUndefined();
      expect(sync.type, name).toBe(type);
      expect(sync.generation_id, name).toBeTruthy();
      expect(sync.asset_id, name).toBe(`asset-${type}`);

      const bg = (await capability(media, name).impl(run, {
        ...params,
        background: true
      })) as {
        status: string;
        generation_id: string;
        background: boolean;
      };
      expect(bg.status, name).toBe("running");
      expect(bg.background, name).toBe(true);
      const awaited = (await capability(generations, "await_generation").impl(
        run,
        {
          generation_id: bg.generation_id,
          timeout_seconds: 5
        }
      )) as { status: string; asset_ids: string[] };
      expect(awaited.status, name).toBe("completed");
      expect(awaited.asset_ids, name).toEqual([`asset-${type}`]);
    }
  });

  it("caps open background generations per run", async () => {
    const ctx = contextWithAssets(2_000);
    const run = ungatedCapabilityRun(ctx);
    const gen = capability(media, "generate_image");
    for (let i = 0; i < 16; i++) {
      await gen.impl(run, {
        provider: "fake",
        model: "m",
        prompt: `p${i}`,
        background: true
      });
    }
    const refused = (await gen.impl(run, {
      provider: "fake",
      model: "m",
      prompt: "one more",
      background: true
    })) as { error?: string };
    expect(refused.error).toContain("16 background generations");
    for (const id of generationRegistry.runningFor(USER))
      generationRegistry.cancel(id, USER);
  });

  it("generate_music resolves 12-char project_id and forwards projectId and directory to createAsset", async () => {
    const projectId = "abcd1234567890abcdef1234567890ab";
    const createdArgs: Array<{ projectId?: string | null; directory?: string | null }> = [];
    const ctx = contextWithAssets(1);
    ctx.setModelInterfaces({
      createAsset: async (args) => {
        createdArgs.push({
          projectId: args.projectId,
          directory: args.directory
        });
        return { id: "asset-music", content_type: args.contentType };
      }
    });
    const run = createCapabilityRun({
      context: ctx,
      gate: UNGATED,
      store: {
        getProject: async ({ id }) =>
          id === projectId || id === projectId.slice(0, 12)
            ? {
                id: projectId,
                name: "Episode 01",
                kind: "video",
                isPersonal: false,
                threadId: null,
                archivedAt: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z"
              }
            : null
      }
    });

    const result = (await capability(media, "generate_music").impl(run, {
      provider: "fake",
      model: "m",
      prompt: "warm analog synth",
      project_id: projectId.slice(0, 12),
      directory: "audio/score"
    })) as { asset_id?: string; error?: string };

    expect(result.error).toBeUndefined();
    expect(result.asset_id).toBe("asset-music");
    expect(createdArgs).toEqual([{ projectId, directory: "audio/score" }]);

    const refused = (await capability(media, "generate_music").impl(run, {
      provider: "fake",
      model: "m",
      prompt: "never billed",
      project_id: "999999999999"
    })) as { error?: string };
    expect(String(refused.error)).toContain("was not found");
    expect(createdArgs).toHaveLength(1);
  });

  it("aborting per-call run.signal cancels in-flight foreground media generations without persisting assets", async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["generate_image", { provider: "fake", model: "m", prompt: "a fox" }],
      [
        "edit_image",
        { provider: "fake", model: "m", input_file: "asset://seed.png", prompt: "snow" }
      ],
      ["generate_video", { provider: "fake", model: "m", prompt: "a fox running" }],
      [
        "animate_image",
        { provider: "fake", model: "m", input_file: "asset://seed.png", prompt: "pan" }
      ],
      [
        "generate_video_from_references",
        {
          provider: "fake",
          model: "m",
          reference_files: ["asset://seed.png"],
          prompt: "walk"
        }
      ],
      ["generate_speech", { provider: "fake", model: "m", text: "hello" }],
      ["generate_music", { provider: "fake", model: "m", prompt: "calm piano" }],
      [
        "segment_image",
        { provider: "fake", model: "m", input_file: "asset://seed.png", prompt: "fox" }
      ]
    ];

    for (const [name, params] of cases) {
      const provider = new SlowImageProvider(5_000);
      const ctx = new ProcessingContext({ jobId: `job-${name}`, userId: USER });
      ctx.registerProvider("fake", provider);
      attachRunCostLedger(ctx, { userId: USER, workflowId: null });
      let createdAssets = 0;
      ctx.setModelInterfaces({
        createAsset: async (args) => {
          createdAssets += 1;
          return { id: `asset-${createdAssets}`, content_type: args.contentType };
        }
      });
      Object.assign(ctx, {
        resolveAssetBytes: async () => ({ bytes: PNG, contentType: "image/png" })
      });
      const controller = new AbortController();
      const run = createCapabilityRun({
        context: ctx,
        gate: UNGATED,
        signal: controller.signal
      });

      const pending = capability(media, name).impl(run, params) as Promise<{
        generation_id?: string;
        error?: string;
      }>;
      setTimeout(() => controller.abort(new Error("call cancelled")), 20);
      const result = await pending;

      expect(provider.startedCapabilities, name).toHaveLength(1);
      expect(String(result.error), name).toContain("call cancelled");
      expect(ctx.signal.aborted, name).toBe(false);
      expect(createdAssets, name).toBe(0);
      if (name !== "segment_image") {
        expect(result.generation_id, name).toBeTruthy();
        await settled();
        const row = await Prediction.find(result.generation_id!);
        expect(row?.status, name).toBe("cancelled");
        expect(row?.asset_ids ?? [], name).toEqual([]);
      }
    }
  });

  it("aborting per-call run.signal does not cancel background: true media generations", async () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ["generate_image", { provider: "fake", model: "m", prompt: "a fox" }],
      [
        "edit_image",
        { provider: "fake", model: "m", input_file: "asset://seed.png", prompt: "snow" }
      ],
      ["generate_video", { provider: "fake", model: "m", prompt: "a fox running" }],
      [
        "animate_image",
        { provider: "fake", model: "m", input_file: "asset://seed.png", prompt: "pan" }
      ],
      [
        "generate_video_from_references",
        {
          provider: "fake",
          model: "m",
          reference_files: ["asset://seed.png"],
          prompt: "walk"
        }
      ],
      ["generate_speech", { provider: "fake", model: "m", text: "hello" }],
      ["generate_music", { provider: "fake", model: "m", prompt: "calm piano" }]
    ];

    for (const [name, params] of cases) {
      const ctx = contextWithAssets(40);
      Object.assign(ctx, {
        resolveAssetBytes: async () => ({ bytes: PNG, contentType: "image/png" })
      });
      const controller = new AbortController();
      const run = createCapabilityRun({
        context: ctx,
        gate: UNGATED,
        signal: controller.signal
      });

      const started = (await capability(media, name).impl(run, {
        ...params,
        background: true
      })) as { generation_id: string; status: string; background: boolean };
      expect(started.status, name).toBe("running");
      expect(started.background, name).toBe(true);

      // Cancel the per-call signal immediately after the background tool call returns.
      controller.abort(new Error("tool call finished"));

      const awaited = (await capability(generations, "await_generation").impl(
        ungatedCapabilityRun(ctx),
        { generation_id: started.generation_id, timeout_seconds: 5 }
      )) as { status: string; asset_ids: string[] };
      expect(awaited.status, name).toBe("completed");
      expect(awaited.asset_ids, name).toEqual(["asset-1"]);
    }
  });
});

/** A provider that keeps a history, as FAL does. */
class HistoryProvider extends BaseProvider {
  constructor() {
    super("fake");
  }
  readonly queries: ProviderGenerationQuery[] = [];
  override async listGenerations(
    query: ProviderGenerationQuery = {}
  ): Promise<ProviderGenerationPage> {
    this.queries.push(query);
    return {
      generations: [
        providerGeneration({
          provider: "fake",
          request_id: "req-1",
          model: "fake/model",
          status: "completed",
          cost: 0.25
        })
      ],
      next_cursor: "page-2",
      note: "costs only"
    };
  }
  override async getGeneration(
    requestId: string
  ): Promise<ProviderGeneration | null> {
    if (requestId !== "req-1") return null;
    return providerGeneration({
      provider: "fake",
      request_id: requestId,
      status: "completed",
      output_urls: ["https://cdn/out.png"]
    });
  }
  async generateMessage(): Promise<Message> {
    throw new Error("not used");
  }
  async *generateMessages(): AsyncGenerator<ProviderStreamItem> {
    throw new Error("not used");
  }
}

describe("provider-side generation capabilities", () => {
  beforeEach(() => {
    initTestDb();
  });

  function runWith(provider: BaseProvider) {
    const ctx = new ProcessingContext({ jobId: "j", userId: USER });
    ctx.registerProvider("fake", provider);
    return ungatedCapabilityRun(ctx);
  }

  it("lists what the provider recorded, passing the filters through", async () => {
    const provider = new HistoryProvider();
    const result = (await capability(
      generations,
      "list_provider_generations"
    ).impl(runWith(provider), {
      provider: "fake",
      model: "fake/model, other/model",
      status: "completed",
      since: "2026-09-01",
      limit: 500,
      cursor: "page-1"
    })) as {
      provider: string;
      generations: ProviderGeneration[];
      next_cursor: string | null;
      note: string | null;
    };
    expect(result.provider).toBe("fake");
    expect(result.generations[0]).toMatchObject({
      request_id: "req-1",
      cost: 0.25
    });
    expect(result.next_cursor).toBe("page-2");
    expect(result.note).toBe("costs only");
    expect(provider.queries[0]).toMatchObject({
      model: ["fake/model", "other/model"],
      status: "completed",
      since: "2026-09-01",
      cursor: "page-1",
      // The provider APIs page at 100; a larger ask is bounded, not forwarded.
      limit: 100
    });
  });

  it("reads one provider generation, and reports an id the provider lacks", async () => {
    const run = runWith(new HistoryProvider());
    const found = (await capability(
      generations,
      "get_provider_generation"
    ).impl(run, {
      provider: "fake",
      request_id: "req-1"
    })) as ProviderGeneration;
    expect(found.output_urls).toEqual(["https://cdn/out.png"]);

    const missing = (await capability(
      generations,
      "get_provider_generation"
    ).impl(run, { provider: "fake", request_id: "req-9" })) as {
      error: string;
    };
    expect(missing.error).toContain("no request req-9");
  });

  it("says a provider keeps no history instead of failing the call", async () => {
    const run = runWith(new SlowImageProvider(1));
    const listed = (await capability(
      generations,
      "list_provider_generations"
    ).impl(run, { provider: "fake" })) as { error: string };
    expect(listed.error).toContain("no listable generation history");

    const got = (await capability(generations, "get_provider_generation").impl(
      run,
      { provider: "fake", request_id: "req-1" }
    )) as { error: string };
    expect(got.error).toContain("cannot be asked about a single generation");
  });

  it("names an unavailable provider rather than throwing", async () => {
    const run = ungatedCapabilityRun(
      new ProcessingContext({ jobId: "j", userId: USER })
    );
    const result = (await capability(
      generations,
      "list_provider_generations"
    ).impl(run, { provider: "not_a_provider" })) as { error: string };
    expect(result.error).toContain("not_a_provider");
    expect(result.error).toContain("not available");
  });
});
