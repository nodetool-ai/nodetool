/**
 * Stills an agent makes itself: `add_keyframe_version` from SVG markup or a
 * sketch, and `edit_keyframe_svg` on an SVG still. Each case reads the stored
 * board and the stored asset back, so an op that reports success and writes
 * nothing fails here.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import {
  Asset,
  ImageDocument,
  ModelObserver,
  Storyboard,
  initTestDb
} from "@nodetool-ai/models";
import type { StoryboardDocument } from "@nodetool-ai/models";
import type { Shot } from "@nodetool-ai/protocol";
import { encodeSketchLayerData } from "@nodetool-ai/protocol/api-schemas/sketch.js";
import type { ProcessingContext } from "@nodetool-ai/runtime";

import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"><rect width="160" height="90" fill="#123456"/><circle cx="80" cy="45" r="20" fill="red"/></svg>';

interface StoredAsset {
  name: string;
  contentType: string;
  content: Uint8Array;
}

/** A context whose assets live in a map, readable back through asset:// refs. */
function memoryContext(userId = "u1") {
  const assets = new Map<string, StoredAsset>();
  let next = 0;
  const context = {
    userId,
    hasModelInterface: (name: string) => name === "createAsset",
    // A real host writes an asset row too, and edit_storyboard checks it.
    createAsset: async (asset: StoredAsset) => {
      next += 1;
      const id = next.toString(16).padStart(32, "0");
      assets.set(id, asset);
      await Asset.create<Asset>({
        id,
        user_id: userId,
        name: asset.name,
        content_type: asset.contentType
      });
      return { id };
    },
    resolveAssetBytes: async (uri: string) => {
      const id = uri.slice("asset://".length).split(".")[0] ?? "";
      return { bytes: assets.get(id)?.content ?? null };
    }
  } as unknown as ProcessingContext;
  return { context, assets };
}

const store = (
  assets: Map<string, StoredAsset>,
  id: string,
  contentType: string,
  text: string
): void => {
  assets.set(id, {
    name: id,
    contentType,
    content: new TextEncoder().encode(text)
  });
};

const shot = (overrides: Partial<Shot> & { id: string; index: number }): Shot => ({
  type: "shot",
  action: `beat ${overrides.index}`,
  status: "planned",
  ...overrides
});

async function makeBoard(shots: Shot[]): Promise<Storyboard> {
  return Storyboard.create<Storyboard>({
    user_id: "u1",
    project_id: "default",
    name: "Board",
    document: JSON.stringify({
      screenplay: { type: "screenplay", id: "sp-1", title: "T", shots: [], scenes: [] },
      brief: "",
      style: "",
      entityIds: [],
      aspectRatio: "16:9",
      setupStage: "done",
      genre: "",
      shots
    })
  });
}

const reread = async (id: string): Promise<StoryboardDocument> => {
  const row = await Storyboard.findById(id);
  if (!row) throw new Error(`no board ${id}`);
  return (row as Storyboard).toDocument();
};

interface EditResult {
  applied: number;
  failed: number;
  ops: { op: string; ok: boolean; error?: string; result?: Record<string, unknown> }[];
}

const edit = async (
  context: ProcessingContext,
  boardId: string,
  ops: Record<string, unknown>[]
): Promise<EditResult> =>
  (await createCapabilityRun({ context, gate: UNGATED }).invoke("edit_storyboard", {
    storyboard_id: boardId,
    ops
  })) as EditResult;

const text = (asset: StoredAsset | undefined): string =>
  new TextDecoder().decode(asset?.content ?? new Uint8Array());

