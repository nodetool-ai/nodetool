import { describe, expect, it, vi } from "vitest";

// The real transcription step runs unless a test scripts an answer.
vi.mock("@nodetool-ai/runtime/speech-audio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/runtime/speech-audio")>();
  return { ...actual, transcribeSpeech: vi.fn(actual.transcribeSpeech) };
});

import { transcribeSpeech } from "@nodetool-ai/runtime/speech-audio";
import {
  BaseProvider,
  ScriptedProvider,
  type ASRResult,
  type EncodedAudioResult,
  type ImageModel as ProviderImageModel,
  type ImageToImageParams,
  type SvgLayeringParams,
  type SvgLayeringResult,
  type TextToImageParams
} from "@nodetool-ai/runtime";
import { ENTITY_METADATA_KEY } from "@nodetool-ai/protocol";

import {
  DirectGenerationService,
  createGenerationRun,
  type DirectGenerationHost,
  type DirectMediaGenerationRequest
} from "../../src/index.js";
import { createMemoryPort, type MemoryPort } from "./memory-port.js";

// A valid 1x1 PNG, so the image MIME sniffing and the seam's persist both work.
const PNG_1x1 = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120,
  218, 99, 100, 248, 207, 0, 0, 0, 3, 1, 1, 0, 24, 221, 141, 180, 0, 0, 0, 0,
  73, 69, 78, 68, 174, 66, 96, 130
]);

/** A media provider that answers from a script and records each request. */
class ScriptedMediaProvider extends BaseProvider {
  readonly imageCalls: TextToImageParams[] = [];
  readonly asrCalls: Array<{ audio: Uint8Array; model: string }> = [];
  cost = 0;

  constructor(providerId = "scripted-media") {
    super(providerId);
  }

  protected override declaredCapabilities() {
    return ["text_to_image", "automatic_speech_recognition"] as const;
  }

  override async textToImages(params: TextToImageParams, count: number): Promise<Uint8Array[]> {
    this.imageCalls.push(params);
    return Array.from({ length: count }, () => PNG_1x1);
  }

  override async automaticSpeechRecognition(args: {
    audio: Uint8Array;
    model: string;
  }): Promise<ASRResult> {
    this.asrCalls.push({ audio: args.audio, model: args.model });
    return {
      text: "hello there",
      chunks: [
        { text: " hello", timestamp: [0, 0.5] },
        { text: " ", timestamp: [0.5, 0.6] },
        { text: "there", timestamp: [0.6, 1.25] }
      ]
    };
  }

  override getTotalCost(): number {
    return this.cost;
  }
}

const LAYERED_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g id="a"/><g id="b"/></svg>';

/** A provider with only the SVG layering task. */
class ScriptedSvgLayeringProvider extends BaseProvider {
  readonly calls: SvgLayeringParams[] = [];

  constructor() {
    super("scripted-svg");
  }

  protected override declaredCapabilities() {
    return ["svg_layering"] as const;
  }

  override async svgLayering(params: SvgLayeringParams): Promise<SvgLayeringResult> {
    this.calls.push(params);
    return {
      data: new TextEncoder().encode(LAYERED_SVG),
      mimeType: "image/svg+xml",
      preview: null,
      previewMimeType: null,
      description: null
    };
  }
}

class CostedScriptedProvider extends ScriptedProvider {
  override getTotalCost(): number {
    return 0.25;
  }
}

function host(
  memory: MemoryPort,
  provider: BaseProvider,
  overrides: Partial<DirectGenerationHost> = {}
): DirectGenerationHost & { errors: unknown[] } {
  const errors: unknown[] = [];
  return {
    store: memory.port,
    requireUserId: () => "u1",
    resolveProvider: async () => provider,
    registerAbort: () => () => {},
    logError: (_message, error) => {
      errors.push(error);
    },
    errors,
    ...overrides
  };
}

const imageRequest = (
  overrides: Partial<DirectMediaGenerationRequest> = {}
): DirectMediaGenerationRequest => ({
  mode: "image",
  provider: "scripted-media",
  model: "image-model",
  prompt: "A red fox in snow",
  requestId: "request-1",
  ...overrides
});

