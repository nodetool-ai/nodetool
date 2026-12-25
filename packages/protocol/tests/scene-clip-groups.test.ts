import { describe, expect, it } from "vitest";
import {
  SCENE_CLIP_PROTECTED_ISSUE,
  clipCoveragePatches,
  sceneClipDurationFor,
  sceneClipGroups,
  sceneClipReferenceSource
} from "../src/scene-clip-groups.js";
import type { Entity, Shot } from "../src/creative.js";

const shot = (id: string, index: number, patch: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id,
  index,
  action: id,
  duration_seconds: 3,
  scene_id: "s1",
  status: "planned",
  ...patch
});

const board = (count: number): Shot[] =>
  Array.from({ length: count }, (_, i) => shot(`s${i}`, i));

const ids = (shots: Shot[], ...args: Parameters<typeof sceneClipGroups> extends [unknown, ...infer R] ? R : never) =>
  sceneClipGroups(shots, ...args).map((group) => group.shot_ids);

const protectedShot = {
  production: {
    schema_version: 1,
    speech_mode: "none",
    requested_take_count: 1,
    protected_inputs: [
      { id: "logo", kind: "asset", asset_id: "a", allowed_transformations: [] }
    ]
  }
} as unknown as Partial<Shot>;

describe("sceneClipGroups", () => {
  it("groups neighbors up to five and leaves no lone tail", () => {
    expect(ids(board(5))).toEqual([["s0", "s1", "s2", "s3", "s4"]]);
    expect(ids(board(6))).toEqual([
      ["s0", "s1", "s2", "s3"],
      ["s4", "s5"]
    ]);
    expect(ids(board(1))).toEqual([]);
  });

  it("splits at a scene change and at the longest clip", () => {
    const shots = board(5);
    shots[2].scene_id = shots[3].scene_id = shots[4].scene_id = "s2";
    expect(ids(shots)).toEqual([
      ["s0", "s1"],
      ["s2", "s3", "s4"]
    ]);
    expect(ids(board(4), [], { maxSeconds: 6 })).toEqual([
      ["s0", "s1"],
      ["s2", "s3"]
    ]);
    expect(ids(board(2), [], { maxSeconds: 5 })).toEqual([]);
  });

  it("is stable and follows board order, not array order", () => {
    const shots = board(7);
    expect(sceneClipGroups([...shots].reverse())).toEqual(
      sceneClipGroups(shots)
    );
  });

  it.each([
    ["an explicit direct mode", { render_mode: "direct" as const }],
    ["an explicit keyframe mode", { render_mode: "keyframe" as const }],
    ["protected production", protectedShot],
    [
      "motion graphics over a still",
      { production: { media_strategy: "still_motion_graphics" } } as Partial<Shot>
    ],
    ["an own clip", { clip: { type: "video" as const, uri: "x" } }],
    ["coverage", { covered_by: { shot_id: "zz" } }],
    ["a running render", { status: "clip_generating" as const }]
  ])("leaves a shot with %s alone", (_name, patch) => {
    const shots = board(5);
    Object.assign(shots[2], patch);
    expect(ids(shots)).toEqual([
      ["s0", "s1"],
      ["s3", "s4"]
    ]);
  });

  it("groups an own clip the creator asked to replace", () => {
    const shots = board(3);
    shots[1].clip = { type: "video", uri: "x" };
    expect(ids(shots, [], { replaceShotIds: new Set(["s1"]) })).toEqual([
      ["s0", "s1", "s2"]
    ]);
  });

  it("limits grouping to the chosen shots", () => {
    expect(ids(board(5), [], { onlyShotIds: new Set(["s1", "s2", "s4"]) })).toEqual(
      [["s1", "s2"]]
    );
  });

  it("puts saved clips first and groups around them", () => {
    const groups = sceneClipGroups(board(6), [
      { id: "mine", prompt: "", shot_ids: ["s2", "s3"] }
    ]);
    expect(groups.map((g) => [g.id, g.shot_ids])).toEqual([
      ["auto:s0", ["s0", "s1"]],
      ["mine", ["s2", "s3"]],
      ["auto:s4", ["s4", "s5"]]
    ]);
  });

  it("keeps a one-shot entry out of every automatic group", () => {
    expect(ids(board(4), [{ id: "solo", prompt: "", shot_ids: ["s1"] }])).toEqual([
      ["s2", "s3"]
    ]);
  });

  it("reports a broken or protected saved clip and claims its shots", () => {
    const shots = board(4);
    Object.assign(shots[3], protectedShot);
    const groups = sceneClipGroups(shots, [
      { id: "broken", prompt: "", shot_ids: ["s0", "gone"] },
      { id: "locked", prompt: "", shot_ids: ["s2", "s3"] }
    ]);
    expect(groups.map((g) => g.id)).toEqual(["broken", "locked"]);
    expect(groups[0].issue).toMatch(/deleted/);
    expect(groups[1].issue).toBe(SCENE_CLIP_PROTECTED_ISSUE);
  });
});

describe("sceneClipDurationFor", () => {
  it("picks the shortest offered duration that holds the run", () => {
    expect(sceneClipDurationFor(9, [5, 10, 15])).toBe(10);
    expect(sceneClipDurationFor(10, [5, 10])).toBeNull();
    expect(sceneClipDurationFor(12, [5, 10])).toBeNull();
    expect(sceneClipDurationFor(9, [])).toBeNull();
  });
});

describe("clipCoveragePatches", () => {
  it("covers the run and frees shots cut from a replaced clip", () => {
    const shots = board(3);
    shots[1].clip = { type: "video", uri: "old" };
    shots[2].covered_by = { shot_id: "s1" };
    const patches = clipCoveragePatches(shots, "s0", [
      { shot_id: "s0", start_seconds: 0, end_seconds: 3 },
      { shot_id: "s1", start_seconds: 3, end_seconds: 6 }
    ]);
    expect(patches.map((p) => p.shotId)).toEqual(["s1", "s2"]);
    expect(patches[0].patch).toMatchObject({
      clip: null,
      covered_by: { shot_id: "s0", start_seconds: 3, end_seconds: 6 }
    });
    expect(patches[1].patch).toEqual({ covered_by: null });
  });
});

describe("sceneClipReferenceSource", () => {
  const run: Shot[] = ["a", "b"].map((id, index) => ({
    type: "shot",
    id,
    index,
    action: "Mira waves",
    status: "planned",
    keyframe: { type: "image", asset_id: `still-${id}` }
  }));
  const entity = (images: number): Entity => ({
    type: "entity",
    id: "e1",
    kind: "character",
    name: "Mira",
    descriptor: "",
    tags: [],
    reference_images: images
      ? [{ type: "image", asset_id: "portrait" }]
      : []
  });

  it("falls back to stills when the entities give no image", () => {
    expect(sceneClipReferenceSource(run, {}, [])).toBe("stills");
    expect(sceneClipReferenceSource(run, {}, [entity(0)])).toBe("stills");
  });

  it("keeps the default when an entity has an image", () => {
    expect(sceneClipReferenceSource(run, {}, [entity(1)])).toBeNull();
  });

  it("leaves a choice alone", () => {
    expect(
      sceneClipReferenceSource(run, { reference_source: "entities" }, [])
    ).toBe("entities");
    expect(
      sceneClipReferenceSource(run, { reference_shot_ids: ["a"] }, [])
    ).toBeNull();
    expect(
      sceneClipReferenceSource(run, { reference_entity_ids: [] }, [])
    ).toBeNull();
  });
});
