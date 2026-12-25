/**
 * The `storyboards` capability module.
 *
 * A well-formed, correctly classified module; specs byte-identical to the
 * wire surface they replaced; and implementations that still render, revise, assemble,
 * and direct. `tests/storyboard-render-tools.test.ts` and
 * `tests/document-edit-tools.test.ts` run unmodified against those classes and
 * remain the deep behavioural net.
 */

import { productionRequirement } from "@nodetool-ai/protocol";
import { storyboardResponse } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { withGenerationSeam } from "./_helpers/generation-seam.js";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { capabilitySpec } from "../src/capabilities/index.js";
import {
  BaseProvider,
  ProcessingContext,
  type ImageModel as ProviderImageModel,
  type ImageToImageParams,
  type Message as ProviderMessage,
  type ProviderStreamItem,
  type TextToImageParams
} from "@nodetool-ai/runtime";
import {
  Asset,
  ModelObserver,
  Script,
  Storyboard,
  TimelineSequence,
  initTestDb
} from "@nodetool-ai/models";
import {
  clipPrompt,
  directClipPrompt,
  keyframePrompt
} from "@nodetool-ai/protocol";
import type { Scene, Shot } from "@nodetool-ai/protocol";
import { module as storyboards } from "../src/capabilities/storyboards.js";
import { createCapabilityRun, UNGATED } from "../src/capabilities/invoke.js";
import {
  capabilityCategoryFor,
  capabilityModuleIssues
} from "../src/capabilities/registry.js";
import { toolForCapabilityName } from "../src/capabilities/lazy-tool.js";
import { Tool } from "../src/tools/base-tool.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);

function mp4WithDuration(durationMs: number): Uint8Array {
  const box = (type: string, payload: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + payload.length);
    new DataView(out.buffer).setUint32(0, out.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(payload, 8);
    return out;
  };
  const header = new Uint8Array(100);
  const view = new DataView(header.buffer);
  view.setUint32(12, 1000);
  view.setUint32(16, durationMs);
  return box("moov", box("mvhd", header));
}

/** The same fake surface `tests/storyboard-render-tools.test.ts` builds. */
function ctx(userId = "u1") {
  const created: Array<{ id: string; bytes: Uint8Array }> = [];
  const context = {
    userId,
    runProviderPrediction: vi.fn(async (req: never) => {
      const request = req as unknown as { capability: string };
      return request.capability === "text_to_image" ? PNG : MP4;
    }),
    hasModelInterface: (name: string) => name === "createAsset",
    createAsset: vi.fn(
      async (args: {
        name: string;
        contentType: string;
        content: Uint8Array;
      }) => {
        const asset = await Asset.create<Asset>({
          user_id: "u1",
          name: args.name,
          content_type: args.contentType
        });
        created.push({ id: asset.id, bytes: args.content });
        return asset;
      }
    ),
    resolveAssetBytes: vi.fn(async (uri: string) => {
      const id = uri.replace("asset://", "").split(".")[0];
      return { bytes: created.find((c) => c.id === id)?.bytes };
    })
  };
  return withGenerationSeam(context) as unknown as ProcessingContext & {
    runProviderPrediction: ReturnType<typeof vi.fn>;
  };
}

const run = (context: ProcessingContext) =>
  createCapabilityRun({ context, gate: UNGATED });

const shot = (
  overrides: Partial<Shot> & { id: string; index: number }
): Shot => ({
  type: "shot",
  action: `action ${overrides.index}`,
  status: "planned",
  ...overrides
});

async function makeBoard(
  shots: Shot[],
  document: Partial<Record<string, unknown>> = {}
): Promise<Storyboard> {
  return Storyboard.create<Storyboard>({
    user_id: "u1",
    project_id: "default",
    name: "Board",
    document: JSON.stringify({
      screenplay: null,
      shots,
      brief: "",
      style: "moody neon",
      entityIds: [],
      aspectRatio: "16:9",
      directorModel: null,
      imageModel: { type: "image_model", id: "img-1", provider: "fal_ai" },
      videoModel: { type: "video_model", id: "vid-1", provider: "fal_ai" },
      ...document
    })
  });
}

/** A shot that assembles: rendered, with a persisted clip asset. */
const renderedShot = (
  id: string,
  index: number,
  scriptLineIds?: string[]
): Shot => {
  const base: Partial<Shot> & { id: string; index: number } = {
    id,
    index,
    status: "rendered",
    clip: { type: "video", asset_id: `clip-${id}` }
  };
  if (scriptLineIds) {
    base.script_line_ids = scriptLineIds;
  }
  return shot(base);
};

/** Two voiced lines, 1200ms and 800ms of audio. */
async function makeVoicedScript(): Promise<Script> {
  const take = (lineId: string, durationMs: number) => ({
    id: `take-${lineId}`,
    assetId: `asset-${lineId}`,
    durationMs,
    words: [{ word: lineId, startMs: 0, endMs: durationMs }],
    textSnapshot: `text of ${lineId}`,
    voiceSnapshot: null,
    createdAt: "2026-01-01T00:00:00.000Z"
  });
  const line = (lineId: string, durationMs: number) => ({
    id: lineId,
    speakerId: "sp1",
    text: `text of ${lineId}`,
    currentTakeId: `take-${lineId}`,
    takes: [take(lineId, durationMs)]
  });
  return Script.create<Script>({
    user_id: "u1",
    project_id: "default",
    name: "Script",
    document: JSON.stringify({
      cast: [
        {
          id: "sp1",
          name: "Narrator",
          voice: { provider: "openai", model: "tts-1", voice: "alloy" }
        }
      ],
      sections: [
        {
          id: "sec1",
          title: "Main",
          lines: [line("l1", 1200), line("l2", 800)]
        }
      ]
    })
  });
}

const sequenceOf = async (id: string): Promise<TimelineSequence> => {
  const row = await TimelineSequence.findById(id);
  if (!row) throw new Error(`No sequence ${id}`);
  return row;
};

/** Every capability paired with the `Tool` the belt builds for it. */
const PAIRS: Array<[string, () => Tool]> = [
  ["list_storyboards", () => toolForCapabilityName("list_storyboards")],
  ["create_storyboard", () => toolForCapabilityName("create_storyboard")],
  ["get_storyboard", () => toolForCapabilityName("get_storyboard")],
  [
    "render_storyboard_stills",
    () => toolForCapabilityName("render_storyboard_stills")
  ],
  [
    "render_storyboard_clips",
    () => toolForCapabilityName("render_storyboard_clips")
  ],
  [
    "revise_storyboard_clip",
    () => toolForCapabilityName("revise_storyboard_clip")
  ],
  [
    "assemble_storyboard_timeline",
    () => toolForCapabilityName("assemble_storyboard_timeline")
  ],
  ["edit_storyboard", () => toolForCapabilityName("edit_storyboard")],
  ["direct_storyboard", () => toolForCapabilityName("direct_storyboard")],
  [
    "extract_script_from_storyboard",
    () => toolForCapabilityName("extract_script_from_storyboard")
  ]
];

describe("storyboards capability module", () => {
  it("is well-formed and declares itself as storyboards", () => {
    expect(capabilityModuleIssues("storyboards", storyboards)).toEqual([]);
    expect(storyboards.exports.map((e) => e.spec.name)).toEqual([
      "finish_storyboard",
      "layout_storyboard",
      "preview_storyboard_design",
      "list_storyboards",
      "create_storyboard",
      "get_storyboard",
      "render_storyboard_stills",
      "render_storyboard_clips",
      "render_storyboard_scene_clips",
      "revise_storyboard_clip",
      "edit_storyboard_clip_range",
      "assemble_storyboard_timeline",
      "derive_shot_from_clip",
      "edit_storyboard",
      "direct_storyboard",
      "extract_script_from_storyboard",
      "delete_storyboard",
      "get_storyboard_one_take",
      "update_storyboard_one_take"
    ]);
  });

  it("classifies every export the way the gate's map does", () => {
    for (const entry of storyboards.exports) {
      expect([entry.spec.name, entry.spec.category]).toEqual([
        entry.spec.name,
        capabilityCategoryFor(entry.spec.name)
      ]);
    }
  });

  it("keeps the wire surface the belt offers", () => {
    for (const [name, make] of PAIRS) {
      const spec = storyboards.exports.find((e) => e.spec.name === name)?.spec;
      const tool = make();
      expect(spec).toBeDefined();
      expect(tool.name).toBe(name);
      expect(tool.description).toBe(spec?.description);
      expect(tool.inputSchema).toEqual(spec?.inputSchema);
    }
  });

  it("renders the user-facing messages", () => {
    const args = {
      storyboard_id: "b1",
      target: "s1",
      targets: ["s1", "s2"],
      ops: [{ op: "add_shot", action: "Wide" }]
    };
    for (const [name, make] of PAIRS) {
      const spec = storyboards.exports.find((e) => e.spec.name === name)!.spec;
      expect([name, spec.userMessage?.(args)]).toEqual([
        name,
        make().userMessage(args)
      ]);
    }
  });
});

