const mockNavigate = jest.fn();

jest.mock("react-router-dom", () => {
  return {
    ...jest.requireActual("react-router-dom"),
    useNavigate: () => mockNavigate
  };
});

jest.mock("../../../components/workspace/openPageTab", () => ({
  openPageTab: jest.fn()
}));
jest.mock("../../../stores/ContextMenuStore");
jest.mock("../../../contexts/NodeContext");
jest.mock("../../../stores/NotificationStore");
jest.mock("../../../stores/ResultsStore");
jest.mock("../../../stores/WorkflowRunner");
jest.mock("../../../hooks/browser/useClipboard");
jest.mock("../useRemoveFromGroup");
jest.mock("../../useDuplicate");
jest.mock("../../../stores/MetadataStore");
jest.mock("../../../core/graph");
jest.mock("../../../lib/workflow/runInlineGraphJob", () => ({
  runInlineGraphJob: jest.fn(() => Promise.resolve({ success: true, outputs: {} }))
}));
jest.mock("../../../utils/edgeValue");
jest.mock("../../../utils/NodeTypeMapping");

jest.mock("../../../components/properties/TextEditorModal", () => ({
  default: () => null
}));

jest.mock("../../../components/chat/containers/ChatView", () => ({
  default: () => null
}));

jest.mock("../../../components/node_types/PlaceholderNode", () => ({
  default: () => null
}));

jest.mock("../../../utils/lodashAlternatives", () => ({
  debounce: <F,>(fn: F) => fn
}));

jest.mock("../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: () => ({
    getWorkflow: jest.fn(),
    createNew: jest.fn(),
    saveWorkflow: jest.fn()
  })
}));

const mockCopyNodes = jest.fn();
const mockCutNodes = jest.fn();
jest.mock("../../handlers/useCopyPaste", () => ({
  useCopyPaste: () => ({ handleCopy: mockCopyNodes, handleCut: mockCutNodes })
}));

jest.mock("@xyflow/react", () => ({
  useReactFlow: jest.fn(),
  useStoreApi: jest.fn(() => ({ getState: () => ({ domNode: null }) }))
}));

import { renderHook, act } from "@testing-library/react";
import { asMock, asMockStore } from "../../../test-utils/doubles";
import { useNodeContextMenu } from "../useNodeContextMenu";
import { openPageTab } from "../../../components/workspace/openPageTab";
import useContextMenuStore from "../../../stores/ContextMenuStore";
import { useNodeStoreRef, useNodes } from "../../../contexts/NodeContext";
import { useNotificationStore } from "../../../stores/NotificationStore";
import useResultsStore from "../../../stores/ResultsStore";
import { useWebsocketRunner } from "../../../stores/WorkflowRunner";
import { useClipboard } from "../../../hooks/browser/useClipboard";
import { useRemoveFromGroup } from "../useRemoveFromGroup";
import { useDuplicateNodes } from "../../useDuplicate";
import useMetadataStore from "../../../stores/MetadataStore";
import { subgraph } from "../../../core/graph";
import { resolveExternalEdgeValue } from "../../../utils/edgeValue";
import { runInlineGraphJob } from "../../../lib/workflow/runInlineGraphJob";
import { constantToInputType, inputToConstantType } from "../../../utils/NodeTypeMapping";
import { useReactFlow } from "@xyflow/react";

const mockedUseContextMenuStore = asMock(useContextMenuStore);
const mockedUseNodes = asMock(useNodes);
const mockedUseNodeStoreRef = asMock(useNodeStoreRef);
const mockedUseNotificationStore = asMock(useNotificationStore);
const mockedUseResultsStore = asMock(useResultsStore);
const mockedUseWebsocketRunner = asMock(useWebsocketRunner);
const mockedUseClipboard = asMock(useClipboard);
const mockedUseRemoveFromGroup = asMock(useRemoveFromGroup);
const mockedUseDuplicateNodes = asMock(useDuplicateNodes);
const mockedUseMetadataStore = asMock(useMetadataStore);
const mockedSubgraph = asMock(subgraph);
const mockedResolveExternalEdgeValue = asMock(resolveExternalEdgeValue);
const mockedConstantToInputType = asMock(constantToInputType);
const mockedInputToConstantType = asMock(inputToConstantType);
const mockedUseReactFlow = asMock(useReactFlow);
const mockRunInline = asMock(runInlineGraphJob);

