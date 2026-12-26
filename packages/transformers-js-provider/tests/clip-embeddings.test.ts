import { beforeEach, describe, expect, it, vi } from "vitest";

const tokenizer = vi.fn((texts: string[]) => ({ ids: texts }));
const processor = vi.fn(async (images: unknown[]) => ({ pixels: images }));
const textModel = vi.fn(async (inputs: { ids: string[] }) => ({
  text_embeds: { dims: [inputs.ids.length, 2], tolist: () => inputs.ids.map((_, i) => [i, 1]) }
}));
const visionModel = vi.fn(async (inputs: { pixels: unknown[] }) => ({
  image_embeds: { dims: [inputs.pixels.length, 2], tolist: () => inputs.pixels.map((_, i) => [1, i]) }
}));
const loads: Array<{ cls: string; repo: string; options: Record<string, unknown> }> = [];
const loaderOverrides = new Map<
  string,
  (repo: string, options: Record<string, unknown>) => Promise<unknown>
>();

function loader<T>(cls: string, value: T) {
  return {
    from_pretrained: async (repo: string, options: Record<string, unknown>) => {
      loads.push({ cls, repo, options });
      const override = loaderOverrides.get(cls);
      if (override) return override(repo, options);
      return value;
    }
  };
}

vi.mock("@nodetool-ai/transformers-js-nodes", () => ({
  loadTransformers: async () => ({
    CLIPTokenizer: loader("CLIPTokenizer", tokenizer),
    CLIPImageProcessor: loader("CLIPImageProcessor", processor),
    CLIPTextModelWithProjection: loader("CLIPTextModelWithProjection", textModel),
    CLIPVisionModelWithProjection: loader("CLIPVisionModelWithProjection", visionModel)
  }),
  bytesToRawImage: async (bytes: Uint8Array, mime?: string) => ({ bytes, mime }),
  trackModelLoad: async <T>(_repo: string, load: (progress: () => void) => Promise<T>) => load(() => {})
}));

import {
  clearClipCache,
  clipImageEmbedding,
  clipTextEmbedding,
  isClipModel
} from "../src/clip-embeddings.js";
import { TransformersJsProvider } from "../src/transformers-js-provider.js";

