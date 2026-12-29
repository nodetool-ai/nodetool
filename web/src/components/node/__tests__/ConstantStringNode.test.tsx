import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import type { Node, NodeProps } from "@xyflow/react";
import mockTheme from "../../../__mocks__/themeMock";
import { makeNodeStore, nodeStoreRenderers } from "../../../test-utils/nodeStore";
import type { NodeData } from "../../../stores/NodeData";
import useMetadataStore from "../../../stores/MetadataStore";
import ConstantStringNode from "../ConstantStringNode";

jest.mock("@xyflow/react", () => ({
  Handle: () => null,
  Position: { Left: "left", Right: "right" }
}));
jest.mock("../NodeHeader", () => ({
  NODE_HEADER_MIN_HEIGHT: 32,
  NodeHeader: () => <div data-testid="node-header" />
}));
jest.mock("../NodeOutputs", () => ({
  NodeOutputs: () => null
}));
jest.mock("../NodeResizeHandle", () => ({
  __esModule: true,
  default: () => null
}));
jest.mock("../../HandleTooltip", () => ({
  __esModule: true,
  default: ({ children }: { children?: React.ReactNode }) => <>{children}</>
}));
jest.mock("../../properties/TextEditorModal", () => ({
  __esModule: true,
  default: ({
    value,
    onChange,
    onClose
  }: {
    value: string;
    onChange: (next: string) => void;
    onClose: () => void;
  }) => (
    <div>
      <textarea
        data-testid="expanded-editor"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button type="button" onClick={onClose}>
        Close modal
      </button>
    </div>
  )
}));

const NODE_TYPE = "nodetool.constant.String";

const makeProps = (value: string, id = "str-1"): NodeProps<Node<NodeData>> =>
  ({
    id,
    type: NODE_TYPE,
    data: {
      properties: { value },
      workflow_id: "wf-1",
      selectable: true,
      dynamic_properties: {}
    },
    selected: false,
    dragging: false,
    zIndex: 0,
    isConnectable: true,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    draggable: true,
    selectable: true,
    deletable: true
  }) as unknown as NodeProps<Node<NodeData>>;

const STRING_METADATA = {
  title: "String",
  node_type: NODE_TYPE,
  properties: [
    {
      name: "value",
      type: { type: "string", type_args: [], optional: false }
    }
  ],
  outputs: [
    {
      name: "output",
      type: { type: "string", type_args: [], optional: false }
    }
  ]
} as unknown as ReturnType<
  ReturnType<typeof useMetadataStore.getState>["getMetadata"]
>;

describe("ConstantStringNode (ASTRA-WEB-UI-11)", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    useMetadataStore.setState({
      getMetadata: () => STRING_METADATA
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("flushes pending text updates on blur before the 300ms debounce expires", () => {
    const updateNodeData = jest.fn();
    const props = makeProps("initial");
    const store = makeNodeStore({
      nodes: [{ id: props.id, type: NODE_TYPE, position: { x: 0, y: 0 }, data: props.data }],
      edges: [],
      findNode: (id: string) =>
        id === props.id
          ? { id: props.id, type: NODE_TYPE, position: { x: 0, y: 0 }, data: props.data }
          : undefined,
      updateNodeData,
      updateNode: jest.fn()
    });
    const { render } = nodeStoreRenderers(store);

    render(
      <ThemeProvider theme={mockTheme}>
        <ConstantStringNode {...props} />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: /edit string value/i }));
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "updated on blur" } });
    expect(updateNodeData).not.toHaveBeenCalled();

    fireEvent.blur(textarea);
    expect(updateNodeData).toHaveBeenCalledTimes(1);
    expect(updateNodeData).toHaveBeenCalledWith(
      "str-1",
      expect.objectContaining({
        properties: expect.objectContaining({ value: "updated on blur" })
      })
    );
  });

  it("flushes pending text updates on unmount when the node still exists in the workflow", () => {
    const updateNodeData = jest.fn();
    const props = makeProps("initial");
    const store = makeNodeStore({
      nodes: [{ id: props.id, type: NODE_TYPE, position: { x: 0, y: 0 }, data: props.data }],
      edges: [],
      findNode: (id: string) =>
        id === props.id
          ? { id: props.id, type: NODE_TYPE, position: { x: 0, y: 0 }, data: props.data }
          : undefined,
      updateNodeData,
      updateNode: jest.fn()
    });
    const { render } = nodeStoreRenderers(store);

    const { unmount } = render(
      <ThemeProvider theme={mockTheme}>
        <ConstantStringNode {...props} />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: /edit string value/i }));
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "saved on unmount" } });
    expect(updateNodeData).not.toHaveBeenCalled();

    unmount();
    expect(updateNodeData).toHaveBeenCalledTimes(1);
    expect(updateNodeData).toHaveBeenCalledWith(
      "str-1",
      expect.objectContaining({
        properties: expect.objectContaining({ value: "saved on unmount" })
      })
    );
  });

  it("cancels pending text updates on unmount when the node has been deleted", () => {
    const updateNodeData = jest.fn();
    const props = makeProps("initial");
    let exists = true;
    const store = makeNodeStore({
      nodes: [{ id: props.id, type: NODE_TYPE, position: { x: 0, y: 0 }, data: props.data }],
      edges: [],
      findNode: (id: string) =>
        exists && id === props.id
          ? { id: props.id, type: NODE_TYPE, position: { x: 0, y: 0 }, data: props.data }
          : undefined,
      updateNodeData,
      updateNode: jest.fn()
    });
    const { render } = nodeStoreRenderers(store);

    const { unmount } = render(
      <ThemeProvider theme={mockTheme}>
        <ConstantStringNode {...props} />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: /edit string value/i }));
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "should not save" } });

    exists = false;
    unmount();
    jest.advanceTimersByTime(500);
    expect(updateNodeData).not.toHaveBeenCalled();
  });

  it("flushes pending text updates immediately on Cmd/Ctrl+S while typing", () => {
    const updateNodeData = jest.fn();
    const props = makeProps("initial");
    const store = makeNodeStore({
      nodes: [{ id: props.id, type: NODE_TYPE, position: { x: 0, y: 0 }, data: props.data }],
      edges: [],
      findNode: (id: string) =>
        id === props.id
          ? { id: props.id, type: NODE_TYPE, position: { x: 0, y: 0 }, data: props.data }
          : undefined,
      updateNodeData,
      updateNode: jest.fn()
    });
    const { render } = nodeStoreRenderers(store);

    render(
      <ThemeProvider theme={mockTheme}>
        <ConstantStringNode {...props} />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: /edit string value/i }));
    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "saved before workflow save" } });
    fireEvent.keyDown(textarea, { key: "s", ctrlKey: true });

    expect(updateNodeData).toHaveBeenCalledTimes(1);
    expect(updateNodeData).toHaveBeenCalledWith(
      "str-1",
      expect.objectContaining({
        properties: expect.objectContaining({ value: "saved before workflow save" })
      })
    );
  });
});
