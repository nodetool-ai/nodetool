import { describe, expect, it } from "vitest";
import {
  compilePresets,
  createCatalog,
  presetSchema,
  presetToWorkflow,
  renderedWorkflow,
  storyboardRenderToWorkflow
} from "../src/index.js";

const model = { provider: "fake", id: "veo-3", path: "/models/local" };
const preset = presetSchema.parse({
  id: "camera.test", version: 1, kind: "camera", name: "Test", description: "Test",
  modes: ["video", "image_to_video", "reference_to_video", "image", "image_edit"],
  prompt: { default: "Fallback", veo: { prefix: "Start", suffix: "End" } }, params: { resolution: "720p" }
});

describe("presetToWorkflow", () => {
  it.each(preset.modes)("builds %s with the shared compile and selected model", (mode) => {
    const graph = presetToWorkflow(preset, { model, mode });
    expect(graph.nodes.find(n => n.id === "template")?.data.string).toBe(
      compilePresets([preset.id], { catalog: createCatalog([preset]), mode, modelId: model.id, prompt: "{{ prompt }}" }).prompt
    );
    expect(graph.nodes.find(n => n.id === "generate")?.data).toMatchObject({ resolution: "720p", model });
    expect(graph.edges).toContainEqual(expect.objectContaining({ source: "prompt", target: "template", targetHandle: "prompt" }));
  });
  it("preserves replace fragments", () => {
    const graph = presetToWorkflow({ ...preset, prompt: { default: { replace: "Fixed direction" } } }, { model, mode: "video" });
    expect(graph.nodes.find(n => n.id === "template")?.data.string).toBe("Fixed direction");
  });
  it("rejects unsupported modes", () => {
    expect(() => presetToWorkflow({ ...preset, modes: ["image"] }, { model, mode: "video" })).toThrow(/does not support/);
  });
  it("resolves a named graph and returns an independent editable copy", () => {
    const named = { ...preset, workflow: "hand-built" };
    const graph = presetToWorkflow(preset, { model, mode: "video" });
    expect(() => presetToWorkflow(named, { model, mode: "video" })).toThrow(/resolver/);
    const result = presetToWorkflow(named, { model, mode: "video", resolveWorkflow: name => {
      expect(name).toBe("hand-built");
      return graph;
    } });
    expect(result).toEqual(graph);
    expect(result).not.toBe(graph);
  });
  it("maps duration_seconds to duration on generator node data", () => {
    const timed = presetSchema.parse({
      id: "camera.timed",
      version: 1,
      kind: "camera",
      name: "Timed",
      description: "Timed",
      modes: ["video"],
      prompt: { default: "Push in." },
      params: { duration_seconds: 6, resolution: "1080p" }
    });
    const graph = presetToWorkflow(timed, { model, mode: "video" });
    const data = graph.nodes.find(node => node.id === "generate")?.data;
    expect(data).toMatchObject({ duration: 6, resolution: "1080p" });
    expect(data).not.toHaveProperty("duration_seconds");
  });
  it("resolves managed nodetool delegates for family fragments and params while keeping the selected model", () => {
    const delegated = presetSchema.parse({
      id: "camera.delegated",
      version: 1,
      kind: "camera",
      name: "Delegated",
      description: "Delegated",
      modes: ["video"],
      prompt: { default: "Default wording.", seedance: "Seedance wording." },
      family_params: { seedance: { duration_seconds: 5 } }
    });
    const managedModel = { provider: "nodetool", id: "nodetool/seedance" };
    const graph = presetToWorkflow(delegated, { model: managedModel, mode: "video" });
    expect(graph.nodes.find(node => node.id === "template")?.data.string).toBe("{{ prompt }} Seedance wording.");
    const data = graph.nodes.find(node => node.id === "generate")?.data;
    expect(data).toMatchObject({
      duration: 5,
      model: expect.objectContaining({ provider: "nodetool", id: "nodetool/seedance" })
    });
    expect(data).not.toHaveProperty("duration_seconds");
  });
});

describe("renderedWorkflow and storyboardRenderToWorkflow", () => {
  it("maps recorded duration_seconds to duration on the generator node", () => {
    const direct = renderedWorkflow({ model, mode: "video" }, "A boat drifts.", {
      duration_seconds: 6,
      aspect_ratio: "16:9"
    });
    const directData = direct.nodes.find(node => node.id === "generate")?.data;
    expect(directData).toMatchObject({ duration: 6, aspect_ratio: "16:9" });
    expect(directData).not.toHaveProperty("duration_seconds");

    const explicit = renderedWorkflow({ model, mode: "video" }, "A boat drifts.", {
      duration: 8,
      duration_seconds: 6
    });
    const explicitData = explicit.nodes.find(node => node.id === "generate")?.data;
    expect(explicitData).toMatchObject({ duration: 8 });
    expect(explicitData).not.toHaveProperty("duration_seconds");

    const recorded = storyboardRenderToWorkflow({
      kind: "clip",
      model: "veo-3",
      prompt_hash: "h",
      aspect_ratio: "16:9",
      style_entity_id: null,
      recorded_at: "now",
      camera_preset_ids: [],
      look_preset_ids: [],
      generation: {
        mode: "image_to_video",
        provider: "fake",
        prompt: "A dancer leaps.",
        params: { duration_seconds: 5, aspect_ratio: "16:9" }
      }
    });
    const recordedData = recorded.nodes.find(node => node.id === "generate")?.data;
    expect(recordedData).toMatchObject({ duration: 5, aspect_ratio: "16:9" });
    expect(recordedData).not.toHaveProperty("duration_seconds");
  });
});

describe("video restyles", () => {
  it("connects a video source to the video-to-video generator", () => {
    const restyle = presetSchema.parse({
      id: "effect.restyle-test", version: 1, kind: "effect", name: "Restyle test",
      description: "Restyle", modes: ["video_edit"], inputs: ["video"],
      prompt: { default: "Paint every frame." }
    });
    const graph = presetToWorkflow(restyle, { model, mode: "video_edit" });
    expect(graph.nodes.find(node => node.id === "video")?.type).toBe("nodetool.input.VideoInput");
    expect(graph.nodes.find(node => node.id === "generate")?.type).toBe("nodetool.video.VideoToVideo");
    expect(graph.edges).toContainEqual(expect.objectContaining({ source: "video", target: "generate", targetHandle: "video" }));
  });
  it("does not wire a nonexistent image handle onto VideoToVideo", () => {
    const restyleWithImage = presetSchema.parse({
      id: "effect.restyle-image-input", version: 1, kind: "effect", name: "Restyle image",
      description: "Restyle", modes: ["video_edit"], inputs: ["image", "video"],
      prompt: { default: "Paint every frame." }
    });
    const graph = presetToWorkflow(restyleWithImage, { model, mode: "video_edit" });
    expect(graph.nodes.find(node => node.id === "generate")?.type).toBe("nodetool.video.VideoToVideo");
    expect(graph.edges.some(edge => edge.target === "generate" && edge.targetHandle === "image")).toBe(false);
    expect(graph.edges).toContainEqual(expect.objectContaining({ source: "video", target: "generate", targetHandle: "video" }));
  });
});
