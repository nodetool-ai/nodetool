/**
 * Registry-level smoke tests for the transform mode handlers.
 *
 * Pure math correctness for each gesture is covered by
 * `tools/transform/__tests__/...` and `__tests__/transformCorrectness.test.ts`;
 * this file only verifies registry wiring and metadata: Scale, Perspective
 * and Deform are the toolbar modes, with Skew driven by Ctrl+edge promotion
 * and Mesh Warp kept only so documents tagged with it still render.
 */

import {
  TRANSFORM_MODES,
  getTransformMode,
  getToolbarTransformModes,
  type ModeDragInput
} from "../../../../src/components/transform/modes/index.js";
import { resolveTransformGestureMode } from "../../../../src/components/tools/transform/computeTransform.js";
import type { Point, TransformMode } from "../../../../src/components/types/index.js";
import { IDENTITY_AFFINE } from "../../../../src/components/types/index.js";

const ALL_MODES: ReadonlyArray<TransformMode> = [
  "scale",
  "distort",
  "skew",
  "perspective",
  "mesh-warp"
];

const BOUNDS = { x: 0, y: 0, width: 100, height: 100 };
const CORNERS: [Point, Point, Point, Point] = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 }
];

function makeInput(
  overrides: Partial<ModeDragInput> = {}
): ModeDragInput {
  return {
    dragStartCorners: CORNERS,
    dragStartTransform: { ...IDENTITY_AFFINE },
    dragStart: { x: 100, y: 0 },
    cursor: { x: 120, y: -10 },
    center: { x: 50, y: 50 },
    rasterBounds: BOUNDS,
    handle: "top-right",
    modifiers: { ctrlOrMeta: false, shift: false, alt: false },
    ...overrides
  };
}

describe("transform/modes registry", () => {
  it("every TransformMode resolves to a handler", () => {
    for (const id of ALL_MODES) {
      const handler = getTransformMode(id);
      expect(handler).toBeDefined();
      expect(handler.id).toBe(id);
    }
  });

  it("every handler exposes a non-empty visibleHandles list", () => {
    for (const id of ALL_MODES) {
      const handler = getTransformMode(id);
      expect(handler.visibleHandles.length).toBeGreaterThan(0);
    }
  });

  it("only scale supports rotate + pivot", () => {
    for (const id of ALL_MODES) {
      const handler = getTransformMode(id);
      if (id === "scale") {
        expect(handler.supportsRotate).toBe(true);
        expect(handler.supportsPivot).toBe(true);
      } else {
        expect(handler.supportsRotate).toBe(false);
        expect(handler.supportsPivot).toBe(false);
      }
    }
  });

  it("toolbar exposes scale, perspective and distort; hides skew and mesh-warp", () => {
    // Skew is reachable via Ctrl/Cmd+edge promotion from scale, never as a
    // standalone mode. Mesh Warp is a distort-equivalent shim kept so saved
    // documents carrying that tag still render.
    const toolbar = getToolbarTransformModes().map((h) => h.id);
    expect(toolbar).toEqual(
      expect.arrayContaining(["scale", "perspective", "distort"])
    );
    expect(toolbar).not.toContain("skew");
    expect(toolbar).not.toContain("mesh-warp");
  });

  it("a toolbar-selected distort is honored as the gesture mode", () => {
    // No modifier promotes a scale drag into distort, so the toolbar is the
    // only way in.
    for (const handle of ["top-left", "bottom-right"] as const) {
      expect(
        resolveTransformGestureMode("distort", handle, {
          ctrlOrMeta: false,
          shift: false,
          alt: false
        })
      ).toBe("distort");
    }
  });

  it("non-scale corner drags produce a quad-kind transform", () => {
    const cornerHandle = "top-right" as const;
    const quadModes: ReadonlyArray<TransformMode> = [
      "distort",
      "perspective",
      "mesh-warp"
    ];
    for (const id of quadModes) {
      const handler = getTransformMode(id);
      const out = handler.applyDrag(makeInput({ handle: cornerHandle }));
      expect(out.kind).toBe("quad");
    }
  });

  it("skew on an edge handle produces a quad transform", () => {
    const out = TRANSFORM_MODES.skew.applyDrag(
      makeInput({ handle: "right" })
    );
    expect(out.kind).toBe("quad");
  });

  it("scale on a corner handle produces an affine transform", () => {
    const out = TRANSFORM_MODES.scale.applyDrag(
      makeInput({ handle: "top-right" })
    );
    expect(out.kind).toBe("affine");
  });

  it("mesh-warp shares free-corner math with distort but tags differently", () => {
    const input = makeInput({ handle: "top-right" });
    const distortOut = TRANSFORM_MODES.distort.applyDrag(input);
    const meshOut = TRANSFORM_MODES["mesh-warp"].applyDrag(input);
    expect(distortOut.kind).toBe("quad");
    expect(meshOut.kind).toBe("quad");
    if (distortOut.kind === "quad" && meshOut.kind === "quad") {
      expect(meshOut.quad).toEqual(distortOut.quad);
      expect(distortOut.mode).toBe("distort");
      expect(meshOut.mode).toBe("mesh-warp");
    }
  });
});