describe("DirectGenerationService media", () => {
  it("stores the seam's image assets through the port and opens a ledger row", async () => {
    const memory = createMemoryPort();
    const provider = new ScriptedMediaProvider();
    const service = new DirectGenerationService(host(memory, provider));

    const result = await service.runDirectMediaGeneration(
      imageRequest({ variations: 2, aspectRatio: "16:9", resolution: "1K" })
    );

    expect(result.asset_ids).toHaveLength(2);
    for (const id of result.asset_ids) {
      expect(memory.assets.get(id)?.bytes).toEqual(PNG_1x1);
    }
    // The resolution tier and the ratio become pixels for the provider.
    expect(provider.imageCalls[0]).toMatchObject({
      prompt: "A red fox in snow",
      aspectRatio: "16:9",
      width: 1820,
      height: 1024
    });
    const rows = [...memory.rows.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      request_id: "request-1",
      surface: "rpc",
      capability: "text_to_image",
      status: "completed"
    });
  });

  it("saves an SVG layering result as one SVG asset", async () => {
    const memory = createMemoryPort();
    const provider = new ScriptedSvgLayeringProvider();
    const service = new DirectGenerationService(host(memory, provider));

    const result = await service.runDirectMediaGeneration(
      imageRequest({
        mode: "svg_layering",
        provider: "scripted-svg",
        model: "gemini-nano-banana-3",
        aspectRatio: "4:3",
        variations: 3
      })
    );

    expect(result.asset_ids).toHaveLength(1);
    const stored = memory.assets.get(result.asset_ids[0]);
    expect(new TextDecoder().decode(stored?.bytes)).toBe(LAYERED_SVG);
    expect(stored?.info.content_type).toBe("image/svg+xml");
    expect(provider.calls[0]).toMatchObject({
      prompt: "A red fox in snow",
      aspectRatio: "4:3",
      model: { id: "gemini-nano-banana-3", provider: "scripted-svg" }
    });
    expect([...memory.rows.values()][0]).toMatchObject({
      capability: "svg_layering",
      status: "completed"
    });
  });

  it("admits a managed-provider call against the spend gate and releases its reservation", async () => {
    const memory = createMemoryPort();
    const provider = new ScriptedMediaProvider("nodetool");
    const spend = {
      admit: vi.fn(async () => ({ allowed: true as const })),
      reserve: vi.fn(),
      release: vi.fn()
    };
    const options = host(memory, provider, { spend });
    const service = new DirectGenerationService(options);

    const result = await service.runDirectMediaGeneration(
      imageRequest({ provider: "nodetool", model: "unpriced-image-model" })
    );

    expect(result.asset_ids).toHaveLength(1);
    expect(spend.admit).toHaveBeenCalledWith("u1", 0, ["unpriced-image-model"]);
    expect(spend.reserve).toHaveBeenCalledTimes(1);
    const [, key] = spend.reserve.mock.calls[0] as unknown as [string, string, number];
    expect(spend.release).toHaveBeenCalledWith("u1", key);
    expect(options.errors).toEqual([]);
  });

  it("refuses a managed-provider call the spend gate refuses, before the provider runs", async () => {
    const memory = createMemoryPort();
    const provider = new ScriptedMediaProvider("nodetool");
    const service = new DirectGenerationService(
      host(memory, provider, {
        spend: {
          admit: async () => ({ allowed: false, reason: "Out of credits" }),
          reserve: vi.fn(),
          release: vi.fn()
        }
      })
    );

    await expect(
      service.runDirectMediaGeneration(imageRequest({ provider: "nodetool" }))
    ).rejects.toThrow("Out of credits");
    expect(provider.imageCalls).toEqual([]);
  });

  it("refuses a thread the store does not have", async () => {
    const memory = createMemoryPort();
    const service = new DirectGenerationService(host(memory, new ScriptedMediaProvider()));
    await expect(
      service.runDirectMediaGeneration(imageRequest({ threadId: "t1" }))
    ).rejects.toThrow("Thread not found");

    memory.threads.add("u1:t1");
    await expect(
      service.runDirectMediaGeneration(imageRequest({ threadId: "t1" }))
    ).resolves.toMatchObject({ asset_ids: [expect.any(String)] });
  });

  it("runs the host's project and timeline checks before the provider", async () => {
    const memory = createMemoryPort();
    const provider = new ScriptedMediaProvider();
    const assertProjectOwned = vi.fn(async () => {
      throw new Error("Project not found");
    });
    const service = new DirectGenerationService(
      host(memory, provider, { assertProjectOwned })
    );
    await expect(
      service.runDirectMediaGeneration(imageRequest({ projectId: "p1" }))
    ).rejects.toThrow("Project not found");
    expect(assertProjectOwned).toHaveBeenCalledWith("u1", "p1");
    expect(provider.imageCalls).toEqual([]);
  });

  it("names a missing source and a source with no bytes apart", async () => {
    const memory = createMemoryPort();
    memory.addAsset("u1", "row-only", "image/png", null);
    memory.addAsset("u2", "foreign", "image/png", PNG_1x1);
    const service = new DirectGenerationService(host(memory, new ScriptedMediaProvider()));

    await expect(
      service.runDirectMediaGeneration(imageRequest({ mode: "image_edit", sourceAssetId: "ghost" }))
    ).rejects.toThrow("Source asset not found: ghost");
    await expect(
      service.runDirectMediaGeneration(imageRequest({ mode: "image_edit", sourceAssetId: "foreign" }))
    ).rejects.toThrow("Source asset not found: foreign");
    await expect(
      service.runDirectMediaGeneration(imageRequest({ mode: "image_edit", sourceAssetId: "row-only" }))
    ).rejects.toThrow("Source asset bytes not found: row-only");
    await expect(
      service.runDirectMediaGeneration(
        imageRequest({ mode: "inpaint", sourceAssetId: "row-only", maskAssetId: "ghost" })
      )
    ).rejects.toThrow("Mask asset not found: ghost");
  });

  it("fails every call without a provider resolver", async () => {
    const memory = createMemoryPort();
    const service = new DirectGenerationService(
      host(memory, new ScriptedMediaProvider(), { resolveProvider: undefined })
    );
    await expect(service.runDirectMediaGeneration(imageRequest())).rejects.toThrow(
      "No provider resolver configured"
    );
  });

  it("routes entity reference images to imageToImages when supported and falls back to textToImages when text-only", async () => {
    class ScriptedEditMediaProvider extends ScriptedMediaProvider {
      readonly editCalls: Array<{ image: Uint8Array | Uint8Array[]; params: ImageToImageParams }> = [];
      availableModels: ProviderImageModel[] = [];

      protected override declaredCapabilities() {
        return ["text_to_image", "image_to_image"] as const;
      }

      override async getAvailableImageModels(): Promise<ProviderImageModel[]> {
        return this.availableModels;
      }

      override async imageToImages(
        image: Uint8Array | Uint8Array[],
        params: ImageToImageParams,
        count: number
      ): Promise<Uint8Array[]> {
        this.editCalls.push({ image, params });
        return Array.from({ length: count }, () => PNG_1x1);
      }
    }

    const memory = createMemoryPort();
    const refAssetId = "a".repeat(32);
    const entityAssetId = "b".repeat(32);
    memory.addAsset("u1", refAssetId, "image/png", PNG_1x1);
    memory.addAsset("u1", entityAssetId, "application/json", new Uint8Array(), {
      [ENTITY_METADATA_KEY]: {
        kind: "character",
        name: "Mara",
        descriptor: "red scarf, linen coat",
        reference_asset_id: refAssetId
      }
    });

    const provider = new ScriptedEditMediaProvider();
    provider.availableModels = [
      {
        id: "edit-model",
        provider: "scripted-media",
        name: "Edit Model",
        supportedTasks: ["text_to_image", "image_to_image"]
      },
      {
        id: "text-only-model",
        provider: "scripted-media",
        name: "Text Only Model",
        supportedTasks: ["text_to_image"]
      },
      {
        id: "empty-tasks-model",
        provider: "scripted-media",
        name: "Empty Tasks Model",
        supportedTasks: []
      }
    ];
    const service = new DirectGenerationService(host(memory, provider));

    // Model that supports image_to_image receives the reference image bytes.
    await service.runDirectMediaGeneration(
      imageRequest({
        model: "edit-model",
        prompt: `A portrait\nentity://${entityAssetId}`
      })
    );
    expect(provider.editCalls).toHaveLength(1);
    const firstInput = Array.isArray(provider.editCalls[0].image)
      ? provider.editCalls[0].image[0]
      : provider.editCalls[0].image;
    expect(Array.from(firstInput)).toEqual(Array.from(PNG_1x1));
    expect(provider.editCalls[0].params.prompt).toContain("red scarf, linen coat");
    expect(provider.imageCalls).toHaveLength(0);

    // Unlisted model (not present in catalog) still routes reference images to imageToImages.
    await service.runDirectMediaGeneration(
      imageRequest({
        model: "unlisted-model",
        prompt: `A portrait\nentity://${entityAssetId}`
      })
    );
    expect(provider.editCalls).toHaveLength(2);
    expect(provider.imageCalls).toHaveLength(0);

    // Model explicitly declaring text_to_image only falls back to textToImages with expanded text.
    await service.runDirectMediaGeneration(
      imageRequest({
        model: "text-only-model",
        prompt: `A portrait\nentity://${entityAssetId}`
      })
    );
    expect(provider.editCalls).toHaveLength(2);
    expect(provider.imageCalls).toHaveLength(1);
    expect(provider.imageCalls[0].prompt).toContain("red scarf, linen coat");
    expect(provider.imageCalls[0].prompt).not.toContain("entity://");

    // Model declaring an empty supportedTasks list also falls back to textToImages (aligned with client).
    await service.runDirectMediaGeneration(
      imageRequest({
        model: "empty-tasks-model",
        prompt: `A portrait\nentity://${entityAssetId}`
      })
    );
    expect(provider.editCalls).toHaveLength(2);
    expect(provider.imageCalls).toHaveLength(2);
  });

  it("accepts explicit referenceImages in image mode when supported and rejects them on text-only models", async () => {
    class ScriptedImageRefProvider extends ScriptedMediaProvider {
      readonly editCalls: Array<{ image: Uint8Array | Uint8Array[]; params: ImageToImageParams }> = [];
      availableModels: ProviderImageModel[] = [
        {
          id: "nano-banana-3",
          provider: "scripted-media",
          name: "Nano Banana 3",
          supportedTasks: ["text_to_image", "image_to_image"]
        },
        {
          id: "text-only-model",
          provider: "scripted-media",
          name: "Text Only Model",
          supportedTasks: ["text_to_image"]
        }
      ];

      protected override declaredCapabilities() {
        return ["text_to_image", "image_to_image"] as const;
      }

      override async getAvailableImageModels(): Promise<ProviderImageModel[]> {
        return this.availableModels;
      }

      override async imageToImages(
        image: Uint8Array | Uint8Array[],
        params: ImageToImageParams,
        count: number
      ): Promise<Uint8Array[]> {
        this.editCalls.push({ image, params });
        return Array.from({ length: count }, () => PNG_1x1);
      }
    }

    const memory = createMemoryPort();
    const refOneId = "c".repeat(32);
    const refTwoId = "d".repeat(32);
    const entityAssetId = "e".repeat(32);
    const entityRefId = "f".repeat(32);
    const refOneBytes = new Uint8Array([...PNG_1x1, 1]);
    const refTwoBytes = new Uint8Array([...PNG_1x1, 2]);
    const entityBytes = new Uint8Array([...PNG_1x1, 3]);
    memory.addAsset("u1", refOneId, "image/png", refOneBytes);
    memory.addAsset("u1", refTwoId, "image/png", refTwoBytes);
    memory.addAsset("u1", entityRefId, "image/png", entityBytes);
    memory.addAsset("u1", entityAssetId, "application/json", new Uint8Array(), {
      [ENTITY_METADATA_KEY]: {
        kind: "character",
        name: "Fox",
        descriptor: "red fox",
        reference_asset_id: entityRefId
      }
    });

    const provider = new ScriptedImageRefProvider();
    const service = new DirectGenerationService(host(memory, provider));

    await service.runDirectMediaGeneration(
      imageRequest({
        model: "nano-banana-3",
        prompt: `Combine both with entity://${entityAssetId}`,
        referenceImages: [{ asset_id: refOneId }, { asset_id: refTwoId }]
      })
    );

    expect(provider.editCalls).toHaveLength(1);
    const sent = provider.editCalls[0].image;
    expect(Array.isArray(sent)).toBe(true);
    expect(sent as Uint8Array[]).toHaveLength(3);
    expect(Array.from((sent as Uint8Array[])[0])).toEqual(Array.from(refOneBytes));
    expect(Array.from((sent as Uint8Array[])[1])).toEqual(Array.from(refTwoBytes));
    expect(Array.from((sent as Uint8Array[])[2])).toEqual(Array.from(entityBytes));
    expect(provider.imageCalls).toHaveLength(0);

    await expect(
      service.runDirectMediaGeneration(
        imageRequest({
          model: "text-only-model",
          prompt: "Use this style",
          referenceImages: [{ asset_id: refOneId }]
        })
      )
    ).rejects.toThrow(/does not support reference images/i);
  });
});