describe("stills an agent draws", () => {
  beforeEach(() => initTestDb());
  afterEach(() => ModelObserver.clear());

  it("saves SVG markup as an SVG asset and selects it as the still", async () => {
    const { context, assets } = memoryContext();
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);

    const result = await edit(context, board.id, [
      { op: "add_keyframe_version", target: "s1", svg: SVG }
    ]);

    expect(result.failed).toBe(0);
    const doc = await reread(board.id);
    const assetId = doc.shots[0].keyframe?.asset_id ?? "";
    expect(assets.get(assetId)?.contentType).toBe("image/svg+xml");
    expect(assets.get(assetId)?.name).toMatch(/\.svg$/);
    expect(text(assets.get(assetId))).toBe(SVG);
    expect(doc.shots[0].keyframe_versions).toHaveLength(1);
    expect(doc.shots[0].status).toBe("keyframe_ready");
  });

  it("refuses markup that is not an SVG document and saves nothing", async () => {
    const { context, assets } = memoryContext();
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);

    const result = await edit(context, board.id, [
      { op: "add_keyframe_version", target: "s1", svg: "<div>not a picture</div>" },
      { op: "add_keyframe_version", target: "s1", svg: "<svg><rect></svg>" }
    ]);

    expect(result.ops[0].error).toMatch(/rooted at <svg>/);
    expect(result.ops[1].error).toMatch(/does not parse/);
    expect(assets.size).toBe(0);
    expect((await reread(board.id)).shots[0].keyframe).toBeUndefined();
  });

  it("takes exactly one source", async () => {
    const { context } = memoryContext();
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);

    const result = await edit(context, board.id, [
      { op: "add_keyframe_version", target: "s1", svg: SVG, asset_id: "a1" },
      { op: "add_keyframe_version", target: "s1" }
    ]);

    expect(result.ops[0].error).toMatch(/exactly one of/);
    expect(result.ops[1].error).toMatch(/exactly one of/);
  });

  it("refuses an asset that is not an image", async () => {
    const { context } = memoryContext();
    const audio = await Asset.create<Asset>({
      id: "c".repeat(32),
      user_id: "u1",
      name: "voice.mp3",
      content_type: "audio/mpeg"
    });
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);

    const result = await edit(context, board.id, [
      { op: "add_keyframe_version", target: "s1", asset_id: audio.id }
    ]);

    expect(result.ops[0].error).toMatch(/audio\/mpeg, not an image/);
    expect((await reread(board.id)).shots[0].keyframe).toBeUndefined();
  });

  it("edits one passage of an SVG still into a new version", async () => {
    const { context, assets } = memoryContext();
    const original = "a".repeat(32);
    store(assets, original, "image/svg+xml", SVG);
    const still = { type: "image" as const, asset_id: original, uri: `asset://${original}.svg` };
    const board = await makeBoard([
      shot({ id: "s1", index: 0, status: "keyframe_ready", keyframe: still, keyframe_versions: [still] })
    ]);

    const result = await edit(context, board.id, [
      { op: "edit_keyframe_svg", target: "s1", find: 'fill="red"', replace: 'fill="gold"' }
    ]);

    expect(result.failed).toBe(0);
    expect(result.ops[0].op).toBe("edit_keyframe_svg");
    const doc = await reread(board.id);
    const versions = doc.shots[0].keyframe_versions ?? [];
    expect(versions.map((v) => v.asset_id)[0]).toBe(original);
    expect(versions).toHaveLength(2);
    const edited = doc.shots[0].keyframe?.asset_id ?? "";
    expect(edited).not.toBe(original);
    expect(doc.shots[0].keyframe).toMatchObject({ edited_from: original });
    expect(text(assets.get(edited))).toBe(SVG.replace('fill="red"', 'fill="gold"'));
    // The original asset is a take, untouched.
    expect(text(assets.get(original))).toBe(SVG);
  });

  it("refuses an edit whose passage is missing, repeated or breaks the markup", async () => {
    const { context, assets } = memoryContext();
    const original = "a".repeat(32);
    store(assets, original, "image/svg+xml", SVG);
    const still = { type: "image" as const, asset_id: original, uri: `asset://${original}.svg` };
    const board = await makeBoard([
      shot({ id: "s1", index: 0, keyframe: still, keyframe_versions: [still] })
    ]);

    const result = await edit(context, board.id, [
      { op: "edit_keyframe_svg", target: "s1", find: "fill=\"blue\"", replace: "x" },
      { op: "edit_keyframe_svg", target: "s1", find: "fill=", replace: "x" },
      { op: "edit_keyframe_svg", target: "s1", find: "</svg>", replace: "" }
    ]);

    expect(result.ops[0].error).toMatch(/does not occur/);
    expect(result.ops[1].error).toMatch(/more than once/);
    expect(result.ops[2].error).toMatch(/does not parse/);
    expect(assets.size).toBe(1);
    expect((await reread(board.id)).shots[0].keyframe_versions).toHaveLength(1);
  });

  it("refuses to edit a raster still as markup", async () => {
    const { context, assets } = memoryContext();
    const png = "b".repeat(32);
    assets.set(png, {
      name: "still.png",
      contentType: "image/png",
      content: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    });
    const still = { type: "image" as const, asset_id: png, uri: `asset://${png}.png` };
    const board = await makeBoard([
      shot({ id: "s1", index: 0, keyframe: still, keyframe_versions: [still] })
    ]);

    const result = await edit(context, board.id, [
      { op: "edit_keyframe_svg", target: "s1", find: "x", replace: "y" }
    ]);

    expect(result.ops[0].error).toMatch(/not an SVG/);
  });

  it("renders a sketch to PNG, keeps the sketch id, and re-renders on a second add", async () => {
    const { context, assets } = memoryContext();
    const canvas = createCanvas(40, 20);
    const ctx2d = canvas.getContext("2d");
    ctx2d.fillStyle = "#00ff00";
    ctx2d.fillRect(0, 0, 40, 20);
    const bounds = { x: 0, y: 0, width: 40, height: 20 };
    const sketch = await ImageDocument.create<ImageDocument>({
      user_id: "u1",
      project_id: "default",
      name: "Layout",
      width: 40,
      height: 20,
      background_color: "#ffffff",
      document: JSON.stringify({
        sketch: {
          version: 1,
          canvas: { width: 40, height: 20, backgroundColor: "#ffffff" },
          layers: [
            {
              id: "l1",
              name: "l1",
              type: "raster",
              visible: true,
              opacity: 1,
              blendMode: "normal",
              alphaLock: false,
              data: encodeSketchLayerData(
                `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`,
                bounds
              ),
              transform: { kind: "affine", x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
              contentBounds: bounds,
              effects: []
            }
          ],
          activeLayerId: "",
          maskLayerId: null
        },
        layerBindings: []
      })
    });
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);

    await edit(context, board.id, [
      { op: "add_keyframe_version", target: "s1", sketch_id: sketch.id },
      { op: "add_keyframe_version", target: "s1", sketch_id: sketch.id }
    ]);

    const doc = await reread(board.id);
    const versions = doc.shots[0].keyframe_versions ?? [];
    expect(versions).toHaveLength(2);
    expect(versions[0].asset_id).not.toBe(versions[1].asset_id);
    expect(doc.shots[0].keyframe).toMatchObject({ sketch_id: sketch.id });
    expect(assets.get(versions[1].asset_id ?? "")?.contentType).toBe("image/png");
  });

  it("reports a sketch that is not the caller's", async () => {
    const { context } = memoryContext();
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);

    const result = await edit(context, board.id, [
      { op: "add_keyframe_version", target: "s1", sketch_id: "ghost" }
    ]);

    expect(result.ops[0].error).toMatch(/Sketch ghost was not found/);
  });
});
