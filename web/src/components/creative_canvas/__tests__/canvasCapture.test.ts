import { describe, expect, it, jest } from "@jest/globals";

import { createCreativeCanvasStore, emptyDocument } from "../CreativeCanvasStore";
import { captureBoard, visibleRegion, type CaptureState } from "../canvasCapture";
import { inkPath } from "@nodetool-ai/canvas-core/inkCurve";
import { TAG_FONT_SIZE, TAG_GAP, TAG_HEIGHT, layoutTags, tagAnchors } from "../tagLayout";
import type {
  CanvasRelationship,
  InkItem,
  NoteItem,
  TextItem
} from "../types";

interface RecordedRect {
  x: number;
  y: number;
  width: number;
  height: number;
  fillStyle: string;
}

interface RecordedText {
  text: string;
  x: number;
  y: number;
  font: string;
}

interface MockCanvasRecorder {
  ctx: ReturnType<HTMLCanvasElement["getContext"]>;
  pathOps: string[];
  fillRects: RecordedRect[];
  texts: RecordedText[];
  dashes: number[][];
  strokeColors: string[];
}

const createMockContext = (): MockCanvasRecorder => {
  const pathOps: string[] = [];
  const fillRects: RecordedRect[] = [];
  const texts: RecordedText[] = [];
  const dashes: number[][] = [];
  const strokeColors: string[] = [];

  const mock: Record<string, unknown> = {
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
    beginPath: jest.fn(() => pathOps.push("beginPath")),
    moveTo: jest.fn((x: number, y: number) => pathOps.push(`M ${x} ${y}`)),
    lineTo: jest.fn((x: number, y: number) => pathOps.push(`L ${x} ${y}`)),
    quadraticCurveTo: jest.fn(
      (cx: number, cy: number, x: number, y: number) =>
        pathOps.push(`Q ${cx} ${cy} ${x} ${y}`)
    ),
    arc: jest.fn(),
    closePath: jest.fn(),
    roundRect: jest.fn(),
    rect: jest.fn(),
    clip: jest.fn(),
    save: jest.fn(),
    restore: jest.fn(),
    fill: jest.fn(),
    stroke: jest.fn(() => {
      strokeColors.push(String(mock.strokeStyle));
    }),
    strokeRect: jest.fn(),
    setLineDash: jest.fn((segments: number[]) => {
      dashes.push([...segments]);
    }),
    drawImage: jest.fn(),
    measureText: (text: string) => ({ width: text.length * 8 }),
    fillRect: jest.fn((x: number, y: number, width: number, height: number) => {
      fillRects.push({
        x,
        y,
        width,
        height,
        fillStyle: String(mock.fillStyle)
      });
    }),
    fillText: jest.fn((text: string, x: number, y: number) => {
      texts.push({ text, x, y, font: String(mock.font) });
    })
  };

  return {
    ctx: mock as unknown as ReturnType<HTMLCanvasElement["getContext"]>,
    pathOps,
    fillRects,
    texts,
    dashes,
    strokeColors
  };
};

