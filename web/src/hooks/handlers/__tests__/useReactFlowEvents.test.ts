import { stub } from "../../../test-utils/doubles";
import { makeNodeStore, nodeStoreRenderers } from "../../../test-utils/nodeStore";

import { Viewport } from "@xyflow/react";
import { useReactFlowEvents } from "../useReactFlowEvents";

// jest hoists `jest.mock` above the imports, so a factory may only reach
// out-of-scope names that begin with `mock`.
const mockIsFunction = <T,>(
  value: T
): value is Extract<T, (...args: never[]) => unknown> =>
  typeof value === 'function';

jest.mock("@xyflow/react");

const mockSetViewport = jest.fn();
const mockCloseNodeMenu = jest.fn();

const { renderHook } = nodeStoreRenderers(
  makeNodeStore({ setViewport: mockSetViewport })
);
jest.mock("../../../stores/NodeMenuStore", () => ({
  __esModule: true,
  default: jest.fn((selector) => {
    if (mockIsFunction(selector)) {
      return selector({ closeNodeMenu: mockCloseNodeMenu });
    }
    return { closeNodeMenu: mockCloseNodeMenu };
  })
}));

describe("useReactFlowEvents", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns handleMoveEnd and handleOnMoveStart functions", () => {
    const { result } = renderHook(() => useReactFlowEvents());
    expect(result.current.handleMoveEnd).toBeDefined();
    expect(result.current.handleOnMoveStart).toBeDefined();
  });

  describe("handleMoveEnd", () => {
    it("calls setViewport with the viewport", () => {
      const { result } = renderHook(() => useReactFlowEvents());
      const viewport: Viewport = { x: 100, y: 200, zoom: 1.5 };
      const event = stub<MouseEvent>({});

      result.current.handleMoveEnd(event, viewport);

      expect(mockSetViewport).toHaveBeenCalledWith(viewport);
    });
  });

  describe("handleOnMoveStart", () => {
    it("calls closeNodeMenu when event type is pan", () => {
      const { result } = renderHook(() => useReactFlowEvents());
      const event = stub<MouseEvent>({ type: "pan" });
      const viewport: Viewport = { x: 0, y: 0, zoom: 1 };

      result.current.handleOnMoveStart(event, viewport);

      expect(mockCloseNodeMenu).toHaveBeenCalled();
    });

    it("does not call closeNodeMenu for non-pan events", () => {
      const { result } = renderHook(() => useReactFlowEvents());
      const event = stub<MouseEvent>({ type: "zoom" });
      const viewport: Viewport = { x: 0, y: 0, zoom: 1 };

      result.current.handleOnMoveStart(event, viewport);

      expect(mockCloseNodeMenu).not.toHaveBeenCalled();
    });
  });
});
