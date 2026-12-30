/**
 * SketchNode layer-input resolution via generations.
 *
 * A `layer_in_<name>` edge feeds the layer from the SOURCE node's current
 * generation. This test mocks `useNodeGenerations` so the source resolves to a
 * generation whose output is an image, and asserts the editor loads that image
 * URI into the exposed input layer (proving the node reads the generation
 * accessor, not the legacy across-runs result resolver).
 */
import React from "react";
import { asMock, stub } from "../../../../test-utils/doubles";
import { render, waitFor } from "@testing-library/react";

// ─── Heavy children / chrome → inert stubs ──────────────────────────────────
jest.mock("../../NodeHeader", () => ({
  NodeHeader: () => <div data-testid="node-header" />
}));
jest.mock("../../EditableTitle", () =>
  jest.requireActual("../../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../NodeToolButtons", () =>
  jest.requireActual("../../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../NodeOutput", () => ({
  __esModule: true,
  default: () => <div data-testid="node-output" />
}));
jest.mock("../../NodeResizeHandle", () =>
  jest.requireActual("../../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../NodeResizer", () =>
  jest.requireActual("../../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../../../HandleTooltip", () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}));
jest.mock("@xyflow/react", () => ({
  __esModule: true,
  Handle: () => <div data-testid="handle" />,
  NodeToolbar: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" }
}));
jest.mock("react-router-dom", () => ({
  useNavigate: () => jest.fn()
}));
jest.mock("@mui/material/styles", () => ({
  ...jest.requireActual("@mui/material/styles"),
  useTheme: () => ({
    spacing: (n: number) => `${n * 8}px`,
    rounded: {
      xs: "2px",
      sm: "4px",
      md: "6px",
      lg: "8px",
      xl: "12px",
      xxl: "16px",
      pill: "9999px",
      circle: "50%",
      dialog: "20px",
      node: "8px",
      buttonSmall: "4px",
      buttonLarge: "6px"
    },
    vars: {
      palette: {
        grey: { 0: "#fff", 100: "#eee", 400: "#aaa", 500: "#888", 900: "#000" },
        primary: { main: "#08f" },
        secondary: { main: "#80f" },
        success: { main: "#0f0" },
        warning: { main: "#fa0" },
        error: { main: "#f00" },
        info: { main: "#0ff" },
        text: { primary: "#fff", secondary: "#999", disabled: "#666" },
        c_node_bg: "#111",
        glass: { blur: "blur(8px)" }
      }
    }
  })
}));

// ─── Hooks / stores ─────────────────────────────────────────────────────────
jest.mock("../../../../contexts/NodeContext", () => ({
  useNodes: jest.fn()
}));
jest.mock("../../../../hooks/nodes/useSyncEdgeSelection", () => ({
  useSyncEdgeSelection: jest.fn()
}));
jest.mock("../../../../hooks/nodes/useSelect", () => ({
  __esModule: true,
  default: () => ({ activeSelect: null })
}));
jest.mock("../../../../hooks/useDelayedVisibility", () => ({
  useDelayedVisibility: () => false
}));
jest.mock("../../../../stores/NodeFocusStore", () => ({
  useNodeFocusStore: <T,>(selector: (s: { focusedNodeId: string | null }) => T) =>
    selector({ focusedNodeId: null })
}));
jest.mock("../../../../stores/SettingsStore", () => ({
  useSettingsStore: <T,>(
    selector: (s: { settings: { imageEditorOpenMode: string } }) => T
  ) => selector({ settings: { imageEditorOpenMode: "modal" } })
}));

// ─── Sketch module: real-enough doc helpers, spy loader, inert render utils ──
const loadImageWithDimensions = jest.fn(() =>
  Promise.resolve({ data: "layer-data", naturalWidth: 10, naturalHeight: 10 })
);

const INPUT_LAYER = {
  id: "layer-1",
  name: "Input",
  exposedAsInput: true,
  exposedAsOutput: false,
  locked: false,
  data: null,
  contentBounds: null
};

const baseDoc = {
  layers: [INPUT_LAYER],
  activeLayerId: "layer-1",
  canvas: { width: 100, height: 100 },
  metadata: { updatedAt: "2026-01-01T00:00:00Z" }
};

jest.mock("../../../../editor_host/sketch/components", () => ({
  __esModule: true,
  SketchModal: () => <div data-testid="sketch-modal" />,
  useSketchStore: { getState: () => ({ setDocument: jest.fn(), document: baseDoc }) },
  createDefaultDocument: () => baseDoc,
  createDefaultLayer: (name: string) => ({ ...INPUT_LAYER, name }),
  deserializeDocument: () => baseDoc,
  serializeDocument: () => "serialized",
  flattenDocument: () => Promise.reject(new Error("no preview in test")),
  exportMask: () => Promise.resolve(null),
  exportLayer: () => Promise.resolve(null),
  canvasToDataUrl: () => "data:image/png;base64,x",
  loadImageWithDimensions
}));
jest.mock("../../../../editor_host/sketch/stores/SketchInstance", () => ({
  SketchProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}));

import SketchNode from "../SketchNode";
import { useNodes } from "../../../../contexts/NodeContext";
import useResultsStore from "../../../../stores/ResultsStore";
import { useWorkflowAssetStore } from "../../../../stores/WorkflowAssetStore";

const mockUseNodes = asMock(useNodes);

const WORKFLOW_ID = "wf-1";
const SOURCE_ID = "src-node";
const LAYER_INPUT_HANDLE = "layer_in_Input";

const edge = {
  id: "e1",
  source: SOURCE_ID,
  sourceHandle: "image",
  target: "sketch-1",
  targetHandle: LAYER_INPUT_HANDLE
};

const sourceNode = { id: SOURCE_ID, type: "nodetool.image.Scale", data: {} };

const seedSourceGeneration = (uri: string) => {
  useResultsStore.getState().upsertLiveGeneration(WORKFLOW_ID, SOURCE_ID, "j1", {
    createdAt: 1,
    status: "completed",
    outputs: { image: { type: "image", uri } }
  });
};

describe("SketchNode layer inputs via generations", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useResultsStore.setState({ liveGenerations: {} } as never);
    useWorkflowAssetStore.setState({ assetsByWorkflow: {} } as never);
    loadImageWithDimensions.mockImplementation(() =>
      Promise.resolve({ data: "layer-data", naturalWidth: 10, naturalHeight: 10 })
    );

    mockUseNodes.mockImplementation(
      <T,>(
        selector: (s: {
          edges: (typeof edge)[];
          updateNodeProperties: jest.Mock;
          updateNodeData: jest.Mock;
          updateEdgeHandle: jest.Mock;
          updateEdge: jest.Mock;
          deleteEdges: jest.Mock;
          findNode: (id: string) => typeof sourceNode | undefined;
          getSelectedNodeCount: () => number;
        }) => T
      ) =>
      selector({
        edges: [edge],
        updateNodeProperties: jest.fn(),
        updateNodeData: jest.fn(),
        updateEdgeHandle: jest.fn(),
        updateEdge: jest.fn(),
        deleteEdges: jest.fn(),
        findNode: (id: string) => (id === SOURCE_ID ? sourceNode : undefined),
        getSelectedNodeCount: () => 0
      })
    );
  });

  const props = stub<React.ComponentProps<typeof SketchNode>>({
    id: "sketch-1",
    type: "nodetool.constant.Sketch",
    selected: false,
    dragging: false,
    data: {
      properties: { sketch_data: "serialized" },
      dynamic_properties: {},
      dynamic_inputs: {},
      dynamic_outputs: {},
      workflow_id: WORKFLOW_ID
    }
  });

  it("loads the source's current-generation image into the exposed input layer", async () => {
    seedSourceGeneration("http://x/from-generation.png");
    render(<SketchNode {...props} />);

    await waitFor(() => {
      expect(loadImageWithDimensions).toHaveBeenCalledWith(
        "http://x/from-generation.png"
      );
    });
  });

  it("does not load any layer image when the source has no generation", () => {
    render(<SketchNode {...props} />);
    expect(loadImageWithDimensions).not.toHaveBeenCalled();
  });
});
