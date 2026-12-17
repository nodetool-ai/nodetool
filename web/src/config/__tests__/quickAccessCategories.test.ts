import {
  LEFT_PANEL_DIRECT,
  LEFT_PANEL_DRAWERS,
  LEFT_PANEL_MORE_GROUPS,
  LEFT_PANEL_TAB_DESTINATIONS,
  LEFT_PANEL_TOP_LEVEL,
  NODE_SUBCATEGORIES,
  RAIL_VIEW_LABEL_KEYS,
  filterNodesForCategory,
  getNodeSubcategory,
  getTopLevelCategory,
  isRailTabDestination
} from "../quickAccessCategories";
import { stub } from "../../test-utils/doubles";
import type { NodeMetadata, OutputSlot } from "../../stores/ApiTypes";
import type { NodeCategoryId } from "../../stores/PanelStore";

const slot = (kind: string): OutputSlot =>
  stub<OutputSlot>({ name: "output", type: { type: kind } });

const meta = (
  node_type: string,
  outputKind = "any",
  extra: Partial<NodeMetadata> = {}
): NodeMetadata =>
  stub<NodeMetadata>({
    node_type,
    title: node_type.split(".").pop() ?? node_type,
    namespace: node_type.split(".").slice(0, -1).join("."),
    outputs: [slot(outputKind)],
    description: "",
    ...extra
  });

const idsIn = (category: NodeCategoryId, all: NodeMetadata[]): string[] =>
  filterNodesForCategory(getNodeSubcategory(category)!, all).map(
    (m) => m.node_type
  );

