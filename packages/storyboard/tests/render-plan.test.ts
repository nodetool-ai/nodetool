import { readFileSync } from "node:fs";
import { createCatalog } from "@nodetool-ai/presets";
import { describe, expect, it } from "vitest";
import {
  currentRenderInputs,
  stampRenderInputs,
  staleClipShots,
  staleKeyframeShots
} from "@nodetool-ai/protocol";
import type { Entity, RenderInputs, Shot } from "@nodetool-ai/protocol";
import type { StoryboardDocument } from "../src/document.js";
import { boardRenderContext, planShotRenders } from "../src/render-plan.js";

const shot = (over: Partial<Shot> & { id: string; index: number }): Shot => ({
  type: "shot",
  status: "planned",
  action: `action ${over.index}`,
  ...over
});

const board = (shots: Shot[]): StoryboardDocument => ({
  screenplay: null,
  shots,
  brief: "",
  style: "moody neon",
  entityIds: ["style-1"],
  aspectRatio: "16:9",
  setupStage: "done",
  genre: "",
  directorModel: null,
  imageModel: { type: "image_model", id: "flux", provider: "fal_ai" },
  videoModel: { type: "video_model", id: "vid-1", provider: "fal_ai" }
});

const style: Entity = {
  type: "entity",
  id: "style-1",
  kind: "style",
  name: "House look",
  descriptor: "cold blue key, deep shadow",
  reference_images: [{ type: "image", asset_id: "ref-1", uri: "asset://ref-1" }]
};

/** A still recorded with `overrides` applied to today's inputs. */
const recordedStill = (
  target: Shot,
  doc: StoryboardDocument,
  assetId: string,
  overrides: Partial<RenderInputs> = {}
) => ({
  type: "image" as const,
  asset_id: assetId,
  uri: `asset://${assetId}`,
  render_inputs: {
    ...stampRenderInputs(
      currentRenderInputs(target, boardRenderContext(doc, [style]), "keyframe")
    ),
    ...overrides
  }
});

const recordedClip = (
  target: Shot,
  doc: StoryboardDocument,
  overrides: Partial<RenderInputs> = {}
) => ({
  type: "video" as const,
  asset_id: `clip-${target.id}`,
  uri: `asset://clip-${target.id}`,
  render_inputs: {
    ...stampRenderInputs(
      currentRenderInputs(target, boardRenderContext(doc, [style]), "clip")
    ),
    ...overrides
  }
});

describe("planShotRenders freshness", () => {
  /**
   * The capability's own `stale_only` fixture: one still recorded as the board
   * stands, one recorded against a style entity the board no longer carries,
   * one shot with no still at all — nothing to be out of date with.
   */
  const stillsFixture = () => {
    const base = board([
      shot({ id: "s1", index: 0 }),
      shot({ id: "s2", index: 1 }),
      shot({ id: "s3", index: 2 })
    ]);
    const shots = [
      { ...base.shots[0], keyframe: recordedStill(base.shots[0], base, "a1") },
      {
        ...base.shots[1],
        keyframe: recordedStill(base.shots[1], base, "a2", {
          style_entity_id: "style-gone"
        })
      },
      base.shots[2]
    ];
    return { ...base, shots };
  };

  it("marks fresh exactly the shots the stale selection leaves out", () => {
    const doc = stillsFixture();
    const plans = planShotRenders(doc, [style], "keyframe");
    const stale = new Set(
      staleKeyframeShots(doc.shots, boardRenderContext(doc, [style])).map(
        (s) => s.id
      )
    );
    expect(plans.map((p) => p.fresh)).toEqual([true, false, true]);
    expect(plans.filter((p) => !p.fresh).map((p) => p.shotId)).toEqual([
      ...stale
    ]);
  });

  it("agrees with the stale clip selection too", () => {
    const base = board([
      shot({ id: "s1", index: 0, render_mode: "direct" }),
      shot({ id: "s2", index: 1, render_mode: "direct" })
    ]);
    const doc = {
      ...base,
      shots: [
        { ...base.shots[0], clip: recordedClip(base.shots[0], base) },
        {
          ...base.shots[1],
          clip: recordedClip(base.shots[1], base, { model: "vid-old" })
        }
      ]
    };
    const plans = planShotRenders(doc, [style], "clip");
    const stale = new Set(
      staleClipShots(doc.shots, boardRenderContext(doc, [style])).map(
        (s) => s.id
      )
    );
    expect(plans.filter((p) => !p.fresh).map((p) => p.shotId)).toEqual([
      ...stale
    ]);
    expect(stale.size).toBe(1);
  });

  it("records reference overrides with references instead of a keyframe source", () => {
    const target = shot({ id: "s1", index: 0, keyframe: { type: "image", asset_id: "frame" } });
    const [plan] = planShotRenders(board([target]), [style], "clip", undefined, { mode: "reference" });
    expect(plan.renderInputs.render_mode).toBe("reference");
    expect(plan.renderInputs.reference_asset_ids).toEqual(["ref-1"]);
    expect(plan.renderInputs.source_version_id).toBeUndefined();
  });

  it("measures freshness against the board, not against the call's override", () => {
    const doc = stillsFixture();
    const plans = planShotRenders(doc, [style], "keyframe", ["s1"], {
      model: "sd-3",
      style: "warm tungsten"
    });
    expect(plans[0].fresh).toBe(true);
    // What the call renders with is what the record says, so the still it
    // produces reads stale against the board afterwards.
    expect(plans[0].renderInputs.model).toBe("sd-3");
    expect(plans[0].model).toEqual({ provider: "fal_ai", model: "sd-3" });
    expect(plans[0].prompt).toContain("warm tungsten");
  });
});

