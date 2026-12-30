// @vitest-environment jsdom
/**
 * Tests for Sketch serialization utilities
 */

import {
  serializeDocument,
  deserializeDocument,
  flattenDocument,
  exportMask,
  exportLayer,
  exportSelectedRasterLayer,
  getLayerDataImageUrl
} from "../../src/components/serialization/index.js";
import { stub } from "../doubles.js";
import { createDefaultDocument, createDefaultLayer, makeAffineTransform } from "../../src/components/types/index.js";
import type { SketchDocument } from "../../src/components/types/index.js";

const SERIALIZED_LAYER_DATA_PREFIX = "ntlayer:";

function encodeLayerData(
  image: string,
  bounds: { x: number; y: number; width: number; height: number }
): string {
  return `${SERIALIZED_LAYER_DATA_PREFIX}${window.btoa(
    JSON.stringify({
      version: 1,
      image,
      bounds
    })
  )}`;
}

describe("Sketch Serialization", () => {
  describe("serializeDocument", () => {
    it("serializes a document to a JSON string", () => {
      const doc = createDefaultDocument();
      const json = serializeDocument(doc);
      expect(json).toEqual(expect.any(String));
      const parsed = JSON.parse(json);
      expect(parsed.version).toBe(doc.version);
      expect(parsed.canvas.width).toBe(doc.canvas.width);
    });

    it("preserves all document fields", () => {
      const doc = createDefaultDocument(800, 600);
      doc.layers.push(createDefaultLayer("Layer 2"));
      const json = serializeDocument(doc);
      const parsed = JSON.parse(json) as SketchDocument;
      expect(parsed.layers).toHaveLength(2);
      expect(parsed.canvas.width).toBe(800);
      expect(parsed.canvas.height).toBe(600);
    });

    it("strips raster data for locked reference-backed input layers", () => {
      const doc = createDefaultDocument();
      doc.layers[0] = {
        ...doc.layers[0],
        name: "Input Image",
        locked: true,
        exposedAsInput: true,
        data: encodeLayerData("data:image/png;base64,large-payload", {
          x: 0,
          y: 0,
          width: 64,
          height: 64
        }),
        imageReference: {
          uri: "https://example.com/reference.png",
          naturalWidth: 64,
          naturalHeight: 64,
          objectFit: "fill"
        }
      };

      const parsed = JSON.parse(serializeDocument(doc)) as SketchDocument;

      expect(parsed.layers[0].imageReference).toEqual(doc.layers[0].imageReference);
      expect(parsed.layers[0].data).toBeNull();
    });
  });

  describe("deserializeDocument", () => {
    it("deserializes a valid JSON string", () => {
      const doc = createDefaultDocument();
      const json = serializeDocument(doc);
      const result = deserializeDocument(json);
      expect(result).not.toBeNull();
      expect(result?.version).toBe(doc.version);
      expect(result?.layers).toHaveLength(1);
    });

    it("returns null for null input", () => {
      expect(deserializeDocument(null)).toBeNull();
    });

    it("returns null for undefined input", () => {
      expect(deserializeDocument(undefined)).toBeNull();
    });

    it("returns null for empty string", () => {
      expect(deserializeDocument("")).toBeNull();
    });

    it("returns null for invalid JSON", () => {
      expect(deserializeDocument("not valid json")).toBeNull();
    });

    it("returns null for JSON without required fields", () => {
      expect(deserializeDocument('{"foo": "bar"}')).toBeNull();
    });

    it("returns null for JSON without layers array", () => {
      expect(deserializeDocument('{"version": 1}')).toBeNull();
    });

    it("round-trips correctly", () => {
      const original = createDefaultDocument(1024, 768);
      original.layers.push(createDefaultLayer("Extra Layer", "mask"));
      original.maskLayerId = original.layers[1].id;

      const json = serializeDocument(original);
      const restored = deserializeDocument(json);

      expect(restored).not.toBeNull();
      expect(restored?.canvas.width).toBe(1024);
      expect(restored?.canvas.height).toBe(768);
      expect(restored?.layers).toHaveLength(2);
      expect(restored?.maskLayerId).toBe(original.maskLayerId);
      expect(restored?.layers[1].type).toBe("mask");
    });

    it("migrates documents missing gradient settings", () => {
      const doc = createDefaultDocument();
      const parsed = JSON.parse(serializeDocument(doc));
      delete parsed.toolSettings.gradient;

      const restored = deserializeDocument(JSON.stringify(parsed));

      expect(restored?.toolSettings.gradient).toEqual({
        startColor: "#ffffff",
        endColor: "#000000",
        type: "linear"
      });
    });

    it("migrates missing transform-aware layer fields", () => {
      const doc = createDefaultDocument(320, 240);
      const parsed = JSON.parse(serializeDocument(doc));
      delete parsed.layers[0].transform;
      delete parsed.layers[0].contentBounds;

      const restored = deserializeDocument(JSON.stringify(parsed));

      expect(restored?.layers[0].transform).toMatchObject({ x: 0, y: 0 });
      expect(restored?.layers[0].contentBounds).toEqual({
        x: 0,
        y: 0,
        width: 320,
        height: 240
      });
    });

    it("round-trips transform-aware layer fields", () => {
      const doc = createDefaultDocument(512, 512);
      doc.layers[0].transform = makeAffineTransform({ x: 24, y: -12 });
      doc.layers[0].contentBounds = { x: 10, y: 20, width: 200, height: 180 };

      const restored = deserializeDocument(serializeDocument(doc));

      expect(restored?.layers[0].transform).toMatchObject({ x: 24, y: -12 });
      expect(restored?.layers[0].contentBounds).toEqual({
        x: 10,
        y: 20,
        width: 200,
        height: 180
      });
    });
  });

  describe("bounds-aware layer payloads", () => {
    it("round-trips a moved layer with serialized raster payload and bounds", () => {
      const doc = createDefaultDocument(128, 96);
      doc.layers[0].data = encodeLayerData("data:image/png;base64,serialized", {
        x: -11,
        y: 9,
        width: 44,
        height: 28
      });
      doc.layers[0].transform = makeAffineTransform({ x: 13, y: -6 });
      doc.layers[0].contentBounds = { x: -11, y: 9, width: 44, height: 28 };

      const restored = deserializeDocument(serializeDocument(doc));

      expect(restored?.layers[0].data).toBe(doc.layers[0].data);
      expect(restored?.layers[0].transform).toMatchObject({ x: 13, y: -6 });
      expect(restored?.layers[0].contentBounds).toEqual({
        x: -11,
        y: 9,
        width: 44,
        height: 28
      });
    });

    it("getLayerDataImageUrl extracts embedded image data from serialized payloads", () => {
      const encoded = encodeLayerData("data:image/png;base64,preview", {
        x: 1,
        y: 2,
        width: 3,
        height: 4
      });

      expect(getLayerDataImageUrl(encoded)).toBe("data:image/png;base64,preview");
      expect(getLayerDataImageUrl("data:image/png;base64,plain")).toBe(
        "data:image/png;base64,plain"
      );
      expect(getLayerDataImageUrl(null)).toBeNull();
    });

    it("flattenDocument draws serialized layer data using raster bounds plus transform", async () => {
      const doc = createDefaultDocument(64, 64);
      doc.layers[0].data = encodeLayerData("data:image/png;base64,stub", {
        x: -3,
        y: 4,
        width: 20,
        height: 10
      });
      doc.layers[0].transform = makeAffineTransform({ x: 7, y: 8 });

      const drawImage = vi.fn();
      const fillRect = vi.fn();
      // SAFETY: `getContext` is overloaded over every context id; this double
      // answers the "2d" id, the only one the code under test asks for.
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockImplementation((((contextId: string) =>
          contextId === "2d"
            ? stub<CanvasRenderingContext2D>({
                drawImage,
                fillRect,
                clearRect: vi.fn(),
                save: vi.fn(),
                restore: vi.fn(),
                globalAlpha: 1,
                fillStyle: "#000"
              })
            : null)) as typeof HTMLCanvasElement.prototype.getContext);

      class MockImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 20;
        naturalHeight = 10;

        set src(_value: string) {
          this.onload?.();
        }
      }

      const originalImage = global.Image;
      // @ts-expect-error test-only image mock
      global.Image = MockImage;

      try {
        await flattenDocument(doc);
        const canvasDraws = drawImage.mock.calls.filter(
          ([source]) => source instanceof HTMLCanvasElement
        );
        expect(canvasDraws).toContainEqual([
          expect.any(HTMLCanvasElement),
          4,
          12
        ]);
      } finally {
        global.Image = originalImage;
        getContextSpy.mockRestore();
      }
    });

    it("exportLayer draws serialized layer data using raster bounds plus transform", async () => {
      const doc = createDefaultDocument(64, 64);
      doc.layers[0].data = encodeLayerData("data:image/png;base64,stub", {
        x: -2,
        y: 6,
        width: 12,
        height: 10
      });
      doc.layers[0].transform = makeAffineTransform({ x: 4, y: 5 });

      const drawImage = vi.fn();
      // SAFETY: `getContext` is overloaded over every context id; this double
      // answers the "2d" id, the only one the code under test asks for.
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockImplementation((((contextId: string) =>
          contextId === "2d"
            ? stub<CanvasRenderingContext2D>({
                drawImage,
                fillRect: vi.fn(),
                clearRect: vi.fn(),
                save: vi.fn(),
                restore: vi.fn(),
                globalAlpha: 1,
                fillStyle: "#000"
              })
            : null)) as typeof HTMLCanvasElement.prototype.getContext);

      class MockImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 12;
        naturalHeight = 10;

        set src(_value: string) {
          this.onload?.();
        }
      }

      const originalImage = global.Image;
      // @ts-expect-error test-only image mock
      global.Image = MockImage;

      try {
        await exportLayer(doc, doc.layers[0].id);
        const canvasDraws = drawImage.mock.calls.filter(
          ([source]) => source instanceof HTMLCanvasElement
        );
        expect(canvasDraws).toContainEqual([
          expect.any(HTMLCanvasElement),
          2,
          11
        ]);
      } finally {
        global.Image = originalImage;
        getContextSpy.mockRestore();
      }
    });

    it("exportSelectedRasterLayer preserves off-canvas bounds and source metadata", () => {
      const doc = createDefaultDocument(64, 64);
      doc.layers[0].data = encodeLayerData("data:image/png;base64,stub", {
        x: -12,
        y: 7,
        width: 18,
        height: 11
      });
      doc.layers[0].transform = makeAffineTransform({ x: 5, y: -3 });
      doc.layers[0].contentBounds = { x: -12, y: 7, width: 18, height: 11 };

      const exported = exportSelectedRasterLayer(doc, doc.layers[0].id);

      expect(exported).toEqual({
        imageDataUrl: "data:image/png;base64,stub",
        byteLength: 3,
        sourceMetadata: {
          layerId: doc.layers[0].id,
          layerTransform: expect.objectContaining({ kind: "affine", x: 5, y: -3 }),
          contentBounds: { x: -12, y: 7, width: 18, height: 11 },
          canvasSize: { width: 64, height: 64 },
          documentOrigin: { x: -7, y: 4 }
        }
      });
    });

    it("exportSelectedRasterLayer returns null for non-raster layers", () => {
      const doc = createDefaultDocument(64, 64);
      doc.layers[0].type = "mask";

      expect(exportSelectedRasterLayer(doc, doc.layers[0].id)).toBeNull();
    });

    it("exportMask draws serialized mask data using raster bounds plus transform", async () => {
      const doc = createDefaultDocument(64, 64);
      const maskLayer = createDefaultLayer("Mask", "mask", 64, 64);
      maskLayer.data = encodeLayerData("data:image/png;base64,stub", {
        x: 5,
        y: -2,
        width: 16,
        height: 12
      });
      maskLayer.transform = makeAffineTransform({ x: 9, y: 3 });
      doc.layers.push(maskLayer);
      doc.maskLayerId = maskLayer.id;

      const drawImage = vi.fn();
      // SAFETY: `getContext` is overloaded over every context id; this double
      // answers the "2d" id, the only one the code under test asks for.
      const getContextSpy = vi
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockImplementation((((contextId: string) =>
          contextId === "2d"
            ? stub<CanvasRenderingContext2D>({
                drawImage,
                fillRect: vi.fn(),
                clearRect: vi.fn(),
                save: vi.fn(),
                restore: vi.fn(),
                globalAlpha: 1,
                fillStyle: "#000"
              })
            : null)) as typeof HTMLCanvasElement.prototype.getContext);

      class MockImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        naturalWidth = 16;
        naturalHeight = 12;

        set src(_value: string) {
          this.onload?.();
        }
      }

      const originalImage = global.Image;
      // @ts-expect-error test-only image mock
      global.Image = MockImage;

      try {
        await exportMask(doc);
        const canvasDraws = drawImage.mock.calls.filter(
          ([source]) => source instanceof HTMLCanvasElement
        );
        expect(canvasDraws).toContainEqual([
          expect.any(HTMLCanvasElement),
          14,
          1
        ]);
      } finally {
        global.Image = originalImage;
        getContextSpy.mockRestore();
      }
    });
  });
});
