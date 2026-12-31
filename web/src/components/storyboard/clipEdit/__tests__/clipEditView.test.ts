import {
  handleKeyTarget,
  moveRangeHandle,
  shotEdges,
  snapToEdges
} from "../../../../editor_host/storyboard/clipEdit/clipEditView";

const windows = [
  { shot_id: "a", start_seconds: 0, end_seconds: 4 },
  { shot_id: "b", start_seconds: 4, end_seconds: 10 }
];

describe("the range on the timeline", () => {
  const edges = shotEdges(windows);

  it("snaps a handle to a shot edge it comes close to", () => {
    expect(edges).toEqual([0, 4, 10]);
    expect(snapToEdges(4.1, edges)).toBe(4);
    expect(snapToEdges(4.4, edges)).toBe(4.4);
  });

  it("keeps the two handles apart and inside the clip", () => {
    const range = { start: 4, end: 10 };
    expect(moveRangeHandle(range, "start", 12, 10).start).toBeCloseTo(9.8);
    expect(moveRangeHandle(range, "end", 1, 10).end).toBeCloseTo(4.2);
    expect(moveRangeHandle(range, "end", 30, 10).end).toBe(10);
    expect(moveRangeHandle(range, "start", -3, 10).start).toBe(0);
  });

  it("moves by keys, with Page keys going to shot edges", () => {
    expect(handleKeyTarget("ArrowRight", false, 2, edges, 10)).toBeCloseTo(2.1);
    expect(handleKeyTarget("ArrowLeft", true, 2, edges, 10)).toBeCloseTo(1);
    expect(handleKeyTarget("PageUp", false, 4, edges, 10)).toBe(10);
    expect(handleKeyTarget("PageDown", false, 4, edges, 10)).toBe(0);
    expect(handleKeyTarget("Home", false, 4, edges, 10)).toBe(0);
    expect(handleKeyTarget("End", false, 4, edges, 10)).toBe(10);
    expect(handleKeyTarget("a", false, 4, edges, 10)).toBeNull();
  });
});