describe("DirectGenerationService timeline clip destination", () => {
  const timelineContext = { sequenceId: "timeline-1", targetClipId: "clip-1" };

  it("records an output and a pending attachment for each asset of a take for a clip", async () => {
    const memory = createMemoryPort();
    const options = host(memory, new ScriptedMediaProvider());
    const service = new DirectGenerationService(options);

    const result = await service.runDirectMediaGeneration(imageRequest({ variations: 2, timelineContext }));

    const [row] = [...memory.rows.values()];
    expect(row).toMatchObject({ status: "completed", document_id: "timeline-1" });
    const attempts = [...memory.attempts.values()];
    expect(attempts).toEqual([
      expect.objectContaining({
        generation_id: row.id,
        submission_status: "submitted",
        provider_status: "succeeded",
        next_check_at: null,
        lease_owner: "generation-destination"
      })
    ]);
    // The recorder freed its lease: it expires at or before now.
    expect(Date.parse(attempts[0].lease_expires_at ?? "")).toBeLessThanOrEqual(Date.now());
    const outputs = [...memory.outputs.values()];
    expect(outputs.map((output) => [output.status, output.asset_id])).toEqual(
      result.asset_ids.map((assetId) => ["ready", assetId])
    );
    expect([...memory.attachments.values()]).toEqual(
      outputs.map((output) =>
        expect.objectContaining({
          generation_id: row.id,
          output_id: output.id,
          target_type: "timeline_clip",
          target_id: "clip-1",
          status: "pending",
          selected: false
        })
      )
    );
    expect(options.errors).toEqual([]);
  });

  it("records the clip of a speech take", async () => {
    const memory = createMemoryPort();
    const service = new DirectGenerationService(host(memory, new ScriptedAudioProvider()));

    const result = await service.runDirectMediaGeneration({
      mode: "audio",
      provider: "scripted-audio",
      model: "audio-model",
      prompt: "A calm voice",
      requestId: "request-voice",
      timelineContext
    });

    const [output] = [...memory.outputs.values()];
    expect(output).toMatchObject({ status: "ready", asset_id: result.asset_ids[0] });
    expect([...memory.attachments.values()]).toEqual([
      expect.objectContaining({ output_id: output.id, target_id: "clip-1", status: "pending" })
    ]);
  });

  it("records no destination for a take with no clip", async () => {
    const memory = createMemoryPort();
    const service = new DirectGenerationService(host(memory, new ScriptedMediaProvider()));

    await service.runDirectMediaGeneration(imageRequest({ timelineContext: { sequenceId: "timeline-1" } }));

    expect(memory.attempts.size).toBe(0);
    expect(memory.attachments.size).toBe(0);
  });
});

