import { expect, it } from "vitest";
import { storyboardResponse } from "@nodetool-ai/protocol/api-schemas/storyboards.js";
import { Storyboard, emptyStoryboardDocument } from "../src/storyboard.js";

it("returns a valid screenplay for an existing board with a stale screenplay shot list", () => {
  const shots = ["first", "second"].map((id, index) => ({
    type: "shot", id, index, action: id, status: "planned"
  }));
  const board = new Storyboard({
    user_id: "u1", project_id: "default", name: "Price Drop",
    document: JSON.stringify({
      ...emptyStoryboardDocument(), shots,
      screenplay: {type: "screenplay", id: "screenplay", title: "", shots: [],
        motion_design: {
          transitions: [{from_shot_id: "first", to_shot_id: "second", direction: "fade"}],
          continuities: [{id: "background", shot_ids: ["first", "second"], direction: "continue"}]
        }
      }
    })
  });
  expect(storyboardResponse.safeParse(board.toResponse()).success).toBe(true);
  expect(board.toDocument().screenplay?.shots).toEqual(shots);
});

it("defaults omitted legacy document fields such as screenplay to null", () => {
  const board = new Storyboard({
    user_id: "u1",
    project_id: "default",
    name: "Legacy Board",
    document: JSON.stringify({ shots: [] })
  });
  const parsed = storyboardResponse.safeParse(board.toResponse());
  expect(parsed.success).toBe(true);
  expect(board.toDocument().screenplay).toBeNull();
  expect(board.toDocument().aspectRatio).toBe("16:9");
});

it("prunes dangling motion_design shot references on read", () => {
  const shots = [
    { type: "shot", id: "kept", index: 0, action: "kept", status: "planned" }
  ];
  const board = new Storyboard({
    user_id: "u1",
    project_id: "default",
    name: "Pruned Motion",
    document: JSON.stringify({
      ...emptyStoryboardDocument(),
      shots,
      screenplay: {
        type: "screenplay",
        id: "screenplay",
        title: "",
        shots,
        motion_design: {
          transitions: [
            { from_shot_id: "deleted-1", to_shot_id: "kept", direction: "cut" }
          ],
          continuities: [
            { id: "c1", shot_ids: ["deleted-1", "kept"], direction: "match" },
            { id: "c2", shot_ids: ["deleted-1"], direction: "drop" }
          ]
        }
      }
    })
  });
  expect(storyboardResponse.safeParse(board.toResponse()).success).toBe(true);
  expect(board.toDocument().screenplay?.motion_design?.transitions).toEqual([]);
  expect(board.toDocument().screenplay?.motion_design?.continuities).toEqual([
    { id: "c1", shot_ids: ["kept"], direction: "match" }
  ]);
});
