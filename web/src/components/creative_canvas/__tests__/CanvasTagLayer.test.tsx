import { describe, expect, it, jest } from "@jest/globals";
import { cleanup, render, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import type { StageSlotContext } from "@nodetool-ai/canvas-stage";

import { CanvasTagLayer } from "../CanvasTagLayer";
import { captureBoard, visibleRegion } from "../canvasCapture";
import {
  CreativeCanvasStoreContext,
  createCreativeCanvasStore,
  emptyDocument
} from "../CreativeCanvasStore";
import { layoutTags, tagAnchors } from "../tagLayout";
import type { CanvasItem, NoteItem } from "../types";
import mockTheme from "../../../__mocks__/themeMock";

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

const parseTranslate = (transform: string): { x: number; y: number } => {
  const match = transform.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)/);
  if (!match) {
    throw new Error(`Unexpected transform: ${transform}`);
  }
  return { x: Number(match[1]), y: Number(match[2]) };
};

describe("CanvasTagLayer", () => {
  it("ASTRA-28 & ASTRA-29: uses shared four-edge clamping and horizontal collision shifting in DOM", () => {
    const items: CanvasItem[] = [
      makeNote("n1", 100, 100),
      makeNote("n2", 100, 100),
      makeNote("right-edge", 790, 595)
    ];
    const store = createCreativeCanvasStore({
      ...emptyDocument("dom-tag-layout"),
      items,
      viewport: { x: 0, y: 0, zoom: 1 }
    });
    store.getState().setFrame({ width: 800, height: 600, dark: true });
    store.getState().setComposerOpen(true);

    const slot = {
      camera: { x: 0, y: 0, zoom: 1 },
      size: { width: 800, height: 600 },
      selectedIds: [],
      itemsById: new Map(),
      absoluteRects: new Map()
    } as unknown as StageSlotContext;

    render(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CanvasTagLayer slot={slot} />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    const state = store.getState();
    const expected = layoutTags(
      tagAnchors(state, { x: 0, y: 0, width: 800, height: 600 }, 1),
      { width: 800, height: 600 }
    );

    expect(expected).toHaveLength(3);
    for (const placed of expected) {
      const el = screen.getByTestId(`canvas-tag-${placed.tag}`);
      const pos = parseTranslate(getComputedStyle(el).transform);
      expect(pos.x).toBeCloseTo(placed.x, 4);
      expect(pos.y).toBeCloseTo(placed.y, 4);
    }

    // Confirm collision shift actually separated tag 1 and tag 2, and tag 3 clamped right/bottom.
    expect(expected[1].x).toBeGreaterThan(expected[0].x);
    expect(expected[2].x + expected[2].width).toBeLessThanOrEqual(800);
    expect(expected[2].y + expected[2].height).toBeLessThanOrEqual(600);
  });

  it("ASTRA-28 & ASTRA-29: aligns DOM tags with captureBoard across zoom 0.5, 1, and 2 when scale !== zoom", async () => {
    for (const zoom of [0.5, 1, 2]) {
      cleanup();
      const items: CanvasItem[] = [
        makeNote("n1", 200, 180),
        makeNote("n2", 200, 180)
      ];
      const viewport = { x: 80, y: 60, zoom };
      const store = createCreativeCanvasStore({
        ...emptyDocument(`dom-vs-capture-${zoom}`),
        items,
        viewport
      });
      store.getState().setFrame({ width: 800, height: 600, dark: true });
      store.getState().setComposerOpen(true);

      const slot = {
        camera: viewport,
        size: { width: 800, height: 600 },
        selectedIds: [],
        itemsById: new Map(),
        absoluteRects: new Map()
      } as unknown as StageSlotContext;

      render(
        <ThemeProvider theme={mockTheme}>
          <CreativeCanvasStoreContext.Provider value={store}>
            <CanvasTagLayer slot={slot} />
          </CreativeCanvasStoreContext.Provider>
        </ThemeProvider>
      );

      const state = store.getState();
      const region = visibleRegion(state)!;
      const fillRects: Array<{ x: number; y: number; width: number; height: number; fillStyle: string }> = [];
      const mockCtx: Record<string, unknown> = {
        imageSmoothingQuality: "high",
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "round",
        lineJoin: "round",
        globalAlpha: 1,
        font: "",
        textBaseline: "top",
        textAlign: "left",
        setTransform: jest.fn(),
        beginPath: jest.fn(),
        moveTo: jest.fn(),
        lineTo: jest.fn(),
        quadraticCurveTo: jest.fn(),
        arc: jest.fn(),
        closePath: jest.fn(),
        roundRect: jest.fn(),
        rect: jest.fn(),
        clip: jest.fn(),
        save: jest.fn(),
        restore: jest.fn(),
        fill: jest.fn(),
        stroke: jest.fn(),
        strokeRect: jest.fn(),
        setLineDash: jest.fn(),
        drawImage: jest.fn(),
        measureText: (text: string) => ({ width: text.length * 8 }),
        fillText: jest.fn(),
        fillRect: jest.fn((x: number, y: number, width: number, height: number) => {
          fillRects.push({ x, y, width, height, fillStyle: String(mockCtx.fillStyle) });
        })
      };
      const spy = jest
        .spyOn(HTMLCanvasElement.prototype, "getContext")
        .mockReturnValue(mockCtx as unknown as ReturnType<HTMLCanvasElement["getContext"]>);

      try {
        // Choose maxEdge=1568 (matching viewCapture) so capture scale !== viewport zoom.
        const canvas = await captureBoard(state, {
          region,
          maxEdge: 1568,
          maxScale: Math.max(2, zoom * 2),
          tags: true
        });
        const pixelRatio = canvas.width / state.frame.width;
        const capTags = fillRects.filter((rect) => rect.fillStyle === "#ffe600");
        expect(capTags).toHaveLength(2);

        for (let i = 0; i < 2; i++) {
          const domEl = screen.getByTestId(`canvas-tag-${i + 1}`);
          const canvasPos = parseTranslate(getComputedStyle(domEl).transform);
          // Convert DOM canvas-space translate into viewport CSS pixels:
          const domCssX = (canvasPos.x - region.x) * zoom;
          const domCssY = (canvasPos.y - region.y) * zoom;
          expect(capTags[i].x / pixelRatio).toBeCloseTo(domCssX, 3);
          expect(capTags[i].y / pixelRatio).toBeCloseTo(domCssY, 3);
        }
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("ASTRA-29: hover mode lays out all visible anchors before filtering so coincident notes keep capture-identical shifted coordinates", async () => {
    const items: CanvasItem[] = [
      makeNote("n1", 100, 120),
      makeNote("n2", 100, 120)
    ];
    const store = createCreativeCanvasStore({
      ...emptyDocument("hover-coincident"),
      items,
      viewport: { x: 0, y: 0, zoom: 1 }
    });
    store.getState().setFrame({ width: 800, height: 600, dark: true });
    // Hover mode only: composer closed/unfocused, hovering the second coincident note.
    store.getState().setComposerOpen(false);
    store.getState().setHoveredId("n2");

    const slot = {
      camera: { x: 0, y: 0, zoom: 1 },
      size: { width: 800, height: 600 },
      selectedIds: [],
      itemsById: new Map(),
      absoluteRects: new Map()
    } as unknown as StageSlotContext;

    render(
      <ThemeProvider theme={mockTheme}>
        <CreativeCanvasStoreContext.Provider value={store}>
          <CanvasTagLayer slot={slot} />
        </CreativeCanvasStoreContext.Provider>
      </ThemeProvider>
    );

    // Only n2's tag (tag 2) renders in hover mode, but at its shifted x=122 coordinate.
    expect(screen.queryByTestId("canvas-tag-1")).toBeNull();
    const hoveredTag = screen.getByTestId("canvas-tag-2");
    const domPos = parseTranslate(getComputedStyle(hoveredTag).transform);

    const state = store.getState();
    const region = visibleRegion(state)!;
    const expected = layoutTags(tagAnchors(state, region, 1), {
      width: 800,
      height: 600
    });
    const expectedN2 = expected.find((placed) => placed.id === "n2")!;
    expect(expectedN2.x).toBe(122);
    expect(domPos.x).toBeCloseTo(expectedN2.x, 4);
    expect(domPos.y).toBeCloseTo(expectedN2.y, 4);

    // Cross-check directly against captureBoard at the same viewport.
    const fillRects: Array<{ x: number; y: number; fillStyle: string }> = [];
    const mockCtx: Record<string, unknown> = {
      imageSmoothingQuality: "high",
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "round",
      lineJoin: "round",
      globalAlpha: 1,
      font: "",
      textBaseline: "top",
      textAlign: "left",
      setTransform: jest.fn(),
      beginPath: jest.fn(),
      moveTo: jest.fn(),
      lineTo: jest.fn(),
      quadraticCurveTo: jest.fn(),
      arc: jest.fn(),
      closePath: jest.fn(),
      roundRect: jest.fn(),
      rect: jest.fn(),
      clip: jest.fn(),
      save: jest.fn(),
      restore: jest.fn(),
      fill: jest.fn(),
      stroke: jest.fn(),
      strokeRect: jest.fn(),
      setLineDash: jest.fn(),
      drawImage: jest.fn(),
      measureText: (text: string) => ({ width: text.length * 8 }),
      fillText: jest.fn(),
      fillRect: jest.fn((x: number, y: number) => {
        fillRects.push({ x, y, fillStyle: String(mockCtx.fillStyle) });
      })
    };
    const spy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(
        mockCtx as unknown as ReturnType<HTMLCanvasElement["getContext"]>
      );
    try {
      await captureBoard(state, { region, maxEdge: 800, maxScale: 1, tags: true });
      const capTags = fillRects.filter((rect) => rect.fillStyle === "#ffe600");
      expect(capTags).toHaveLength(2);
      expect(domPos.x).toBeCloseTo(capTags[1].x, 4);
      expect(domPos.y).toBeCloseTo(capTags[1].y, 4);
    } finally {
      spy.mockRestore();
    }
  });
});