describe("planShotRenders composition", () => {
  const doc = () =>
    board([
      shot({ id: "s1", index: 0, slug: "opening", action: "A lit doorway" }),
      shot({
        id: "s2",
        index: 1,
        action: "The hall",
        motion: "slow push in",
        duration_seconds: 4
      })
    ]);

  it("composes the still prompt with the board style and the applied entities", () => {
    const [first] = planShotRenders(doc(), [style], "keyframe", ["s1"]);
    expect(first).toMatchObject({
      shotId: "s1",
      index: 0,
      slug: "opening",
      kind: "keyframe",
      prompt: "A lit doorway, moody neon",
      aspectRatio: "16:9",
      mode: "keyframe",
      model: { provider: "fal_ai", model: "flux" }
    });
    expect(first.entities).toEqual([
      {
        name: "House look",
        descriptor: "cold blue key, deep shadow",
        reference_images: [
          { type: "image", asset_id: "ref-1", uri: "asset://ref-1" }
        ]
      }
    ]);
    expect(first.referenceAssetIds).toEqual(["ref-1"]);
  });

  it("renders a default-mode clip with nothing to reference from the prompt, never the still", () => {
    const [plan] = planShotRenders(doc(), [], "clip", ["s2"]);
    expect(plan.mode).toBe("direct");
    expect(plan.referenceImages).toEqual([]);
    expect(plan.preflightError).toBeUndefined();
    expect(plan.prompt).toContain("The hall");
    // Recorded as a reference render, so a reference image added later makes it stale.
    expect(plan.renderInputs.render_mode).toBe("reference");
    expect(plan.renderInputs.source_version_id).toBeUndefined();
  });

  it("renders a default-mode clip from its entities' reference images", () => {
    const mara: Entity = {
      type: "entity",
      id: "person-1",
      kind: "character",
      name: "Mara",
      descriptor: "a runner",
      reference_images: [{ type: "image", asset_id: "mara-1", uri: "asset://mara-1" }]
    };
    const target = shot({ id: "s1", index: 0, entity_ids: ["person-1"] });
    const [plan] = planShotRenders(board([target]), [mara], "clip");
    expect(plan.mode).toBe("reference");
    expect(plan.referenceImages.map((image) => image.asset_id)).toEqual(["mara-1"]);
  });

  it("composes a keyframe-mode clip from motion and action, and carries the length", () => {
    const plans = planShotRenders(doc(), [style], "clip", ["s2"], {
      mode: "keyframe"
    });
    expect(plans[0].prompt).toBe("slow push in, The hall");
    expect(plans[0].durationSeconds).toBe(4);
    expect(plans[0].mode).toBe("keyframe");
    expect(plans[0].model).toEqual({ provider: "fal_ai", model: "vid-1" });
  });

  it("carries the whole shot into a direct clip prompt when the call forces it", () => {
    const plans = planShotRenders(doc(), [style], "clip", ["s2"], {
      mode: "direct"
    });
    expect(plans[0].mode).toBe("direct");
    expect(plans[0].prompt).toBe("The hall, slow push in, moody neon");
  });

  it("plans reference clips with ordered entity images and direct clip wording", () => {
    const entity: Entity = {
      type: "entity",
      id: "person-1",
      kind: "character",
      name: "Mara",
      descriptor: "a runner",
      reference_images: [
        { type: "image", asset_id: "mara-1", uri: "asset://mara-1" },
        { type: "image", asset_id: "mara-2", uri: "asset://mara-2" }
      ]
    };
    const target = shot({ id: "s1", index: 0, render_mode: "reference", entity_ids: ["person-1"] });
    const [plan] = planShotRenders(
      board([target]),
      [entity],
      "clip"
    );
    expect(plan.mode).toBe("reference");
    expect(plan.referenceImages.map((image) => image.asset_id)).toEqual([
      "mara-1",
      "mara-2"
    ]);
    expect(plan.referenceAssetIds).toEqual(["mara-1", "mara-2"]);
    expect(plan.prompt).toBe("action 0, moody neon");
  });

  it("marks a reference clip stale when entity reference assets change", () => {
    const entity: Entity = {
      type: "entity",
      id: "person-1",
      kind: "character",
      name: "Mara",
      descriptor: "a runner",
      reference_images: [{ type: "image", asset_id: "mara-1", uri: "asset://mara-1" }]
    };
    const target = shot({ id: "s1", index: 0, render_mode: "reference", entity_ids: ["person-1"] });
    const doc = { ...board([target]), entityIds: ["person-1"] };
    const boardContext = boardRenderContext(doc, [entity]);
    const recorded = {
      ...target,
      clip: {
        type: "video" as const,
        asset_id: "clip-1",
        uri: "asset://clip-1",
        render_inputs: stampRenderInputs(currentRenderInputs(target, boardContext, "clip"))
      }
    };
    const changed = { ...entity, reference_images: [{ type: "image" as const, asset_id: "mara-2", uri: "asset://mara-2" }] };
    expect(planShotRenders({ ...doc, shots: [recorded] }, [changed], "clip")[0].fresh).toBe(false);
  });

  it("tracks asset ids from URI-only entity references per shot", () => {
    const entity: Entity = {
      type: "entity",
      id: "person-1",
      kind: "character",
      name: "Mara",
      descriptor: "a runner",
      reference_images: [{ type: "image", uri: "asset://mara-1.png" }]
    };
    const target = shot({ id: "s1", index: 0, render_mode: "reference", entity_ids: ["person-1"] });
    const doc = { ...board([target]), entityIds: ["person-1"] };

    expect(boardRenderContext(doc, [entity]).reference_asset_ids).toEqual(["mara-1"]);
    expect(planShotRenders(doc, [entity], "clip")[0].referenceAssetIds).toEqual(["mara-1"]);
  });

  it("resolves targets by id, index or slug and keeps the order asked for", () => {
    const plans = planShotRenders(doc(), [style], "keyframe", ["1", "opening"]);
    expect(plans.map((p) => p.shotId)).toEqual(["s2", "s1"]);
  });

  it("plans every shot in index order when no target is named", () => {
    const plans = planShotRenders(doc(), [style], "keyframe");
    expect(plans.map((p) => p.shotId)).toEqual(["s1", "s2"]);
  });
});

