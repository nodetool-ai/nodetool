import { describe, expect, it } from "vitest";
import {
  adjustImage,
  combineSelections,
  ellipseSelection,
  featherSelection,
  fillRegion,
  hasSelectionPixels,
  pickPixel,
  polygonSelection,
  rectSelection,
  type RasterImageData
} from "../src/raster/index.js";

function solid(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255
): RasterImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = a;
  }
  return { width, height, data };
}

function at(
  image: RasterImageData,
  x: number,
  y: number
): [number, number, number, number] {
  const i = (y * image.width + x) * 4;
  return [image.data[i], image.data[i + 1], image.data[i + 2], image.data[i + 3]];
}

describe("fillRegion", () => {
  it("flood-fills a connected region and leaves a separated patch", () => {
    const image = solid(8, 4, 255, 255, 255);
    // Isolated black pixel at (7, 0)
    image.data[7 * 4] = 0;
    image.data[7 * 4 + 1] = 0;
    image.data[7 * 4 + 2] = 0;
    fillRegion(image, 0, 0, { color: "#ff0000", tolerance: 0, contiguous: true });
    expect(at(image, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(at(image, 3, 2)).toEqual([255, 0, 0, 255]);
    expect(at(image, 7, 0)).toEqual([0, 0, 0, 255]);
  });

  it("replaces every matching pixel when contiguous is false", () => {
    const image = solid(4, 2, 255, 255, 255);
    image.data[7 * 4] = 0;
    image.data[7 * 4 + 1] = 0;
    image.data[7 * 4 + 2] = 0;
    fillRegion(image, 0, 0, {
      color: "#00ff00",
      tolerance: 0,
      contiguous: false
    });
    expect(at(image, 0, 0)).toEqual([0, 255, 0, 255]);
    expect(at(image, 3, 1)).toEqual([0, 0, 0, 255]);
  });
});

describe("adjustImage", () => {
  it("raises brightness of a mid-grey pixel", () => {
    const image = solid(2, 2, 128, 128, 128);
    adjustImage(image, { brightness: 0.2 });
    expect(at(image, 0, 0)[0]).toBeGreaterThan(128);
  });

  it("desaturates a red pixel toward grey", () => {
    const image = solid(1, 1, 255, 0, 0);
    adjustImage(image, { saturation: -1 });
    const [r, g, b] = at(image, 0, 0);
    expect(Math.abs(r - g)).toBeLessThan(2);
    expect(Math.abs(g - b)).toBeLessThan(2);
  });

  it("blurs premultiplied RGBA so transparent neighbors do not create dark fringes", () => {
    const image = solid(6, 1, 0, 0, 0, 0);
    // Left half is opaque white, right half is transparent black.
    for (let x = 0; x < 3; x += 1) {
      const p = x * 4;
      image.data[p] = 255;
      image.data[p + 1] = 255;
      image.data[p + 2] = 255;
      image.data[p + 3] = 255;
    }
    adjustImage(image, { blur: 1 });
    // Pixels on either side of the seam get partial alpha while keeping pure white RGB.
    const [rLeft, gLeft, bLeft, aLeft] = at(image, 2, 0);
    expect(aLeft).toBeGreaterThan(0);
    expect(aLeft).toBeLessThan(255);
    expect([rLeft, gLeft, bLeft]).toEqual([255, 255, 255]);

    const [rRight, gRight, bRight, aRight] = at(image, 3, 0);
    expect(aRight).toBeGreaterThan(0);
    expect(aRight).toBeLessThan(255);
    expect([rRight, gRight, bRight]).toEqual([255, 255, 255]);

    // Fully transparent pixel outside the blur radius remains [0, 0, 0, 0].
    expect(at(image, 5, 0)).toEqual([0, 0, 0, 0]);
  });

  it("ignores non-finite blur radii instead of hanging", () => {
    const image = solid(2, 2, 10, 20, 30, 255);
    adjustImage(image, { blur: Number.POSITIVE_INFINITY });
    adjustImage(image, { blur: Number.NaN });
    expect(at(image, 0, 0)).toEqual([10, 20, 30, 255]);
  });
});

describe("pickPixel", () => {
  it("returns the hex and rgba of a pixel", () => {
    const image = solid(2, 2, 16, 32, 48);
    const sample = pickPixel(image, 1, 1);
    expect(sample.color).toBe("#102030");
    expect(sample.rgba).toEqual({ r: 16, g: 32, b: 48, a: 255 });
  });
});

describe("selection masks", () => {
  it("builds a rect and an ellipse that do not cover the same pixels", () => {
    const rect = rectSelection(16, 16, 0, 0, 8, 8);
    const ellipse = ellipseSelection(16, 16, 0, 0, 8, 8);
    expect(hasSelectionPixels(rect)).toBe(true);
    expect(hasSelectionPixels(ellipse)).toBe(true);
    expect(rect.data.length).toBeGreaterThan(ellipse.data.filter((v) => v).length);
  });

  it("builds a triangle polygon and combines with subtract", () => {
    const poly = polygonSelection(10, 10, [
      { x: 1, y: 1 },
      { x: 8, y: 1 },
      { x: 4, y: 8 }
    ]);
    expect(hasSelectionPixels(poly)).toBe(true);
    const cleared = combineSelections(poly, poly, "subtract");
    expect(hasSelectionPixels(cleared)).toBe(false);
  });

  it.each([
    ["no selection", null],
    [
      "an invalid selection",
      { width: 2, height: 2, data: new Uint8ClampedArray(3) }
    ]
  ])("treats %s as empty for every combine mode", (_label, base) => {
    const overlay = rectSelection(8, 8, 2, 2, 4, 4);
    expect(hasSelectionPixels(combineSelections(base, overlay, "replace"))).toBe(true);
    expect(hasSelectionPixels(combineSelections(base, overlay, "add"))).toBe(true);
    expect(hasSelectionPixels(combineSelections(base, overlay, "subtract"))).toBe(false);
    expect(hasSelectionPixels(combineSelections(base, overlay, "intersect"))).toBe(false);
  });

  it("preserves the outward feather tail on a tight mask and matches a padded canvas mask", () => {
    const tight = rectSelection(64, 64, 20, 20, 10, 10);
    const featheredTight = featherSelection(tight, 4);

    // Build an equivalent full-canvas mask with ample zero margins around [20..30, 20..30].
    const canvasData = new Uint8ClampedArray(64 * 64);
    for (let y = 20; y < 30; y += 1) {
      for (let x = 20; x < 30; x += 1) {
        canvasData[y * 64 + x] = 255;
      }
    }
    const canvasMask = { width: 64, height: 64, data: canvasData };
    const featheredCanvas = featherSelection(canvasMask, 4);

    // Canvas mask already had enough zero margin so its dimensions stay unchanged.
    expect(featheredCanvas.width).toBe(64);
    expect(featheredCanvas.height).toBe(64);

    // Tight mask expanded outward to hold the feather tail.
    expect(featheredTight.originX).toBeLessThan(20);
    expect(featheredTight.originY).toBeLessThan(20);
    expect(featheredTight.width).toBeGreaterThan(10);
    expect(featheredTight.height).toBeGreaterThan(10);

    const sampleAt = (sel: typeof featheredTight, docX: number, docY: number) => {
      const bx = docX - (sel.originX ?? 0);
      const by = docY - (sel.originY ?? 0);
      if (bx < 0 || by < 0 || bx >= sel.width || by >= sel.height) {
        return 0;
      }
      return sel.data[by * sel.width + bx];
    };

    // Pixel immediately outside the original rect has soft outward alpha.
    expect(sampleAt(featheredTight, 19, 25)).toBeGreaterThan(0);
    expect(sampleAt(featheredTight, 30, 25)).toBeGreaterThan(0);
    expect(sampleAt(featheredTight, 25, 19)).toBeGreaterThan(0);
    expect(sampleAt(featheredTight, 25, 30)).toBeGreaterThan(0);

    // Every document-space pixel matches the padded canvas feather exactly.
    for (let y = 0; y < 64; y += 1) {
      for (let x = 0; x < 64; x += 1) {
        expect(sampleAt(featheredTight, x, y)).toBe(sampleAt(featheredCanvas, x, y));
      }
    }
  });

  it("treats non-finite feather radius as a no-op copy", () => {
    const rect = rectSelection(16, 16, 4, 4, 6, 6);
    const nanFeathered = featherSelection(rect, Number.NaN);
    expect(nanFeathered).toEqual(rect);
    const infFeathered = featherSelection(rect, Number.POSITIVE_INFINITY);
    expect(infFeathered).toEqual(rect);
  });
});