/** A speech and music provider that answers encoded audio. */
class ScriptedAudioProvider extends BaseProvider {
  constructor() {
    super("scripted-audio");
  }

  protected override declaredCapabilities() {
    return ["text_to_speech", "text_to_music"] as const;
  }

  override async textToSpeechEncoded(): Promise<EncodedAudioResult> {
    return { data: new Uint8Array([1, 2, 3]), mimeType: "audio/mpeg" };
  }

  override async textToMusic(): Promise<EncodedAudioResult> {
    return { data: new Uint8Array([4, 5, 6]), mimeType: "audio/mpeg" };
  }
}

describe("DirectGenerationService audio", () => {
  it.each(["audio", "music"] as const)(
    "records a %s run on a store that takes only resource ids",
    async (mode) => {
      const memory = createMemoryPort();
      const options = host(memory, new ScriptedAudioProvider());
      const service = new DirectGenerationService(options);

      const result = await service.runDirectMediaGeneration({
        mode,
        provider: "scripted-audio",
        model: "audio-model",
        prompt: "A calm voice over soft piano",
        requestId: `request-${mode}`
      });

      expect(result.asset_ids).toHaveLength(1);
      const rows = [...memory.rows.values()];
      expect(rows).toEqual([
        expect.objectContaining({
          request_id: `request-${mode}`,
          status: "completed",
          asset_ids: result.asset_ids
        })
      ]);
      expect(rows[0].id).toMatch(/^[0-9a-f]{32}$/);
      expect(options.errors).toEqual([]);
    }
  );
});

