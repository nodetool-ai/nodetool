import type { CreateFeedItem } from "../createFeed";
import {
  applyTakeToPrompt,
  canEditFeedItem,
  canOpenAsWorkflow,
  canUseFeedItem,
  generationToWorkflowGraph,
  retakeRequest
} from "../createActions";
import { createDraftOf, useCreateViewStore } from "../../../stores/CreateViewStore";
import useMediaGenerationStore from "../../../stores/MediaGenerationStore";

const item = (overrides: Partial<CreateFeedItem> = {}): CreateFeedItem => ({
  key: "g:a",
  kind: "video",
  status: "generated",
  prompt: "dolly in",
  model: "wan",
  presetIds: [],
  assetId: "a",
  asset: null,
  createdAt: 1,
  error: null,
  generation: null,
  request: { mode: "video", provider: "fake", model: "wan-2.2", duration: 5, seed: 11 },
  ...overrides
});

const templateText = (graph: ReturnType<typeof generationToWorkflowGraph>): string => {
  const template = graph.nodes.find((node) => node.id === "template");
  return String((template?.data as { string?: string } | undefined)?.string ?? "");
};

describe("retakeRequest", () => {
  it("resends the settings and prompt with a new seed and the same presets", () => {
    const request = retakeRequest(item({ presetIds: ["camera.arc"] }));
    expect(request).toMatchObject({
      mode: "video",
      provider: "fake",
      model: "wan-2.2",
      duration: 5,
      prompt: "dolly in",
      preset_ids: ["camera.arc"]
    });
    expect(request?.seed).not.toBe(11);
  });

  it("returns null when the settings are unknown", () => {
    expect(retakeRequest(item({ request: null }))).toBeNull();
  });
});

describe("open as workflow", () => {
  it("is offered for every generated take (with or without presets) and plain library media supports Use/Edit", () => {
    expect(canOpenAsWorkflow(item())).toBe(true);
    expect(canOpenAsWorkflow(item({ presetIds: ["camera.arc"] }))).toBe(true);
    expect(
      canOpenAsWorkflow(
        item({ kind: "audio", request: { mode: "audio", provider: "openai", model: "tts-1" } })
      )
    ).toBe(true);
    expect(
      canOpenAsWorkflow(
        item({ kind: "audio", request: { mode: "music", provider: "fal_ai", model: "musicgen" } })
      )
    ).toBe(true);
    expect(canOpenAsWorkflow(item({ presetIds: ["camera.arc"], request: null }))).toBe(false);

    const libraryImage = item({
      kind: "image",
      prompt: null,
      request: null,
      assetId: "lib-img-1"
    });
    expect(canUseFeedItem(libraryImage)).toBe(true);
    expect(canEditFeedItem(libraryImage)).toBe(true);
  });

  it("offers Edit for every finished image, video, and audio, generated or not", () => {
    for (const kind of ["image", "video", "audio"] as const) {
      expect(canEditFeedItem(item({ kind, assetId: "a1" }))).toBe(true);
      expect(canEditFeedItem(item({ kind, request: null, assetId: "a1" }))).toBe(true);
    }
    // A take still running has no file to edit, even with a workflow target.
    expect(canEditFeedItem(item({ assetId: null }))).toBe(false);
  });

  it("builds a preset-free workflow for plain image, speech, and music takes", () => {
    const imgGraph = generationToWorkflowGraph(
      item({
        kind: "image",
        prompt: "a red fox",
        request: { mode: "image", provider: "fal_ai", model: "flux" }
      })
    );
    expect(imgGraph.nodes.find((n) => n.id === "generate")?.type).toBe("nodetool.image.TextToImage");
    expect((imgGraph.nodes.find((n) => n.id === "prompt")?.data as Record<string, unknown>).value).toBe("a red fox");

    const ttsGraph = generationToWorkflowGraph(
      item({
        kind: "audio",
        prompt: "hello world",
        request: { mode: "audio", provider: "openai", model: "tts-1", voice: "nova", speed: 1.1 }
      })
    );
    expect(ttsGraph.nodes.find((n) => n.id === "generate")?.type).toBe("nodetool.audio.TextToSpeech");

    const musicGraph = generationToWorkflowGraph(
      item({
        kind: "audio",
        prompt: "ambient synth",
        request: { mode: "music", provider: "fal_ai", model: "musicgen", duration: 15 }
      })
    );
    expect(musicGraph.nodes.find((n) => n.id === "generate")?.type).toBe("nodetool.audio.TextToMusic");
  });

  it("loads a take's prompt, mode, model, and references back into the prompt bar on Use", () => {
    const take = item({
      kind: "image",
      prompt: "stormy lighthouse",
      request: {
        mode: "image_edit",
        provider: "fal_ai",
        model: "kontext",
        source_asset_id: "src-1"
      }
    });
    expect(canUseFeedItem(take)).toBe(true);
    applyTakeToPrompt(take, "session-use-test");

    const draft = createDraftOf(useCreateViewStore.getState(), "session-use-test");
    expect(draft.mode).toBe("image_edit");
    expect(draft.prompt).toBe("stormy lighthouse");
    expect(draft.references).toEqual([
      { assetId: "src-1", contentType: "image/png", name: "src-1" }
    ]);
    expect(useMediaGenerationStore.getState().imageEdit.model?.id).toBe("kontext");
  });

  it("builds the graph presetToWorkflow returns for one preset", () => {
    const graph = generationToWorkflowGraph(item({ presetIds: ["camera.arc"] }));
    expect(graph.nodes.map((node) => node.id)).toEqual([
      "prompt",
      "template",
      "generate",
      "output"
    ]);
    expect(templateText(graph)).toContain("{{ prompt }}");
    const generate = graph.nodes.find((node) => node.id === "generate");
    expect(generate?.type).toBe("nodetool.video.TextToVideo");
    expect(generate?.ui_properties).toEqual({ position: { x: 680, y: 80 } });
  });

  it("compiles a stack into the template", () => {
    const single = generationToWorkflowGraph(item({ presetIds: ["camera.arc"] }));
    const stacked = generationToWorkflowGraph(
      item({ presetIds: ["camera.arc", "camera.speed-ramp"] })
    );
    expect(templateText(stacked).length).toBeGreaterThan(templateText(single).length);
  });

  it("refuses a preset the catalogue no longer ships", () => {
    expect(() =>
      generationToWorkflowGraph(item({ presetIds: ["camera.gone"] }))
    ).toThrow("camera.gone");
  });
});

it("ejects a restyle to VideoToVideo with the source video and original prompt", () => {
  const graph = generationToWorkflowGraph(item({ prompt: "A neon street", presetIds: ["effect.restyle-anime"], request: { mode: "video_edit", provider: "fake", model: "fake-video", source_asset_id: "0123456789abcdef0123456789abcdef" } }));
  expect(graph.nodes.find(n => n.id === "generate")?.type).toBe("nodetool.video.VideoToVideo");
  expect((graph.nodes.find(n => n.id === "prompt")?.data as Record<string, unknown>).value).toBe("A neon street");
  expect((graph.nodes.find(n => n.id === "video")?.data as Record<string, unknown>).value).toEqual({ type: "video", asset_id: "0123456789abcdef0123456789abcdef" });
});
