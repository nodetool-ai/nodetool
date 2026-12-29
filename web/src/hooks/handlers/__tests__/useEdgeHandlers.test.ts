import { renderHook } from "@testing-library/react";
import { asMock, stub } from "../../../test-utils/doubles";
import type { Edge } from "@xyflow/react";
import { MouseEvent as ReactMouseEvent } from "react";
import useEdgeHandlers from "../useEdgeHandlers";
import { useNodes, useNodeStoreRef } from "../../../contexts/NodeContext";
import useContextMenuStore from "../../../stores/ContextMenuStore";
import useConnectionStore from "../../../stores/ConnectionStore";

jest.mock("../../../contexts/NodeContext");
jest.mock("../../../stores/ContextMenuStore");
jest.mock("../../../stores/ConnectionStore");

describe("useEdgeHandlers", () => {
  const mockFindEdge = jest.fn();
  const mockUpdateEdge = jest.fn();
  const mockDeleteEdge = jest.fn();
  const mockSetEdgeUpdateSuccessful = jest.fn();
  const mockOpenContextMenu = jest.fn();
  const mockSetIsReconnecting = jest.fn();

  const mockedUseNodes = asMock(useNodes);
  const mockedUseNodeStoreRef = asMock(useNodeStoreRef);
  const mockedUseContextMenuStore = asMock(useContextMenuStore);
  const mockedUseConnectionStore = asMock(useConnectionStore);

  // onEdgeUpdateEnd reads edgeUpdateSuccessful fresh from the store (not the
  // subscribed selector value), so the store ref drives that flag.
  let storeEdgeUpdateSuccessful = true;

  beforeEach(() => {
    jest.clearAllMocks();
    storeEdgeUpdateSuccessful = true;
    mockedUseNodes.mockImplementation(
      (
        selector?: (state: {
          findEdge: jest.Mock;
          updateEdge: jest.Mock;
          deleteEdge: jest.Mock;
          edgeUpdateSuccessful: boolean;
          setEdgeUpdateSuccessful: jest.Mock;
        }) => unknown
      ) => {
      const state = {
        findEdge: mockFindEdge,
        updateEdge: mockUpdateEdge,
        deleteEdge: mockDeleteEdge,
        edgeUpdateSuccessful: true,
        setEdgeUpdateSuccessful: mockSetEdgeUpdateSuccessful
      };
      return selector ? selector(state) : state;
    });
    mockedUseNodeStoreRef.mockImplementation(() => ({
      getState: () => ({ edgeUpdateSuccessful: storeEdgeUpdateSuccessful })
    }));
    mockedUseContextMenuStore.mockImplementation(
      (selector?: (state: { openContextMenu: jest.Mock }) => unknown) => {
      const state = {
        openContextMenu: mockOpenContextMenu
      };
      return selector ? selector(state) : state;
    });
    mockedUseConnectionStore.mockImplementation(
      (selector?: (state: { setIsReconnecting: jest.Mock }) => unknown) => {
      const state = {
        setIsReconnecting: mockSetIsReconnecting
      };
      return selector ? selector(state) : state;
    });
  });

  describe("onEdgeClick", () => {
    it("deletes the edge when middle mouse button is pressed", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-1" });
      const preventDefault = jest.fn();
      const stopPropagation = jest.fn();

      result.current.onEdgeClick(
        stub<ReactMouseEvent>({
          button: 1,
          preventDefault,
          stopPropagation
        }),
        edge
      );

      expect(preventDefault).toHaveBeenCalled();
      expect(stopPropagation).toHaveBeenCalled();
      expect(mockDeleteEdge).toHaveBeenCalledWith("edge-1");
    });

    it("ignores non-middle mouse buttons", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-2" });

      result.current.onEdgeClick(
        stub<ReactMouseEvent>({
          button: 0,
          preventDefault: jest.fn(),
          stopPropagation: jest.fn()
        }),
        edge
      );

      expect(mockDeleteEdge).not.toHaveBeenCalled();
    });
  });

  describe("onEdgeMouseEnter", () => {
    it("sets edge label and adds hovered class name", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-3", className: "custom-edge" });
      const mockHoveredEdge = {
        id: "edge-3",
        className: "custom-edge",
        selected: false,
        animated: false,
        label: ""
      };

      mockFindEdge.mockReturnValue(mockHoveredEdge);

      result.current.onEdgeMouseEnter(
        stub<React.MouseEvent>({}),
        edge
      );

      expect(mockFindEdge).toHaveBeenCalledWith("edge-3");
      expect(mockUpdateEdge).toHaveBeenCalledWith({
        ...mockHoveredEdge,
        label: "CUSTOM-EDGE",
        className: "custom-edge hovered"
      });
      // The stored edge is replaced, never mutated in place.
      expect(mockHoveredEdge.label).toBe("");
      expect(mockHoveredEdge.className).toBe("custom-edge");
    });

    it("sets animated flag for selected edges on hover", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-4", className: "selected-edge" });
      const mockHoveredEdge = {
        id: "edge-4",
        className: "selected-edge",
        selected: true,
        animated: false,
        label: ""
      };

      mockFindEdge.mockReturnValue(mockHoveredEdge);

      result.current.onEdgeMouseEnter(
        stub<React.MouseEvent>({}),
        edge
      );

      expect(mockUpdateEdge).toHaveBeenCalledWith(
        expect.objectContaining({ id: "edge-4", animated: true })
      );
      expect(mockHoveredEdge.animated).toBe(false);
    });

    it("does not duplicate hovered class name", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-5", className: "custom-edge hovered" });
      const mockHoveredEdge = {
        id: "edge-5",
        className: "custom-edge hovered",
        selected: false,
        animated: false,
        label: ""
      };

      mockFindEdge.mockReturnValue(mockHoveredEdge);

      result.current.onEdgeMouseEnter(
        stub<React.MouseEvent>({}),
        edge
      );

      expect(mockUpdateEdge).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "edge-5",
          className: "custom-edge hovered"
        })
      );
    });

    it("handles edge without className", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-6" });
      const mockHoveredEdge = {
        id: "edge-6",
        selected: false,
        animated: false,
        label: ""
      };

      mockFindEdge.mockReturnValue(mockHoveredEdge);

      result.current.onEdgeMouseEnter(
        stub<React.MouseEvent>({}),
        edge
      );

      expect(mockUpdateEdge).toHaveBeenCalledWith(
        expect.objectContaining({ id: "edge-6", className: undefined })
      );
    });
  });

  describe("onEdgeMouseLeave", () => {
    it("removes hovered class and clears animation", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-7", className: "custom-edge hovered" });
      const mockHoveredEdge = {
        id: "edge-7",
        className: "custom-edge hovered",
        selected: true,
        animated: true,
        label: "TEST-LABEL"
      };

      mockFindEdge.mockReturnValue(mockHoveredEdge);

      result.current.onEdgeMouseLeave(
        stub<React.MouseEvent>({}),
        edge
      );

      expect(mockUpdateEdge).toHaveBeenCalledWith({
        ...mockHoveredEdge,
        animated: false,
        label: "",
        className: "custom-edge"
      });
      expect(mockHoveredEdge.className).toBe("custom-edge hovered");
    });

    it("handles edge without hovered class", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-8", className: "custom-edge" });
      const mockHoveredEdge = {
        id: "edge-8",
        className: "custom-edge",
        selected: false,
        animated: true,
        label: "LABEL"
      };

      mockFindEdge.mockReturnValue(mockHoveredEdge);

      result.current.onEdgeMouseLeave(
        stub<React.MouseEvent>({}),
        edge
      );

      expect(mockUpdateEdge).toHaveBeenCalledWith({
        ...mockHoveredEdge,
        animated: false,
        label: "",
        className: "custom-edge"
      });
    });
  });

  describe("onEdgeContextMenu", () => {
    it("opens context menu at correct position", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-9" });
      const preventDefault = jest.fn();

      result.current.onEdgeContextMenu(
        stub<ReactMouseEvent>({
          clientX: 100,
          clientY: 200,
          preventDefault
        }),
        edge
      );

      expect(preventDefault).toHaveBeenCalled();
      expect(mockOpenContextMenu).toHaveBeenCalledWith(
        "edge-context-menu",
        "edge-9",
        100,
        200
      );
    });
  });

  describe("onEdgeUpdateStart", () => {
    it("sets reconnection state and resets update successful flag", () => {
      const { result } = renderHook(() => useEdgeHandlers());

      result.current.onEdgeUpdateStart();

      expect(mockSetEdgeUpdateSuccessful).toHaveBeenCalledWith(false);
      expect(mockSetIsReconnecting).toHaveBeenCalledWith(true);
    });
  });

  describe("onEdgeUpdateEnd", () => {
    it("deletes edge when update was not successful", () => {
      storeEdgeUpdateSuccessful = false;

      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-10" });

      result.current.onEdgeUpdateEnd(
        stub<MouseEvent>({}),
        edge
      );

      expect(mockDeleteEdge).toHaveBeenCalledWith("edge-10");
      expect(mockSetEdgeUpdateSuccessful).toHaveBeenCalledWith(true);
      expect(mockSetIsReconnecting).toHaveBeenCalledWith(false);
    });

    it("keeps edge when update was successful", () => {
      const { result } = renderHook(() => useEdgeHandlers());
      const edge = stub<Edge>({ id: "edge-11" });

      result.current.onEdgeUpdateEnd(
        stub<MouseEvent>({}),
        edge
      );

      expect(mockDeleteEdge).not.toHaveBeenCalled();
      expect(mockSetEdgeUpdateSuccessful).toHaveBeenCalledWith(true);
      expect(mockSetIsReconnecting).toHaveBeenCalledWith(false);
    });
  });
});