describe("DirectGenerationService text", () => {
  it("records the managed provider's token cost as a completed row", async () => {
    const memory = createMemoryPort();
    const provider = new CostedScriptedProvider([
      () => [{ type: "chunk", content: "A short answer", done: true }]
    ]);
    const options = host(memory, provider);
    const service = new DirectGenerationService(options);

    const result = await service.runDirectTextGeneration({
      provider: "nodetool",
      model: "text-model",
      messages: [{ role: "user", content: "Say something" }],
      schemaName: "result",
      schemaDescription: "Answer."
    });

    expect(result).toEqual({ text: "A short answer", data: null });
    expect([...memory.rows.values()]).toEqual([
      expect.objectContaining({
        provider: "nodetool",
        model: "text-model",
        node_type: "direct.text",
        cost: 0.25,
        billing_unit: "tokens",
        status: "completed"
      })
    ]);
    expect(options.errors).toEqual([]);
  });

  it("refuses a call the quota gate refuses", async () => {
    const memory = createMemoryPort();
    const service = new DirectGenerationService(
      host(memory, new ScriptedProvider([() => []]), {
        quota: { admit: async () => ({ allowed: false, reason: "Quota used up" }) }
      })
    );
    await expect(
      service.runDirectTextGeneration({
        provider: "openai",
        model: "gpt",
        messages: [{ role: "user", content: "Hi" }],
        schemaName: "result",
        schemaDescription: "Answer."
      })
    ).rejects.toThrow("Quota used up");
  });
});

