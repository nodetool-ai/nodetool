import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

import "../creativeCanvas";
import {
  FrontendToolRegistry,
  type FrontendToolContext
} from "../../frontendTools";
import {
  setCanvasAgentHandler,
  type CanvasAgentHandler
} from "../../../../components/creative_canvas/canvasAgentBridge";

const CANVAS_ID = "a".repeat(32);
const EXPECTED_URL = `asset://${CANVAS_ID}`;

const mockCtx = {
  getState: jest.fn()
} as unknown as Omit<FrontendToolContext, "abortSignal"> & {
  signal?: AbortSignal;
};

const createStubHandler = (): CanvasAgentHandler => ({
  getState: jest.fn(() => ({
    canvas_id: CANVAS_ID,
    title: "Board",
    scope: "all" as const,
    selection: [],
    items: [],
    arrows: [],
    history: [],
    requests: [],
    note: ""
  })),
  viewItems: jest.fn(async () => ({ dataUrl: "data:image/jpeg;base64,AA", order: ["1"] })),
  viewArea: jest.fn(async () => ({ dataUrl: "data:image/jpeg;base64,AA" })),
  exportItems: jest.fn(async () => [{ item_id: "1", asset_id: "b".repeat(32) }]),
  addImages: jest.fn(async () => ({ item_ids: ["img-1"], frame_id: null })),
  addSvg: jest.fn(() => "svg-1"),
  draw: jest.fn(() => ({ ink_ids: ["ink-1"] })),
  addCards: jest.fn(() => ({ item_ids: ["c1", "c2"], frame_id: null })),
  addText: jest.fn(() => "txt-1"),
  annotate: jest.fn(() => ({ note_id: "n1", arrow_id: "a1" })),
  connect: jest.fn(() => "arrow-1"),
  setDecision: jest.fn(() => ["img-1"]),
  group: jest.fn(() => "frame-1"),
  simulate: jest.fn(() => ({ request_id: "req-1", frame_id: "f1", slot_ids: ["s1"] })),
  focus: jest.fn(),
  removeItems: jest.fn(() => ["img-1"])
});

describe("ui_canvas_* builtin tool url contract (O-FE-28)", () => {
  beforeEach(() => {
    setCanvasAgentHandler(CANVAS_ID, createStubHandler());
  });

  afterEach(() => {
    setCanvasAgentHandler(CANVAS_ID, null);
  });

  it("returns docUrl asset://<canvas_id> on all mutating canvas tools", async () => {
    const mutatingCalls: Array<{ name: string; args: Record<string, unknown> }> = [
      {
        name: "ui_canvas_add_images",
        args: { canvas_id: CANVAS_ID, images: [{ image: "b".repeat(32) }] }
      },
      {
        name: "ui_canvas_add_svg",
        args: { canvas_id: CANVAS_ID, svg: "<svg viewBox=\"0 0 10 10\"></svg>" }
      },
      {
        name: "ui_canvas_draw",
        args: {
          canvas_id: CANVAS_ID,
          shape: { type: "circle", cx: 0.5, cy: 0.5, rx: 0.2 }
        }
      },
      {
        name: "ui_canvas_add_cards",
        args: {
          canvas_id: CANVAS_ID,
          cards: [{ content: "One" }, { content: "Two" }]
        }
      },
      {
        name: "ui_canvas_add_text",
        args: { canvas_id: CANVAS_ID, content: "Hello" }
      },
      {
        name: "ui_canvas_annotate",
        args: { canvas_id: CANVAS_ID, target: "1", text: "Note" }
      },
      {
        name: "ui_canvas_connect",
        args: { canvas_id: CANVAS_ID, source: "1", target: "2" }
      },
      {
        name: "ui_canvas_set_decision",
        args: { canvas_id: CANVAS_ID, item_ids: ["1"], status: "picked" }
      },
      {
        name: "ui_canvas_group",
        args: { canvas_id: CANVAS_ID, item_ids: ["1"] }
      },
      {
        name: "ui_canvas_simulate",
        args: { canvas_id: CANVAS_ID, prompt: "Test" }
      },
      {
        name: "ui_canvas_remove_items",
        args: { canvas_id: CANVAS_ID, item_ids: ["1"] }
      }
    ];

    for (const { name, args } of mutatingCalls) {
      expect(FrontendToolRegistry.get(name)).toBeDefined();
      const result = (await FrontendToolRegistry.call(
        name,
        args,
        `call-${name}`,
        mockCtx
      )) as Record<string, unknown>;
      expect(result.ok).toBe(true);
      expect(result.url).toBe(EXPECTED_URL);
    }
  });

  it("omits url on read-only and focus tools", async () => {
    const readOnlyCalls: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: "ui_canvas_get_state", args: { canvas_id: CANVAS_ID } },
      { name: "ui_canvas_view_items", args: { canvas_id: CANVAS_ID } },
      { name: "ui_canvas_focus", args: { canvas_id: CANVAS_ID, item_ids: ["1"] } }
    ];

    for (const { name, args } of readOnlyCalls) {
      expect(FrontendToolRegistry.get(name)).toBeDefined();
      const result = (await FrontendToolRegistry.call(
        name,
        args,
        `call-${name}`,
        mockCtx
      )) as Record<string, unknown>;
      expect(result.ok).toBe(true);
      expect(result.url).toBeUndefined();
    }
  });
});
