import {
  SCENE_CLIP_NO_IMAGE_BLOCKER,
  type Entity,
  type Shot
} from "@nodetool-ai/protocol";

import { planSceneClipBatch } from "../../../editor_host/storyboard/sceneClipBatch";
import { planSceneClip } from "../../../editor_host/storyboard/useRenderSceneClip";
import type { StoryboardBoard } from "../../../editor_host/storyboard/StoryboardStore";

jest.mock("../../../utils/modelUnitPricing", () => ({
  getModelUnitPrice: () => ({ unitPrice: 1, currency: "USD", unit: "video" })
}));

const hero = {
  id: "hero",
  kind: "character",
  name: "Hero",
  reference_images: [{ type: "image", asset_id: "hero-image" }]
} as unknown as Entity;

const shot = (id: string, index: number, patch: Partial<Shot> = {}): Shot => ({
  type: "shot",
  id,
  index,
  action: id,
  duration_seconds: 3,
  status: "planned",
  entity_ids: ["hero"],
  ...patch
});

const board = (shots: Shot[]): StoryboardBoard =>
  ({
    id: "b",
    shots,
    entityIds: ["hero"],
    aspectRatio: "16:9",
    style: "",
    screenplay: null
  }) as unknown as StoryboardBoard;

const catalog = [
  {
    id: "m",
    provider: "p",
    supported_tasks: ["reference_to_video"],
    durations: [5, 10]
  }
];

const plan = (
  shots: Shot[],
  patch: Partial<Parameters<typeof planSceneClipBatch>[0]> = {}
) =>
  planSceneClipBatch({
    board: board(shots),
    library: [hero],
    catalog,
    remembered: [],
    model: { id: "m", provider: "p" },
    targetIds: new Set(shots.filter((s) => !s.clip).map((s) => s.id)),
    selection: false,
    ...patch
  });

describe("planSceneClipBatch", () => {
  it("renders a group as one clip at a duration the model offers", () => {
    const batch = plan([shot("a", 0), shot("b", 1), shot("c", 2)]);
    expect(batch.blocked).toEqual([]);
    expect(batch.render.map((item) => item.ownerShotId)).toEqual(["a"]);
    expect(batch.render[0].send.duration_seconds).toBe(10);
    expect(batch.render[0].saved.duration_seconds).toBeUndefined();
    expect([...batch.groupedShotIds]).toEqual(["a", "b", "c"]);
  });

  it("leaves a lone shot to the single renders", () => {
    const batch = plan([shot("a", 0)]);
    expect(batch.render).toEqual([]);
    expect(batch.groupedShotIds.size).toBe(0);
  });

  it("reports a blocked group and keeps its shots out of single renders", () => {
    const batch = plan([shot("a", 0), shot("b", 1)], { library: [] });
    expect(batch.render).toEqual([]);
    expect(batch.blocked[0].blockers.join(" ")).toMatch(/reference image/);
    expect(batch.groupedShotIds.size).toBe(2);
  });

  it("skips a saved clip that is already rendered", () => {
    const shots = [
      shot("a", 0, { clip: { type: "video", uri: "x" } }),
      shot("b", 1, { covered_by: { shot_id: "a" } }),
      shot("c", 2)
    ];
    const batch = planSceneClipBatch({
      board: {
        ...board(shots),
        sceneClips: [{ id: "s", prompt: "", shot_ids: ["a", "b"] }]
      },
      library: [hero],
      catalog,
      remembered: [],
      model: { id: "m", provider: "p" },
      targetIds: new Set(["c"]),
      selection: false
    });
    expect(batch.render).toEqual([]);
    expect(batch.blocked).toEqual([]);
  });

  const still = (id: string): Partial<Shot> => ({
    keyframe: { type: "image", asset_id: `still-${id}` }
  });
  const stillShots = () => [shot("a", 0, still("a")), shot("b", 1, still("b"))];
  const references = (batch: ReturnType<typeof plan>) =>
    planSceneClip(
      board(stillShots()),
      batch.render[0].send,
      []
    )?.compiled.references.map((reference) => reference.asset_id);

  it("sends the stills when no entity has an image and nothing is chosen", () => {
    const batch = plan(stillShots(), { library: [] });
    expect(batch.blocked).toEqual([]);
    expect(references(batch)).toEqual(["still-a", "still-b"]);
  });

  it("sends the entity images when the run has them", () => {
    const batch = plan(stillShots());
    expect(
      planSceneClip(
        board(stillShots()),
        batch.render[0].send,
        [hero]
      )?.compiled.references.map((reference) => reference.asset_id)
    ).toEqual(["hero-image"]);
  });

  it("keeps an explicit entities choice blocked", () => {
    const shots = stillShots();
    const batch = plan(shots, {
      library: [],
      board: {
        ...board(shots),
        sceneClips: [
          {
            id: "s",
            prompt: "",
            shot_ids: ["a", "b"],
            reference_source: "entities"
          }
        ]
      }
    });
    expect(batch.blocked[0].blockers).toEqual([
      "Give an entity on the board a reference image first."
    ]);
  });

  it("names both ways out when there is no image at all", () => {
    const batch = plan([shot("a", 0), shot("b", 1)], { library: [] });
    expect(batch.blocked[0].blockers).toEqual([SCENE_CLIP_NO_IMAGE_BLOCKER]);
  });

  it("decides no fallback before the library has loaded", () => {
    const batch = plan(stillShots(), { library: undefined });
    expect(batch.render).toEqual([]);
  });
});