describe("storyboards capability behaviour", () => {
  beforeEach(() => initTestDb());
  afterEach(() => ModelObserver.clear());

  it("returns the new board id under `id` as well as `storyboard_id`", async () => {
    const created = (await run(ctx()).invoke("create_storyboard", {
      name: "Ids"
    })) as { storyboard_id: string; id: string };
    // Reading `.id` off this result and passing the undefined onward is what a
    // create/edit pair actually did; the edit then blamed a missing argument.
    expect(created.id).toBe(created.storyboard_id);
    expect(typeof created.id).toBe("string");
  });

  it("set_board stores the board's image and video models", async () => {
    const context = ctx();
    const created = (await run(context).invoke("create_storyboard", {
      name: "Models"
    })) as { storyboard_id: string };

    const imageModel = {
      type: "image_model",
      provider: "atlascloud",
      id: "openai/gpt-image-2/text-to-image"
    };
    const edited = (await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [{ op: "set_board", image_model: imageModel }]
    })) as { applied: number };
    expect(edited.applied).toBe(1);

    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: created.storyboard_id
    })) as { image_model: Record<string, unknown> | null };
    // Before this the keys were dropped silently: the op reported success and
    // the render then refused for want of a model.
    expect(read.image_model).toMatchObject({
      provider: "atlascloud",
      id: "openai/gpt-image-2/text-to-image"
    });
  });

  it("casts entities through the op name the browser tool goes by", async () => {
    const context = ctx();
    const created = (await run(context).invoke("create_storyboard", {
      name: "Cast"
    })) as { storyboard_id: string };

    // The browser tool is `ui_storyboard_set_entities`, so a script written
    // against it reaches for `set_entities` here. That used to be refused with
    // a list of five op names, none of which said which one takes entity_ids.
    const edited = (await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [{ op: "set_entities", entity_ids: ["style-1", "char-1"] }]
    })) as { applied: number; failed: number };
    expect(edited.failed).toBe(0);
    expect(edited.applied).toBe(1);

    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: created.storyboard_id
    })) as { entity_ids: string[] };
    expect(read.entity_ids).toEqual(["style-1", "char-1"]);
  });

  it("set_board persists narration and music direction for timeline assembly", async () => {
    const board = await makeBoard([renderedShot("s1", 0)]);
    const context = ctx();
    const edited = await run(context).invoke("edit_storyboard", {
      storyboard_id: board.id,
      ops: [
        {
          op: "set_board",
          narration: "A quiet town at dusk.",
          music_prompt: "Soft piano."
        }
      ]
    });
    expect(edited).toMatchObject({ applied: 1, failed: 0 });
    expect(
      await run(context).invoke("get_storyboard", {
        storyboard_id: board.id
      })
    ).toMatchObject({
      narration: "A quiet town at dusk.",
      music_prompt: "Soft piano."
    });

    const saved = await Storyboard.findById(board.id);
    expect(saved?.toDocument().screenplay).toMatchObject({
      type: "screenplay",
      narration: "A quiet town at dusk.",
      music_prompt: "Soft piano."
    });
    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      {
        storyboard_id: board.id
      }
    )) as { timeline_id: string };
    const timeline = (await sequenceOf(assembled.timeline_id)).toDocument();
    expect(timeline.clips.map((clip) => clip.prompt)).toEqual(
      expect.arrayContaining(["A quiet town at dusk.", "Soft piano."])
    );
  });

  it("edits and reads storyboard motion-graphics intent", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 }), shot({ id: "s2", index: 1 })]);
    const context = ctx();
    const graphics = {
      mode: "hybrid",
      direction: "Keep the exact packshot while the offer builds around it.",
      elements: [
        {
          id: "headline",
          kind: "text",
          role: "headline",
          text: "NEW DROP",
          direction: "Reveal from behind the product."
        },
        {
          id: "logo",
          kind: "asset",
          role: "logo",
          asset_id: "asset-logo"
        }
      ]
    };
    const motionDesign = {
      direction: "A yellow line ties the whole cut together.",
      transitions: [
        {
          from_shot_id: "s1",
          to_shot_id: "s2",
          direction: "Carry the line through the cut."
        }
      ],
      continuities: [
        {
          id: "yellow-line",
          shot_ids: ["s1", "s2"],
          direction: "Persist across both shots."
        }
      ]
    };

    const edited = await run(context).invoke("edit_storyboard", {
      storyboard_id: board.id,
      ops: [
        { op: "update_shot", target: "s1", graphics },
        { op: "set_board", motion_design: motionDesign }
      ]
    });
    expect(edited).toMatchObject({ applied: 2, failed: 0 });

    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: board.id
    })) as {
      motion_design: unknown;
      shots: Array<{ id: string; graphics?: unknown }>;
    };
    expect(read.motion_design).toEqual(motionDesign);
    expect(read.shots.find((entry) => entry.id === "s1")?.graphics).toEqual(
      graphics
    );

    const saved = await Storyboard.findById(board.id);
    expect(saved?.toDocument().screenplay?.motion_design).toEqual(motionDesign);
    expect(saved?.toDocument().shots[0].graphics).toEqual(graphics);
    expect(storyboardResponse.safeParse(saved?.toResponse()).error?.issues ?? []).toEqual([]);
    expect(JSON.parse(saved!.document).screenplay.shots).toEqual(saved?.toDocument().shots);
  });

  it("edits and reads per-shot social-ad production policy", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);
    const policy = {
      media_strategy: "still_motion_graphics",
      protected_inputs: [
        {
          id: "packshot",
          kind: "product",
          asset_id: "asset-product",
          allowed_transformations: ["position", "scale", "crop", "composite"]
        },
        {
          id: "price",
          kind: "exact_text",
          value: "€29",
          allowed_transformations: ["position", "scale"]
        }
      ]
    };

    expect(
      await run(ctx()).invoke("edit_storyboard", {
        storyboard_id: board.id,
        ops: [{ op: "update_shot", target: "s1", production: policy }]
      })
    ).toMatchObject({ applied: 1, failed: 0 });

    const read = (await run(ctx()).invoke("get_storyboard", {
      storyboard_id: board.id
    })) as { shots: Array<{ id: string; production?: unknown }> };
    expect(read.shots.find((entry) => entry.id === "s1")?.production).toEqual(
      productionRequirement.parse(policy)
    );
    expect((await Storyboard.findById(board.id))?.toDocument().shots[0].production).toEqual(
      productionRequirement.parse(policy)
    );
  });

  it("keeps a camera sent as one sentence as structured direction", async () => {
    // Boards holding a string camera failed storyboards.get with a ZodError.
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);

    expect(
      await run(ctx()).invoke("edit_storyboard", {
        storyboard_id: board.id,
        ops: [
          { op: "update_shot", target: "s1", camera: "Close-up pushing in rapidly" }
        ]
      })
    ).toMatchObject({ applied: 1, failed: 0 });

    expect(
      (await Storyboard.findById(board.id))?.toDocument().shots[0].camera
    ).toEqual({ movement: "Close-up pushing in rapidly" });
  });

  it("stores full owned source IDs from add/update graphics, production and board cast edits", async () => {
    const id = "a".repeat(32);
    await new Asset({id, user_id: "u1", name: "Product", content_type: "image/png"}).save();
    const board = await makeBoard([shot({id: "s1", index: 0})]);
    const graphics = (assetId: string) => ({mode: "graphics_first", elements: [{id: "product", kind: "asset", role: "product", asset_id: assetId, entity_id: assetId}]});
    const edited = await run(ctx()).invoke("edit_storyboard", {
      storyboard_id: board.id,
      ops: [
        {op: "add_shot", action: "Product", graphics: graphics(id.slice(0, 12))},
        {op: "update_shot", target: "s1", graphics: graphics(id), production: {protected_inputs: [{id: "product", kind: "product", asset_id: id.slice(0, 12), entity_id: id.slice(0, 12)}]}},
        {op: "set_board", entity_ids: [id.slice(0, 12)]}
      ]
    });
    expect(edited).toMatchObject({applied: 3, failed: 0});
    const document = (await Storyboard.findById(board.id))!.toDocument();
    expect(document.entityIds).toEqual([id]);
    for (const saved of document.shots) expect(saved.graphics?.elements?.[0]).toMatchObject({asset_id: id, entity_id: id});
    expect(document.shots[0].production?.protected_inputs[0]).toMatchObject({asset_id: id, entity_id: id});
  });

  it("rejects ambiguous and foreign source refs before persisting any edit in the batch", async () => {
    const prefix = "abcdef123456";
    for (const suffix of ["a", "b"]) await new Asset({id: prefix + suffix.repeat(20), user_id: "u1", name: "Product", content_type: "image/png"}).save();
    const foreign = "c".repeat(32);
    await new Asset({id: foreign, user_id: "another-user", name: "Private", content_type: "image/png"}).save();
    const board = await makeBoard([shot({id: "s1", index: 0})]);
    const before = board.toDocument();
    for (const assetId of [prefix, foreign, foreign.slice(0, 12)]) {
      const result = await run(ctx()).invoke("edit_storyboard", {
        storyboard_id: board.id,
        ops: [
          {op: "update_shot", target: "s1", action: "Must not persist"},
          {op: "add_shot", action: "Invalid source", graphics: {mode: "graphics_first", elements: [{id: "product", kind: "asset", asset_id: assetId}]}}
        ]
      });
      expect(result).toMatchObject({error: expect.stringMatching(/more than one row|unavailable/)});
      expect((await Storyboard.findById(board.id))!.toDocument()).toEqual(before);
      expect((await Storyboard.findById(board.id))!.revision).toBe(board.revision);
    }
  });

  it("keeps the revision when every op in a batch fails", async () => {
    const board = await makeBoard([]);
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = (await run(ctx()).invoke("edit_storyboard", {
        storyboard_id: board.id,
        expected_revision: board.revision,
        ops: [{ op: "add_shot", action: { description: "Wide" } }]
      })) as { applied: number; failed: number; revision: number; saved: boolean };
      expect(result).toMatchObject({ applied: 0, failed: 1, revision: board.revision, saved: false });
    }
    expect((await Storyboard.findById(board.id))!.revision).toBe(board.revision);
  });

  it("says add_shot got an object for action and shows the flat shape", async () => {
    const board = await makeBoard([]);
    const result = (await run(ctx()).invoke("edit_storyboard", {
      storyboard_id: board.id,
      ops: [{ op: "add_shot", action: { description: "Wide", duration_seconds: 4 } }]
    })) as { ops: Array<{ error: string }> };
    expect(result.ops[0].error).toContain("got an object for `action`");
    expect(result.ops[0].error).toContain('{"op": "add_shot", "action": "');
  });

  it("names the op when it is used as the key instead of `op`", async () => {
    const board = await makeBoard([]);
    const result = (await run(ctx()).invoke("edit_storyboard", {
      storyboard_id: board.id,
      ops: [{ add_shot: { action: "Wide" } }]
    })) as { error: string };
    expect(result.error).toContain("ops[0] has no `op` field");
    expect(result.error).toContain('{"op": "add_shot", ...fields}');
    expect(result.error).not.toContain("undefined");
  });

  it("refuses malformed storyboard graphics intent without saving it", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);
    const before = board.toDocument();

    const result = await run(ctx()).invoke("edit_storyboard", {
      storyboard_id: board.id,
      ops: [
        {
          op: "update_shot",
          target: "s1",
          graphics: { mode: "magic" }
        },
        {
          op: "set_board",
          motion_design: {
            transitions: [{ from_shot_id: "s1" }]
          }
        }
      ]
    });

    expect(result).toMatchObject({ applied: 0, failed: 2 });
    expect((await Storyboard.findById(board.id))?.toDocument()).toEqual(before);
  });

  it("set_board changes only supplied screenplay direction and accepts empty text to clear it", async () => {
    const screenplay = {
      type: "screenplay",
      id: "sp_existing",
      title: "Evening",
      logline: "A return home.",
      style_bible: "Amber light.",
      script_id: "linked-script",
      shots: [],
      scenes: [],
      narration: "Old narration.",
      music_prompt: "Old score."
    };
    const board = await makeBoard([shot({ id: "s1", index: 0 })], {
      screenplay
    });
    const context = ctx();
    expect(
      await run(context).invoke("edit_storyboard", {
        storyboard_id: board.id,
        ops: [{ op: "set_board", narration: "New narration." }]
      })
    ).toMatchObject({ applied: 1, failed: 0 });
    expect(
      (await Storyboard.findById(board.id))?.toDocument().screenplay
    ).toEqual({
      ...screenplay,
      shots: [shot({id: "s1", index: 0})],
      narration: "New narration."
    });
    expect(
      await run(context).invoke("edit_storyboard", {
        storyboard_id: board.id,
        ops: [{ op: "set_board", narration: "", music_prompt: "" }]
      })
    ).toMatchObject({ applied: 1, failed: 0 });
    expect(
      (await Storyboard.findById(board.id))?.toDocument().screenplay
    ).toEqual({
      ...screenplay,
      shots: [shot({id: "s1", index: 0})],
      narration: "",
      music_prompt: ""
    });
  });

  it.each([
    { narration: 42 },
    { music_prompt: false },
    { narration: null },
    { narration: "Valid", music_prompt: {} }
  ])(
    "set_board refuses malformed screenplay direction without applying the op: %j",
    async (direction) => {
      const board = await makeBoard([]);
      const before = board.toDocument();
      const result = await run(ctx()).invoke("edit_storyboard", {
        storyboard_id: board.id,
        ops: [{ op: "set_board", brief: "Must not be saved", ...direction }]
      });
      expect(result).toMatchObject({ applied: 0, failed: 1 });
      expect((await Storyboard.findById(board.id))?.toDocument()).toEqual(
        before
      );
    }
  );

  it("still refuses an op name that means nothing", async () => {
    const context = ctx();
    const created = (await run(context).invoke("create_storyboard", {
      name: "Bogus"
    })) as { storyboard_id: string };
    const refused = (await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [{ op: "set_everything", entity_ids: ["a"] }]
    })) as { error?: string };
    expect(refused.error).toMatch(/expected one of/);
  });

  it("set_board clears a model when passed null", async () => {
    const context = ctx();
    const created = (await run(context).invoke("create_storyboard", {
      name: "Clear"
    })) as { storyboard_id: string };
    await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [{ op: "set_board", video_model: { provider: "fal_ai", id: "x" } }]
    });
    await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [{ op: "set_board", video_model: null }]
    });
    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: created.storyboard_id
    })) as { video_model: unknown };
    expect(read.video_model).toBeNull();
  });

  it("refuses an op key it does not know instead of dropping it", async () => {
    const context = ctx();
    const created = (await run(context).invoke("create_storyboard", {
      name: "Unknown keys"
    })) as { storyboard_id: string };

    const refused = (await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      // `set_entities` is the op name a caller reached for; it does not exist,
      // and passing its argument to set_board used to succeed and change nothing.
      ops: [{ op: "set_board", entities: ["a", "b"] }]
    })) as {
      applied: number;
      failed: number;
      ops: Array<{ error?: string }>;
    };
    expect(refused.applied).toBe(0);
    expect(refused.failed).toBe(1);
    expect(refused.ops[0].error).toContain("`entities`");
    expect(refused.ops[0].error).toContain("entity_ids");
  });

  it("sets a shot's duration source, and refuses an unknown one", async () => {
    const context = ctx();
    const created = (await run(context).invoke("create_storyboard", {
      name: "Interview"
    })) as { storyboard_id: string };

    const edited = (await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [
        {
          op: "add_shot",
          action: "Talking head",
          duration_seconds: 4,
          duration_source: "audio"
        }
      ]
    })) as { applied: number };
    expect(edited.applied).toBe(1);

    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: created.storyboard_id
    })) as { shots: Array<{ id: string; duration_source?: string }> };
    expect(read.shots[0].duration_source).toBe("audio");

    const refused = (await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [
        {
          op: "update_shot",
          target: read.shots[0].id,
          duration_source: "vibes"
        }
      ]
    })) as { failed: number; ops: Array<{ ok: boolean; error?: string }> };
    expect(refused.failed).toBe(1);
    expect(refused.ops[0].error).toContain('"audio" or "manual"');
  });

  it("refuses a shot field it does not set, instead of dropping it", async () => {
    // `{op: "update_shot", target, clip: "asset://…"}` came back applied: 1
    // and changed nothing. The session read that as the board rejecting its
    // asset rather than as the op ignoring a field it never had, and went
    // looking for a different way to attach media that does not exist.
    const context = ctx();
    const created = (await run(context).invoke("create_storyboard", {
      name: "The Last Drop"
    })) as { storyboard_id: string };
    await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [{ op: "add_shot", action: "Desert push-in" }]
    });
    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: created.storyboard_id
    })) as { shots: Array<{ id: string }> };

    const refused = (await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [
        {
          op: "update_shot",
          target: read.shots[0].id,
          clip: "asset://abc.mp4"
        }
      ]
    })) as { applied: number; failed: number; ops: Array<{ error?: string }> };
    expect(refused.applied).toBe(0);
    expect(refused.failed).toBe(1);
    expect(refused.ops[0].error).toContain("`clip`");
    expect(refused.ops[0].error).toContain("render_storyboard_clips");
  });

  it("creates a blank board the caller can then edit", async () => {
    const context = ctx();
    const created = (await run(context).invoke("create_storyboard", {
      name: "Lighthouse",
      brief: "A keeper at dusk",
      style: "moody neon",
      aspect_ratio: "2.39:1"
    })) as {
      ok: boolean;
      storyboard_id: string;
      name: string;
      shots: number;
    };
    expect(created).toMatchObject({
      ok: true,
      name: "Lighthouse",
      shots: 0
    });
    expect(created.storyboard_id).toBeTruthy();

    const listed = (await run(context).invoke("list_storyboards", {})) as {
      storyboards: Array<{ id: string; name: string; shots: number }>;
    };
    expect(listed.storyboards).toEqual([
      expect.objectContaining({
        id: created.storyboard_id,
        name: "Lighthouse",
        shots: 0
      })
    ]);

    const edited = (await run(context).invoke("edit_storyboard", {
      storyboard_id: created.storyboard_id,
      ops: [{ op: "add_shot", action: "Wide of the lighthouse at dusk" }]
    })) as { applied: number; shots: Array<{ action: string }> };
    expect(edited.applied).toBe(1);
    expect(edited.shots.map((shot) => shot.action)).toEqual([
      "Wide of the lighthouse at dusk"
    ]);

    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: created.storyboard_id
    })) as { brief: string; style: string; aspect_ratio: string };
    expect(read).toMatchObject({
      brief: "A keeper at dusk",
      style: "moody neon",
      aspect_ratio: "2.39:1"
    });
  });

  it("returns the existing board when create is retried with the same id", async () => {
    const context = ctx();
    const first = (await run(context).invoke("create_storyboard", {
      name: "Poster",
      id: "board-1"
    })) as { storyboard_id: string; name: string };
    const second = (await run(context).invoke("create_storyboard", {
      name: "Other",
      id: "board-1"
    })) as { storyboard_id: string; name: string };
    expect(second.storyboard_id).toBe(first.storyboard_id);
    expect(second.name).toBe("Poster");
  });

  it("refuses an empty name", async () => {
    const result = (await run(ctx()).invoke("create_storyboard", {
      name: "  "
    })) as { error: string };
    expect(result.error).toMatch(/name is required/);
  });

  it("lists and reads a board, and hides another user's", async () => {
    const board = await makeBoard([
      shot({ id: "s1", index: 0, slug: "opening" }),
      shot({
        id: "s2",
        index: 1,
        status: "keyframe_ready",
        keyframe: { type: "image", asset_id: "a1", uri: "asset://a1.png" }
      })
    ]);
    const context = ctx();

    const listed = (await run(context).invoke("list_storyboards", {})) as {
      storyboards: Array<{ id: string; shots: number; with_keyframe: number }>;
    };
    expect(listed.storyboards[0]).toMatchObject({
      id: board.id,
      shots: 2,
      with_keyframe: 1
    });

    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: board.id
    })) as { shots: Array<{ id: string }> };
    expect(read.shots.map((s) => s.id)).toEqual(["s1", "s2"]);

    const other = (await run(ctx("other")).invoke("get_storyboard", {
      storyboard_id: board.id
    })) as { error: string };
    expect(other.error).toContain("not found");
  });

  it("renders every shot missing a still, then animates them", async () => {
    const board = await makeBoard([
      shot({ id: "s1", index: 0, camera: { framing: "wide" } }),
      shot({ id: "s2", index: 1 })
    ]);
    const context = ctx();

    const stills = (await run(context).invoke("render_storyboard_stills", {
      storyboard_id: board.id
    })) as { rendered: number; failed: number };
    expect(stills).toMatchObject({ rendered: 2, failed: 0 });

    const clips = (await run(context).invoke("render_storyboard_clips", {
      storyboard_id: board.id
    })) as { rendered: number; failed: number };
    expect(clips).toMatchObject({ rendered: 2, failed: 0 });

    const read = (await run(context).invoke("get_storyboard", {
      storyboard_id: board.id
    })) as { shots: Array<{ has_clip: boolean; status: string }> };
    expect(read.shots.every((s) => s.has_clip && s.status === "rendered")).toBe(
      true
    );
  });

  it("moves the assembled cut onto a re-rendered clip", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);
    const context = ctx();
    await run(context).invoke("render_storyboard_stills", {
      storyboard_id: board.id
    });
    await run(context).invoke("render_storyboard_clips", {
      storyboard_id: board.id
    });
    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as { timeline_id: string };

    const rerendered = (await run(context).invoke("render_storyboard_clips", {
      storyboard_id: board.id,
      targets: ["s1"]
    })) as { timeline_synced_shot_ids?: string[] };

    const clip = (await Storyboard.findById(board.id))?.toDocument().shots[0]
      .clip;
    expect(clip?.asset_id).toBeTruthy();
    expect(rerendered.timeline_synced_shot_ids).toEqual(["s1"]);
    const sourceClips = (await sequenceOf(assembled.timeline_id))
      .toDocument()
      .clips.filter(
        (item) => item.storyboardShotId === "s1" && !item.prompt
      );
    expect(sourceClips.length).toBeGreaterThan(0);
    expect(sourceClips.every((item) => item.currentAssetId === clip?.asset_id)).toBe(
      true
    );
  });

  it("clears obsolete scene-clip timeline trims when rendering a covered follower standalone (O-BE-2)", async () => {
    const board = await makeBoard([
      shot({
        id: "s1",
        index: 0,
        duration_seconds: 3,
        status: "rendered",
        clip: {
          type: "video",
          asset_id: "scene-clip-asset",
          uri: "asset://scene-clip-asset",
          duration: 6,
          covers: [
            { shot_id: "s1", start_seconds: 0, end_seconds: 3 },
            { shot_id: "s2", start_seconds: 3, end_seconds: 6 }
          ]
        }
      }),
      shot({
        id: "s2",
        index: 1,
        duration_seconds: 3,
        render_mode: "direct",
        status: "rendered",
        covered_by: { shot_id: "s1", start_seconds: 3, end_seconds: 6 }
      })
    ]);
    const context = ctx();
    context.runProviderPrediction.mockResolvedValue(mp4WithDuration(3000));
    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as { timeline_id: string };

    const beforeS2 = (await sequenceOf(assembled.timeline_id))
      .toDocument()
      .clips.filter((item) => item.storyboardShotId === "s2");
    expect(beforeS2.length).toBeGreaterThan(0);
    expect(
      beforeS2.every(
        (item) =>
          item.currentAssetId === "scene-clip-asset" &&
          item.inPointMs === 3000 &&
          item.outPointMs === 6000
      )
    ).toBe(true);

    const rendered = (await run(context).invoke("render_storyboard_clips", {
      storyboard_id: board.id,
      targets: ["s2"]
    })) as { rendered: number; timeline_synced_shot_ids?: string[] };

    expect(rendered.rendered).toBe(1);
    expect(rendered.timeline_synced_shot_ids).toEqual(["s2"]);
    const savedDoc = (await Storyboard.findById(board.id))!.toDocument();
    const s2 = savedDoc.shots[1];
    expect(s2.clip?.asset_id).toBeTruthy();
    expect(s2.covered_by).toBeNull();

    const afterS2 = (await sequenceOf(assembled.timeline_id))
      .toDocument()
      .clips.filter((item) => item.storyboardShotId === "s2");
    expect(afterS2.length).toBeGreaterThan(0);
    expect(
      afterS2.every(
        (item) =>
          item.currentAssetId === s2.clip?.asset_id &&
          item.inPointMs === 0 &&
          item.outPointMs === undefined
      )
    ).toBe(true);
  });

  it("clears followers' covered_by and flags timeline reassembly when rendering a scene-clip owner standalone (O-BE-2 / O-BE-18)", async () => {
    const board = await makeBoard([
      shot({
        id: "s1",
        index: 0,
        duration_seconds: 3,
        render_mode: "direct",
        status: "rendered",
        clip: {
          type: "video",
          asset_id: "scene-clip-asset",
          uri: "asset://scene-clip-asset",
          duration: 9,
          covers: [
            { shot_id: "s1", start_seconds: 0, end_seconds: 3 },
            { shot_id: "s2", start_seconds: 3, end_seconds: 6 },
            { shot_id: "s3", start_seconds: 6, end_seconds: 9 }
          ]
        }
      }),
      shot({
        id: "s2",
        index: 1,
        duration_seconds: 3,
        status: "rendered",
        keyframe: { type: "image", asset_id: "still-s2", uri: "asset://still-s2" },
        covered_by: { shot_id: "s1", start_seconds: 3, end_seconds: 6 }
      }),
      shot({
        id: "s3",
        index: 2,
        duration_seconds: 3,
        status: "rendered",
        covered_by: { shot_id: "s1", start_seconds: 6, end_seconds: 9 }
      })
    ]);
    const context = ctx();
    context.runProviderPrediction.mockResolvedValue(mp4WithDuration(3000));
    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as { timeline_id: string };

    const rendered = (await run(context).invoke("render_storyboard_clips", {
      storyboard_id: board.id,
      targets: ["s1"]
    })) as {
      rendered: number;
      timeline_id?: string | null;
      timeline_synced_shot_ids?: string[];
      timeline_reassembly_needed?: boolean;
      timeline_reassembly_shot_ids?: string[];
    };

    expect(rendered.rendered).toBe(1);
    expect(rendered.timeline_id).toBe(assembled.timeline_id);
    expect(rendered.timeline_synced_shot_ids).toEqual(["s1"]);
    expect(rendered.timeline_reassembly_needed).toBe(true);
    expect(rendered.timeline_reassembly_shot_ids).toEqual(["s2", "s3"]);
    const savedDoc = (await Storyboard.findById(board.id))!.toDocument();
    expect(savedDoc.shots[0].clip?.asset_id).toBeTruthy();
    expect(savedDoc.shots[1].covered_by).toBeNull();
    expect(savedDoc.shots[1].status).toBe("keyframe_ready");
    expect(savedDoc.shots[2].covered_by).toBeNull();
    expect(savedDoc.shots[2].status).toBe("planned");

    const afterS1 = (await sequenceOf(assembled.timeline_id))
      .toDocument()
      .clips.filter((item) => item.storyboardShotId === "s1");
    expect(afterS1.length).toBeGreaterThan(0);
    expect(
      afterS1.every(
        (item) =>
          item.currentAssetId === savedDoc.shots[0].clip?.asset_id &&
          item.inPointMs === 0 &&
          item.outPointMs === undefined
      )
    ).toBe(true);

    // Without a linked timeline, clearing followers does not report reassembly needed.
    const unlinkedBoard = await makeBoard([
      shot({
        id: "u1",
        index: 0,
        duration_seconds: 3,
        render_mode: "direct",
        status: "rendered",
        clip: {
          type: "video",
          asset_id: "scene-clip-unlinked",
          uri: "asset://scene-clip-unlinked",
          duration: 6,
          covers: [
            { shot_id: "u1", start_seconds: 0, end_seconds: 3 },
            { shot_id: "u2", start_seconds: 3, end_seconds: 6 }
          ]
        }
      }),
      shot({
        id: "u2",
        index: 1,
        duration_seconds: 3,
        status: "rendered",
        covered_by: { shot_id: "u1", start_seconds: 3, end_seconds: 6 }
      })
    ]);
    const unlinkedRendered = (await run(context).invoke(
      "render_storyboard_clips",
      {
        storyboard_id: unlinkedBoard.id,
        targets: ["u1"]
      }
    )) as {
      rendered: number;
      timeline_id?: string | null;
      timeline_reassembly_needed?: boolean;
      timeline_reassembly_shot_ids?: string[];
    };
    expect(unlinkedRendered.rendered).toBe(1);
    expect(unlinkedRendered.timeline_id).toBeUndefined();
    expect(unlinkedRendered.timeline_reassembly_needed).toBeUndefined();
    expect(unlinkedRendered.timeline_reassembly_shot_ids).toBeUndefined();
    expect(
      (await Storyboard.findById(unlinkedBoard.id))!.toDocument().shots[1]
        .covered_by
    ).toBeNull();
  });

  it("reports timeline_reassembly_needed when candidate 1 clears followers and a later candidate fails (N2)", async () => {
    const board = await makeBoard([
      shot({
        id: "s1",
        index: 0,
        duration_seconds: 3,
        render_mode: "direct",
        status: "rendered",
        production: {
          schema_version: 1,
          speech_mode: "none",
          requested_take_count: 2
        },
        clip: {
          type: "video",
          asset_id: "scene-clip-n2",
          uri: "asset://scene-clip-n2",
          duration: 9,
          covers: [
            { shot_id: "s1", start_seconds: 0, end_seconds: 3 },
            { shot_id: "s2", start_seconds: 3, end_seconds: 6 },
            { shot_id: "s3", start_seconds: 6, end_seconds: 9 }
          ]
        }
      }),
      shot({
        id: "s2",
        index: 1,
        duration_seconds: 3,
        status: "rendered",
        covered_by: { shot_id: "s1", start_seconds: 3, end_seconds: 6 }
      }),
      shot({
        id: "s3",
        index: 2,
        duration_seconds: 3,
        status: "rendered",
        covered_by: { shot_id: "s1", start_seconds: 6, end_seconds: 9 }
      })
    ]);
    const context = ctx();
    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as { timeline_id: string };

    context.runProviderPrediction
      .mockResolvedValueOnce(mp4WithDuration(3000))
      .mockRejectedValueOnce(new Error("candidate 2 provider failure"));

    const rendered = (await run(context).invoke("render_storyboard_clips", {
      storyboard_id: board.id,
      targets: ["s1"]
    })) as {
      rendered: number;
      failed: number;
      timeline_id?: string | null;
      timeline_reassembly_needed?: boolean;
      timeline_reassembly_shot_ids?: string[];
    };

    expect(rendered.rendered).toBe(0);
    expect(rendered.failed).toBe(1);
    expect(rendered.timeline_id).toBe(assembled.timeline_id);
    expect(rendered.timeline_reassembly_needed).toBe(true);
    expect(rendered.timeline_reassembly_shot_ids).toEqual(["s2", "s3"]);

    const savedDoc = (await Storyboard.findById(board.id))!.toDocument();
    expect(savedDoc.shots[1].covered_by).toBeNull();
    expect(savedDoc.shots[2].covered_by).toBeNull();
  });

  it("names find_model when the board has no model and none is passed", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })], {
      imageModel: null
    });
    const result = (await run(ctx()).invoke("render_storyboard_stills", {
      storyboard_id: board.id
    })) as { error: string };
    expect(result.error).toContain("find_model");
  });

  it.each([
    ["the pick() ref", { type: "image_model", provider: "fal_ai", id: "img-picked" }],
    ["the whole pick() result", { provider: "fal_ai", model_id: "img-picked", ref: { type: "image_model", provider: "fal_ai", id: "img-picked" } }]
  ])("renders with %s passed as model", async (_label, model) => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })], {
      imageModel: null
    });
    const context = ctx();
    const result = (await run(context).invoke("render_storyboard_stills", {
      storyboard_id: board.id,
      model
    })) as { rendered: number };
    expect(result).toMatchObject({ rendered: 1 });
    const req = context.runProviderPrediction.mock.calls[0][0] as unknown as {
      provider: string;
      model: string;
    };
    expect(req).toMatchObject({ provider: "fal_ai", model: "img-picked" });
  });

  it("names the model object it could not read instead of dropping it", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);
    const result = (await run(ctx()).invoke("render_storyboard_stills", {
      storyboard_id: board.id,
      model: { name: "Flux" }
    })) as { error: string };
    expect(result.error).toContain('model {"name":"Flux"} names no model');
    expect(result.error).toContain("nodetool.models.pick()");
  });

  it("points the missing-model error at a callable that exists", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })], {
      imageModel: null
    });
    const result = (await run(ctx()).invoke("render_storyboard_stills", {
      storyboard_id: board.id
    })) as { error: string };
    expect(result.error).toContain('nodetool.models.pick("text_to_image")');
  });

  it.each([
    productionRequirement.parse({ media_strategy: "still_motion_graphics" }),
    productionRequirement.parse({ protected_inputs: [{ id: "product", kind: "product", asset_id: "exact-product" }] })
  ])("refuses revision when policy changes while loading its source", async (policy) => {
    const board = await makeBoard([renderedShot("s1", 0)]);
    const context = ctx();
    context.resolveAssetBytes = vi.fn(async () => {
      const document = board.toDocument();
      document.shots[0].production = policy;
      board.document = JSON.stringify(document);
      await board.save();
      return { bytes: MP4, attempts: [] };
    });
    const result = await run(context).invoke("revise_storyboard_clip", {
      storyboard_id: board.id, target: "s1", instruction: "make it darker"
    });
    expect(result).toHaveProperty("error");
    expect(context.runProviderPrediction).not.toHaveBeenCalled();
  });

  it("compiles restyle preset ids for a video revision", async () => {
    const board = await makeBoard([renderedShot("s1", 0)]);
    const context = ctx();
    context.resolveAssetBytes = vi.fn(async () => ({ bytes: MP4, attempts: [] }));
    const result = await run(context).invoke("revise_storyboard_clip", {
      storyboard_id: board.id, target: "s1", instruction: "A dancer",
      preset_ids: ["effect.restyle-anime"]
    });
    expect(result).not.toHaveProperty("error");
    expect(context.runProviderPrediction).toHaveBeenCalledWith(expect.objectContaining({
      capability: "video_to_video",
      params: expect.objectContaining({ prompt: expect.stringContaining("hand-drawn 2D anime") })
    }));
  });

  it("refuses to revise a shot with no clip", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);
    const result = (await run(ctx()).invoke("revise_storyboard_clip", {
      storyboard_id: board.id,
      target: "s1",
      instruction: "make it darker"
    })) as { error: string };
    expect(result.error).toContain("Run render_storyboard_clips first");
  });

  describe("clip length on a script-linked board", () => {
    /** A script whose one line has a 3.4 s take, plus 250 ms of silence. */
    const makeScript = async (voiced: boolean): Promise<Script> =>
      Script.create<Script>({
        user_id: "u1",
        project_id: "default",
        name: "Script",
        document: JSON.stringify({
          cast: [{ id: "sp1", name: "Keeper", voice: null }],
          sections: [
            {
              id: "sec1",
              lines: [
                {
                  id: "line-1",
                  speakerId: "sp1",
                  text: "We are closed.",
                  pauseAfterMs: 250,
                  currentTakeId: voiced ? "take-1" : null,
                  takes: voiced
                    ? [
                        {
                          id: "take-1",
                          assetId: "audio-1",
                          durationMs: 3400,
                          words: [],
                          textSnapshot: "We are closed.",
                          voiceSnapshot: null,
                          createdAt: "2026-01-01T00:00:00.000Z"
                        }
                      ]
                    : []
                }
              ]
            }
          ]
        })
      });

    const linkedBoard = async (
      scriptId: string,
      shotOverrides: Partial<Shot> = {}
    ): Promise<Storyboard> =>
      makeBoard(
        [
          shot({
            id: "s1",
            index: 0,
            duration_seconds: 8,
            script_line_ids: ["line-1"],
            ...shotOverrides
          })
        ],
        { screenplay: { type: "screenplay", id: "sp", script_id: scriptId } }
      );

    /** The `duration_seconds` the clip prediction asked for. */
    const renderedDuration = async (
      board: Storyboard,
      context: ReturnType<typeof ctx>
    ): Promise<unknown> => {
      await run(context).invoke("render_storyboard_stills", {
        storyboard_id: board.id
      });
      await run(context).invoke("render_storyboard_clips", {
        storyboard_id: board.id
      });
      const call = context.runProviderPrediction.mock.calls
        .map((c) => c[0] as { capability: string; params: Record<string, unknown> })
        .find((c) => c.capability.endsWith("_to_video"));
      return call?.params["duration_seconds"];
    };

    it("renders a linked shot as long as the takes it covers", async () => {
      const script = await makeScript(true);
      const board = await linkedBoard(script.id);
      // 3400 ms + 250 ms of silence, rounded up to whole seconds.
      expect(await renderedDuration(board, ctx())).toBe(4);
    });

    it("keeps the shot's own length when it is pinned to manual", async () => {
      const script = await makeScript(true);
      const board = await linkedBoard(script.id, { duration_source: "manual" });
      expect(await renderedDuration(board, ctx())).toBe(8);
    });

    it("keeps the shot's own length when the linked line is unvoiced", async () => {
      const script = await makeScript(false);
      const board = await linkedBoard(script.id);
      expect(await renderedDuration(board, ctx())).toBe(8);
    });

    it("leaves an unlinked board's shots alone", async () => {
      const board = await makeBoard([
        shot({ id: "s1", index: 0, duration_seconds: 8 })
      ]);
      expect(await renderedDuration(board, ctx())).toBe(8);
    });
  });

  it("assembles the rendered clips into a timeline", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);
    const context = ctx();

    const empty = (await run(context).invoke("assemble_storyboard_timeline", {
      storyboard_id: board.id
    })) as { error: string };
    expect(empty.error).toContain("render_storyboard_stills");

    await run(context).invoke("render_storyboard_stills", {
      storyboard_id: board.id
    });
    await run(context).invoke("render_storyboard_clips", {
      storyboard_id: board.id
    });
    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as { ok: boolean; clip_count: number; width: number; height: number };
    expect(assembled).toMatchObject({
      ok: true,
      // The shot's clip and the audio twin that carries its sound.
      clip_count: 2,
      width: 1920,
      height: 1080
    });
  });

  it("cuts each shot at its rendered length and says which came back off plan", async () => {
    // A video model returns the length it returns: a shot directed at 1.5s
    // comes back at 5.184s. The cut plays all of it, and the caller is told
    // rather than left to discover a film three times the length they planned.
    const board = await makeBoard([
      shot({
        id: "s1",
        index: 0,
        status: "rendered",
        duration_seconds: 1.5,
        clip: { type: "video", asset_id: "clip-s1", duration: 5.184 }
      })
    ]);

    const assembled = (await run(ctx()).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as {
      timeline_id: string;
      duration_ms: number;
      retimed_shots: Array<{ shotId: string; usedMs: number; directedMs: number }>;
      warnings?: string[];
    };

    expect(assembled.duration_ms).toBe(5184);
    expect(assembled.retimed_shots).toEqual([
      { shotId: "s1", usedMs: 5184, directedMs: 1500 }
    ]);
    expect(assembled.warnings?.join(" ")).toContain("rendered length");

    const document = (await sequenceOf(assembled.timeline_id)).toDocument();
    expect(
      document.clips.map((c) => [c.mediaType, c.durationMs])
    ).toEqual([
      ["video", 5184],
      ["audio", 5184]
    ]);
  });

  it("measures the stored clip when its ref has no duration", async () => {
    const board = await makeBoard([
      shot({
        id: "s1",
        index: 0,
        status: "rendered",
        duration_seconds: 1.5,
        clip: { type: "video", asset_id: "clip-s1" }
      })
    ]);
    const context = ctx();
    context.resolveAssetBytes = vi.fn(async () => ({
      bytes: mp4WithDuration(5184)
    }));

    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as { timeline_id: string; duration_ms: number };

    expect(assembled.duration_ms).toBe(5184);
    const document = (await sequenceOf(assembled.timeline_id)).toDocument();
    expect(document.clips.map((clip) => clip.durationMs)).toEqual([5184, 5184]);
  });

  it("cuts a linked board against the script's takes", async () => {
    const script = await makeVoicedScript();
    const board = await makeBoard(
      [renderedShot("s1", 0, ["l1"]), renderedShot("s2", 1, ["l2"])],
      { screenplay: { script_id: script.id } }
    );
    const context = ctx();

    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as {
      ok: boolean;
      timeline_id: string;
      script_id: string | null;
      duration_ms: number;
      skipped_line_ids: string[];
    };
    expect(assembled).toMatchObject({
      ok: true,
      script_id: script.id,
      skipped_line_ids: []
    });
    // Shot lengths come from the takes (1200 + 800), not DEFAULT_SHOT_MS.
    expect(assembled.duration_ms).toBe(2000);

    const document = (await sequenceOf(assembled.timeline_id)).toDocument();
    expect(document.tracks.map((t) => t.name)).toEqual([
      "Shots",
      "Shot Audio",
      "Voiceover"
    ]);
    const voiceover = document.clips.filter((c) => c.scriptLineId);
    expect(voiceover.map((c) => [c.scriptLineId, c.storyboardShotId])).toEqual([
      ["l1", "s1"],
      ["l2", "s2"]
    ]);
    expect(voiceover.every((c) => c.scriptId === script.id)).toBe(true);
  });

  it("leaves an unlinked board on the storyboard-only cut", async () => {
    const board = await makeBoard([renderedShot("s1", 0)], {
      screenplay: { narration: "A quiet town at dusk." }
    });
    const context = ctx();

    const assembled = (await run(context).invoke(
      "assemble_storyboard_timeline",
      { storyboard_id: board.id }
    )) as { timeline_id: string; script_id: string | null };
    expect(assembled.script_id).toBeNull();

    const document = (await sequenceOf(assembled.timeline_id)).toDocument();
    expect(document.tracks.map((t) => t.name)).toEqual([
      "Shots",
      "Shot Audio",
      "Narration"
    ]);
    expect(
      document.clips.some((c) => c.prompt === "A quiet town at dusk.")
    ).toBe(true);
  });

  it("falls back to the unlinked cut when the linked script is gone", async () => {
    const board = await makeBoard([renderedShot("s1", 0, ["l1"])], {
      screenplay: { script_id: "sc-deleted" }
    });

    const assembled = (await run(ctx()).invoke("assemble_storyboard_timeline", {
      storyboard_id: board.id
    })) as {
      ok: boolean;
      script_id: string | null;
      warnings?: string[];
      timeline_id: string;
    };
    expect(assembled.ok).toBe(true);
    expect(assembled.script_id).toBeNull();
    expect(assembled.warnings?.[0]).toContain("sc-deleted");

    const document = (await sequenceOf(assembled.timeline_id)).toDocument();
    expect(document.tracks.map((t) => t.name)).toEqual(["Shots", "Shot Audio"]);
  });

  it("refuses legacy reassembly of finished layers without writing the timeline", async () => {
    const board = await makeBoard([renderedShot("s1", 0)]);
    const context = ctx();
    const first = await run(context).invoke("assemble_storyboard_timeline", { storyboard_id: board.id }) as { timeline_id: string };
    const sequence = await sequenceOf(first.timeline_id);
    const previous = sequence.toDocument();
    sequence.fromDocument({ ...previous, storyboardMaterializations: [{ boardId: board.id, elementKeys: ["s1/product"] }] });
    await sequence.save();
    const snapshot = sequence.toDocument();
    await expect(run(context).invoke("assemble_storyboard_timeline", { storyboard_id: board.id })).rejects.toThrow("finish_storyboard");
    expect((await sequenceOf(first.timeline_id)).toDocument()).toEqual(snapshot);
  });

  it("keeps tracks the board does not own when re-assembling", async () => {
    const script = await makeVoicedScript();
    const board = await makeBoard([renderedShot("s1", 0, ["l1"])], {
      screenplay: { script_id: script.id }
    });
    const context = ctx();

    const first = (await run(context).invoke("assemble_storyboard_timeline", {
      storyboard_id: board.id
    })) as { timeline_id: string };

    // Something else — the editor, another document — adds a track.
    const sequence = await sequenceOf(first.timeline_id);
    const previous = sequence.toDocument();
    const foreignTrack = {
      id: "t-foreign",
      name: "Sound design",
      type: "audio" as const,
      index: 9,
      visible: true,
      locked: false
    };
    sequence.fromDocument({
      ...previous,
      tracks: [...previous.tracks, foreignTrack],
      clips: [
        ...previous.clips,
        {
          ...previous.clips[0],
          id: "c-foreign",
          trackId: "t-foreign",
          name: "Wind",
          scriptId: undefined,
          storyboardBoardId: undefined,
          storyboardShotId: undefined
        }
      ]
    });
    await sequence.save();

    const second = (await run(context).invoke("assemble_storyboard_timeline", {
      storyboard_id: board.id
    })) as { timeline_id: string };
    expect(second.timeline_id).toBe(first.timeline_id);

    const document = (await sequenceOf(first.timeline_id)).toDocument();
    expect(document.tracks.map((t) => t.name)).toContain("Sound design");
    expect(document.clips.filter((c) => c.name === "Wind")).toHaveLength(1);
    // The board's own clips were rewritten, not doubled: one shot clip, its
    // audio twin, and one voiceover clip for the single linked line.
    expect(
      document.clips.filter((c) => c.storyboardShotId === "s1").length
    ).toBe(3);
    expect(document.tracks.map((t) => t.name)).toEqual([
      "Shots",
      "Shot Audio",
      "Voiceover",
      "Sound design"
    ]);
  });

  it("adds and reorders shots, and records an op naming a shot the board lacks", async () => {
    const board = await makeBoard([shot({ id: "s1", index: 0 })]);
    const context = ctx();

    const result = (await run(context).invoke("edit_storyboard", {
      storyboard_id: board.id,
      ops: [
        { op: "add_shot", action: "Wide of the lighthouse", slug: "wide" },
        { op: "reorder_shot", target: "wide", index: 0 },
        { op: "remove_shot", target: "nope" }
      ]
    })) as {
      applied: number;
      failed: number;
      ops: Array<{ error?: string }>;
      shots: Array<{ slug?: string; index: number }>;
    };
    expect(result).toMatchObject({ applied: 2, failed: 1 });
    expect(result.ops[2].error).toContain('No shot matches "nope"');
    expect(result.shots[0].slug).toBe("wide");
  });

  // A model that renders a fixed 5.184s window covers several 1.5-2.2s beats
  // in one generation. The clip lands on the first shot of the run; before
  // `covered_by` the siblings stayed `has_clip: false` for the rest of the
  // session, so the board read as half unrendered when the cut was locked and
  // the default clip selection offered to generate them again.
  describe("fused shots", () => {
    const fusedBoard = () =>
      makeBoard([
        shot({
          id: "event",
          index: 0,
          status: "rendered",
          duration_seconds: 2.5,
          clip: { type: "video", asset_id: "clip-fused", duration: 5.184 }
        }),
        shot({
          id: "reception",
          index: 1,
          status: "keyframe_ready",
          keyframe: { type: "image", asset_id: "still-reception" }
        })
      ]);

    const cover = async (context: ProcessingContext, boardId: string) =>
      (await run(context).invoke("edit_storyboard", {
        storyboard_id: boardId,
        ops: [
          {
            op: "update_shot",
            target: "reception",
            covered_by: {
              shot_id: "event",
              start_seconds: 2.5,
              end_seconds: 5.184
            }
          }
        ]
      })) as { applied: number; failed: number; ops: Array<{ error?: string }> };

    it("reads a covered shot back as rendered, with its window", async () => {
      const board = await fusedBoard();
      const context = ctx();
      expect(await cover(context, board.id)).toMatchObject({
        applied: 1,
        failed: 0
      });

      const read = (await run(context).invoke("get_storyboard", {
        storyboard_id: board.id
      })) as {
        shots: Array<{
          id: string;
          status: string;
          has_clip: boolean;
          covered_by: { shot_id: string; start_seconds?: number } | null;
        }>;
      };
      expect(read.shots[1]).toMatchObject({
        id: "reception",
        status: "rendered",
        has_clip: true,
        covered_by: {
          shot_id: "event",
          start_seconds: 2.5,
          end_seconds: 5.184
        }
      });
      expect(read.shots[0].covered_by).toBeNull();
    });

    it("does not offer a covered shot up for another render", async () => {
      const board = await fusedBoard();
      const context = ctx();
      await cover(context, board.id);

      // Nothing is selected at all — not "selected and then failed", which is
      // what the old `!s.clip` predicate produced on a shot whose picture had
      // already been generated into its sibling.
      const clips = (await run(context).invoke("render_storyboard_clips", {
        storyboard_id: board.id
      })) as { rendered: number; results: unknown[]; note?: string };
      expect(clips).toMatchObject({ rendered: 0, results: [] });
      expect(clips.note).toContain("No shot is ready for a clip");
    });

    it("assembles the covered shot as a slice of the covering clip", async () => {
      const board = await fusedBoard();
      const context = ctx();
      await cover(context, board.id);

      const assembled = (await run(context).invoke(
        "assemble_storyboard_timeline",
        { storyboard_id: board.id }
      )) as { timeline_id: string };
      const sequence = await sequenceOf(assembled.timeline_id);
      const picture = sequence
        .toDocument()
        .clips.filter((c) => c.mediaType !== "audio");

      expect(picture).toHaveLength(2);
      expect(picture[1]).toMatchObject({
        currentAssetId: "clip-fused",
        startMs: 2500,
        inPointMs: 2500,
        outPointMs: 5184
      });
    });

    it("refuses coverage that names a shot, itself, or another window", async () => {
      const board = await fusedBoard();
      const context = ctx();
      const refused = (await run(context).invoke("edit_storyboard", {
        storyboard_id: board.id,
        ops: [
          { op: "update_shot", target: "reception", covered_by: "ghost" },
          { op: "update_shot", target: "event", covered_by: "event" },
          {
            op: "update_shot",
            target: "reception",
            covered_by: { shot_id: "event", start_seconds: 3, end_seconds: 1 }
          }
        ]
      })) as { failed: number; ops: Array<{ error?: string }> };
      expect(refused.failed).toBe(3);
      expect(refused.ops[0].error).toContain('covered_by names no shot: "ghost"');
      expect(refused.ops[1].error).toContain("cannot cover itself");
      expect(refused.ops[2].error).toContain("must be after start_seconds");
    });

    it("uncovers the dependents when the covering shot is removed", async () => {
      const board = await fusedBoard();
      const context = ctx();
      await cover(context, board.id);

      const removed = (await run(context).invoke("edit_storyboard", {
        storyboard_id: board.id,
        ops: [{ op: "remove_shot", target: "event" }]
      })) as { ops: Array<{ result?: { uncovered?: string[] } }> };
      expect(removed.ops[0].result?.uncovered).toEqual(["reception"]);

      const read = (await run(context).invoke("get_storyboard", {
        storyboard_id: board.id
      })) as {
        shots: Array<{ id: string; status: string; has_clip: boolean }>;
      };
      expect(read.shots).toEqual([
        expect.objectContaining({
          id: "reception",
          status: "keyframe_ready",
          has_clip: false
        })
      ]);
    });
  });
  describe("prompts come from the shared shot-prompt module", () => {
    // The capability must not compose prompts of its own: what it sends has to
    // equal what `@nodetool-ai/protocol` composes, or a board renders
    // differently headlessly than it does in the editor.
    const scene: Scene = {
      type: "scene",
      id: "sc-1",
      slugline: "EXT. HEADLAND — DUSK",
      lighting: "last light, sodium spill from the road"
    };
    const STYLE = "grainy 16mm, muted palette";
    const directed = (id: string, overrides: Partial<Shot> = {}): Shot =>
      shot({
        id,
        index: 0,
        action: "a lighthouse",
        scene_id: "sc-1",
        camera: {
          framing: "wide",
          angle: "low angle",
          lens: "85mm",
          movement: "slow push in",
          equipment: "steadicam"
        },
        motion: "the beam sweeps across the water",
        dialogue: "Nobody is coming",
        notes: "reshoot at golden hour",
        duration_seconds: 6,
        ...overrides
      });

    const boardWith = (shots: Shot[]): Promise<Storyboard> =>
      makeBoard(shots, {
        style: STYLE,
        screenplay: {
          type: "screenplay",
          id: "sp-prompt",
          title: "Board",
          shots: [],
          scenes: [scene]
        }
      });

    /** The prompt of the nth provider call. */
    const promptOf = (
      context: ReturnType<typeof ctx>,
      call: number
    ): string => {
      const req = context.runProviderPrediction.mock.calls[call][0] as {
        params: { prompt: string };
      };
      return req.params.prompt;
    };

    it("sends the module's still prompt", async () => {
      const target = directed("s1");
      const board = await boardWith([target]);
      const context = ctx();
      await run(context).invoke("render_storyboard_stills", {
        storyboard_id: board.id
      });
      expect(promptOf(context, 0)).toBe(
        keyframePrompt(target, { scene, style: STYLE })
      );
    });

    it("sends the module's keyframe-mode clip prompt", async () => {
      const target: Shot = { ...directed("s1"), render_mode: "keyframe" };
      const board = await boardWith([target]);
      const context = ctx();
      await run(context).invoke("render_storyboard_stills", {
        storyboard_id: board.id
      });
      await run(context).invoke("render_storyboard_clips", {
        storyboard_id: board.id
      });
      expect(promptOf(context, 1)).toBe(clipPrompt(target));
    });

    it("sends the module's direct clip prompt", async () => {
      const target = directed("s1", { render_mode: "direct" });
      const board = await boardWith([target]);
      const context = ctx();
      await run(context).invoke("render_storyboard_clips", {
        storyboard_id: board.id
      });
      expect(promptOf(context, 0)).toBe(
        directClipPrompt(target, { scene, style: STYLE })
      );
    });
  });

  describe("batch_scope propagation for multi-shot still renders (F16)", () => {
    class RecordingGoogleFlowProvider extends BaseProvider {
      readonly calls: Array<{
        method: "textToImage" | "imageToImage";
        prompt: string;
        batchScope?: string | null;
      }> = [];
      inFlight = 0;
      peakInFlight = 0;

      constructor() {
        super("google_flow");
      }

      protected override declaredCapabilities() {
        return ["text_to_image", "image_to_image"] as const;
      }

      override async getAvailableImageModels(): Promise<ProviderImageModel[]> {
        return [
          {
            id: "nano-banana-3",
            name: "Nano Banana 3",
            provider: "google_flow",
            supportedTasks: ["text_to_image", "image_to_image"]
          }
        ];
      }

      override async textToImage(params: TextToImageParams): Promise<Uint8Array> {
        this.inFlight += 1;
        this.peakInFlight = Math.max(this.peakInFlight, this.inFlight);
        this.calls.push({
          method: "textToImage",
          prompt: params.prompt,
          batchScope: params.batchScope
        });
        await new Promise((resolve) => setTimeout(resolve, 15));
        this.inFlight -= 1;
        return PNG;
      }

      override async imageToImage(
        _images: Uint8Array[],
        params: ImageToImageParams
      ): Promise<Uint8Array> {
        this.inFlight += 1;
        this.peakInFlight = Math.max(this.peakInFlight, this.inFlight);
        this.calls.push({
          method: "imageToImage",
          prompt: params.prompt,
          batchScope: params.batchScope
        });
        await new Promise((resolve) => setTimeout(resolve, 15));
        this.inFlight -= 1;
        return PNG;
      }

      async generateMessage(): Promise<ProviderMessage> {
        throw new Error("not used");
      }

      generateMessages(): AsyncGenerator<ProviderStreamItem> {
        throw new Error("not used");
      }
    }

    function realContext(provider: BaseProvider, userId = "u1"): ProcessingContext {
      const context = new ProcessingContext({ jobId: `job-${userId}`, userId });
      context.registerProvider("google_flow", provider);
      context.setModelInterfaces({
        createAsset: async (args) => {
          const asset = await Asset.create<Asset>({
            user_id: userId,
            name: args.name,
            content_type: args.contentType
          });
          return asset;
        }
      });
      return context;
    }

    it("propagates a consistent per-invocation batchScope through ProcessingContext and isolates simultaneous board renders", async () => {
      const flowModel = {
        type: "image_model",
        id: "nano-banana-3",
        provider: "google_flow"
      };
      const boardA = await makeBoard(
        [
          shot({ id: "a1", index: 0, action: "Board A shot 1" }),
          shot({ id: "a2", index: 1, action: "Board A shot 2" }),
          shot({ id: "a3", index: 2, action: "Board A shot 3" })
        ],
        { imageModel: flowModel }
      );
      const boardB = await makeBoard(
        [
          shot({ id: "b1", index: 0, action: "Board B shot 1" }),
          shot({ id: "b2", index: 1, action: "Board B shot 2" })
        ],
        { imageModel: flowModel }
      );

      const provider = new RecordingGoogleFlowProvider();
      const ctxA = realContext(provider, "u1");
      const ctxB = realContext(provider, "u1");

      const [resA, resB] = (await Promise.all([
        run(ctxA).invoke("render_storyboard_stills", {
          storyboard_id: boardA.id
        }),
        run(ctxB).invoke("render_storyboard_stills", {
          storyboard_id: boardB.id
        })
      ])) as Array<{ rendered: number; failed: number }>;

      expect(resA).toMatchObject({ rendered: 3, failed: 0 });
      expect(resB).toMatchObject({ rendered: 2, failed: 0 });
      expect(provider.peakInFlight).toBeGreaterThanOrEqual(3);

      const callsA = provider.calls.filter((c) => c.prompt.includes("Board A"));
      const callsB = provider.calls.filter((c) => c.prompt.includes("Board B"));
      expect(callsA).toHaveLength(3);
      expect(callsB).toHaveLength(2);

      const scopesA = new Set(callsA.map((c) => c.batchScope));
      const scopesB = new Set(callsB.map((c) => c.batchScope));
      expect(scopesA.size).toBe(1);
      expect(scopesB.size).toBe(1);
      const [scopeA] = [...scopesA];
      const [scopeB] = [...scopesB];
      const prefixA = `storyboard:u1:${boardA.id}:`;
      const prefixB = `storyboard:u1:${boardB.id}:`;
      expect(scopeA?.startsWith(prefixA)).toBe(true);
      expect(scopeA?.length).toBeGreaterThan(prefixA.length);
      expect(scopeB?.startsWith(prefixB)).toBe(true);
      expect(scopeB?.length).toBeGreaterThan(prefixB.length);
      expect(scopeA).not.toBe(scopeB);
    });

    it("produces distinct batch_scopes for two concurrent render calls on the same board", async () => {
      const board = await makeBoard([
        shot({ id: "s1", index: 0, action: "Batch one shot A" }),
        shot({ id: "s2", index: 1, action: "Batch one shot B" }),
        shot({ id: "s3", index: 2, action: "Batch two shot C" }),
        shot({ id: "s4", index: 3, action: "Batch two shot D" })
      ]);
      const ctxOne = ctx();
      const ctxTwo = ctx();

      await Promise.all([
        run(ctxOne).invoke("render_storyboard_stills", {
          storyboard_id: board.id,
          targets: ["s1", "s2"]
        }),
        run(ctxTwo).invoke("render_storyboard_stills", {
          storyboard_id: board.id,
          targets: ["s3", "s4"]
        })
      ]);

      const scopesOne = ctxOne.runProviderPrediction.mock.calls.map(
        (call) => (call[0] as { params: { batch_scope?: string } }).params.batch_scope
      );
      const scopesTwo = ctxTwo.runProviderPrediction.mock.calls.map(
        (call) => (call[0] as { params: { batch_scope?: string } }).params.batch_scope
      );
      expect(scopesOne).toHaveLength(2);
      expect(scopesTwo).toHaveLength(2);
      expect(scopesOne[0]).toBe(scopesOne[1]);
      expect(scopesTwo[0]).toBe(scopesTwo[1]);
      const prefix = `storyboard:u1:${board.id}:`;
      expect(scopesOne[0]?.startsWith(prefix)).toBe(true);
      expect(scopesOne[0]?.length).toBeGreaterThan(prefix.length);
      expect(scopesTwo[0]?.startsWith(prefix)).toBe(true);
      expect(scopesTwo[0]?.length).toBeGreaterThan(prefix.length);
      expect(scopesOne[0]).not.toBe(scopesTwo[0]);
    });

    it("leaves single-shot still renders and clip renders unscoped", async () => {
      const board = await makeBoard([
        shot({ id: "s1", index: 0, render_mode: "direct" }),
        shot({ id: "s2", index: 1, render_mode: "direct" })
      ]);
      const stillCtx = ctx();
      await run(stillCtx).invoke("render_storyboard_stills", {
        storyboard_id: board.id,
        targets: ["s1"]
      });
      const stillReq = stillCtx.runProviderPrediction.mock.calls[0][0] as {
        params: { batch_scope?: string };
      };
      expect(stillReq.params.batch_scope).toBeUndefined();

      const clipCtx = ctx();
      await run(clipCtx).invoke("render_storyboard_clips", {
        storyboard_id: board.id
      });
      for (const call of clipCtx.runProviderPrediction.mock.calls) {
        const req = call[0] as { params: { batch_scope?: string } };
        expect(req.params.batch_scope).toBeUndefined();
      }
    });
  });
});

describe("spec text the shipped skills rely on", () => {
  it("edit_storyboard lists every shot and board field the ops accept", () => {
    const schema = JSON.stringify(capabilitySpec("edit_storyboard")?.inputSchema);
    for (const field of ["graphics?", "production?", "scene_id?", "after_shot_id?", "motion_design?"]) {
      expect(schema, field).toContain(field);
    }
  });
});