describe("CLIP embeddings", () => {
  beforeEach(() => {
    clearClipCache();
    loads.length = 0;
    loaderOverrides.clear();
    vi.clearAllMocks();
  });

  it("recognizes OpenAI CLIP checkpoints and nothing else", () => {
    expect(isClipModel("Xenova/clip-vit-base-patch32")).toBe(true);
    expect(isClipModel("openai/clip-vit-large-patch14")).toBe(true);
    expect(isClipModel("Xenova/all-MiniLM-L6-v2")).toBe(false);
    expect(isClipModel("jinaai/jina-clip-v2")).toBe(false);
    expect(isClipModel("Xenova/eclipse-model")).toBe(false);
  });

  it("reads the projected embeddings of both encoders", async () => {
    expect(await clipTextEmbedding(["a fox", "a dog"], "Xenova/clip-vit-base-patch32")).toEqual([
      [0, 1],
      [1, 1]
    ]);
    expect(tokenizer).toHaveBeenCalledWith(["a fox", "a dog"], { padding: true, truncation: true });
    const png = new Uint8Array([1, 2, 3]);
    expect(
      await clipImageEmbedding([{ data: png, mimeType: "image/png" }], "Xenova/clip-vit-base-patch32")
    ).toEqual([[1, 0]]);
    expect(processor).toHaveBeenCalledWith([{ bytes: png, mime: "image/png" }]);
    expect(loads.map((load) => load.cls).sort()).toEqual([
      "CLIPImageProcessor",
      "CLIPTextModelWithProjection",
      "CLIPTokenizer",
      "CLIPVisionModelWithProjection"
    ]);
    expect(loads.find((load) => load.cls === "CLIPVisionModelWithProjection")?.options.dtype).toBe("q8");
  });

  it("loads each encoder once per model", async () => {
    await clipTextEmbedding(["a"], "Xenova/clip-vit-base-patch32");
    await clipTextEmbedding(["b"], "Xenova/clip-vit-base-patch32");
    expect(loads.filter((load) => load.cls === "CLIPTextModelWithProjection")).toHaveLength(1);
  });

  it("routes a CLIP model's text and images through the provider", async () => {
    const provider = new TransformersJsProvider();
    expect(await provider.generateEmbedding({ text: "a fox", model: "Xenova/clip-vit-base-patch32" })).toEqual([
      [0, 1]
    ]);
    expect(
      await provider.generateImageEmbedding({
        images: [{ data: new Uint8Array([1]) }],
        model: "Xenova/clip-vit-base-patch32"
      })
    ).toEqual([[1, 0]]);
    await expect(
      provider.generateImageEmbedding({ images: [{ data: new Uint8Array([1]) }], model: "Xenova/all-MiniLM-L6-v2" })
    ).rejects.toThrow(/does not embed images/);
  });

  it("defers disposing an evicted text model until in-flight inference completes", async () => {
    let finishInference: () => void = () => {};
    let inferenceStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      inferenceStarted = resolve;
    });
    const disposeA = vi.fn(async () => {});
    let disposedA = false;
    disposeA.mockImplementation(async () => {
      disposedA = true;
    });

    const modelA = Object.assign(
      vi.fn(async (inputs: { ids: string[] }) => {
        inferenceStarted();
        await new Promise<void>((resolve) => {
          finishInference = resolve;
        });
        if (disposedA) throw new Error("Session already disposed");
        return {
          text_embeds: { dims: [inputs.ids.length, 2], tolist: () => [[10, 20]] }
        };
      }),
      { dispose: disposeA }
    );
    const modelB = Object.assign(
      vi.fn(async (inputs: { ids: string[] }) => ({
        text_embeds: { dims: [inputs.ids.length, 2], tolist: () => [[30, 40]] }
      })),
      { dispose: vi.fn(async () => {}) }
    );

    loaderOverrides.set("CLIPTextModelWithProjection", async (repo) =>
      repo === "model-a" ? modelA : modelB
    );

    const callA = clipTextEmbedding(["hello"], "model-a");
    await started;

    // Switching to model-b while model-a is still running inference must not dispose model-a yet.
    const resultB = await clipTextEmbedding(["world"], "model-b");
    expect(resultB).toEqual([[30, 40]]);
    expect(disposeA).not.toHaveBeenCalled();

    finishInference();
    expect(await callA).toEqual([[10, 20]]);
    // Allow microtask disposal to flush.
    await Promise.resolve();
    expect(disposeA).toHaveBeenCalledTimes(1);
  });

  it("defers disposing an evicted vision model until in-flight inference completes", async () => {
    let finishInference: () => void = () => {};
    let inferenceStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      inferenceStarted = resolve;
    });
    const disposeA = vi.fn(async () => {});
    let disposedA = false;
    disposeA.mockImplementation(async () => {
      disposedA = true;
    });

    const visionA = Object.assign(
      vi.fn(async (inputs: { pixels: unknown[] }) => {
        inferenceStarted();
        await new Promise<void>((resolve) => {
          finishInference = resolve;
        });
        if (disposedA) throw new Error("Session already disposed");
        return {
          image_embeds: { dims: [inputs.pixels.length, 2], tolist: () => [[1, 2]] }
        };
      }),
      { dispose: disposeA }
    );
    const visionB = Object.assign(
      vi.fn(async (inputs: { pixels: unknown[] }) => ({
        image_embeds: { dims: [inputs.pixels.length, 2], tolist: () => [[3, 4]] }
      })),
      { dispose: vi.fn(async () => {}) }
    );

    loaderOverrides.set("CLIPVisionModelWithProjection", async (repo) =>
      repo === "vision-a" ? visionA : visionB
    );

    const callA = clipImageEmbedding([{ data: new Uint8Array([1]) }], "vision-a");
    await started;

    const resultB = await clipImageEmbedding([{ data: new Uint8Array([2]) }], "vision-b");
    expect(resultB).toEqual([[3, 4]]);
    expect(disposeA).not.toHaveBeenCalled();

    finishInference();
    expect(await callA).toEqual([[1, 2]]);
    await Promise.resolve();
    expect(disposeA).toHaveBeenCalledTimes(1);
  });

  it("disposes a loaded ONNX model when paired tokenizer or processor loading fails", async () => {
    const disposeText = vi.fn(async () => {});
    let resolveTextModel: (m: unknown) => void = () => {};
    loaderOverrides.set("CLIPTokenizer", async () => {
      throw new Error("tokenizer missing");
    });
    loaderOverrides.set(
      "CLIPTextModelWithProjection",
      () =>
        new Promise((resolve) => {
          resolveTextModel = resolve;
        })
    );

    await expect(clipTextEmbedding(["hi"], "broken-text")).rejects.toThrow("tokenizer missing");
    // Even if the model finishes loading after the tokenizer rejected, it must be disposed.
    resolveTextModel(Object.assign(vi.fn(), { dispose: disposeText }));
    await Promise.resolve();
    await Promise.resolve();
    expect(disposeText).toHaveBeenCalledTimes(1);

    const disposeVision = vi.fn(async () => {});
    loaderOverrides.clear();
    loaderOverrides.set("CLIPImageProcessor", async () => {
      throw new Error("processor missing");
    });
    loaderOverrides.set("CLIPVisionModelWithProjection", async () =>
      Object.assign(vi.fn(), { dispose: disposeVision })
    );

    await expect(
      clipImageEmbedding([{ data: new Uint8Array([1]) }], "broken-vision")
    ).rejects.toThrow("processor missing");
    await Promise.resolve();
    await Promise.resolve();
    expect(disposeVision).toHaveBeenCalledTimes(1);
  });
});
