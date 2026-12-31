import { describe, expect, it, jest } from "@jest/globals";

import type { CanvasDocument, NoteItem } from "../types";

const mockLoadServerCanvas = jest.fn<() => Promise<{ doc: CanvasDocument }>>();

jest.mock("../canvasPersistence", () => ({
  loadServerCanvas: (...args: unknown[]) =>
    mockLoadServerCanvas(...(args as []))
}));

jest.mock("../../../trpc/client", () => ({
  trpcClient: {
    storyboards: {
      get: { query: jest.fn() }
    }
  }
}));

import { drawCanvasPicture } from "../canvasPicture";

describe("canvasPicture", () => {
  it("ASTRA2-7: hides secondary generation relationships in board thumbnails by forwarding doc.requests", async () => {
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

    const doc: CanvasDocument = {
      id: "canvas-thumb",
      title: "Two-result board",
      revision: 1,
      items: [source, firstResult, secondResult],
      relationships: [
        {
          id: "der-1",
          source: "src",
          target: "res-1",
          type: "derived_from",
          label: "Primary"
        },
        {
          id: "der-2",
          source: "src",
          target: "res-2",
          type: "derived_from",
          label: "Secondary"
        }
      ],
      requests: [
        {
          id: "req-thumb",
          prompt: "Two results",
          inputs: [{ itemId: "src", role: "reference" }],
          count: 2,
          frameId: "frame-1",
          slotIds: ["res-1", "res-2"],
          createdAt: 1
        }
      ],
      tags: { src: 1, "res-1": 2, "res-2": 3 },
      nextTag: 4,
      viewport: { x: 0, y: 0, zoom: 1 }
    };

    mockLoadServerCanvas.mockResolvedValue({ doc });

    const quadCalls: number[][] = [];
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
      quadraticCurveTo: jest.fn(
        (cx: number, cy: number, x: number, y: number) => {
          quadCalls.push([cx, cy, x, y]);
        }
      ),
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
      fillRect: jest.fn(),
      fillText: jest.fn()
    };

    const getContextSpy = jest
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(
        mockCtx as unknown as ReturnType<HTMLCanvasElement["getContext"]>
      );
    const toDataUrlSpy = jest
      .spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockReturnValue("data:image/jpeg;base64,thumb");

    try {
      const url = await drawCanvasPicture("canvas-thumb", {
        dark: true,
        aspect: 16 / 9
      });
      expect(url).toBe("data:image/jpeg;base64,thumb");
      // Only der-1 (first result) should be drawn; der-2 (secondary) must stay hidden.
      expect(quadCalls).toHaveLength(1);
    } finally {
      getContextSpy.mockRestore();
      toDataUrlSpy.mockRestore();
    }
  });
});