describe("canvasCapture", () => {
  it("ASTRA-30: draws smoothed quadratic Bézier curves matching SVG inkPath", async () => {
    const ink: InkItem = {
      id: "ink-curve",
      type: "ink",
      x: 50,
      y: 80,
      width: 240,
      height: 160,
      points: [
        [0, 0],
        [120, 0],
        [120, 120],
        [240, 120]
      ],
      color: "red",
      createdBy: "user"
    };
    const store = createCreativeCanvasStore({
      ...emptyDocument("ink-cap"),
      items: [ink]
    });
    const recorder = createMockContext();
    const spy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(recorder.ctx);

    try {
      await captureBoard(store.getState(), {
        region: { x: 0, y: 0, width: 400, height: 300 },
        maxEdge: 400,
        tags: false
      });

      expect(inkPath(ink.points)).toBe(
        "M 0 0 Q 120 0 120 60 Q 120 120 180 120 L 240 120"
      );
      expect(recorder.pathOps).toEqual([
        "beginPath",
        "M 50 80",
        "Q 170 80 170 140",
        "Q 170 200 230 200",
        "L 290 200"
      ]);
    } finally {
      spy.mockRestore();
    }
  });

  it("ASTRA-23: sorts the full visible model before culling off-screen parents", async () => {
    // Parent text sits off-screen at index 2 (same z=2 as notes).
    // Child note sits at index 0 with parentId="parent-offscreen" and overlaps
    // sibling note at index 1 in the visible region.
    // Full sortPaintOrder paints: siblingNote -> parentOffscreen -> childNote
    // so childNote MUST paint AFTER siblingNote even when parentOffscreen is culled!
    const childNote: NoteItem = {
      id: "child-note",
      type: "note",
      parentId: "parent-offscreen",
      x: 2100,
      y: 2100,
      width: 180,
      height: 80,
      content: "CHILD_ON_TOP",
      createdBy: "user"
    };
    const siblingNote: NoteItem = {
      id: "sibling-note",
      type: "note",
      x: 100,
      y: 100,
      width: 180,
      height: 80,
      content: "SIBLING_UNDER",
      createdBy: "user"
    };
    const parentOffscreen: TextItem = {
      id: "parent-offscreen",
      type: "text",
      x: -2000,
      y: -2000,
      width: 200,
      height: 40,
      content: "OFFSCREEN_PARENT",
      createdBy: "user"
    };

    const state: CaptureState = {
      items: [childNote, siblingNote, parentOffscreen],
      relationships: [],
      tags: { "child-note": 1, "sibling-note": 2, "parent-offscreen": 3 },
      selectedIds: [],
      frame: { width: 600, height: 400, dark: true }
    };

    const recorder = createMockContext();
    const spy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(recorder.ctx);

    try {
      await captureBoard(state, {
        region: { x: 0, y: 0, width: 600, height: 400 },
        maxEdge: 600,
        tags: false
      });

      const drawn = recorder.texts.map((entry) => entry.text);
      expect(drawn).not.toContain("OFFSCREEN_PARENT");
      expect(drawn.indexOf("SIBLING_UNDER")).toBeGreaterThanOrEqual(0);
      expect(drawn.indexOf("CHILD_ON_TOP")).toBeGreaterThan(
        drawn.indexOf("SIBLING_UNDER")
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("ASTRA-28 & ASTRA-29: scales shared viewport tag layout by output-to-viewport ratio across scale !== zoom", async () => {
    // Two colliding notes at (100, 120) in an 800x600 viewport at zoom=1,
    // captured at maxEdge=1600 (scale=2, so pixelRatio = scale / zoom = 2).
    const n1: NoteItem = {
      id: "n1",
      type: "note",
      x: 100,
      y: 120,
      width: 180,
      height: 80,
      content: "One",
      createdBy: "user"
    };
    const n2: NoteItem = {
      id: "n2",
      type: "note",
      x: 100,
      y: 120,
      width: 180,
      height: 80,
      content: "Two",
      createdBy: "user"
    };

    const store = createCreativeCanvasStore({
      ...emptyDocument("tag-scale"),
      items: [n1, n2],
      viewport: { x: 0, y: 0, zoom: 1 }
    });
    store.getState().setFrame({ width: 800, height: 600, dark: true });

    const state = store.getState();
    const region = visibleRegion(state)!;
    const expectedPlaced = layoutTags(tagAnchors(state, region, 1), {
      width: 800,
      height: 600
    });

    const recorder = createMockContext();
    const spy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(recorder.ctx);

    try {
      const canvas = await captureBoard(state, {
        region,
        maxEdge: 1600,
        maxScale: 2,
        tags: true
      });
      expect(canvas.width).toBe(1600);
      expect(canvas.height).toBe(1200);

      // Filter yellow tag badge fill rects (#ffe600).
      const tagRects = recorder.fillRects.filter(
        (rect) => rect.fillStyle === "#ffe600"
      );
      expect(tagRects).toHaveLength(2);

      // Normalize capture rects back to viewport CSS pixels (divide by pixelRatio = 2).
      const pixelRatio = canvas.width / state.frame.width;
      expect(pixelRatio).toBe(2);

      tagRects.forEach((capRect, index) => {
        const expected = expectedPlaced[index];
        expect(capRect.x / pixelRatio).toBeCloseTo(expected.x, 5);
        expect(capRect.y / pixelRatio).toBeCloseTo(expected.y, 5);
        expect(capRect.width / pixelRatio).toBeCloseTo(expected.width, 5);
        expect(capRect.height / pixelRatio).toBeCloseTo(expected.height, 5);
      });

      // First tag sits exactly TAG_HEIGHT + TAG_GAP (22 CSS px) above note in CSS coords.
      expect(tagRects[0].y / pixelRatio).toBeCloseTo(
        120 - TAG_HEIGHT - TAG_GAP,
        5
      );
      // Second colliding tag shifted horizontally by width + TAG_GAP.
      expect(tagRects[1].x / pixelRatio).toBeCloseTo(
        expectedPlaced[1].x,
        5
      );

      // Tag font size scaled by pixelRatio (14 * 2 = 28px).
      const tagTexts = recorder.texts.filter(
        (entry) => entry.text === "1" || entry.text === "2"
      );
      expect(tagTexts).toHaveLength(2);
      expect(tagTexts[0].font).toContain(`${TAG_FONT_SIZE * pixelRatio}px`);
    } finally {
      spy.mockRestore();
    }
  });

  it("ASTRA-31: renders visible derived_from relationships and hides unselected secondary results", async () => {
    const source: NoteItem = {
      id: "src",
      type: "note",
      x: 40,
      y: 80,
      width: 160,
      height: 80,
      content: "Source",
      createdBy: "user"
    };
    const firstResult: NoteItem = {
      id: "res-1",
      type: "note",
      x: 320,
      y: 60,
      width: 160,
      height: 80,
      content: "Result 1",
      createdBy: "agent"
    };
    const secondResult: NoteItem = {
      id: "res-2",
      type: "note",
      x: 320,
      y: 200,
      width: 160,
      height: 80,
      content: "Result 2",
      createdBy: "agent"
    };
    const relationships: CanvasRelationship[] = [
      {
        id: "der-1",
        source: "src",
        target: "res-1",
        type: "derived_from",
        label: "Warm grade"
      },
      {
        id: "der-2",
        source: "src",
        target: "res-2",
        type: "derived_from",
        label: "Cool grade"
      }
    ];
    const requests = [
      {
        id: "req-1",
        prompt: "Two takes",
        inputs: [{ itemId: "src", role: "reference" as const }],
        count: 2,
        frameId: "frame-1",
        slotIds: ["res-1", "res-2"],
        createdAt: 1
      }
    ];

    const baseState: CaptureState = {
      items: [source, firstResult, secondResult],
      relationships,
      requests,
      tags: { src: 1, "res-1": 2, "res-2": 3 },
      selectedIds: [],
      frame: { width: 800, height: 500, dark: true }
    };

    // Unselected: only der-1 (first result) is drawn, dashed, without label.
    const recUnselected = createMockContext();
    const spy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(recUnselected.ctx);
    try {
      await captureBoard(baseState, {
        region: { x: 0, y: 0, width: 800, height: 500 },
        maxEdge: 800,
        tags: false
      });
      const unselectedQuads = recUnselected.pathOps.filter((op) =>
        op.startsWith("Q ")
      );
      expect(unselectedQuads).toHaveLength(1);
      expect(recUnselected.dashes).toContainEqual([4, 6]);
      expect(recUnselected.texts.map((t) => t.text)).not.toContain("Warm grade");
      expect(recUnselected.texts.map((t) => t.text)).not.toContain("Cool grade");

      // Select res-2: BOTH der-1 (first result) and der-2 (selected target) draw,
      // and ONLY der-2 shows its label ("Cool grade").
      const recSelected = createMockContext();
      spy.mockReturnValue(recSelected.ctx);
      await captureBoard(
        { ...baseState, selectedIds: ["res-2"] },
        {
          region: { x: 0, y: 0, width: 800, height: 500 },
          maxEdge: 800,
          tags: false
        }
      );
      const selectedQuads = recSelected.pathOps.filter((op) =>
        op.startsWith("Q ")
      );
      expect(selectedQuads).toHaveLength(2);
      expect(recSelected.texts.map((t) => t.text)).toContain("Cool grade");
      expect(recSelected.texts.map((t) => t.text)).not.toContain("Warm grade");
    } finally {
      spy.mockRestore();
    }
  });

  it("ASTRA-31: hiding the first generation result does not falsely promote the second result in capture", async () => {
    const source: NoteItem = {
      id: "src",
      type: "note",
      x: 40,
      y: 80,
      width: 160,
      height: 80,
      content: "Source",
      createdBy: "user"
    };
    const firstResult: NoteItem = {
      id: "res-1",
      type: "note",
      parentId: "collapsed-shot",
      x: 320,
      y: 60,
      width: 160,
      height: 80,
      content: "Hidden Result 1",
      createdBy: "agent"
    };
    const secondResult: NoteItem = {
      id: "res-2",
      type: "note",
      x: 320,
      y: 200,
      width: 160,
      height: 80,
      content: "Visible Result 2",
      createdBy: "agent"
    };
    const relationships: CanvasRelationship[] = [
      {
        id: "der-1",
        source: "src",
        target: "res-1",
        type: "derived_from",
        label: "Hidden take"
      },
      {
        id: "der-2",
        source: "src",
        target: "res-2",
        type: "derived_from",
        label: "Secondary take"
      }
    ];
    const requests = [
      {
        id: "req-hidden-first",
        prompt: "Two takes",
        inputs: [{ itemId: "src", role: "reference" as const }],
        count: 2,
        frameId: "frame-1",
        slotIds: ["res-1", "res-2"],
        createdAt: 1
      }
    ];

    const baseState: CaptureState = {
      items: [source, firstResult, secondResult],
      itemsById: {
        src: source,
        "res-1": firstResult,
        "res-2": secondResult
      },
      hiddenParentIds: { "collapsed-shot": true },
      relationships,
      requests,
      tags: { src: 1, "res-1": 2, "res-2": 3 },
      selectedIds: [],
      frame: { width: 800, height: 500, dark: true }
    };

    const recUnselected = createMockContext();
    const spy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(recUnselected.ctx);
    try {
      // Unselected: res-1 is hidden (so der-1 is omitted) and res-2 remains a
      // secondary result in the full document index, so der-2 MUST stay hidden.
      await captureBoard(baseState, {
        region: { x: 0, y: 0, width: 800, height: 500 },
        maxEdge: 800,
        tags: false
      });
      expect(
        recUnselected.pathOps.filter((op) => op.startsWith("Q "))
      ).toHaveLength(0);

      // Selecting res-2 reveals der-2 and its label, matching CanvasEdgesLayer.
      const recSelected = createMockContext();
      spy.mockReturnValue(recSelected.ctx);
      await captureBoard(
        { ...baseState, selectedIds: ["res-2"] },
        {
          region: { x: 0, y: 0, width: 800, height: 500 },
          maxEdge: 800,
          tags: false
        }
      );
      expect(
        recSelected.pathOps.filter((op) => op.startsWith("Q "))
      ).toHaveLength(1);
      expect(recSelected.texts.map((t) => t.text)).toContain("Secondary take");
    } finally {
      spy.mockRestore();
    }
  });
});
