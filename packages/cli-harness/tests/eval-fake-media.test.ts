import { beforeAll, describe, expect, it } from "vitest";
import type { GraphData, GraphRunner } from "@nodetool-ai/agents";
import { FakeProvider, listRegisteredProviderIds } from "@nodetool-ai/runtime";
import {
  createFakeMediaProvider,
  FAKE_MEDIA_PROVIDER_ID
} from "../src/evals/fake-media-provider.js";
import { createEvalGraphRunner } from "../src/evals/graph-runner.js";

function imageBytesOf(value: unknown): Uint8Array {
  const data = (value as { data?: unknown }).data;
  if (data instanceof Uint8Array) {
    return data;
  }
  if (typeof data === "string") {
    return Buffer.from(data, "base64");
  }
  throw new Error(`no inline image bytes in ${JSON.stringify(value)}`);
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];

describe("fake media provider", () => {
  it("lists a model for every media capability and no language model", async () => {
    const fake = createFakeMediaProvider();
    // Not `fake`: find_model offers that provider only when asked by name.
    expect(fake.provider).toBe(FAKE_MEDIA_PROVIDER_ID);
    expect(FAKE_MEDIA_PROVIDER_ID).not.toBe("fake");
    expect(listRegisteredProviderIds()).toContain(FAKE_MEDIA_PROVIDER_ID);
    for (const model of await fake.getAvailableImageModels()) {
      expect(model.provider).toBe(FAKE_MEDIA_PROVIDER_ID);
    }
    expect(await fake.getAvailableLanguageModels()).toEqual([]);
    expect((await fake.getAvailableImageModels()).length).toBeGreaterThan(0);
    expect((await fake.getAvailableVideoModels()).length).toBeGreaterThan(0);
    expect((await fake.getAvailableTTSModels()).map((m) => m.id)).toEqual(["fake-tts"]);
    expect((await fake.getAvailableMusicModels()).map((m) => m.id)).toEqual(["fake-music"]);
    expect((await fake.getAvailableASRModels()).map((m) => m.id)).toEqual(["fake-asr"]);
  });

  it("transcribes to text an Agent step can work on", async () => {
    const fake = createFakeMediaProvider();
    const result = await fake.automaticSpeechRecognition({
      audio: new Uint8Array([0]),
      model: "fake-asr"
    } as never);
    expect(result.text).toMatch(/budget/);
  });
});

describe("fake media provider with a language delegate", () => {
  it("answers a language call with the run's own model", async () => {
    const real = new FakeProvider({ textResponse: "real text", shouldStream: false });
    const fake = createFakeMediaProvider({ provider: real, model: "run-model" });
    const reply = await fake.generateMessage({
      messages: [{ role: "user", content: "hi" }],
      model: "llama3.2"
    });
    expect(reply.content).toEqual([{ type: "text", text: "real text" }]);
    expect(real.lastModel).toBe("run-model");
  });
});

