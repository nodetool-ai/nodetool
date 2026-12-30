import {
  IDLE,
  hasTargets,
  isDragging,
  isDraggingHandle,
  type TransformToolState,
  type TransformTargets
} from "../../../src/components/transform/state.js";
import { IDENTITY_AFFINE, makeAffineTransform } from "../../../src/components/types/index.js";

const targets: TransformTargets = {
  layerIds: ["a"],
  rasterBounds: { x: 0, y: 0, width: 10, height: 10 },
  originalTransform: makeAffineTransform({ x: 0, y: 0 }),
  pivot: null
};

const armed: TransformToolState = { kind: "armed", targets };
const draggingPivot: TransformToolState = {
  kind: "draggingPivot",
  targets,
  dragStart: { x: 1, y: 2 },
  dragStartTransform: { ...IDENTITY_AFFINE }
};
const draggingHandle: TransformToolState = {
  kind: "draggingHandle",
  targets,
  gesture: {
    handle: "move",
    dragStart: { x: 0, y: 0 },
    dragStartTransform: { ...IDENTITY_AFFINE },
    dragStartCorners: null,
    center: { x: 5, y: 5 },
    pivotAtMoveStart: null,
    multi: null
  }
};

describe("TransformToolState type guards", () => {
  it("IDLE has kind 'idle'", () => {
    expect(IDLE.kind).toBe("idle");
  });

  it("hasTargets excludes idle, includes the rest", () => {
    expect(hasTargets(IDLE)).toBe(false);
    expect(hasTargets(armed)).toBe(true);
    expect(hasTargets(draggingPivot)).toBe(true);
    expect(hasTargets(draggingHandle)).toBe(true);
  });

  it("isDragging covers both drag kinds", () => {
    expect(isDragging(IDLE)).toBe(false);
    expect(isDragging(armed)).toBe(false);
    expect(isDragging(draggingPivot)).toBe(true);
    expect(isDragging(draggingHandle)).toBe(true);
  });

  it("isDraggingHandle narrows draggingHandle only", () => {
    expect(isDraggingHandle(draggingHandle)).toBe(true);
    expect(isDraggingHandle(draggingPivot)).toBe(false);
    expect(isDraggingHandle(armed)).toBe(false);
    expect(isDraggingHandle(IDLE)).toBe(false);
  });

});
