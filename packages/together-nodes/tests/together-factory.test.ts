import { describe, it, expect, vi, afterEach } from "vitest";
import { ProcessingContext, ScriptedProvider } from "@nodetool-ai/runtime";
import type { ScriptedEndpointReply } from "@nodetool-ai/runtime";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import {
  createTogetherNodeClass,
  type TogetherManifestEntry
} from "../src/together-factory.js";

afterEach(() => {
  vi.restoreAllMocks();
});

/** A context whose `together` provider answers from one scripted reply. */
function scripted(
  reply: ScriptedEndpointReply,
  storage: InMemoryStorageAdapter | null = null
): { provider: ScriptedProvider; context: ProcessingContext } {
  const provider = new ScriptedProvider([], {
    providerId: "together",
    endpoints: { "*": reply }
  });
  const context = new ProcessingContext({ jobId: "job-1", storage });
  context.setProviderResolver(() => provider);
  return { provider, context };
}

type TestNode = {
  setDynamic: (k: string, v: unknown) => void;
  process: (ctx: unknown) => Promise<Record<string, unknown>>;
} & Record<string, unknown>;

function instantiate(
  spec: TogetherManifestEntry,
  props: Record<string, unknown>
): TestNode {
  const Cls = createTogetherNodeClass(spec) as unknown as new () => TestNode;
  const node = new Cls();
  for (const [k, v] of Object.entries(props)) node[k] = v;
  return node;
}

const t2i: TogetherManifestEntry = {
  className: "FluxSchnellTextToImage",
  moduleName: "image",
  modality: "text_to_image",
  modelId: "black-forest-labs/FLUX.1-schnell",
  outputType: "image",
  supportedTasks: ["text_to_image"],
  title: "FLUX.1 Schnell — Text to Image",
  description: "t2i",
  fields: [
    { name: "prompt", type: "str", default: "", required: true },
    { name: "width", type: "int", default: 1024 },
    { name: "height", type: "int", default: 1024 },
    { name: "steps", type: "int", default: null }
  ]
};

describe("createTogetherNodeClass — statics", () => {
  it("declares provider statics on the generated class", () => {
    const Cls = createTogetherNodeClass(t2i) as unknown as {
      nodeType: string;
      title: string;
      requiredSettings: string[];
      autoSaveAsset: boolean;
      metadataOutputTypes: Record<string, string>;
    };
    expect(Cls.nodeType).toBe("together.image.FluxSchnellTextToImage");
    expect(Cls.requiredSettings).toEqual(["TOGETHER_API_KEY"]);
    expect(Cls.autoSaveAsset).toBe(true);
    expect(Cls.metadataOutputTypes).toEqual({ output: "image" });
  });

  it("marks a transcription node as a text output (no asset save)", () => {
    const Cls = createTogetherNodeClass({
      ...t2i,
      className: "WhisperTranscribe",
      moduleName: "transcription",
      modality: "automatic_speech_recognition",
      outputType: "string",
      supportedTasks: undefined,
      fields: [{ name: "audio", type: "audio", required: true }]
    }) as unknown as { autoSaveAsset: boolean; metadataOutputTypes: unknown };
    expect(Cls.autoSaveAsset).toBe(false);
    expect(Cls.metadataOutputTypes).toEqual({ text: "str" });
  });
});