describe("DirectGenerationService transcription", () => {
  it("reads the audio through the port and returns word timing", async () => {
    const memory = createMemoryPort();
    const audio = new Uint8Array([1, 2, 3]);
    memory.addAsset("u1", "voice", "audio/wav", audio);
    const provider = new ScriptedMediaProvider();
    const service = new DirectGenerationService(host(memory, provider));

    await expect(
      service.runDirectTranscription({
        provider: "scripted-media",
        model: "asr",
        assetId: "voice"
      })
    ).resolves.toEqual({
      text: "hello there",
      words: [
        { word: "hello", startMs: 0, endMs: 500 },
        { word: "there", startMs: 600, endMs: 1250 }
      ]
    });
    expect(provider.asrCalls).toEqual([{ audio, model: "asr" }]);
  });

  it("sends the asset through the shared transcription step and answers its source times in milliseconds", async () => {
    const memory = createMemoryPort();
    const video = new Uint8Array([9, 9, 9, 9]);
    memory.addAsset("u1", "clip", "video/mp4", video);
    const compact = new Uint8Array([7, 7]);
    // A copied AAC track: its first sample plays 21 ms before source time zero.
    vi.mocked(transcribeSpeech).mockImplementationOnce(async (_source, recognize) => {
      const result = await recognize(compact);
      const sourceSec = (sec: number): number => Math.max(0, sec - 0.021);
      return {
        text: result.text,
        chunks: (result.chunks ?? []).map((chunk) => ({
          ...chunk,
          timestamp: [sourceSec(chunk.timestamp[0]), sourceSec(chunk.timestamp[1])]
        })),
        change: "audio_track"
      };
    });
    const provider = new ScriptedMediaProvider();
    const service = new DirectGenerationService(host(memory, provider));

    await expect(
      service.runDirectTranscription({ provider: "scripted-media", model: "asr", assetId: "clip" })
    ).resolves.toEqual({
      text: "hello there",
      words: [
        { word: "hello", startMs: 0, endMs: 479 },
        { word: "there", startMs: 579, endMs: 1229 }
      ]
    });
    expect(vi.mocked(transcribeSpeech).mock.calls.at(-1)?.[0]).toEqual(video);
    expect(provider.asrCalls).toEqual([{ audio: compact, model: "asr" }]);
  });

  it("names a missing audio asset", async () => {
    const memory = createMemoryPort();
    memory.addAsset("u1", "empty", "audio/wav", null);
    const service = new DirectGenerationService(host(memory, new ScriptedMediaProvider()));
    await expect(
      service.runDirectTranscription({ provider: "p", model: "asr", assetId: "ghost" })
    ).rejects.toThrow("Audio asset not found: ghost");
    await expect(
      service.runDirectTranscription({ provider: "p", model: "asr", assetId: "empty" })
    ).rejects.toThrow("Audio asset bytes not found: empty");
  });
});

