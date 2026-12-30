import { describe, expect, it } from "@jest/globals";

import { intersects } from "../layout";
import {
  TAG_GAP,
  TAG_HEIGHT,
  estimateTagWidth,
  layoutTags,
  resolveTagLayoutZoom,
  tagAnchors
} from "../tagLayout";
import type { ImageItem, NoteItem } from "../types";

const makeNote = (id: string, x: number, y: number): NoteItem => ({
  id,
  type: "note",
  x,
  y,
  width: 200,
  height: 100,
  content: id,
  createdBy: "user"
});

const makeImage = (id: string, x: number, y: number): ImageItem => ({
  id,
  type: "image",
  x,
  y,
  width: 200,
  height: 140,
  mediaKey: "",
  assetId: `asset-${id}`,
  createdBy: "user"
});

describe("tagLayout", () => {
  it("clamps tag rectangles against all four viewport edges", () => {
    const viewport = { width: 400, height: 300 };
    const placed = layoutTags(
      [
        { id: "top-left", tag: 1, x: -30, y: 5 },
        { id: "bottom-right", tag: 22, x: 450, y: 360 }
      ],
      viewport
    );

    expect(placed[0]).toEqual({
      id: "top-left",
      tag: 1,
      x: 0,
      y: 0,
      width: estimateTagWidth(1),
      height: TAG_HEIGHT
    });
    const w2 = estimateTagWidth(22);
    expect(placed[1]).toEqual({
      id: "bottom-right",
      tag: 22,
      x: viewport.width - w2,
      y: viewport.height - TAG_HEIGHT,
      width: w2,
      height: TAG_HEIGHT
    });
  });

  it("shifts colliding tags horizontally without overlap and stays inside right edge", () => {
    const viewport = { width: 500, height: 400 };
    const normal = layoutTags(
      [
        { id: "a", tag: 1, x: 100, y: 80 },
        { id: "b", tag: 2, x: 100, y: 80 },
        { id: "c", tag: 3, x: 100, y: 80 }
      ],
      viewport
    );
    expect(normal[0].x).toBe(100);
    expect(normal[1].x).toBe(100 + estimateTagWidth(2) + TAG_GAP);
    expect(normal[2].x).toBe(100 + (estimateTagWidth(3) + TAG_GAP) * 2);
    expect(intersects(normal[0], normal[1])).toBe(false);
    expect(intersects(normal[1], normal[2])).toBe(false);

    // Near right edge: second tag shifts left instead of overflowing viewport.
    const edgePlaced = layoutTags(
      [
        { id: "r1", tag: 7, x: 520, y: 120 },
        { id: "r2", tag: 8, x: 520, y: 120 }
      ],
      viewport
    );
    expect(edgePlaced[0].x + edgePlaced[0].width).toBeLessThanOrEqual(viewport.width);
    expect(edgePlaced[1].x + edgePlaced[1].width).toBeLessThanOrEqual(viewport.width);
    expect(edgePlaced[1].x).toBeGreaterThanOrEqual(0);
    expect(intersects(edgePlaced[0], edgePlaced[1])).toBe(false);
  });

  it("resolves viewport zoom for whole-view captures and falls back to capture scale for close-ups", () => {
    // Whole view at zoom 1, viewport 800x600 captured at scale 2 (maxEdge 1600)
    expect(
      resolveTagLayoutZoom({
        region: { x: 0, y: 0, width: 800, height: 600 },
        captureScale: 2,
        stateViewportZoom: 1,
        frame: { width: 800, height: 600 }
      })
    ).toBe(1);

    // Whole view at zoom 0.5, viewport 1280x720 -> region 2560x1440, scale 0.6125
    expect(
      resolveTagLayoutZoom({
        region: { x: -400, y: -200, width: 2560, height: 1440 },
        captureScale: 1568 / 2560,
        stateViewportZoom: 0.5,
        frame: { width: 1280, height: 720 }
      })
    ).toBe(0.5);

    // Explicit viewportZoom overrides heuristic
    expect(
      resolveTagLayoutZoom({
        region: { x: 0, y: 0, width: 300, height: 200 },
        captureScale: 3,
        explicitViewportZoom: 1.5
      })
    ).toBe(1.5);

    // Close-up item crop uses captureScale so tags stay crisp instead of blown up
    expect(
      resolveTagLayoutZoom({
        region: { x: 90, y: 90, width: 220, height: 160 },
        captureScale: 4.5,
        stateViewportZoom: 0.5,
        frame: { width: 1280, height: 720 }
      })
    ).toBe(4.5);
  });

  it("produces identical normalized viewport coordinates for colliding items", () => {
    const items = [makeNote("n1", 100, 100), makeImage("img2", 100, 100)];
    const state = {
      items,
      relationships: [],
      tags: { n1: 1, img2: 2 },
      selectedIds: []
    };
    const region = { x: 0, y: 0, width: 800, height: 600 };
    const zoom = 1;
    const anchors = tagAnchors(state, region, zoom);
    const placed = layoutTags(anchors, { width: 800, height: 600 });
    expect(placed).toHaveLength(2);
    expect(placed[0].x).toBe(100);
    expect(placed[0].y).toBe(100 - TAG_HEIGHT - TAG_GAP);
    expect(placed[1].x).toBe(100 + placed[1].width + TAG_GAP);
    expect(placed[1].y).toBe(placed[0].y);
  });
});