describe("quickAccessCategories", () => {
  it("ships tab destinations, drawers, More, and the editor-only Nodes last", () => {
    const ids = LEFT_PANEL_TOP_LEVEL.map((c) => c.id);
    expect(ids).toEqual([
      "documents",
      "entities",
      "chats",
      "library",
      "more",
      "nodes"
    ]);
    expect(LEFT_PANEL_TAB_DESTINATIONS.map((c) => c.id)).toEqual([
      "documents",
      "entities"
    ]);
    expect(LEFT_PANEL_DRAWERS.map((c) => c.id)).toEqual(["chats", "library"]);
    expect(LEFT_PANEL_DIRECT.map((category) => category.id)).toEqual([
      "documents",
      "entities",
      "chats",
      "library"
    ]);
    expect(LEFT_PANEL_DIRECT[0]?.label).toBe("Documents");
    expect(LEFT_PANEL_DIRECT[1]?.label).toBe("References");
    expect(LEFT_PANEL_DIRECT[2]?.label).toBe("Chats");
    expect(LEFT_PANEL_DIRECT[3]?.label).toBe("Library");
    expect(isRailTabDestination("documents")).toBe(true);
    expect(isRailTabDestination("entities")).toBe(true);
    expect(isRailTabDestination("chats")).toBe(false);
    expect(RAIL_VIEW_LABEL_KEYS.library).toBeUndefined();
    expect(RAIL_VIEW_LABEL_KEYS.examples).toBeUndefined();
  });

  it("keeps More decluttered with Files and Skills only, without duplicating direct rail items", () => {
    const directIds = new Set(LEFT_PANEL_DIRECT.map((category) => category.id));
    expect(
      LEFT_PANEL_MORE_GROUPS.map((group) => ({
        id: group.id,
        views: group.categories.map((category) => category.id)
      }))
    ).toEqual([
      {
        id: "project",
        views: ["files"]
      },
      {
        id: "agent-tools",
        views: ["skills"]
      }
    ]);
    for (const group of LEFT_PANEL_MORE_GROUPS) {
      for (const category of group.categories) {
        expect(directIds.has(category.id)).toBe(false);
        expect(category.id).not.toBe("nodes");
        expect(category.id).not.toBe("more");
      }
    }
  });

  it("ships node sub-categories in order, leading with All", () => {
    const ids = NODE_SUBCATEGORIES.map((c) => c.id);
    expect(ids).toEqual([
      "all",
      "io",
      "image",
      "image-ai",
      "video",
      "video-ai",
      "audio",
      "audio-ai",
      "3d-models",
      "agents",
      "control-flow"
    ]);
  });

  it('"all" subcategory accepts every node', () => {
    const all = [
      meta("nodetool.image.Resize", "image"),
      meta("openai.agents.Foo", "str"),
      meta("nodetool.control.If", "any")
    ];
    expect(idsIn("all", all).sort()).toEqual([
      "nodetool.control.If",
      "nodetool.image.Resize",
      "openai.agents.Foo"
    ]);
  });

  it("lookup helpers return the right entries", () => {
    expect(getTopLevelCategory("nodes")?.label).toBe("Nodes");
    expect(getNodeSubcategory("image")?.label).toBe("Image");
    expect(getNodeSubcategory("image-ai")?.label).toBe("Image AI");
  });

  it("splits image outputs into non-AI processing and AI models", () => {
    const all = [
      meta("nodetool.image.Resize", "image"), // local processing
      meta("lib.image.Mask", "image_mask"), // local processing
      meta("fal.text_to_image.Flux", "image"), // AI: provider namespace
      meta("nodetool.image.TextToImage", "image", { auto_save_asset: true }), // AI: flag
      meta("c.GenC", "video") // not an image output
    ];
    expect(idsIn("image", all).sort()).toEqual([
      "lib.image.Mask",
      "nodetool.image.Resize"
    ]);
    expect(idsIn("image-ai", all).sort()).toEqual([
      "fal.text_to_image.Flux",
      "nodetool.image.TextToImage"
    ]);
  });

  it("splits video outputs into non-AI processing and AI models", () => {
    const all = [
      meta("nodetool.video.Trim", "video"),
      meta("fal.text_to_video.Veo", "video"),
      meta("nodetool.video.TextToVideo", "video", { auto_save_asset: true })
    ];
    expect(idsIn("video", all)).toEqual(["nodetool.video.Trim"]);
    expect(idsIn("video-ai", all).sort()).toEqual([
      "fal.text_to_video.Veo",
      "nodetool.video.TextToVideo"
    ]);
  });

  it("splits audio outputs into non-AI processing and AI models", () => {
    const all = [
      meta("nodetool.audio.Normalize", "audio"),
      meta("elevenlabs.text_to_speech.Tts", "audio")
    ];
    expect(idsIn("audio", all)).toEqual(["nodetool.audio.Normalize"]);
    expect(idsIn("audio-ai", all)).toEqual(["elevenlabs.text_to_speech.Tts"]);
  });

  it("3d-models matches model_3d outputs (AI and processing together)", () => {
    const all = [
      meta("nodetool.model3d.RepairMesh", "model_3d"),
      meta("fal.text_to_3d.Hunyuan", "model_3d"),
      meta("b.GenB", "image")
    ];
    expect(idsIn("3d-models", all).sort()).toEqual([
      "fal.text_to_3d.Hunyuan",
      "nodetool.model3d.RepairMesh"
    ]);
  });

  it("io matches `nodetool.input.*` and `nodetool.output.*`", () => {
    const all = [
      meta("nodetool.input.StringInput", "str"),
      meta("nodetool.output.Output", "any"),
      meta("nodetool.image.Resize", "image")
    ];
    const ids = idsIn("io", all);
    expect(ids).toContain("nodetool.input.StringInput");
    expect(ids).toContain("nodetool.output.Output");
    expect(ids).not.toContain("nodetool.image.Resize");
  });

  it("control-flow matches `nodetool.control.*`", () => {
    const all = [
      meta("nodetool.control.If", "any"),
      meta("nodetool.control.ForEach", "any"),
      meta("nodetool.image.Resize", "image")
    ];
    const ids = idsIn("control-flow", all);
    expect(ids).toContain("nodetool.control.If");
    expect(ids).toContain("nodetool.control.ForEach");
    expect(ids).not.toContain("nodetool.image.Resize");
  });

  it("agents matches any node under an `*.agents.*` namespace", () => {
    const all = [
      meta("nodetool.agents.Agent", "str"),
      meta("openai.agents.RealtimeAgent", "str"),
      meta("nodetool.image.Resize", "image")
    ];
    const ids = idsIn("agents", all);
    expect(ids).toContain("nodetool.agents.Agent");
    expect(ids).toContain("openai.agents.RealtimeAgent");
    expect(ids).not.toContain("nodetool.image.Resize");
  });
});
