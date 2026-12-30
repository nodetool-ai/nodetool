import { describe, expect, it } from "vitest";
import {
  inViewport,
  placeCamera,
  scenePoint,
  screenPoint,
  zoomAt,
  type Camera,
  type ZoomLimits
} from "../src/camera.js";
import { absoluteRects, type CanvasBox } from "../src/layout.js";

const PI_LIMITS: ZoomLimits = {
  minZoom: 0.00001,
  interactiveMinZoom: 0.1,
  maxZoom: 5
};

describe("camera transforms", () => {
  it("round-trips scenePoint and screenPoint across extreme zoom levels", () => {
    const point = { x: 272, y: 422 };
    for (const zoom of [0.00001, 0.1, 1, 1.75, 5]) {
      const camera: Camera = { x: 22, y: -12, zoom };
      const scene = scenePoint(camera, point);
      const back = screenPoint(camera, scene);
      expect(back.x).toBeCloseTo(point.x, 8);
      expect(back.y).toBeCloseTo(point.y, 8);
    }
  });

  it("keeps the cursor anchored to the same scene point across zoom factors", () => {
    const camera: Camera = { x: 22, y: -12, zoom: 1.75 };
    const cursor = { x: 272, y: 422 };
    const before = scenePoint(camera, cursor);
    for (const factor of [0.001, 0.01, 0.5, 2, 100]) {
      const next = zoomAt(camera, factor, cursor, PI_LIMITS);
      const after = scenePoint(next, cursor);
      expect(Math.abs(after.x - before.x)).toBeLessThan(1e-8);
      expect(Math.abs(after.y - before.y)).toBeLessThan(1e-8);
      expect(next.zoom).toBeGreaterThanOrEqual(PI_LIMITS.minZoom);
      expect(next.zoom).toBeLessThanOrEqual(PI_LIMITS.maxZoom);
    }
  });

  it("guards non-finite and non-positive factors, cursors, cameras, and limits in zoomAt", () => {
    const camera: Camera = { x: 10, y: 20, zoom: 1.5 };
    const cursor = { x: 100, y: 100 };

    for (const factor of [0, -0.5, -10, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(zoomAt(camera, factor, cursor, PI_LIMITS)).toBe(camera);
    }
    expect(zoomAt(camera, 2, { x: Number.NaN, y: 0 }, PI_LIMITS)).toBe(camera);
    expect(zoomAt(camera, 2, { x: 0, y: Number.POSITIVE_INFINITY }, PI_LIMITS)).toBe(camera);

    const badCamera: Camera = { x: 0, y: 0, zoom: 0 };
    expect(zoomAt(badCamera, 2, cursor, PI_LIMITS)).toBe(badCamera);
    const nanCamera: Camera = { x: Number.NaN, y: 0, zoom: 1 };
    expect(zoomAt(nanCamera, 2, cursor, PI_LIMITS)).toBe(nanCamera);

    expect(zoomAt(camera, 2, cursor, { minZoom: 0, maxZoom: 5 })).toBe(camera);
    expect(zoomAt(camera, 2, cursor, { minZoom: 5, maxZoom: 1 })).toBe(camera);
    expect(zoomAt(camera, 2, cursor, { minZoom: Number.NaN, maxZoom: 5 })).toBe(camera);
  });

  it("honors interactiveMinZoom without jumping an overview fitted below it", () => {
    const cursor = { x: 120, y: 80 };
    const zoom = (start: number, factor: number, limits: ZoomLimits = PI_LIMITS) =>
      zoomAt({ x: 0, y: 0, zoom: start }, factor, cursor, limits).zoom;

    expect(zoom(1, 0.00001)).toBe(0.1);
    expect(zoom(0.1, 0.5)).toBe(0.1);
    expect(zoom(0.005, 0.5)).toBe(0.005);
    expect(zoom(0.005, 2)).toBe(0.01);
    expect(zoom(0.005, 0.5, { minZoom: 0.00001, maxZoom: 5 })).toBe(0.0025);
    expect(zoom(2, 0.5, { minZoom: 0.1, maxZoom: 4, interactiveMinZoom: 10 })).toBe(2);
  });
});

describe("inViewport culling", () => {
  it("keeps a fixed screen margin at every zoom level", () => {
    const card = { x: 0, y: 0, width: 240, height: 160 };
    for (const zoom of [PI_LIMITS.minZoom, 0.1, 1, PI_LIMITS.maxZoom]) {
      const visible = inViewport({ x: 20, y: 30, zoom }, { width: 400, height: 300 });
      expect(visible({ ...card, x: (400 + 159 - 20) / zoom })).toBe(true);
      expect(visible({ ...card, x: (400 + 161 - 20) / zoom })).toBe(false);
      expect(visible({ ...card, y: (300 + 161 - 30) / zoom })).toBe(false);
    }
  });

  it("supports custom marginPx and guards invalid viewport sizes or margins", () => {
    const card = { x: 420, y: 0, width: 50, height: 50 };
    expect(inViewport({ x: 0, y: 0, zoom: 1 }, { width: 400, height: 300 }, 0)(card)).toBe(false);
    expect(inViewport({ x: 0, y: 0, zoom: 1 }, { width: 400, height: 300 }, 30)(card)).toBe(true);
    expect(inViewport({ x: 0, y: 0, zoom: 1 }, { width: 400, height: 300 }, Number.NaN)(card)).toBe(false);
    expect(inViewport({ x: 0, y: 0, zoom: 1 }, { width: 400, height: 300 }, Number.POSITIVE_INFINITY)(card)).toBe(true);
    expect(inViewport({ x: 0, y: 0, zoom: 1 }, { width: 0, height: 300 })(card)).toBe(true);
    expect(inViewport({ x: 0, y: 0, zoom: 1 }, { width: Number.NaN, height: 300 })(card)).toBe(true);
    expect(inViewport({ x: 0, y: 0, zoom: 0 }, { width: 400, height: 300 })(card)).toBe(true);
  });
});

describe("placeCamera", () => {
  it("fits extreme-distance boards on a phone viewport and supports zooming in from overview", () => {
    const size = { width: 390, height: 600 };
    for (const distance of [5_000, 1_000_000]) {
      const rects = [
        { x: -distance, y: 0, width: 240, height: 160 },
        { x: distance, y: 0, width: 240, height: 160 }
      ];
      const camera = placeCamera(rects, size, { minZoom: PI_LIMITS.minZoom, maxZoom: 1 });
      const visible = inViewport(camera, size);
      for (const rect of rects) {
        expect(visible(rect)).toBe(true);
        const left = screenPoint(camera, { x: rect.x, y: rect.y }).x;
        const right = screenPoint(camera, { x: rect.x + rect.width, y: rect.y }).x;
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(size.width);
      }
      const next = zoomAt(camera, 1.25, { x: 195, y: 300 }, PI_LIMITS);
      expect(next.zoom).toBeCloseTo(camera.zoom * 1.25, 12);
    }
  });

  it("centers single and nested pre-resolved rects with paddingRatio or marginPx", () => {
    const items: CanvasBox[] = [
      { id: "parent", x: 1000, y: -2000, width: 400, height: 300 },
      { id: "child", parentId: "parent", x: 50, y: 25, width: 100, height: 50 }
    ];
    const rects = absoluteRects(items);
    const childOnly = placeCamera([rects.get("child")!], { width: 800, height: 600 });
    expect(scenePoint(childOnly, { x: 400, y: 300 })).toEqual({ x: 1100, y: -1950 });
    expect(childOnly.zoom).toBe(1);

    const padded = placeCamera([{ x: 0, y: 0, width: 1000, height: 500 }], { width: 1000, height: 500 }, {
      paddingRatio: 0.1,
      maxZoom: 4
    });
    expect(padded.zoom).toBeCloseTo(0.8, 10);

    const clampedPadding = placeCamera([{ x: 0, y: 0, width: 1000, height: 500 }], { width: 1000, height: 500 }, {
      paddingRatio: 0.9
    });
    expect(clampedPadding.zoom).toBeCloseTo(0.1, 10);

    const margined = placeCamera([{ x: 0, y: 0, width: 800, height: 600 }], { width: 800, height: 600 }, {
      marginPx: 100
    });
    expect(margined.zoom).toBeCloseTo(400 / 600, 10);
  });

  it("handles empty, zero-size, and non-finite inputs safely", () => {
    expect(placeCamera([], { width: 800, height: 600 })).toEqual({ x: 400, y: 300, zoom: 1 });
    expect(placeCamera([{ x: 10, y: 20, width: 100, height: 100 }], { width: 0, height: 0 })).toEqual({
      x: 0,
      y: 0,
      zoom: 1
    });
    expect(placeCamera([{ x: 10, y: 20, width: 100, height: 100 }], { width: Number.NaN, height: 600 })).toEqual({
      x: 0,
      y: 0,
      zoom: 1
    });
    expect(
      placeCamera(
        [{ x: Number.NaN, y: 0, width: 100, height: 100 }],
        { width: 800, height: 600 }
      )
    ).toEqual({ x: 400, y: 300, zoom: 1 });

    const pointRect = placeCamera([{ x: 50, y: 75, width: 0, height: 0 }], { width: 400, height: 200 }, {
      maxZoom: 2
    });
    expect(pointRect.zoom).toBe(2);
    expect(scenePoint(pointRect, { x: 200, y: 100 })).toEqual({ x: 50, y: 75 });
  });
});