describe("per-shot model selection", () => {
  it("does not inherit another model's declared capability support on override", () => {
    const doc = { ...board([shot({ id: "s1", index: 0 })]), imageModel: { id: "text-only", provider: "fal_ai", supported_tasks: ["text_to_image"] } };
    const [plan] = planShotRenders(doc, [], "keyframe", undefined, { provider: "fal_ai", model: "editing-model" });
    expect(plan.model.supportedTasks).toBeUndefined();
  });

  it.each(["keyframe", "clip"] as const)(
    "uses selected %s models without board defaults",
    (kind) => {
      const doc = {
        ...board([
          shot({
            id: "s1",
            index: 0,
            still_model: { id: "image-a", provider: "openai" },
            clip_model: { id: "video-a", provider: "fal_ai" }
          }),
          shot({
            id: "s2",
            index: 1,
            still_model: { id: "image-b", provider: "fal_ai" },
            clip_model: { id: "video-b", provider: "kie" }
          })
        ]),
        imageModel: null,
        videoModel: null
      };
      const plans = planShotRenders(doc, [], kind);
      expect(plans.map((plan) => plan.model)).toEqual(
        kind === "keyframe"
          ? [
              { provider: "openai", model: "image-a" },
              { provider: "fal_ai", model: "image-b" }
            ]
          : [
              { provider: "fal_ai", model: "video-a" },
              { provider: "kie", model: "video-b" }
            ]
      );
      expect(plans.map((plan) => plan.renderInputs.model)).toEqual(
        kind === "keyframe" ? ["image-a", "image-b"] : ["video-a", "video-b"]
      );
      const overridden = planShotRenders(doc, [], kind, undefined, {
        provider: "other",
        model: "override"
      });
      expect(overridden.map((plan) => plan.renderInputs.model)).toEqual([
        "override",
        "override"
      ]);
    }
  );
});