describe("createGenerationRun", () => {
  const runOptions = (memory: MemoryPort) => ({
    store: memory.port,
    userId: "u1",
    providerId: "scripted-media",
    modelId: "image-model",
    provider: new ScriptedMediaProvider(),
    origin: { surface: "rpc" as const },
    assetNamePrefix: "image"
  });

  it("stores and discards an asset through the port", async () => {
    const memory = createMemoryPort();
    const run = createGenerationRun(runOptions(memory));
    const id = await run.storeAsset(PNG_1x1, "image/png", "png");
    expect(memory.assets.get(id)?.info.name).toMatch(/^image_\d+$/);
    await run.discardAsset(id);
    expect(memory.assets.has(id)).toBe(false);
  });

  it("keeps a discarded asset when the store cannot delete assets", async () => {
    const memory = createMemoryPort();
    const { deleteAsset: _deleteAsset, ...port } = memory.port;
    const run = createGenerationRun({ ...runOptions(memory), store: port });
    const id = await run.storeAsset(PNG_1x1, "image/png", "png");
    await run.discardAsset(id);
    expect(memory.assets.has(id)).toBe(true);
  });

  it("stores an asset through createAssetFromStream when the store has no createAsset", async () => {
    // The daemon store of the sidecar sends no bytes in a request: it has
    // only the staged stream import.
    const memory = createMemoryPort();
    const { createAsset: _createAsset, ...port } = memory.port;
    const received: { name: string; contentType: string; projectId: unknown; bytes: number[] }[] = [];
    const run = createGenerationRun({
      ...runOptions(memory),
      projectId: "p1",
      store: {
        ...port,
        createAssetFromStream: async (args) => {
          const bytes: number[] = [];
          for await (const chunk of args.stream) bytes.push(...chunk);
          received.push({ name: args.name, contentType: args.contentType, projectId: args.projectId, bytes });
          return { id: "a".repeat(32), content_type: args.contentType, name: args.name, metadata: null };
        }
      }
    });
    const id = await run.storeAsset(PNG_1x1, "image/png", "png");
    expect(id).toBe("a".repeat(32));
    expect(received).toHaveLength(1);
    expect(received[0]?.contentType).toBe("image/png");
    expect(received[0]?.projectId).toBe("p1");
    expect(received[0]?.name).toMatch(/^image_\d+$/);
    expect(received[0]?.bytes).toEqual([...PNG_1x1]);
  });

  it("names the ledger methods a store lacks", () => {
    expect(() =>
      createGenerationRun({ ...runOptions(createMemoryPort()), store: {} })
    ).toThrow(/getGeneration, createGenerationRecord, updateGenerationRecord/);
  });
});