describe("useNodeContextMenu", () => {
  const mockCloseContextMenu = jest.fn();
  const mockUpdateNodeData = jest.fn();
  const mockConvertNodeType = jest.fn<boolean, [string, string, Record<string, unknown>?]>();
  const mockSelectNodesByType = jest.fn();
  const mockDeleteNode = jest.fn();
  const mockDeleteNodes = jest.fn();
  const mockToggleBypass = jest.fn();
  const mockGetSelectedNodes = jest.fn<Array<{ id: string; data: Record<string, unknown> }>, []>(() => []);
  const mockSetSelectedNodes = jest.fn();
  const mockAddNotification = jest.fn();
  const mockWriteClipboard = jest.fn();
  const mockRun = jest.fn();
  const mockGetResult = jest.fn();
  const mockRemoveFromGroup = jest.fn();
  const mockGetMetadata = jest.fn();
  const mockFindNode = jest.fn();
  const mockDuplicateNode = jest.fn();
  const mockDuplicateNodeVertical = jest.fn();

  const mockNode = {
    id: "node-1",
    type: "nodetool.constant.String",
    data: {
      properties: { value: "test" },
      title: "",
      bypassed: false
    },
    parentId: null
  };

  const mockWorkflow = { id: "workflow-1", name: "Test Workflow" };
  const mockEdges = [{ source: "node-1", target: "node-2" }];
  const mockNodes = [mockNode, { id: "node-2", type: "test", data: {} }];
  let nodeContextState: {
    updateNodeData: typeof mockUpdateNodeData;
    convertNodeType: typeof mockConvertNodeType;
    selectNodesByType: typeof mockSelectNodesByType;
    deleteNode: typeof mockDeleteNode;
    deleteNodes: typeof mockDeleteNodes;
    getSelectedNodes: typeof mockGetSelectedNodes;
    toggleBypass: typeof mockToggleBypass;
    nodes: typeof mockNodes;
    edges: typeof mockEdges;
    workflow: typeof mockWorkflow;
    findNode: (id: string) => (typeof mockNodes)[number] | undefined;
    setSelectedNodes: typeof mockSetSelectedNodes;
  };

  beforeEach(() => {
    jest.clearAllMocks();

    mockedUseContextMenuStore.mockImplementation((selector) => {
      const state = {
        menuPosition: { x: 100, y: 200 },
        closeContextMenu: mockCloseContextMenu,
        nodeId: "node-1"
      };
      return selector(state);
    });

    mockedUseReactFlow.mockImplementation(() => ({
      getNode: jest.fn((id) => {
        const nodes = mockedUseNodes.mock.calls.flat()[1]?.()?.nodes || mockNodes;
        const node = nodes.find((n: { id: string }) => n.id === id);
        return node || null;
      }),
      getNodes: jest.fn(() => mockNodes),
      getEdges: jest.fn(() => mockEdges)
    }));

    nodeContextState = {
      updateNodeData: mockUpdateNodeData,
      convertNodeType: mockConvertNodeType,
      selectNodesByType: mockSelectNodesByType,
      deleteNode: mockDeleteNode,
      deleteNodes: mockDeleteNodes,
      getSelectedNodes: mockGetSelectedNodes,
      toggleBypass: mockToggleBypass,
      nodes: mockNodes,
      edges: mockEdges,
      workflow: mockWorkflow,
      findNode: mockFindNode,
      setSelectedNodes: mockSetSelectedNodes
    };
    mockedUseNodes.mockImplementation((selector) => selector(nodeContextState));
    mockedUseNodeStoreRef.mockReturnValue({
      getState: () => nodeContextState
    });

    mockedUseDuplicateNodes.mockImplementation((vertical: boolean) => {
      return vertical ? mockDuplicateNodeVertical : mockDuplicateNode;
    });

    mockedUseNotificationStore.mockImplementation((selector) => {
      const state = { addNotification: mockAddNotification };
      return selector(state);
    });

    mockedUseResultsStore.mockReturnValue(mockGetResult);

    mockedUseWebsocketRunner.mockImplementation((selector) => {
      const state = { run: mockRun, state: "idle" };
      return selector(state);
    });

    mockedUseClipboard.mockImplementation(() => ({
      writeClipboard: mockWriteClipboard
    }));

    mockedUseRemoveFromGroup.mockReturnValue(mockRemoveFromGroup);

    mockedUseMetadataStore.mockImplementation((selector) => {
      const state = { getMetadata: mockGetMetadata };
      return selector(state);
    });

    mockConvertNodeType.mockReturnValue(true);
    mockGetMetadata.mockReturnValue({ title: "String Constant" });
    // buildRunSubgraph (used by handleRunFromHere) classifies upstream nodes via
    // the store's getState accessor, not the hook selector.
    asMockStore(useMetadataStore).getState.mockReturnValue({ getMetadata: mockGetMetadata });
    mockedConstantToInputType.mockReturnValue("nodetool.input.StringInput");
    mockedInputToConstantType.mockReturnValue("nodetool.constant.String");
  });

  describe("return values", () => {
    it("returns menu state and data", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.menuPosition).toEqual({ x: 100, y: 200 });
      expect(result.current.nodeId).toBe("node-1");
      expect(result.current.closeContextMenu).toBe(mockCloseContextMenu);
      expect(result.current.node).toEqual(mockNode);
    });

    it("returns all handler functions", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.handlers).toBeDefined();
      expect(result.current.handlers.handleToggleComment).toEqual(expect.any(Function));
      expect(result.current.handlers.handleRunFromHere).toEqual(expect.any(Function));
      expect(result.current.handlers.handleToggleBypass).toEqual(expect.any(Function));
      expect(result.current.handlers.handleCopyMetadataToClipboard).toEqual(expect.any(Function));
      expect(result.current.handlers.handleFindTemplates).toEqual(expect.any(Function));
      expect(result.current.handlers.handleSelectAllSameType).toEqual(expect.any(Function));
      expect(result.current.handlers.handleDeleteNode).toEqual(expect.any(Function));
      expect(result.current.handlers.handleConvertToInput).toEqual(expect.any(Function));
      expect(result.current.handlers.handleConvertToConstant).toEqual(expect.any(Function));
      expect(result.current.handlers.handleDuplicate).toEqual(expect.any(Function));
      expect(result.current.handlers.handleDuplicateVertical).toEqual(expect.any(Function));
    });

    it("returns all condition booleans", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.conditions.hasCommentTitle).toBe(false);
      expect(result.current.conditions.isBypassed).toBe(false);
      expect(result.current.conditions.canConvertToInput).toBe(true);
      expect(result.current.conditions.canConvertToConstant).toBe(true);
      expect(result.current.conditions.isWorkflowRunning).toBe(false);
      expect(result.current.conditions.isInGroup).toBe(false);
    });
  });

  describe("handleToggleComment", () => {
    it("adds comment when hasCommentTitle is false", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleToggleComment();
      });

      expect(mockUpdateNodeData).toHaveBeenCalledWith("node-1", { title: "comment" });
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("removes comment when hasCommentTitle is true", () => {
      const nodeWithComment = {
        ...mockNode,
        data: { ...mockNode.data, title: "my comment" }
      };

      mockedUseNodes.mockImplementation((selector) => {
        const state = {
          updateNodeData: mockUpdateNodeData,
          convertNodeType: mockConvertNodeType,
          selectNodesByType: mockSelectNodesByType,
          deleteNode: mockDeleteNode,
          deleteNodes: mockDeleteNodes,
          getSelectedNodes: mockGetSelectedNodes,
          toggleBypass: mockToggleBypass,
          setSelectedNodes: mockSetSelectedNodes,
          nodes: [nodeWithComment, ...mockNodes.slice(1)],
          edges: mockEdges,
          workflow: mockWorkflow,
          findNode: mockFindNode
        };
        return selector(state);
      });

      mockedUseReactFlow.mockImplementation(() => ({
        getNode: jest.fn((id) => {
          const nodes = [nodeWithComment, ...mockNodes.slice(1)];
          return nodes.find((n: { id: string }) => n.id === id) || null;
        }),
        getNodes: jest.fn(() => [nodeWithComment, ...mockNodes.slice(1)]),
        getEdges: jest.fn(() => mockEdges)
      }));

      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.conditions.hasCommentTitle).toBe(true);

      act(() => {
        result.current.handlers.handleToggleComment();
      });

      expect(mockUpdateNodeData).toHaveBeenCalledWith("node-1", { title: "" });
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });
  });

  describe("handleToggleBypass", () => {
    it("toggles bypass on the node", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleToggleBypass();
      });

      expect(mockToggleBypass).toHaveBeenCalledWith("node-1");
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });
  });

  describe("handleDeleteNode", () => {
    it("deletes single node when no nodes are selected", () => {
      mockGetSelectedNodes.mockReturnValue([]);

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDeleteNode();
      });

      expect(mockDeleteNodes).toHaveBeenCalledWith(["node-1"]);
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("deletes only the clicked node when it is outside the selection", () => {
      mockGetSelectedNodes.mockReturnValue([
        { id: "node-2", data: {} },
        { id: "node-3", data: {} }
      ]);

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDeleteNode();
      });

      expect(mockDeleteNodes).toHaveBeenCalledWith(["node-1"]);
    });

    it("deletes all selected nodes", () => {
      const selectedNodes: Array<{ id: string; data: Record<string, unknown> }> = [
        { id: "node-1", data: {} },
        { id: "node-2", data: {} }
      ];
      mockGetSelectedNodes.mockReturnValue(selectedNodes);

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDeleteNode();
      });

      expect(mockDeleteNodes).toHaveBeenCalledWith(["node-1", "node-2"]);
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });
  });

  describe("handleCopy and handleCut", () => {
    it("act on the clicked node when it is not part of a selection", () => {
      mockGetSelectedNodes.mockReturnValue([]);
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleCopy();
        result.current.handlers.handleCut();
      });

      expect(mockCopyNodes).toHaveBeenCalledWith("node-1");
      expect(mockCutNodes).toHaveBeenCalledWith("node-1");
    });

    it("act on the whole selection when the clicked node is part of it", () => {
      mockGetSelectedNodes.mockReturnValue([
        { id: "node-1", data: {} },
        { id: "node-2", data: {} }
      ]);
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleCopy();
        result.current.handlers.handleCut();
      });

      expect(mockCopyNodes).toHaveBeenCalledWith(undefined);
      expect(mockCutNodes).toHaveBeenCalledWith(undefined);
    });
  });

  describe("handleCopyMetadataToClipboard", () => {
    it("copies node data to clipboard", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleCopyMetadataToClipboard();
      });

      expect(mockWriteClipboard).toHaveBeenCalledWith(
        JSON.stringify(mockNode.data, null, 2),
        true,
        true
      );
      expect(mockAddNotification).toHaveBeenCalledWith({
        type: "info",
        alert: true,
        content: "Copied node data to the clipboard"
      });
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });
  });

  describe("handleFindTemplates", () => {
    it("opens the examples page tab", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleFindTemplates();
      });

      expect(openPageTab).toHaveBeenCalledWith("examples");
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });
  });

  describe("handleSelectAllSameType", () => {
    it("selects all nodes of the same type", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleSelectAllSameType();
      });

      expect(mockSelectNodesByType).toHaveBeenCalledWith("nodetool.constant.String");
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });
  });

  describe("handleConvertToInput", () => {
    it("converts constant node to input node", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleConvertToInput();
      });

      expect(mockConvertNodeType).toHaveBeenCalledWith(
        "node-1",
        "nodetool.input.StringInput",
        { value: "test", name: "string" }
      );
      expect(mockAddNotification).toHaveBeenCalledWith({
        type: "info",
        alert: false,
        content: "Converted to StringInput"
      });
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("does not notify when convertNodeType returns false", () => {
      mockConvertNodeType.mockReturnValue(false);
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleConvertToInput();
      });

      expect(mockConvertNodeType).toHaveBeenCalledWith(
        "node-1",
        "nodetool.input.StringInput",
        { value: "test", name: "string" }
      );
      expect(mockAddNotification).not.toHaveBeenCalled();
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });
  });

  describe("handleConvertToConstant", () => {
    it("converts input node to constant node", () => {
      const inputNode = {
        ...mockNode,
        type: "nodetool.input.StringInput"
      };

      mockedUseNodes.mockImplementation((selector) => {
        const state = {
          updateNodeData: mockUpdateNodeData,
          convertNodeType: mockConvertNodeType,
          selectNodesByType: mockSelectNodesByType,
          deleteNode: mockDeleteNode,
          deleteNodes: mockDeleteNodes,
          getSelectedNodes: mockGetSelectedNodes,
          toggleBypass: mockToggleBypass,
          nodes: [inputNode, ...mockNodes.slice(1)],
          edges: mockEdges,
          workflow: mockWorkflow,
          findNode: mockFindNode
        };
        return selector(state);
      });

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleConvertToConstant();
      });

      expect(mockConvertNodeType).toHaveBeenCalledWith(
        "node-1",
        "nodetool.constant.String",
        { value: "test" }
      );
      expect(mockAddNotification).toHaveBeenCalledWith({
        type: "info",
        alert: false,
        content: "Converted to String"
      });
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("does not notify when convertNodeType returns false", () => {
      mockConvertNodeType.mockReturnValue(false);
      const inputNode = {
        ...mockNode,
        type: "nodetool.input.StringInput"
      };

      mockedUseNodes.mockImplementation((selector) =>
        selector({
          ...nodeContextState,
          nodes: [inputNode, ...mockNodes.slice(1)]
        })
      );

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleConvertToConstant();
      });

      expect(mockConvertNodeType).toHaveBeenCalledWith(
        "node-1",
        "nodetool.constant.String",
        { value: "test" }
      );
      expect(mockAddNotification).not.toHaveBeenCalled();
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });
  });

  describe("handleRunFromHere", () => {
    beforeEach(() => {
      mockedSubgraph.mockReturnValue({
        nodes: [mockNode],
        edges: []
      });
      mockedResolveExternalEdgeValue.mockReturnValue({
        value: "test-value",
        hasValue: true,
        isFallback: false
      });
    });

    it("runs subgraph from current node", () => {
      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleRunFromHere();
      });

      expect(mockRunInline).toHaveBeenCalledTimes(1);
      const graph = mockRunInline.mock.calls[0][0].graph;
      expect(graph.nodes).toHaveLength(1);
      expect(graph.edges).toEqual([]);
      expect(mockAddNotification).toHaveBeenCalledWith(
        expect.objectContaining({ type: "info", alert: false })
      );
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("does not run when workflow is already running", () => {
      mockedUseWebsocketRunner.mockImplementation((selector) => {
        const state = { run: mockRun, state: "running" };
        return selector(state);
      });

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleRunFromHere();
      });

      expect(mockRun).not.toHaveBeenCalled();
    });

    it("injects external edge values into subgraph nodes", () => {
      const downstreamNode = {
        id: "downstream-1",
        type: "test",
        data: {
          properties: {},
          dynamic_properties: {}
        }
      };
      const edgeFromOutside = {
        source: "external-node",
        target: "downstream-1",
        sourceHandle: "output",
        targetHandle: "input"
      };

      mockedSubgraph.mockReturnValue({
        nodes: [mockNode, downstreamNode],
        edges: []
      });

      mockedResolveExternalEdgeValue.mockReturnValue({
        value: "injected-value",
        hasValue: true,
        isFallback: false
      });

      const allNodes = [mockNode, downstreamNode];

      nodeContextState = {
        ...nodeContextState,
        nodes: allNodes,
        edges: [edgeFromOutside],
        findNode: (id: string) => allNodes.find((n) => n.id === id)
      };
      mockedUseNodes.mockImplementation((selector) => selector(nodeContextState));

      mockedUseReactFlow.mockImplementation(() => ({
        getNode: jest.fn((id) => allNodes.find((n) => n.id === id) || null),
        getNodes: jest.fn(() => allNodes),
        getEdges: jest.fn(() => [edgeFromOutside])
      }));

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleRunFromHere();
      });

      expect(mockRunInline).toHaveBeenCalled();
    });
  });

  describe("conditions", () => {
    it("returns isInGroup as true when node has parentId", () => {
      const groupedNode = { ...mockNode, parentId: "group-1" };

      mockedUseNodes.mockImplementation((selector) => {
        const state = {
          updateNodeData: mockUpdateNodeData,
          convertNodeType: mockConvertNodeType,
          selectNodesByType: mockSelectNodesByType,
          deleteNode: mockDeleteNode,
          deleteNodes: mockDeleteNodes,
          getSelectedNodes: mockGetSelectedNodes,
          toggleBypass: mockToggleBypass,
          nodes: [groupedNode, ...mockNodes.slice(1)],
          edges: mockEdges,
          workflow: mockWorkflow,
          findNode: mockFindNode
        };
        return selector(state);
      });

      mockedUseReactFlow.mockImplementation(() => ({
        getNode: jest.fn((id) => {
          if (id === "node-1") {return groupedNode;}
          return null;
        }),
        getNodes: jest.fn(() => [groupedNode, ...mockNodes.slice(1)]),
        getEdges: jest.fn(() => mockEdges)
      }));

      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.conditions.isInGroup).toBe(true);
    });

    it("returns isBypassed as true when node is bypassed", () => {
      const bypassedNode = {
        ...mockNode,
        data: { ...mockNode.data, bypassed: true }
      };

      mockedUseNodes.mockImplementation((selector) => {
        const state = {
          updateNodeData: mockUpdateNodeData,
          convertNodeType: mockConvertNodeType,
          selectNodesByType: mockSelectNodesByType,
          deleteNode: mockDeleteNode,
          deleteNodes: mockDeleteNodes,
          getSelectedNodes: mockGetSelectedNodes,
          toggleBypass: mockToggleBypass,
          nodes: [bypassedNode, ...mockNodes.slice(1)],
          edges: mockEdges,
          workflow: mockWorkflow,
          findNode: mockFindNode
        };
        return selector(state);
      });

      mockedUseReactFlow.mockImplementation(() => ({
        getNode: jest.fn((id) => {
          if (id === "node-1") {return bypassedNode;}
          return null;
        }),
        getNodes: jest.fn(() => [bypassedNode, ...mockNodes.slice(1)]),
        getEdges: jest.fn(() => mockEdges)
      }));

      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.conditions.isBypassed).toBe(true);
    });

    it("returns canConvertToInput as false when node cannot be converted", () => {
      const nonConvertibleNode = {
        ...mockNode,
        type: "nodetool.llm.Chat"
      };

      mockedUseNodes.mockImplementation((selector) => {
        const state = {
          updateNodeData: mockUpdateNodeData,
          convertNodeType: mockConvertNodeType,
          selectNodesByType: mockSelectNodesByType,
          deleteNode: mockDeleteNode,
          deleteNodes: mockDeleteNodes,
          getSelectedNodes: mockGetSelectedNodes,
          toggleBypass: mockToggleBypass,
          nodes: [nonConvertibleNode, ...mockNodes.slice(1)],
          edges: mockEdges,
          workflow: mockWorkflow,
          findNode: mockFindNode
        };
        return selector(state);
      });

      mockedConstantToInputType.mockReturnValue(null);

      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.conditions.canConvertToInput).toBe(false);
    });

    it("returns canConvertToConstant as false when node cannot be converted", () => {
      const nonConvertibleNode = {
        ...mockNode,
        type: "nodetool.llm.Chat"
      };

      mockedUseNodes.mockImplementation((selector) => {
        const state = {
          updateNodeData: mockUpdateNodeData,
          convertNodeType: mockConvertNodeType,
          selectNodesByType: mockSelectNodesByType,
          deleteNode: mockDeleteNode,
          deleteNodes: mockDeleteNodes,
          getSelectedNodes: mockGetSelectedNodes,
          toggleBypass: mockToggleBypass,
          nodes: [nonConvertibleNode, ...mockNodes.slice(1)],
          edges: mockEdges,
          workflow: mockWorkflow,
          findNode: mockFindNode
        };
        return selector(state);
      });

      mockedInputToConstantType.mockReturnValue(null);

      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.conditions.canConvertToConstant).toBe(false);
    });
  });

  describe("handleDuplicate", () => {
    it("selects node and duplicates horizontally when node is not selected", () => {
      mockGetSelectedNodes.mockReturnValue([]);

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDuplicate();
      });

      expect(mockSetSelectedNodes).toHaveBeenCalledWith([mockNode]);
      expect(mockDuplicateNode).toHaveBeenCalled();
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("duplicates horizontally when node is already selected", () => {
      mockGetSelectedNodes.mockReturnValue([mockNode]);

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDuplicate();
      });

      expect(mockSetSelectedNodes).not.toHaveBeenCalled();
      expect(mockDuplicateNode).toHaveBeenCalled();
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("does nothing when node is null", () => {
      mockedUseContextMenuStore.mockImplementation((selector) => {
        const state = {
          menuPosition: null,
          closeContextMenu: mockCloseContextMenu,
          nodeId: null
        };
        return selector(state);
      });

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDuplicate();
      });

      expect(mockSetSelectedNodes).not.toHaveBeenCalled();
      expect(mockDuplicateNode).not.toHaveBeenCalled();
      expect(mockCloseContextMenu).not.toHaveBeenCalled();
    });
  });

  describe("handleDuplicateVertical", () => {
    it("selects node and duplicates vertically when node is not selected", () => {
      mockGetSelectedNodes.mockReturnValue([]);

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDuplicateVertical();
      });

      expect(mockSetSelectedNodes).toHaveBeenCalledWith([mockNode]);
      expect(mockDuplicateNodeVertical).toHaveBeenCalled();
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("duplicates vertically when node is already selected", () => {
      mockGetSelectedNodes.mockReturnValue([mockNode]);

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDuplicateVertical();
      });

      expect(mockSetSelectedNodes).not.toHaveBeenCalled();
      expect(mockDuplicateNodeVertical).toHaveBeenCalled();
      expect(mockCloseContextMenu).toHaveBeenCalled();
    });

    it("does nothing when node is null", () => {
      mockedUseContextMenuStore.mockImplementation((selector) => {
        const state = {
          menuPosition: null,
          closeContextMenu: mockCloseContextMenu,
          nodeId: null
        };
        return selector(state);
      });

      const { result } = renderHook(() => useNodeContextMenu());

      act(() => {
        result.current.handlers.handleDuplicateVertical();
      });

      expect(mockSetSelectedNodes).not.toHaveBeenCalled();
      expect(mockDuplicateNodeVertical).not.toHaveBeenCalled();
      expect(mockCloseContextMenu).not.toHaveBeenCalled();
    });
  });

  describe("null nodeId handling", () => {
    it("returns null node when no nodeId is set", () => {
      mockedUseContextMenuStore.mockImplementation((selector) => {
        const state = {
          menuPosition: null,
          closeContextMenu: mockCloseContextMenu,
          nodeId: null
        };
        return selector(state);
      });

      const { result } = renderHook(() => useNodeContextMenu());

      expect(result.current.nodeId).toBeNull();
      expect(result.current.node).toBeNull();
    });
  });
});
