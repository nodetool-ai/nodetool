// @vitest-environment jsdom
/**
 * Unique coverage for transformPreview helpers that are NOT exercised by
 * transformCorrectness.test.ts:
 *   - applyTransformPreviews (composite document builder)
 *   - isCompleteTransform (predicate)
 *
 * mergeTransformPreview / createMovePreview / getLayerGeometry /
 * computeTransformedCorners / preview-vs-commit parity are all covered by
 * transformCorrectness.test.ts (and by transformTargetSet.test.ts for
 * gizmo bounds).
 */

import {
  mergeTransformPreview,
  applyTransformPreviews,
  isCompleteTransform
} from "../../src/components/painting/transformPreview.js";
import type { AffineTransform, LayerTransform, LayerContentBounds, SketchDocument, Layer } from "../../src/components/types/index.js";
import { makeAffineTransform } from "../../src/components/types/index.js";
import { aff } from "./_transformFixtures.js";

function makeTransform(overrides?: Partial<{
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
}>): AffineTransform {
  return makeAffineTransform({ ...overrides });
}

function makeBounds(overrides?: Partial<LayerContentBounds>): LayerContentBounds {
  return { x: 0, y: 0, width: 100, height: 100, ...overrides };
}

function makeLayer(overrides?: Partial<Layer>): Layer {
  return {
    id: "test-layer",
    name: "Test Layer",
    type: "paint",
    visible: true,
    opacity: 1,
    locked: false,
    blendMode: "normal",
    data: null,
    effects: [],
    transform: makeTransform(),
    contentBounds: makeBounds(),
    ...(overrides as Partial<Layer>)
  } as Layer;
}

function makeDoc(layers: Layer[]): SketchDocument {
  return {
    version: 3,
    canvas: { width: 512, height: 512, backgroundColor: "#ffffff" },
    layers,
    activeLayerId: layers[0]?.id ?? "",
    maskLayerId: null,
    metadata: {
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    },
    toolSettings: {} as SketchDocument["toolSettings"]
  } as SketchDocument;
}

describe("applyTransformPreviews", () => {
  it("returns null when no previews exist", () => {
    const layer = makeLayer();
    const doc = makeDoc([layer]);
    expect(applyTransformPreviews(doc, {})).toBeNull();
  });

  it("replaces layer transforms with merged previews", () => {
    const layer = makeLayer({
      transform: makeTransform({ x: 0, y: 0, scaleX: 2, scaleY: 2 })
    });
    const doc = makeDoc([layer]);
    const preview = {
      [layer.id]: makeAffineTransform({ x: 10, y: 20, scaleX: 2, scaleY: 2 })
    } satisfies Record<string, LayerTransform>;

    const result = applyTransformPreviews(doc, preview);
    expect(result).not.toBeNull();
    const previewedLayer = aff(result!.layers[0].transform);
    expect(previewedLayer.x).toBe(10);
    expect(previewedLayer.y).toBe(20);
    // Scale preserved from the preview transform (which fully replaces stored).
    expect(previewedLayer.scaleX).toBe(2);
    expect(previewedLayer.scaleY).toBe(2);
  });

  it("does not mutate the original document", () => {
    const layer = makeLayer();
    const doc = makeDoc([layer]);
    const preview = {
      [layer.id]: makeAffineTransform({ x: 99, y: 99 })
    } satisfies Record<string, LayerTransform>;

    applyTransformPreviews(doc, preview);
    expect(aff(doc.layers[0].transform).x).toBe(0);
    expect(aff(doc.layers[0].transform).y).toBe(0);
  });

  it("leaves non-previewed layers untouched (same reference)", () => {
    const layer1 = makeLayer({ id: "a" });
    const layer2 = makeLayer({ id: "b" });
    const doc = makeDoc([layer1, layer2]);
    const preview = {
      a: makeAffineTransform({ x: 10, y: 10 })
    } satisfies Record<string, LayerTransform>;

    const result = applyTransformPreviews(doc, preview);
    expect(result!.layers[1]).toBe(layer2);
  });
});

describe("isCompleteTransform", () => {
  it("returns true for an affine transform", () => {
    expect(isCompleteTransform(makeTransform())).toBe(true);
  });

  it("returns true after mergeTransformPreview replaces with a complete affine", () => {
    const result = mergeTransformPreview(
      makeTransform(),
      makeAffineTransform({ x: 10, y: 20 })
    );
    expect(isCompleteTransform(result)).toBe(true);
  });
});
