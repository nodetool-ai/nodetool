import { renderHook } from "@testing-library/react";
import { asMock, stub } from "../../../test-utils/doubles";
import { MouseEvent as ReactMouseEvent } from "react";
import { useReactFlow, type Node } from "@xyflow/react";
import {
  edgePathIntersectsRect,
  useSelectionEvents
} from "../useSelectionEvents";
import useContextMenu from "../../../stores/ContextMenuStore";
import { useNodes } from "../../../contexts/NodeContext";
import useDragHandlers from "../useDragHandlers";
import { NodeData } from "../../../stores/NodeData";

jest.mock("@xyflow/react");
jest.mock("../../../stores/ContextMenuStore");
jest.mock("../../../contexts/NodeContext");
jest.mock("../useDragHandlers");

describe("useSelectionEvents", () => {
  const mockScreenToFlowPosition = jest.fn().mockReturnValue({ x: 100, y: 200 });
  const mockReactFlowInstance = stub<ReturnType<typeof useReactFlow>>({
    screenToFlowPosition: mockScreenToFlowPosition,
    flowToScreenPosition: jest.fn().mockImplementation((pos: { x: number; y: number }) => pos),
    getIntersectingNodes: jest.fn().mockReturnValue([]),
    getNodes: jest.fn().mockReturnValue([]),
    getEdges: jest.fn().mockReturnValue([])
  });

  const mockOpenContextMenu = jest.fn();
  const mockUpdateNode = jest.fn();
  const mockSetEdgeSelectionState = jest.fn();
  const mockOnSelectionStart = jest.fn();
  const mockOnSelectionEnd = jest.fn();
  const mockOnSelectionDragStart = jest.fn();
  const mockOnSelectionDragStop = jest.fn();
  const mockSetSuppressNodeDrivenEdgeSelection = jest.fn();

  const mockedUseContextMenu = asMock(useContextMenu);
  const mockedUseNodes = asMock(useNodes);
  const mockedUseReactFlow = asMock(useReactFlow);
  const mockedUseDragHandlers = asMock(useDragHandlers);

  beforeEach(() => {
    jest.clearAllMocks();
    document.body.classList.remove("is-marquee-selecting");
    mockReactFlowInstance.getNodes = jest.fn().mockReturnValue([]);
    mockReactFlowInstance.getEdges = jest.fn().mockReturnValue([]);
    mockedUseContextMenu.mockReturnValue({
      openContextMenu: mockOpenContextMenu
    });
    // Use mockImplementation to properly call the selector function
    mockedUseNodes.mockImplementation(<T,>(selector: (state: Record<string, unknown>) => T) =>
      selector({
        updateNode: mockUpdateNode,
        setEdgeSelectionState: mockSetEdgeSelectionState
      })
    );
    mockedUseReactFlow.mockReturnValue(mockReactFlowInstance);
    mockedUseDragHandlers.mockReturnValue({
      onSelectionStart: mockOnSelectionStart,
      onSelectionEnd: mockOnSelectionEnd,
      onSelectionDragStart: mockOnSelectionDragStart,
      onSelectionDragStop: mockOnSelectionDragStop
    });
  });

  it("returns all event handlers and refs", () => {
    const { result } = renderHook(() =>
      useSelectionEvents({
        reactFlowInstance: mockReactFlowInstance,
        onSelectionStartBase: mockOnSelectionStart,
        onSelectionEndBase: mockOnSelectionEnd,
        onSelectionDragStartBase: mockOnSelectionDragStart,
        onSelectionDragStopBase: mockOnSelectionDragStop,
        setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
      })
    );

    expect(result.current.handleSelectionContextMenu).toBeDefined();
    expect(result.current.handleSelectionStart).toBeDefined();
    expect(result.current.handleSelectionEnd).toBeDefined();
    expect(result.current.handleSelectionDragStart).toBeDefined();
    expect(result.current.handleSelectionDragStop).toBeDefined();
    expect(result.current.resetSelectionTracking).toBeDefined();
    expect(result.current.selectGroupsWithinSelection).toBeDefined();
    expect(result.current.selectEdgesWithinSelection).toBeDefined();
    expect(result.current.projectMouseEventToFlow).toBeDefined();
    expect(result.current.selectionStartRef).toBeDefined();
    expect(result.current.selectionEndRef).toBeDefined();
  });

  describe("handleSelectionContextMenu", () => {
    it("opens context menu at event coordinates", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      const mockEvent = stub<ReactMouseEvent>({
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
        clientX: 300,
        clientY: 400
      });

      result.current.handleSelectionContextMenu(mockEvent);

      expect(mockEvent.preventDefault).toHaveBeenCalled();
      expect(mockEvent.stopPropagation).toHaveBeenCalled();
      expect(mockOpenContextMenu).toHaveBeenCalledWith(
        "selection-context-menu",
        "",
        300,
        400,
        "react-flow__nodesselection"
      );
    });
  });

  describe("handleSelectionStart", () => {
    it("sets selection refs and calls base handler", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      const mockEvent = stub<ReactMouseEvent>({
        clientX: 150,
        clientY: 200
      });

      result.current.handleSelectionStart(mockEvent);

      expect(mockScreenToFlowPosition).toHaveBeenCalledWith({ x: 150, y: 200 });
      expect(result.current.selectionStartRef.current).toEqual({ x: 100, y: 200 });
      expect(result.current.selectionEndRef.current).toEqual({ x: 100, y: 200 });
      expect(mockOnSelectionStart).toHaveBeenCalledWith(mockEvent);
    });

    it("adds the marquee-selecting class to suppress text selection", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.handleSelectionStart(stub<ReactMouseEvent>({
        clientX: 150,
        clientY: 200
      }));

      expect(
        document.body.classList.contains("is-marquee-selecting")
      ).toBe(true);
    });
  });

  describe("handleSelectionEnd", () => {
    it("updates selection end ref and calls base handler", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      const mockEvent = stub<ReactMouseEvent>({
        clientX: 250,
        clientY: 300
      });

      result.current.handleSelectionEnd(mockEvent);

      expect(mockScreenToFlowPosition).toHaveBeenCalledWith({ x: 250, y: 300 });
      expect(mockOnSelectionEnd).toHaveBeenCalledWith(mockEvent);
    });

    it("removes the marquee-selecting class to restore text selection", () => {
      document.body.classList.add("is-marquee-selecting");

      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.handleSelectionEnd(stub<ReactMouseEvent>({
        clientX: 250,
        clientY: 300
      }));

      expect(
        document.body.classList.contains("is-marquee-selecting")
      ).toBe(false);
    });

    it("selects edges inside the marquee rectangle", () => {
      mockReactFlowInstance.flowToScreenPosition = jest
        .fn()
        .mockImplementation((pos) => pos);
      mockReactFlowInstance.getEdges = jest.fn().mockReturnValue([
        { id: "edge-1" },
        { id: "edge-2" }
      ]);

      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.selectionStartRef.current = { x: 0, y: 0 };
      const mockEvent = stub<ReactMouseEvent>({
        clientX: 100,
        clientY: 100
      });

      const edgeIn = document.createElementNS("http://www.w3.org/2000/svg", "g");
      edgeIn.setAttribute("class", "react-flow__edge");
      edgeIn.setAttribute("data-id", "edge-1");
      const edgeInPath = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path"
      );
      edgeInPath.setAttribute("class", "react-flow__edge-path");
      Object.defineProperty(edgeInPath, "getTotalLength", {
        value: () => 20
      });
      Object.defineProperty(edgeInPath, "getPointAtLength", {
        value: (length: number) => ({ x: 10 + length / 2, y: 10 })
      });
      Object.defineProperty(edgeInPath, "getScreenCTM", {
        value: () => null
      });
      edgeIn.appendChild(edgeInPath);
      document.body.appendChild(edgeIn);

      const edgeOut = document.createElementNS("http://www.w3.org/2000/svg", "g");
      edgeOut.setAttribute("class", "react-flow__edge");
      edgeOut.setAttribute("data-id", "edge-2");
      const edgeOutPath = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path"
      );
      edgeOutPath.setAttribute("class", "react-flow__edge-path");
      Object.defineProperty(edgeOutPath, "getTotalLength", {
        value: () => 20
      });
      Object.defineProperty(edgeOutPath, "getPointAtLength", {
        value: (length: number) => ({ x: 200 + length, y: 200 })
      });
      Object.defineProperty(edgeOutPath, "getScreenCTM", {
        value: () => null
      });
      edgeOut.appendChild(edgeOutPath);
      document.body.appendChild(edgeOut);

      const rafSpy = jest
        .spyOn(window, "requestAnimationFrame")
        .mockImplementation((cb: FrameRequestCallback) => {
          cb(0);
          return 1;
        });

      result.current.handleSelectionEnd(mockEvent);

      expect(mockSetSuppressNodeDrivenEdgeSelection).toHaveBeenCalledWith(false);
      expect(mockSetEdgeSelectionState).toHaveBeenCalledWith({
        "edge-1": true,
        "edge-2": false
      });

      rafSpy.mockRestore();
      edgeIn.remove();
      edgeOut.remove();
    });

    it("does not select an edge when only its bounding box crosses the marquee", () => {
      const curvedPath = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path"
      );
      Object.defineProperty(curvedPath, "getTotalLength", {
        value: () => 200
      });
      Object.defineProperty(curvedPath, "getPointAtLength", {
        value: (length: number) => ({
          x: length,
          y: length < 100 ? 0 : 200
        })
      });
      Object.defineProperty(curvedPath, "getScreenCTM", {
        value: () => null
      });
      Object.defineProperty(curvedPath, "getBoundingClientRect", {
        value: () => ({ left: 0, top: 0, right: 200, bottom: 200 })
      });

      expect(
        edgePathIntersectsRect(curvedPath, {
          minX: 40,
          maxX: 60,
          minY: 90,
          maxY: 110
        })
      ).toBe(false);
    });

    it("does not treat disjoint collinear samples as an intersection", () => {
      const path = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "path"
      );
      Object.defineProperty(path, "getTotalLength", { value: () => 10 });
      Object.defineProperty(path, "getPointAtLength", {
        value: (length: number) => ({ x: length, y: 20 })
      });
      Object.defineProperty(path, "getScreenCTM", { value: () => null });

      expect(
        edgePathIntersectsRect(path, {
          minX: 20,
          maxX: 30,
          minY: 20,
          maxY: 30
        })
      ).toBe(false);
    });

    it("with selected nodes and no Shift, deselects all edges and sets suppress flag", () => {
      mockReactFlowInstance.getNodes = jest.fn().mockReturnValue([
        { id: "n1", selected: true, position: { x: 0, y: 0 }, data: {} }
      ]);
      mockReactFlowInstance.getEdges = jest.fn().mockReturnValue([
        { id: "edge-1" },
        { id: "edge-2" }
      ]);

      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.selectionStartRef.current = { x: 0, y: 0 };
      result.current.selectionEndRef.current = { x: 100, y: 100 };
      const mockEvent = stub<ReactMouseEvent>({
        clientX: 100,
        clientY: 100,
        shiftKey: false
      });

      const rafSpy = jest
        .spyOn(window, "requestAnimationFrame")
        .mockImplementation((cb: FrameRequestCallback) => {
          cb(0);
          return 1;
        });

      result.current.handleSelectionEnd(mockEvent);

      expect(mockSetSuppressNodeDrivenEdgeSelection).toHaveBeenCalledWith(true);
      expect(mockSetEdgeSelectionState).toHaveBeenCalledWith({
        "edge-1": false,
        "edge-2": false
      });

      rafSpy.mockRestore();
    });
  });

  describe("handleSelectionDragStart", () => {
    it("delegates to base handler", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      const event = stub<ReactMouseEvent>({});
      const nodes: Node<NodeData>[] = [
        { id: "node-1", position: { x: 0, y: 0 }, data: stub<NodeData>({}) },
        { id: "node-2", position: { x: 0, y: 0 }, data: stub<NodeData>({}) }
      ];

      result.current.handleSelectionDragStart(event, nodes);

      expect(mockOnSelectionDragStart).toHaveBeenCalledWith(event, nodes);
    });
  });

  describe("handleSelectionDragStop", () => {
    it("delegates to base handler", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      const event = stub<ReactMouseEvent>({});
      const nodes: Node<NodeData>[] = [
        { id: "node-1", position: { x: 0, y: 0 }, data: stub<NodeData>({}) }
      ];

      result.current.handleSelectionDragStop(event, nodes);

      expect(mockOnSelectionDragStop).toHaveBeenCalledWith(event, nodes);
    });
  });

  describe("resetSelectionTracking", () => {
    it("clears selection refs", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.selectionStartRef.current = { x: 50, y: 50 };
      result.current.selectionEndRef.current = { x: 100, y: 100 };

      result.current.resetSelectionTracking();

      expect(result.current.selectionStartRef.current).toBeNull();
      expect(result.current.selectionEndRef.current).toBeNull();
    });
  });

  describe("selectGroupsWithinSelection", () => {
    it("does nothing when selection refs are null", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.selectionStartRef.current = null;
      result.current.selectionEndRef.current = null;

      result.current.selectGroupsWithinSelection();

      expect(mockUpdateNode).not.toHaveBeenCalled();
    });

    it("deselects groups that are selected but not fully enclosed", () => {
      // Node extends beyond rect boundary (80 + 50 = 130 > 100)
      const mockGroupNode = {
        id: "group-1",
        type: "nodetool.workflows.base_node.Group",
        selected: true,
        position: { x: 80, y: 80 },
        measured: { width: 50, height: 50 }
      };
      
      // Group is in getNodes but NOT fully enclosed (extends past selection rect)
      mockReactFlowInstance.getNodes = jest.fn().mockReturnValue([mockGroupNode]);

      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.selectionStartRef.current = { x: 0, y: 0 };
      result.current.selectionEndRef.current = { x: 100, y: 100 };

      result.current.selectGroupsWithinSelection();

      expect(mockUpdateNode).toHaveBeenCalledWith("group-1", { selected: false });
    });

    it("selects groups that are fully enclosed", () => {
      // Node is fully within rect boundary (10 + 20 = 30 < 100)
      const mockGroupNode = {
        id: "group-1",
        type: "nodetool.workflows.base_node.Group",
        selected: false,
        position: { x: 10, y: 10 },
        measured: { width: 20, height: 20 }
      };
      
      // Group is in getNodes and IS fully enclosed
      mockReactFlowInstance.getNodes = jest.fn().mockReturnValue([mockGroupNode]);

      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.selectionStartRef.current = { x: 0, y: 0 };
      result.current.selectionEndRef.current = { x: 100, y: 100 };

      result.current.selectGroupsWithinSelection();

      expect(mockUpdateNode).toHaveBeenCalledWith("group-1", { selected: true });
    });

    it("does not update already correctly selected groups", () => {
      // Node is fully within rect boundary (10 + 20 = 30 < 100)
      const mockGroupNode = {
        id: "group-1",
        type: "nodetool.workflows.base_node.Group",
        selected: true,
        position: { x: 10, y: 10 },
        measured: { width: 20, height: 20 }
      };
      
      // Group is fully enclosed and already selected
      mockReactFlowInstance.getNodes = jest.fn().mockReturnValue([mockGroupNode]);

      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.selectionStartRef.current = { x: 0, y: 0 };
      result.current.selectionEndRef.current = { x: 100, y: 100 };

      result.current.selectGroupsWithinSelection();

      // Should not be called since the group is already in the correct state
      expect(mockUpdateNode).not.toHaveBeenCalled();
    });
  });

  describe("projectMouseEventToFlow", () => {
    it("converts mouse event to flow coordinates", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      const flowPosition = result.current.projectMouseEventToFlow({
        clientX: 150,
        clientY: 200
      });

      expect(mockScreenToFlowPosition).toHaveBeenCalledWith({ x: 150, y: 200 });
      expect(flowPosition).toEqual({ x: 100, y: 200 });
    });

    it("uses fallback coordinates when event is null", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      const flowPosition = result.current.projectMouseEventToFlow(null);

      expect(mockScreenToFlowPosition).toHaveBeenCalledWith({ x: 0, y: 0 });
      expect(flowPosition).toEqual({ x: 100, y: 200 });
    });

    it("handles partial event coordinates", () => {
      const { result } = renderHook(() =>
        useSelectionEvents({
          reactFlowInstance: mockReactFlowInstance,
          onSelectionStartBase: mockOnSelectionStart,
          onSelectionEndBase: mockOnSelectionEnd,
          onSelectionDragStartBase: mockOnSelectionDragStart,
          onSelectionDragStopBase: mockOnSelectionDragStop,
          setSuppressNodeDrivenEdgeSelection: mockSetSuppressNodeDrivenEdgeSelection
        })
      );

      result.current.projectMouseEventToFlow({
        clientX: 300
      });

      expect(mockScreenToFlowPosition).toHaveBeenCalledWith({ x: 300, y: 0 });
    });
  });
});
