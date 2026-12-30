import type { Shot } from "@nodetool-ai/protocol";
import {
  joinedSceneClipRun,
  resizeSceneClipRun,
  splitSceneClip
} from "../../../editor_host/storyboard/sceneClipRunEdits";

const shots: Shot[] = ["a", "b", "c", "d", "e", "f", "g"].map((id, index) => ({
  type: "shot",
  id,
  index,
  action: "",
  status: "planned",
  scene_id: id === "g" ? "two" : "one"
}));

describe("resizeSceneClipRun", () => {
  it("keeps a run between two and five shots", () => {
    expect(resizeSceneClipRun(shots, ["a", "b"], "end", "f")).toEqual([
      "a", "b", "c", "d", "e"
    ]);
    expect(resizeSceneClipRun(shots, ["a", "b", "c"], "end", "a")).toEqual([
      "a", "b"
    ]);
  });

  it("stops at the end of the scene", () => {
    expect(resizeSceneClipRun(shots, ["e", "f"], "end", "g")).toEqual([
      "e", "f"
    ]);
  });

  it("moves the start of a run", () => {
    expect(resizeSceneClipRun(shots, ["c", "d"], "start", "b")).toEqual([
      "b", "c", "d"
    ]);
  });
});

describe("split and join", () => {
  it("keeps the clip's id on the first part", () => {
    const [left, right] = splitSceneClip(
      { id: "x", prompt: "", shot_ids: ["a", "b", "c"] },
      1,
      () => "y"
    );
    expect(left).toMatchObject({ id: "x", shot_ids: ["a"] });
    expect(right).toMatchObject({ id: "y", shot_ids: ["b", "c"] });
  });

  it("refuses a join across scenes or over five shots", () => {
    expect(joinedSceneClipRun(shots, ["a", "b"], ["c"])).toEqual([
      "a", "b", "c"
    ]);
    expect(joinedSceneClipRun(shots, ["f"], ["g"])).toBeNull();
    expect(
      joinedSceneClipRun(shots, ["a", "b", "c"], ["d", "e", "f"])
    ).toBeNull();
  });
});