describe("text_to_image.process", () => {
  it("generates an image, coerces string ints, and persists via storage", async () => {
    const storage = new InMemoryStorageAdapter();
    const { provider, context } = scripted(
      { output: { data: [{ b64_json: "aGk=" }] } },
      storage
    );

    const node = instantiate(t2i, { prompt: "a fox", width: "512" });
    node.__node_id = "t2i-1";
    const out = (await node.process(context)) as {
      output: { type: string; uri: string };
    };

    expect(provider.endpointCalls[0]).toMatchObject({
      model: "black-forest-labs/FLUX.1-schnell",
      route: "images",
      input: {
        model: "black-forest-labs/FLUX.1-schnell",
        prompt: "a fox",
        width: 512, // coerced from "512"
        height: 1024
      }
    });
    expect(out.output.type).toBe("image");
    expect(out.output.uri).toMatch(/together-image-\d+-[0-9a-f-]+\.png$/);
    expect(
      Buffer.from((await storage.retrieve(out.output.uri)) ?? []).toString()
    ).toBe("hi");
  });

  it("uses unique storage keys for concurrent generations in the same millisecond", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1700000000000);
    const storage = new InMemoryStorageAdapter();
    const { context: ctxA } = scripted(
      { output: { data: [{ b64_json: Buffer.from("first").toString("base64") }] } },
      storage
    );
    const { context: ctxB } = scripted(
      { output: { data: [{ b64_json: Buffer.from("second").toString("base64") }] } },
      storage
    );

    const nodeA = instantiate(t2i, { prompt: "one" });
    const nodeB = instantiate(t2i, { prompt: "two" });
    const [outA, outB] = (await Promise.all([
      nodeA.process(ctxA),
      nodeB.process(ctxB)
    ])) as Array<{ output: { type: string; uri: string } }>;

    expect(outA.output.uri).not.toBe(outB.output.uri);
    expect(Buffer.from((await storage.retrieve(outA.output.uri)) ?? []).toString()).toBe("first");
    expect(Buffer.from((await storage.retrieve(outB.output.uri)) ?? []).toString()).toBe("second");
  });

  it("stores generated JPEG and WebP images with sniffed MIME and extension", async () => {
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webp = Uint8Array.from([
      0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50
    ]);
    const storedCalls: Array<{ key: string; mime?: string }> = [];
    const storage = {
      retrieve: vi.fn(async () => null),
      store: vi.fn(async (key: string, _bytes: Uint8Array, mime?: string) => {
        storedCalls.push({ key, mime });
        return `/api/storage/${key}`;
      })
    };

    const jpegRun = scripted({
      output: { data: [{ b64_json: Buffer.from(jpeg).toString("base64") }] }
    });
    (jpegRun.context as unknown as { storage: typeof storage }).storage = storage;
    const jpegOut = (await instantiate(t2i, { prompt: "jpeg" }).process(jpegRun.context)) as {
      output: { uri: string };
    };
    expect(jpegOut.output.uri).toMatch(/\.jpg$/);

    const webpRun = scripted({
      output: { data: [{ b64_json: Buffer.from(webp).toString("base64") }] }
    });
    (webpRun.context as unknown as { storage: typeof storage }).storage = storage;
    const webpOut = (await instantiate(t2i, { prompt: "webp" }).process(webpRun.context)) as {
      output: { uri: string };
    };
    expect(webpOut.output.uri).toMatch(/\.webp$/);

    expect(storedCalls[0]?.mime).toBe("image/jpeg");
    expect(storedCalls[1]?.mime).toBe("image/webp");
  });

  it("emits a prediction for the together provider, capability and model", async () => {
    const { context } = scripted({ output: { data: [{ b64_json: "aGk=" }] } });
    const node = instantiate(t2i, { prompt: "a fox" });
    node.__node_id = "t2i-1";
    await node.process(context);
    const prediction = context
      .getMessages()
      .filter((m) => m.type === "prediction")
      .at(-1);
    expect(prediction).toMatchObject({
      status: "completed",
      provider: "together",
      capability: "text_to_image",
      model: "black-forest-labs/FLUX.1-schnell",
      node_id: "t2i-1"
    });
  });

  it("falls back to base64 embed when storage is unavailable", async () => {
    const { context } = scripted({ output: { data: [{ b64_json: "aGk=" }] } });
    const node = instantiate(t2i, { prompt: "a fox" });
    const out = (await node.process(context)) as {
      output: { type: string; uri: string; data: string };
    };
    expect(out.output.type).toBe("image");
    expect(out.output.uri).toBe("");
    expect(Buffer.from(out.output.data, "base64").toString()).toBe("hi");
  });

  it("needs a processing context to reach the provider", async () => {
    const node = instantiate(t2i, { prompt: "a fox" });
    await expect(node.process(undefined as never)).rejects.toThrow(
      "requires a processing context"
    );
  });
});

