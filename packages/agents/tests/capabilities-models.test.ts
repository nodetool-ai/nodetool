/**
 * The `models` capability module: registry hygiene, classification parity with
 * the map the gate reads today, identity parity with the deprecated tool
 * classes, and one behavioral round trip per capability through the adapter.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BaseProvider,
  ComfyCloudProvider,
  ComfyRouterClient,
  clearProviderCredit,
  creditAccountFor,
  markProviderCreditExhausted
} from "@nodetool-ai/runtime";
import type {
  AudioToAudioModel,
  ImageModel,
  LanguageModel,
  MusicModel,
  ProcessingContext,
  ProviderId,
  TTSModel,
  VideoModel
} from "@nodetool-ai/runtime";
import { toolFromCapability } from "../src/capabilities/adapters.js";
import { UNGATED, createCapabilityRun } from "../src/capabilities/invoke.js";
import {
  capabilityCategoryFor,
  capabilityModuleDrift,
  loadCapabilityModule
} from "../src/capabilities/registry.js";
import {
  MODEL_CAPABILITIES,
  findModel,
  listModels,
  listProviderModels,
  listProviders
} from "../src/capabilities/models.js";
import { PROVIDER_CAPABILITY_TOOLS } from "../src/capabilities/models.specs.js";
import { capabilitySpec } from "../src/capabilities/metadata.js";
import type { CapabilityExport } from "../src/capabilities/types.js";
import { toolForCapabilityName } from "../src/capabilities/lazy-tool.js";
import { Tool } from "../src/tools/base-tool.js";

const ctx = { userId: "u1" } as ProcessingContext;

class FakeImageProvider extends BaseProvider {
  constructor(
    id: ProviderId,
    private readonly models: ImageModel[]
  ) {
    super(id);
  }
  protected override declaredCapabilities() {
    return ["text_to_image", "image_to_image"] as const;
  }
  override async getAvailableImageModels(): Promise<ImageModel[]> {
    return this.models;
  }
}

class FakeVideoProvider extends BaseProvider {
  constructor(
    id: ProviderId,
    private readonly models: VideoModel[]
  ) {
    super(id);
  }
  protected override declaredCapabilities() {
    return ["text_to_video", "image_to_video"] as const;
  }
  override async getAvailableVideoModels(): Promise<VideoModel[]> {
    return this.models;
  }
}

class FakeLanguageProvider extends BaseProvider {
  constructor(
    id: ProviderId,
    private readonly models: LanguageModel[]
  ) {
    super(id);
  }
  override async getAvailableLanguageModels(): Promise<LanguageModel[]> {
    return this.models;
  }
}

class FakeMusicProvider extends BaseProvider {
  constructor(
    id: ProviderId,
    private readonly models: MusicModel[]
  ) {
    super(id);
  }
  protected override declaredCapabilities() {
    return ["text_to_music"] as const;
  }
  override async getAvailableMusicModels(): Promise<MusicModel[]> {
    return this.models;
  }
}

class FakeAudioToAudioProvider extends BaseProvider {
  constructor(
    id: ProviderId,
    private readonly models: AudioToAudioModel[]
  ) {
    super(id);
  }
  protected override declaredCapabilities() {
    return ["audio_to_audio"] as const;
  }
  override async getAvailableAudioToAudioModels(): Promise<
    AudioToAudioModel[]
  > {
    return this.models;
  }
}

class FakeTTSProvider extends BaseProvider {
  constructor(
    id: ProviderId,
    private readonly models: TTSModel[]
  ) {
    super(id);
  }
  protected override declaredCapabilities() {
    return ["text_to_speech"] as const;
  }
  override async getAvailableTTSModels(): Promise<TTSModel[]> {
    return this.models;
  }
}

function asTool(
  entry: CapabilityExport,
  providers: Record<string, BaseProvider> = {}
): Tool {
  return toolFromCapability(entry.spec, entry.impl, (context) =>
    createCapabilityRun({ context, gate: UNGATED, providers })
  );
}

describe("models capability module", () => {
  it("registers without drift", async () => {
    expect(await capabilityModuleDrift()).toEqual([]);
    const mod = await loadCapabilityModule("models");
    expect(mod.module).toBe("models");
    expect(mod.exports.map((e) => e.spec.name)).toEqual([
      "find_model",
      "list_models",
      "list_provider_models",
      "list_providers"
    ]);
  });

  it("classes every export the way the permission map does", () => {
    for (const entry of MODEL_CAPABILITIES) {
      expect(entry.spec.category).toBe(capabilityCategoryFor(entry.spec.name));
    }
  });
});

describe("wire identity: a Tool built from the spec", () => {
  const pairs: [CapabilityExport, Tool][] = [
    [findModel, toolForCapabilityName("find_model")],
    [listModels, toolForCapabilityName("list_models")],
    [listProviderModels, toolForCapabilityName("list_provider_models")],
    [listProviders, toolForCapabilityName("list_providers")]
  ];

  it.each(
    pairs.map(([entry, tool]): [string, CapabilityExport, Tool] => [
      entry.spec.name,
      entry,
      tool
    ])
  )("%s keeps its name, description and schema", (name, entry, tool) => {
    expect(tool.name).toBe(name);
    expect(tool.description).toBe(entry.spec.description);
    expect(tool.inputSchema).toEqual(entry.spec.inputSchema);
  });
});

describe("find_model through the adapter", () => {
  /**
   * `results[0].ref` reads as if `results` and `ref` were alternatives, and
   * agents wrote `find_model(...).ref`. `undefined` is not an error, so it
   * went into a node's model property and surfaced much later as "Property
   * model requires a language_model to be selected" — on a graph whose model
   * line looked right. The obvious read is the correct one now.
   */
  it("answers the best model's ref at the top level", async () => {
    const openai = new FakeImageProvider("openai" as ProviderId, [
      { id: "dall-e-3", name: "DALL·E 3", provider: "openai" } as ImageModel
    ]);
    const tool = asTool(findModel, { openai });
    const result = (await tool.process(ctx, {
      capability: "text_to_image"
    })) as { ref?: unknown; results: { ref: unknown }[] };
    expect(result.ref).toBeDefined();
    expect(result.ref).toEqual(result.results[0].ref);
  });

  it("omits the top-level ref when nothing matched", async () => {
    const tool = asTool(findModel, {});
    const result = (await tool.process(ctx, {
      capability: "text_to_image"
    })) as { ref?: unknown; results: unknown[] };
    expect(result.results).toEqual([]);
    expect(result.ref).toBeUndefined();
  });

  it("ranks a model hint above a recommended default", async () => {
    const openai = new FakeImageProvider("openai" as ProviderId, [
      { id: "dall-e-3", name: "DALL·E 3", provider: "openai" } as ImageModel,
      { id: "gpt-image-1", name: "GPT Image", provider: "openai" } as ImageModel
    ]);
    const tool = asTool(findModel, { openai });
    const result = (await tool.process(ctx, {
      capability: "text_to_image",
      model_hint: ["gpt-image-1"]
    })) as { total: number; results: { model_id: string }[] };
    expect(result.total).toBe(2);
    expect(result.results[0].model_id).toBe("gpt-image-1");
  });

  it("finds a model by name across the punctuation its id uses", async () => {
    // The session this fixes lost four rounds here: the model was configured
    // the whole time and every search answered with something else.
    const providers = {
      openai: new FakeImageProvider("openai" as ProviderId, [
        {
          id: "gpt-image-2",
          name: "GPT Image 2",
          provider: "openai"
        } as ImageModel
      ]),
      huggingface: new FakeImageProvider("huggingface" as ProviderId, [
        {
          id: "black-forest-labs/FLUX.1-schnell",
          name: "FLUX.1 Schnell",
          provider: "huggingface"
        } as ImageModel,
        {
          id: "black-forest-labs/FLUX.1-dev",
          name: "FLUX.1 Dev",
          provider: "huggingface"
        } as ImageModel
      ])
    };
    const tool = asTool(findModel, providers);

    const byQuery = (await tool.process(ctx, {
      capability: "text_to_image",
      query: "flux schnell"
    })) as {
      total: number;
      query_matched: boolean;
      results: { model_id: string }[];
    };
    expect(byQuery.query_matched).toBe(true);
    expect(byQuery.total).toBe(1);
    expect(byQuery.results[0].model_id).toBe(
      "black-forest-labs/FLUX.1-schnell"
    );

    // A model name typed into `task` used to filter everything out.
    const byTask = (await tool.process(ctx, {
      capability: "text_to_image",
      task: "flux schnell"
    })) as { total: number; note: string; results: { model_id: string }[] };
    expect(byTask.results[0].model_id).toBe("black-forest-labs/FLUX.1-schnell");
    expect(byTask.note).toMatch(/searched model names/);

    // A fragment of an id is enough for model_hint.
    const byHint = (await tool.process(ctx, {
      capability: "text_to_image",
      model_hint: ["FLUX.1-dev"]
    })) as { results: { model_id: string }[] };
    expect(byHint.results[0].model_id).toBe("black-forest-labs/FLUX.1-dev");
  });

  it("does not offer an image-to-video model for text_to_video", async () => {
    // A live session picked `.../image-to-video` for a text-to-video call and
    // the provider answered 422. One video list serves both directions, so the
    // capability has to filter it.
    const fal = new FakeVideoProvider("fal_ai" as ProviderId, [
      {
        id: "alibaba/happy-horse/image-to-video",
        name: "Happy Horse Image To Video",
        provider: "fal_ai",
        supportedTasks: ["image_to_video"]
      } as VideoModel,
      {
        id: "alibaba/happy-horse/text-to-video",
        name: "Happy Horse Text To Video",
        provider: "fal_ai",
        supportedTasks: ["text_to_video"]
      } as VideoModel
    ]);
    const tool = asTool(findModel, { fal_ai: fal });

    const t2v = (await tool.process(ctx, {
      capability: "text_to_video"
    })) as { total: number; results: { model_id: string }[] };
    expect(t2v.results.map((r) => r.model_id)).toEqual([
      "alibaba/happy-horse/text-to-video"
    ]);

    // The query used to pull the wrong direction back in: "fast" (or any word
    // both ids carry) matched the image-to-video endpoint first.
    const queried = (await tool.process(ctx, {
      capability: "text_to_video",
      query: "happy horse"
    })) as { results: { model_id: string }[] };
    expect(queried.results.map((r) => r.model_id)).toEqual([
      "alibaba/happy-horse/text-to-video"
    ]);

    const i2v = (await tool.process(ctx, {
      capability: "image_to_video"
    })) as { results: { model_id: string }[] };
    expect(i2v.results.map((r) => r.model_id)).toEqual([
      "alibaba/happy-horse/image-to-video"
    ]);
  });

  it("says so when every video model declares another direction", async () => {
    const tool = asTool(findModel, {
      fal_ai: new FakeVideoProvider("fal_ai" as ProviderId, [
        {
          id: "topaz/upscale",
          name: "Topaz Upscale",
          provider: "fal_ai",
          supportedTasks: ["video_to_video"]
        } as VideoModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_video"
    })) as { total: number; note: string };
    expect(result.total).toBe(0);
    expect(result.note).toMatch(/none declares text_to_video/);
  });

  it("finds Comfy first-last-frame templates by name and says which take an end frame", async () => {
    // The Router listing is offline here, so the whole catalog is offered and
    // no request leaves the test.
    class OfflineComfy extends ComfyCloudProvider {
      constructor() {
        super({ COMFY_API_KEY: "test-key" });
      }
      protected override createRouter(): ComfyRouterClient {
        return new ComfyRouterClient({
          apiKey: "test-key",
          baseUrl: "https://router.test",
          fetch: (async () => {
            throw new Error("offline");
          }) as typeof fetch
        });
      }
    }
    const tool = asTool(findModel, {
      comfy_cloud: new OfflineComfy(),
      fal_ai: new FakeVideoProvider("fal_ai" as ProviderId, [
        {
          id: "fal-ai/wan-flf2v",
          name: "Wan FLF2V",
          provider: "fal_ai",
          supportedTasks: ["image_to_video"]
        } as VideoModel
      ])
    });

    const found = (await tool.process(ctx, {
      capability: "image_to_video",
      provider_hint: "comfy_cloud",
      query: "flf2v",
      limit: 20
    })) as {
      results: { provider: string; model_id: string; end_frame?: string }[];
    };
    const comfy = found.results.filter((r) => r.provider === "comfy_cloud");
    expect(comfy.map((r) => r.model_id)).toContain(
      "comfyui-gpu/video_wan2_2_14B_flf2v"
    );
    expect(
      comfy.find((r) => r.model_id === "comfyui-gpu/video_wan2_2_14B_flf2v")
        ?.end_frame
    ).toBe("required");
    for (const result of found.results) {
      expect(["required", "optional", "none", "unknown"]).toContain(
        result.end_frame
      );
    }

    const startOnly = (await tool.process(ctx, {
      capability: "image_to_video",
      provider_hint: "comfy_cloud",
      query: "wan 2.1 image to video"
    })) as { results: { model_id: string; end_frame?: string }[] };
    expect(
      startOnly.results.find(
        (r) => r.model_id === "comfyui-gpu/image_to_video_wan"
      )?.end_frame
    ).toBe("none");

    const t2v = (await tool.process(ctx, {
      capability: "text_to_video",
      provider_hint: "comfy_cloud"
    })) as { results: Record<string, unknown>[] };
    expect(t2v.results.length).toBeGreaterThan(0);
    for (const result of t2v.results) {
      expect(result).not.toHaveProperty("end_frame");
    }
  });

  it("keeps a model that declares no tasks at all", async () => {
    const tool = asTool(findModel, {
      fal_ai: new FakeVideoProvider("fal_ai" as ProviderId, [
        { id: "some/clip", name: "Some Clip", provider: "fal_ai" } as VideoModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_video"
    })) as { total: number };
    expect(result.total).toBe(1);
  });

  it("reports each row's id under both names", async () => {
    // The ref nested in every result calls it `id`, so a caller reading the
    // rows next to the refs reaches for `id`. A live session printed a whole
    // catalog as `fal_ai/undefined` twice and concluded the install had none.
    const tool = asTool(findModel, {
      openai: new FakeImageProvider("openai" as ProviderId, [
        { id: "gpt-image-2", name: "GPT Image 2", provider: "openai" } as ImageModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_image"
    })) as { results: { id: string; model_id: string }[] };
    expect(result.results[0].id).toBe("gpt-image-2");
    expect(result.results[0].model_id).toBe("gpt-image-2");
  });

  it("hands back a music_model ref for text_to_music", async () => {
    // A `music_model` property refuses a `tts_model` ref, and the graph
    // validator then checks the id against the TTS catalog and reports a real
    // music model as one the provider does not offer. A live session lost
    // three rounds to that, retrying the same model under three ids.
    const tool = asTool(findModel, {
      fal_ai: new FakeMusicProvider("fal_ai" as ProviderId, [
        {
          id: "beatoven/music-generation",
          name: "Beatoven Music Generation",
          provider: "fal_ai"
        } as MusicModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_music"
    })) as { results: { ref: { type: string; id: string } }[] };
    expect(result.results[0].ref.type).toBe("music_model");
    expect(result.results[0].ref.id).toBe("beatoven/music-generation");
  });

  it("hands back an audio_to_audio_model ref for audio_to_audio", async () => {
    // Same rule the music case above pins, for the transform family: an
    // `audio_to_audio_model` property refuses a `music_model` ref, and the
    // graph validator then checks the id against the music catalog and calls
    // a real voice changer one the provider does not offer.
    const tool = asTool(findModel, {
      fal_ai: new FakeAudioToAudioProvider("fal_ai" as ProviderId, [
        {
          id: "fal-ai/elevenlabs/voice-changer",
          name: "ElevenLabs Voice Changer",
          provider: "fal_ai"
        } as AudioToAudioModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "audio_to_audio"
    })) as { results: { ref: { type: string; id: string } }[] };
    expect(result.results[0].ref.type).toBe("audio_to_audio_model");
    expect(result.results[0].ref.id).toBe("fal-ai/elevenlabs/voice-changer");
  });

  it("does not score a music search on a speech leaderboard", async () => {
    // The rankings artifact has no text_to_music task at all, so a candidate
    // ranked for text_to_speech used to take the whole rank bonus in a music
    // search: ElevenLabs' dialogue model (rank 13 of 100 for speech) came
    // back as the best music model this install had.
    const tool = asTool(findModel, {
      fal_ai: new FakeMusicProvider("fal_ai" as ProviderId, [
        {
          id: "fal-ai/elevenlabs/text-to-dialogue/eleven-v3",
          name: "Eleven Labs Text To Dialogue V3",
          provider: "fal_ai"
        } as MusicModel,
        {
          id: "beatoven/music-generation",
          name: "Beatoven Music Generation",
          provider: "fal_ai"
        } as MusicModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_music"
    })) as { results: { model_id: string; ranked_task?: string }[] };
    expect(result.results.some((r) => r.ranked_task === "text_to_speech")).toBe(
      false
    );
    expect(result.results[0].model_id).not.toBe(
      "fal-ai/elevenlabs/text-to-dialogue/eleven-v3"
    );
  });

  it("reads the speech leaderboard for a speech search", async () => {
    // The other half of the same rule: with no task from the caller, the
    // capability's own task is the one the leaderboard is read for.
    const tool = asTool(findModel, {
      fal_ai: new FakeTTSProvider("fal_ai" as ProviderId, [
        {
          id: "fal-ai/gemini-3.1-flash-tts",
          name: "Gemini 3.1 Flash TTS",
          provider: "fal_ai"
        } as TTSModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_speech"
    })) as { results: { ranked_task?: string; ref: { type: string } }[] };
    expect(result.results[0].ranked_task).toBe("text_to_speech");
    expect(result.results[0].ref.type).toBe("tts_model");
  });

  it("reports a missed search instead of ranking an unrelated model first", async () => {
    const tool = asTool(findModel, {
      openai: new FakeImageProvider("openai" as ProviderId, [
        {
          id: "gpt-image-2",
          name: "GPT Image 2",
          provider: "openai"
        } as ImageModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_image",
      query: "flux schnell"
    })) as { total: number; query_matched: boolean; note: string };
    expect(result.query_matched).toBe(false);
    expect(result.total).toBe(1);
    expect(result.note).toMatch(/No model name matched/);
  });

  it("does not rank a remote provider as if its models were downloaded", async () => {
    // `huggingface` is the HF Inference API. Counting it as local gave every
    // HF model a +30 bonus and put FLUX.1-schnell ahead of the fal_ai copy
    // that could actually run.
    const tool = asTool(findModel, {
      fal_ai: new FakeImageProvider("fal_ai" as ProviderId, [
        {
          id: "fal-ai/flux/schnell",
          name: "Flux Schnell",
          provider: "fal_ai"
        } as ImageModel
      ]),
      huggingface: new FakeImageProvider("huggingface" as ProviderId, [
        {
          id: "black-forest-labs/FLUX.1-schnell",
          name: "FLUX.1 Schnell",
          provider: "huggingface"
        } as ImageModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_image",
      query: "flux schnell"
    })) as { results: { provider: string; downloaded: boolean }[] };
    expect(result.results.map((r) => r.downloaded)).toEqual([false, false]);
    expect(result.results[0].provider).toBe("fal_ai");
  });

  it("skips a provider that cannot run here, and says which", async () => {
    // A configured provider whose optional SDK was never installed. The old
    // ranking offered it first and the failure surfaced on the paid call.
    class BrokenImageProvider extends FakeImageProvider {
      override async unavailableReason(): Promise<string | null> {
        return "@huggingface/inference is required for HuggingFaceProvider.";
      }
    }
    const tool = asTool(findModel, {
      fal_ai: new FakeImageProvider("fal_ai" as ProviderId, [
        {
          id: "fal-ai/flux/schnell",
          name: "Flux Schnell",
          provider: "fal_ai"
        } as ImageModel
      ]),
      huggingface: new BrokenImageProvider("huggingface" as ProviderId, [
        {
          id: "black-forest-labs/FLUX.1-schnell",
          name: "FLUX.1 Schnell",
          provider: "huggingface"
        } as ImageModel
      ])
    });
    const result = (await tool.process(ctx, {
      capability: "text_to_image",
      query: "flux schnell"
    })) as {
      total: number;
      note: string;
      results: { provider: string }[];
    };
    expect(result.results.map((r) => r.provider)).toEqual(["fal_ai"]);
    expect(result.note).toMatch(/huggingface .*@huggingface\/inference/);
  });

  it("skips a provider whose account is out of credit, and says why", async () => {
    const empty = new FakeImageProvider("kie" as ProviderId, [
      { id: "flux-kontext", name: "Flux Kontext", provider: "kie" } as ImageModel
    ]);
    const account = creditAccountFor("kie", "find-model-empty-key");
    empty.bindCreditAccount(account);
    markProviderCreditExhausted(account.key, "kie");
    const tool = asTool(findModel, {
      fal_ai: new FakeImageProvider("fal_ai" as ProviderId, [
        { id: "fal-ai/flux/schnell", name: "Flux Schnell", provider: "fal_ai" } as ImageModel
      ]),
      kie: empty
    });
    try {
      const result = (await tool.process(ctx, {
        capability: "text_to_image",
        query: "flux"
      })) as { note: string; results: { provider: string }[] };
      expect(result.results.map((r) => r.provider)).toEqual(["fal_ai"]);
      expect(result.note).toMatch(/kie .*lack of credit/);
    } finally {
      clearProviderCredit(account.key);
    }
  });

  it("says so when the run carries no providers", async () => {
    const result = (await asTool(findModel).process(ctx, {
      capability: "text_to_image"
    })) as { note: string; results: unknown[] };
    expect(result.results).toEqual([]);
    expect(result.note).toMatch(/No providers configured/);
  });

  it("reads the providers map at call time", async () => {
    // The MCP mount passes an empty map by reference and fills it lazily.
    const providers: Record<string, BaseProvider> = {};
    const tool = asTool(findModel, providers);
    providers["openai"] = new FakeImageProvider("openai" as ProviderId, [
      { id: "dall-e-3", name: "DALL·E 3", provider: "openai" } as ImageModel
    ]);
    const result = (await tool.process(ctx, {
      capability: "text_to_image"
    })) as { total: number };
    expect(result.total).toBe(1);
  });
});

describe("find_model: a provider_hint it cannot honour", () => {
  const fal = () =>
    new FakeImageProvider("fal_ai" as ProviderId, [
      { id: "flux-1", name: "Flux 1", provider: "fal_ai" } as ImageModel
    ]);

  it("says the hinted provider is not configured instead of answering silently", async () => {
    const tool = asTool(findModel, { fal_ai: fal() });
    const result = (await tool.process(ctx, {
      capability: "text_to_image",
      provider_hint: "codex"
    })) as {
      results: { provider: string }[];
      provider_hint_matched?: boolean;
      note?: string;
    };
    expect(result.results[0].provider).toBe("fal_ai");
    expect(result.provider_hint_matched).toBe(false);
    expect(result.note).toMatch(
      /^provider_hint 'codex' is not configured here \(configured: fal_ai\)/
    );
  });

  it("says when the hinted provider does not offer the capability", async () => {
    const anthropic = new FakeLanguageProvider("anthropic" as ProviderId, [
      { id: "claude", name: "Claude", provider: "anthropic" } as LanguageModel
    ]);
    const tool = asTool(findModel, { fal_ai: fal(), anthropic });
    const result = (await tool.process(ctx, {
      capability: "text_to_image",
      provider_hint: "anthropic"
    })) as { provider_hint_matched?: boolean; note?: string };
    expect(result.provider_hint_matched).toBe(false);
    expect(result.note).toMatch(/'anthropic' does not offer text_to_image/);
  });

  it("reads `provider` as the hint", async () => {
    const openai = new FakeImageProvider("openai" as ProviderId, [
      { id: "gpt-image-1", name: "GPT Image 1", provider: "openai" } as ImageModel
    ]);
    const tool = asTool(findModel, { openai, fal_ai: fal() });
    const result = (await tool.process(ctx, {
      capability: "text_to_image",
      provider: "fal_ai"
    })) as { results: { provider: string }[]; provider_hint_matched?: boolean };
    expect(result.results[0].provider).toBe("fal_ai");
    expect(result.provider_hint_matched).toBe(true);
  });

  it("omits provider_hint_matched when no hint was given", async () => {
    const tool = asTool(findModel, { fal_ai: fal() });
    const result = (await tool.process(ctx, {
      capability: "text_to_image"
    })) as Record<string, unknown>;
    expect(result).not.toHaveProperty("provider_hint_matched");
  });

  it("rejects an argument it does not read", async () => {
    const tool = asTool(findModel, { fal_ai: fal() });
    const result = (await tool.process(ctx, {
      capability: "text_to_image",
      vendor: "codex"
    })) as { error?: string; total: number };
    expect(result.total).toBe(0);
    expect(result.error).toMatch(/find_model has no argument 'vendor'/);
  });
});

describe("list_models through the adapter", () => {
  it("lists every configured provider's models, sorted", async () => {
    const tool = asTool(listModels, {
      openai: new FakeLanguageProvider("openai" as ProviderId, [
        { id: "gpt-5", name: "GPT-5", provider: "openai" } as LanguageModel
      ]),
      ollama: new FakeLanguageProvider("ollama" as ProviderId, [
        { id: "qwen3", name: "Qwen 3", provider: "ollama" } as LanguageModel
      ])
    });
    const result = (await tool.process(ctx, { model_type: "language" })) as {
      total: number;
      results: { provider: string; id: string; downloaded: boolean }[];
    };
    expect(result.total).toBe(2);
    expect(result.results.map((r) => r.provider)).toEqual(["ollama", "openai"]);
    // Rows carry the id under both names — see find_model's `id` alias.
    expect(result.results.map((r) => r.id)).toEqual(["qwen3", "gpt-5"]);
    // ollama runs locally, so its models report as downloaded.
    expect(result.results[0].downloaded).toBe(true);
  });

  it("drops a provider that cannot run here from the listing", async () => {
    class BrokenLanguageProvider extends FakeLanguageProvider {
      override async unavailableReason(): Promise<string | null> {
        return "missing SDK";
      }
    }
    const result = (await asTool(listModels, {
      openai: new FakeLanguageProvider("openai" as ProviderId, [
        { id: "gpt-5", name: "GPT-5", provider: "openai" } as LanguageModel
      ]),
      huggingface: new BrokenLanguageProvider("huggingface" as ProviderId, [
        { id: "hf-1", name: "HF One", provider: "huggingface" } as LanguageModel
      ])
    }).process(ctx, { model_type: "language" })) as {
      total: number;
      note: string;
      results: { provider: string }[];
    };
    expect(result.results.map((r) => r.provider)).toEqual(["openai"]);
    expect(result.note).toMatch(/huggingface \(missing SDK\)/);
  });

  it("rejects an unknown model type", async () => {
    const result = (await asTool(listModels).process(ctx, {
      model_type: "hologram"
    })) as { error: string };
    expect(result.error).toMatch(/model_type must be one of/);
  });
});

describe("voices of text_to_speech models", () => {
  const voices = Array.from({ length: 25 }, (_, i) => `voice-${i + 1}`);
  const providers = () => ({
    openai: new FakeTTSProvider("openai" as ProviderId, [
      { id: "tts-many", name: "Many voices", provider: "openai", voices } as TTSModel,
      { id: "tts-few", name: "Few voices", provider: "openai", voices: ["alloy", "echo"] } as TTSModel,
      { id: "tts-none", name: "No voices", provider: "openai" } as TTSModel
    ])
  });

  it("find_model answers each speech model's first 20 voices and says how to list all", async () => {
    const result = (await asTool(findModel, providers()).process(ctx, {
      capability: "text_to_speech",
      limit: 10
    })) as {
      results: { model_id: string; voices?: string[]; voices_total?: number }[];
      note?: string;
    };
    const byId = Object.fromEntries(result.results.map((row) => [row.model_id, row]));
    expect(byId["tts-many"]?.voices).toEqual(voices.slice(0, 20));
    expect(byId["tts-many"]?.voices_total).toBe(25);
    expect(byId["tts-few"]?.voices).toEqual(["alloy", "echo"]);
    expect(byId["tts-few"]).not.toHaveProperty("voices_total");
    expect(byId["tts-none"]).not.toHaveProperty("voices");
    expect(result.note).toContain('list_models({model_type: "tts", provider: "openai"})');
  });

  it("list_models answers every voice of a speech model", async () => {
    const result = (await asTool(listModels, providers()).process(ctx, {
      model_type: "tts"
    })) as { results: { model_id: string; voices?: string[] }[] };
    const byId = Object.fromEntries(result.results.map((row) => [row.model_id, row]));
    expect(byId["tts-many"]?.voices).toEqual(voices);
    expect(byId["tts-none"]).not.toHaveProperty("voices");
  });
});

describe("the fake test provider", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const providers = () => ({
    fake: new FakeImageProvider("fake" as ProviderId, [
      { id: "fake-image", name: "Fake image", provider: "fake" } as ImageModel
    ]),
    openai: new FakeImageProvider("openai" as ProviderId, [
      { id: "dall-e-3", name: "DALL·E 3", provider: "openai" } as ImageModel
    ])
  });

  /** A process that is not a test run and did not ask for the fake provider. */
  function outsideTests(): void {
    vi.stubEnv("VITEST", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NODETOOL_ENABLE_FAKE_PROVIDER", "");
    vi.stubEnv("NODETOOL_FAKE_PROVIDERS", "");
  }

  it("is not listed by list_providers, find_model or list_models outside tests", async () => {
    outsideTests();
    const listed = (await asTool(listProviders, providers()).process(ctx, {})) as {
      providers: { id: string }[];
    };
    expect(listed.providers.map((p) => p.id)).toEqual(["openai"]);

    const models = (await asTool(listModels, providers()).process(ctx, {})) as {
      results: { provider: string }[];
    };
    expect(models.results.map((row) => row.provider)).toEqual(["openai"]);

    // An explicit request for the fake provider still never gets a paid one.
    const found = (await asTool(findModel, providers()).process(ctx, {
      capability: "text_to_image",
      provider_hint: "fake"
    })) as { results: unknown[]; note?: string };
    expect(found.results).toEqual([]);
    expect(found.note).toContain("fake");
  });

  it("is listed in a server that runs on fakes on purpose", async () => {
    outsideTests();
    vi.stubEnv("NODETOOL_ENABLE_FAKE_PROVIDER", "1");
    const listed = (await asTool(listProviders, providers()).process(ctx, {})) as {
      providers: { id: string }[];
    };
    expect(listed.providers.map((p) => p.id)).toEqual(["fake", "openai"]);
  });

  it("is listed in a test process", async () => {
    const found = (await asTool(findModel, providers()).process(ctx, {
      capability: "text_to_image",
      provider_hint: "fake"
    })) as { results: { model_id: string }[] };
    expect(found.results.map((row) => row.model_id)).toEqual(["fake-image"]);
  });
});

describe("list_provider_models through the adapter", () => {
  it("returns the provider's language models", async () => {
    const tool = asTool(listProviderModels, {
      openai: new FakeLanguageProvider("openai" as ProviderId, [
        { id: "gpt-5", name: "GPT-5", provider: "openai" } as LanguageModel
      ])
    });
    expect(await tool.process(ctx, { provider: "openai" })).toEqual({
      success: true,
      provider: "openai",
      models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }]
    });
  });

  it("names an unconfigured provider", async () => {
    expect(
      await asTool(listProviderModels).process(ctx, { provider: "nope" })
    ).toEqual({ success: false, error: "Unknown provider: nope" });
  });
});

describe("list_providers through the adapter", () => {
  it("names each provider's capabilities and the tool that runs each", async () => {
    const result = (await asTool(listProviders, {
      openai: new FakeLanguageProvider("openai" as ProviderId, []),
      fal_ai: new FakeImageProvider("fal_ai" as ProviderId, []),
      ollama: new FakeLanguageProvider("ollama" as ProviderId, [])
    }).process(ctx, {})) as {
      total: number;
      providers: {
        id: string;
        local: boolean;
        available: boolean;
        capabilities: string[];
        tools: Record<string, string>;
      }[];
    };
    expect(result.total).toBe(3);
    expect(result.providers.map((p) => p.id)).toEqual([
      "fal_ai",
      "ollama",
      "openai"
    ]);
    const fal = result.providers[0];
    expect(fal.capabilities).toEqual(
      expect.arrayContaining(["generate_message", "text_to_image", "image_to_image"])
    );
    expect(fal.tools).toEqual({
      generate_message: "generate_text",
      text_to_image: "generate_image",
      image_to_image: "edit_image"
    });
    expect(fal.available).toBe(true);
    expect(result.providers[1].local).toBe(true);
    expect(result.providers[2].local).toBe(false);
  });

  it("filters by capability", async () => {
    const result = (await asTool(listProviders, {
      openai: new FakeLanguageProvider("openai" as ProviderId, []),
      fal_ai: new FakeImageProvider("fal_ai" as ProviderId, [])
    }).process(ctx, { capability: "text_to_image" })) as {
      providers: { id: string }[];
    };
    expect(result.providers.map((p) => p.id)).toEqual(["fal_ai"]);
  });

  it("keeps a provider that cannot run here, with the reason", async () => {
    class BrokenLanguageProvider extends FakeLanguageProvider {
      override async unavailableReason(): Promise<string | null> {
        return "missing SDK";
      }
    }
    const result = (await asTool(listProviders, {
      huggingface: new BrokenLanguageProvider("huggingface" as ProviderId, [])
    }).process(ctx, {})) as {
      providers: { available: boolean; unavailable_reason?: string }[];
    };
    expect(result.providers[0]).toMatchObject({
      available: false,
      unavailable_reason: "missing SDK"
    });
  });

  it("reports remaining credit and marks an empty account unavailable", async () => {
    const funded = new FakeImageProvider("meshy" as ProviderId, []);
    funded.bindCreditAccount(
      creditAccountFor("meshy", "list-providers-key", {
        fetchImpl: (async () =>
          new Response(JSON.stringify({ balance: 120 }), { status: 200 })) as typeof fetch
      })
    );
    const empty = new FakeLanguageProvider("openai" as ProviderId, []);
    const emptyAccount = creditAccountFor("openai", "list-providers-empty");
    empty.bindCreditAccount(emptyAccount);
    markProviderCreditExhausted(emptyAccount.key, "openai");
    try {
      const result = (await asTool(listProviders, {
        meshy: funded,
        openai: empty,
        ollama: new FakeLanguageProvider("ollama" as ProviderId, [])
      }).process(ctx, {})) as {
        providers: {
          id: string;
          available: boolean;
          credit?: { state: string; remaining?: number; unit?: string };
        }[];
      };
      const byId = Object.fromEntries(result.providers.map((p) => [p.id, p]));
      expect(byId.meshy).toMatchObject({
        available: true,
        credit: { state: "available", remaining: 120, unit: "credits" }
      });
      expect(byId.openai).toMatchObject({
        available: false,
        credit: { state: "exhausted" }
      });
      expect(byId.ollama.credit).toBeUndefined();
    } finally {
      clearProviderCredit();
    }
  });

  it("says when nothing is configured", async () => {
    const result = (await asTool(listProviders).process(ctx, {})) as {
      total: number;
      note: string;
    };
    expect(result.total).toBe(0);
    expect(result.note).toMatch(/No providers are configured/);
  });

  it("maps every capability to a registered tool", () => {
    for (const tool of Object.values(PROVIDER_CAPABILITY_TOOLS)) {
      expect(capabilitySpec(tool)?.name).toBe(tool);
    }
  });
});
