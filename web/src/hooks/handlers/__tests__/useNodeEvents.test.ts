import { renderHook } from "@testing-library/react";
import { asMock, stub } from "../../../test-utils/doubles";
import { Node, NodeChange } from "@xyflow/react";
import { MouseEvent as ReactMouseEvent } from "react";
import { NodeData } from "../../../stores/NodeData";
import { useNodeEvents } from "../useNodeEvents";
import useContextMenu from "../../../stores/ContextMenuStore";
import { useNodes } from "../../../contexts/NodeContext";
import useSelect from "../../nodes/useSelect";

// jest hoists `jest.mock` above the imports, so a factory may only reach
// out-of-scope names that begin with `mock`.
const mockIsFunction = <T,>(
  value: T
): value is Extract<T, (...args: never[]) => unknown> =>
  typeof value === 'function';

jest.mock("../../../stores/ContextMenuStore");
jest.mock("../../../contexts/NodeContext");
jest.mock("../../nodes/useSelect");

describe("useNodeEvents", () => {
  const mockOpenContextMenu = jest.fn();
  const mockCloseSelect = jest.fn();
  const mockOnNodesChange = jest.fn();

  const mockedUseContextMenu = asMock(useContextMenu);
  const mockedUseNodes = asMock(useNodes);
  const mockedUseSelect = asMock(useSelect);

  beforeEach(() => {
    jest.clearAllMocks();
    mockedUseContextMenu.mockReturnValue({
      openContextMenu: mockOpenContextMenu
    });
    mockedUseNodes.mockImplementation((selector) => {
      if (mockIsFunction(selector)) {
        return selector({
          onNodesChange: mockOnNodesChange
        });
      }
      return { onNodesChange: mockOnNodesChange };
    });
    mockedUseSelect.mockImplementation((selector) => {
      const state = { close: mockCloseSelect };
      if (mockIsFunction(selector)) {
        return selector(state);
      }
      return state;
    });
  });

  it("returns handleNodeContextMenu and handleNodesChange", () => {
    const { result } = renderHook(() => useNodeEvents());
    expect(result.current.handleNodeContextMenu).toBeDefined();
    expect(result.current.handleNodesChange).toBeDefined();
  });

  describe("handleNodeContextMenu", () => {
    it("opens context menu at event coordinates", () => {
      const { result } = renderHook(() => useNodeEvents());
      const mockEvent = stub<ReactMouseEvent>({
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
        clientX: 100,
        clientY: 200
      });
      const mockNode = stub<Node>({ id: "node-1" });

      result.current.handleNodeContextMenu(mockEvent, mockNode);

      expect(mockEvent.preventDefault).toHaveBeenCalled();
      expect(mockEvent.stopPropagation).toHaveBeenCalled();
      expect(mockOpenContextMenu).toHaveBeenCalledWith(
        "node-context-menu",
        "node-1",
        100,
        200,
        "node-header"
      );
      expect(mockCloseSelect).toHaveBeenCalled();
    });

    it("handles context menu for any node", () => {
      const { result } = renderHook(() => useNodeEvents());
      const mockEvent = stub<ReactMouseEvent>({
        preventDefault: jest.fn(),
        stopPropagation: jest.fn(),
        clientX: 50,
        clientY: 75
      });
      const mockNode = stub<Node>({ id: "different-node", type: "test" });

      result.current.handleNodeContextMenu(mockEvent, mockNode);

      expect(mockOpenContextMenu).toHaveBeenCalledWith(
        "node-context-menu",
        "different-node",
        50,
        75,
        "node-header"
      );
    });
  });

  describe("handleNodesChange", () => {
    it("calls onNodesChange with the changes array", () => {
      const { result } = renderHook(() => useNodeEvents());
      const changes: NodeChange<Node<NodeData>>[] = [
        { type: "position", id: "node-1", position: { x: 10, y: 20 } }
      ];

      result.current.handleNodesChange(changes);

      expect(mockOnNodesChange).toHaveBeenCalledWith(changes);
    });

    it("handles empty changes array", () => {
      const { result } = renderHook(() => useNodeEvents());

      result.current.handleNodesChange([]);

      expect(mockOnNodesChange).toHaveBeenCalledWith([]);
    });

    it("passes through multiple changes", () => {
      const { result } = renderHook(() => useNodeEvents());
      const changes: NodeChange<Node<NodeData>>[] = [
        { type: "position", id: "node-1" },
        { type: "select", id: "node-2", selected: true },
        { type: "remove", id: "node-3" }
      ];

      result.current.handleNodesChange(changes);

      expect(mockOnNodesChange).toHaveBeenCalledWith(changes);
    });
  });
});