describe("image_to_image.process", () => {
  const i2i: TogetherManifestEntry = {
    className: "FluxKontextImageToImage",
    moduleName: "image",
    modality: "image_to_image",
    modelId: "black-forest-labs/FLUX.1-kontext-pro",
    outputType: "image",
    supportedTasks: ["image_to_image"],
    title: "FLUX.1 Kontext — Image to Image",
    description: "i2i",
    fields: [
      { name: "prompt", type: "str", default: "", required: true },
      { name: "image", type: "image", required: true }
    ]
  };

  it("encodes raw-RGBA input images as PNG data URIs and sniffs WebP inputs", async () => {
    const { provider: rgbaProvider, context: rgbaCtx } = scripted({
      output: { data: [{ b64_json: "aGk=" }] }
    });
    const rgbaNode = instantiate(i2i, {
      prompt: "make it blue",
      image: {
        type: "image",
        mimeType: "image/x-raw-rgba",
        data: new Uint8Array([255, 0, 0, 255]),
        width: 1,
        height: 1
      }
    });
    await rgbaNode.process(rgbaCtx);
    const rgbaInput = rgbaProvider.endpointCalls[0]?.input as { image_url?: string } | undefined;
    const rgbaUrl = rgbaInput?.image_url ?? "";
    expect(rgbaUrl.startsWith("data:image/png;base64,")).toBe(true);
    const decodedPng = Buffer.from(rgbaUrl.slice("data:image/png;base64,".length), "base64");
    expect(Array.from(decodedPng.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    const webp = Uint8Array.from([
      0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00,
      0x57, 0x45, 0x42, 0x50
    ]);
    const { provider: webpProvider, context: webpCtx } = scripted({
      output: { data: [{ b64_json: "aGk=" }] }
    });
    const webpNode = instantiate(i2i, {
      prompt: "stylize",
      image: { type: "image", data: Buffer.from(webp).toString("base64") }
    });
    await webpNode.process(webpCtx);
    const webpInput = webpProvider.endpointCalls[0]?.input as { image_url?: string } | undefined;
    expect(webpInput?.image_url).toBe(
      `data:image/webp;base64,${Buffer.from(webp).toString("base64")}`
    );
  });
});

describe("text_to_speech.process", () => {
  const tts: TogetherManifestEntry = {
    className: "Orpheus3BTextToSpeech",
    moduleName: "audio",
    modality: "text_to_speech",
    modelId: "canopylabs/orpheus-3b-0.1-ft",
    outputType: "audio",
    title: "Orpheus 3B — Text to Speech",
    description: "tts",
    fields: [
      { name: "text", type: "str", default: "", required: true },
      { name: "voice", type: "enum", default: "tara", values: ["tara", "leo"] },
      { name: "format", type: "enum", default: "mp3", values: ["mp3", "wav"] }
    ]
  };

  it("synthesizes audio and stores it with the right extension", async () => {
    const storage = new InMemoryStorageAdapter();
    const { provider, context } = scripted(
      { output: Uint8Array.from([1, 2]) },
      storage
    );

    const node = instantiate(tts, { text: "hello", voice: "leo" });
    const out = (await node.process(context)) as {
      output: { type: string; uri: string };
    };

    expect(provider.endpointCalls[0]).toMatchObject({
      route: "audio/speech",
      input: {
        model: "canopylabs/orpheus-3b-0.1-ft",
        input: "hello",
        voice: "leo",
        response_format: "mp3"
      }
    });
    expect(out.output.type).toBe("audio");
    expect(out.output.uri).toMatch(/\.mp3$/);
    expect([...((await storage.retrieve(out.output.uri)) ?? [])]).toEqual([
      1, 2
    ]);
  });
});

describe("automatic_speech_recognition.process", () => {
  const asr: TogetherManifestEntry = {
    className: "WhisperLargeV3Transcribe",
    moduleName: "transcription",
    modality: "automatic_speech_recognition",
    modelId: "openai/whisper-large-v3",
    outputType: "string",
    title: "Whisper Large v3 — Transcribe",
    description: "asr",
    fields: [
      { name: "audio", type: "audio", required: true },
      { name: "language", type: "str", default: "" }
    ]
  };

  it("transcribes inline audio and returns text", async () => {
    const { provider, context } = scripted({
      output: { text: "the quick brown fox" }
    });

    const node = instantiate(asr, { audio: { data: "aGVsbG8=" } });
    const out = await node.process(context);
    expect(out).toEqual({ text: "the quick brown fox" });
    expect(provider.endpointCalls[0]).toMatchObject({
      route: "audio/transcriptions",
      input: { file: new TextEncoder().encode("hello") }
    });
  });

  it("throws a clear error when the required audio input is missing", async () => {
    const { context } = scripted({ output: {} });
    const node = instantiate(asr, {});
    await expect(node.process(context)).rejects.toThrow(
      "audio input is required"
    );
  });
});