describe("eval graph runner with --fake-media", () => {
  let run: GraphRunner;

  // Building the full node registry takes a few seconds; do it once.
  beforeAll(async () => {
    const { initTestDb } = await import("@nodetool-ai/models");
    run = await createEvalGraphRunner({
      fakeProvider: createFakeMediaProvider(),
      realProviderIds: ["claude_agent_sdk"],
      openDb: async () => initTestDb()
    });
  }, 120_000);

  it("serves an image model of any provider from the fake", async () => {
    const graph: GraphData = {
      nodes: [
        {
          id: "gen",
          type: "nodetool.image.TextToImage",
          data: {
            prompt: "a fox",
            model: {
              type: "image_model",
              provider: "fal_ai",
              id: "fal-ai/flux/schnell",
              name: "FLUX.1 [schnell]"
            }
          }
        },
        { id: "out", type: "nodetool.output.Output", data: { name: "image" } }
      ],
      edges: [
        { source: "gen", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    } as GraphData;

    const result = await run({ graph, params: {}, timeoutMs: 30_000 });

    expect(result.error).toBeUndefined();
    expect({ ok: result.ok, error: result.error, nodeErrors: result.nodeErrors }).toMatchObject({ ok: true });
    const image = result.outputs.find((o) => o.name === "image");
    expect([...imageBytesOf(image?.value).slice(0, 4)]).toEqual(PNG_MAGIC);
  }, 60_000);

  it("runs one image wired into a list[image] input", async () => {
    // The DSL declarations accept this wiring because the runner wraps a
    // single value in a one-element list. This pins that runner behaviour.
    const graph: GraphData = {
      nodes: [
        { id: "in", type: "nodetool.input.ImageInput", data: { name: "photo" } },
        {
          id: "edit",
          type: "nodetool.image.ImageToImage",
          data: {
            prompt: "make it blue",
            model: { type: "image_model", provider: "fal_ai", id: "fal-ai/flux/dev/image-to-image", name: "FLUX dev" }
          }
        },
        { id: "out", type: "nodetool.output.Output", data: { name: "image" } }
      ],
      edges: [
        { source: "in", sourceHandle: "output", target: "edit", targetHandle: "image" },
        { source: "edit", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    } as GraphData;

    const result = await run({
      graph,
      params: { photo: { type: "image", uri: "package://nodetool-base/missing.png" } },
      timeoutMs: 30_000
    });

    expect({ ok: result.ok, error: result.error, nodeErrors: result.nodeErrors }).toMatchObject({ ok: true });
    const image = result.outputs.find((o) => o.name === "image");
    expect([...imageBytesOf(image?.value).slice(0, 4)]).toEqual(PNG_MAGIC);
  }, 60_000);

  it("hands a replaced media input to a node that reads its bytes", async () => {
    const graph: GraphData = {
      nodes: [
        { id: "in", type: "nodetool.input.ImageInput", data: { name: "photo" } },
        {
          id: "vectorize",
          type: "nodetool.image.Vectorize",
          data: {
            model: { type: "image_model", provider: FAKE_MEDIA_PROVIDER_ID, id: "fake-image", name: "Fake" }
          }
        },
        { id: "out", type: "nodetool.output.Output", data: { name: "svg" } }
      ],
      edges: [
        { source: "in", sourceHandle: "output", target: "vectorize", targetHandle: "image" },
        { source: "vectorize", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    } as GraphData;

    const result = await run({
      graph,
      params: { photo: { type: "image", uri: "package://nodetool-base/missing.png" } },
      timeoutMs: 30_000
    });

    expect({ ok: result.ok, error: result.error }).toMatchObject({ ok: true });
  }, 60_000);

  it("hands a replaced media input to a Code node body", async () => {
    // The body reads the ref through the sandbox, which drops a byte array
    // on the way in; the replaced file has to survive that crossing.
    const graph: GraphData = {
      nodes: [
        { id: "in", type: "nodetool.input.ImageInput", data: { name: "photo" } },
        {
          id: "code",
          type: "nodetool.code.Code",
          data: {
            code: "const h = await image.resize(inputs.photo, { width: 4 });\nreturn { done: typeof h === 'string' || !!h };"
          },
          dynamic_properties: { photo: null }
        },
        { id: "out", type: "nodetool.output.Output", data: { name: "done" } }
      ],
      edges: [
        { source: "in", sourceHandle: "output", target: "code", targetHandle: "photo" },
        { source: "code", sourceHandle: "done", target: "out", targetHandle: "value" }
      ]
    } as GraphData;

    const result = await run({
      graph,
      params: { photo: { type: "image", uri: "package://nodetool-base/missing.png" } },
      timeoutMs: 30_000
    });

    expect({ ok: result.ok, error: result.error }).toMatchObject({ ok: true });
  }, 60_000);

  it("serves a clip whose last frame a graph can take", async () => {
    // `duration - 0.1` is how a graph takes a clip's last frame for the next
    // shot; the runtime fake's few-frame clip answered that with an empty image.
    const graph: GraphData = {
      nodes: [
        {
          id: "clip",
          type: "nodetool.video.TextToVideo",
          data: {
            prompt: "a fox",
            model: { type: "video_model", provider: FAKE_MEDIA_PROVIDER_ID, id: "fake-video", name: "Fake" }
          }
        },
        { id: "frame", type: "nodetool.video.ExtractFrame", data: { time: 1.9 } },
        { id: "out", type: "nodetool.output.Output", data: { name: "frame" } }
      ],
      edges: [
        { source: "clip", sourceHandle: "output", target: "frame", targetHandle: "video" },
        { source: "frame", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    } as GraphData;

    const result = await run({ graph, params: {}, timeoutMs: 30_000 });

    expect({ ok: result.ok, error: result.error }).toMatchObject({ ok: true });
    const frame = result.outputs.find((o) => o.name === "frame");
    expect([...imageBytesOf(frame?.value).slice(0, 4)]).toEqual(PNG_MAGIC);
  }, 60_000);

  it("replaces a package media input with a fake file of the same kind", async () => {
    const graph: GraphData = {
      nodes: [
        { id: "in", type: "nodetool.input.ImageInput", data: { name: "photo" } },
        { id: "out", type: "nodetool.output.Output", data: { name: "image" } }
      ],
      edges: [
        { source: "in", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    } as GraphData;

    const result = await run({
      graph,
      params: { photo: { type: "image", uri: "package://nodetool-base/missing.png" } },
      timeoutMs: 30_000
    });

    expect({ ok: result.ok, error: result.error, nodeErrors: result.nodeErrors }).toMatchObject({ ok: true });
    const image = result.outputs.find((o) => o.name === "image");
    expect([...imageBytesOf(image?.value).slice(0, 4)]).toEqual(PNG_MAGIC);
  }, 60_000);

  it("gives an unselected media model input the fake model of its kind", async () => {
    const graph: GraphData = {
      nodes: [
        { id: "in", type: "nodetool.input.VideoModelInput", data: { name: "video_model" } },
        { id: "out", type: "nodetool.output.Output", data: { name: "model" } }
      ],
      edges: [
        { source: "in", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    } as GraphData;

    const result = await run({
      graph,
      params: { video_model: { type: "video_model", provider: "", id: "", name: "" } },
      timeoutMs: 30_000
    });

    expect({ ok: result.ok, error: result.error }).toMatchObject({ ok: true });
    expect(result.outputs.find((o) => o.name === "model")?.value).toMatchObject({
      provider: FAKE_MEDIA_PROVIDER_ID,
      id: "fake-video"
    });
  }, 60_000);

  it("returns cancelled immediately when given a pre-aborted signal", async () => {
    const graph: GraphData = {
      nodes: [
        { id: "in", type: "nodetool.input.StringInput", data: { name: "text", value: "hello" } },
        { id: "out", type: "nodetool.output.Output", data: { name: "result" } }
      ],
      edges: [
        { source: "in", sourceHandle: "output", target: "out", targetHandle: "value" }
      ]
    } as GraphData;

    const controller = new AbortController();
    controller.abort();

    const result = await run({
      graph,
      params: { text: "hello" },
      timeoutMs: 30_000,
      signal: controller.signal
    });

    expect(result).toMatchObject({
      ok: false,
      status: "cancelled",
      error: "run aborted",
      outputs: [],
      nodeErrors: []
    });
  });
});