describe("camera preset render prompts", () => {
  const catalog = createCatalog(JSON.parse(readFileSync(new URL("../../presets/preset-catalog.json", import.meta.url), "utf8")));
  for (const [model, clause] of [
    ["kling-v3", "Camera dollies smoothly toward the subject with visible depth change. Camera is stabilized on a Steadicam with smooth floating motion."],
    ["dreamina_seedance_45_pro", "Camera dollies smoothly toward the subject with visible depth change throughout one continuous shot. Camera is stabilized on a Steadicam with smooth floating motion throughout one continuous shot."]
  ]) {
    for (const mode of ["keyframe", "direct", "reference"] as const) {
      it(`compiles a move and rig for ${model} in ${mode} mode`, () => {
        const target = shot({ id: "s1", index: 0, render_mode: mode, motion: "The actor walks", camera: {
          movement: "legacy movement", equipment: "legacy rig", preset_ids: ["camera.dolly-in", "camera.steadicam"]
        } });
        const [plan] = planShotRenders(board([target]), [], "clip", undefined, { model, presetCatalog: catalog });
        expect(plan.prompt).toBe(mode === "keyframe"
          ? `The actor walks, action 0, ${clause}`
          : `action 0, The actor walks, ${clause}, moody neon`);
      });
    }
  }
});

describe("storyboard looks", () => {
  const catalog = createCatalog(
    JSON.parse(
      readFileSync(
        new URL("../../presets/preset-catalog.json", import.meta.url),
        "utf8"
      )
    )
  );
  it("inherits board looks, overrides per shot, and compiles alongside camera", () => {
    const doc = board([
      shot({
        id: "inherited",
        index: 0,
        camera: { preset_ids: ["camera.dolly-in"] }
      }),
      shot({
        id: "override",
        index: 1,
        look_preset_ids: ["look.bleach-bypass"],
        camera: { preset_ids: ["camera.dolly-in"] }
      }),
      shot({ id: "empty", index: 2, look_preset_ids: [] })
    ]);
    doc.look_preset_ids = ["look.arri-alexa"];
    for (const model of ["kling-v3", "seedance-2"]) {
      for (const kind of ["keyframe", "clip"] as const) {
        const plans = planShotRenders(doc, [], kind, undefined, {
          model,
          presetCatalog: catalog
        });
        expect(plans[0].renderInputs.look_preset_ids).toEqual([
          "look.arri-alexa"
        ]);
        expect(plans[1].renderInputs.look_preset_ids).toEqual([
          "look.bleach-bypass"
        ]);
        expect(plans[2].renderInputs.look_preset_ids).toEqual([
          "look.arri-alexa"
        ]);
        expect(plans[0].prompt).not.toBe(plans[1].prompt);
        expect(plans[0].prompt).toMatch(/Alexa|ARRI|highlight/i);
        if (kind === "clip") expect(plans[0].prompt).toMatch(/doll(?:y|ies)|forward/i);
      }
    }
  });
  it("rejects more than three effective camera and look presets together", () => {
    const doc = board([
      shot({
        id: "s",
        index: 0,
        camera: { preset_ids: ["camera.dolly-in", "camera.handheld"] }
      })
    ]);
    doc.look_preset_ids = ["look.arri-alexa", "look.bleach-bypass"];
    expect(() =>
      planShotRenders(doc, [], "clip", undefined, { presetCatalog: catalog })
    ).toThrow(/three/);
  });
  it("omits video-only ramps from still prompts and records look changes as stale", () => {
    const doc = board([shot({ id: "s", index: 0 })]);
    doc.look_preset_ids = ["look.fast-slow-fast"];
    const [plan] = planShotRenders(doc, [], "keyframe", undefined, {
      presetCatalog: catalog
    });
    expect(plan.prompt).not.toMatch(/ramp|speed/i);
    const before = currentRenderInputs(
      doc.shots[0],
      boardRenderContext(doc, []),
      "keyframe"
    );
    doc.look_preset_ids = ["look.arri-alexa"];
    expect(
      currentRenderInputs(doc.shots[0], boardRenderContext(doc, []), "keyframe")
        .look_preset_ids
    ).not.toEqual(before.look_preset_ids);
  });
});
