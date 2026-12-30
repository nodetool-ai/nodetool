import React from "react";
import { render } from "@testing-library/react";
import type { Graph } from "../../../stores/ApiTypes";

const reactFlowProps: Array<Record<string, unknown>> = [];
const backgroundProps: Array<Record<string, unknown>> = [];
jest.mock("@xyflow/react", () => ({
  ReactFlow: (props: Record<string, unknown> & { children?: React.ReactNode }) => {
    reactFlowProps.push(props);
    return <div data-testid="react-flow">{props.children}</div>;
  },
  ReactFlowProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  Background: (props: Record<string, unknown>) => {
    backgroundProps.push(props);
    return null;
  },
  BackgroundVariant: { Cross: "cross" },
  useReactFlow: () => ({ fitView: jest.fn() }),
  useNodesInitialized: () => false
}));

import WorkflowGraphPreview from "../WorkflowGraphPreview";

const graph: Graph = {
  nodes: [
    {
      id: "out",
      type: "nodetool.output.Output",
      data: {},
      ui_properties: { position: { x: 0, y: 0 } }
    }
  ],
  edges: []
} as unknown as Graph;

const renderPreview = () =>
  render(<WorkflowGraphPreview graph={graph} workflowId="wf" />);

describe("WorkflowGraphPreview", () => {
  beforeEach(() => {
    reactFlowProps.length = 0;
    backgroundProps.length = 0;
    document.documentElement.classList.remove("dark");
  });

  // An example opens in this read-only view. Without a color mode ReactFlow
  // falls back to its light defaults, so dark mode showed white nodes.
  it("follows dark mode like the editor canvas", () => {
    document.documentElement.classList.add("dark");
    const { unmount } = renderPreview();
    expect(reactFlowProps.at(-1)?.colorMode).toBe("dark");
    unmount();
  });

  it("follows light mode like the editor canvas", () => {
    renderPreview();
    expect(reactFlowProps.at(-1)?.colorMode).toBe("light");
  });

  it("draws the editor's grid and canvas colors", () => {
    renderPreview();
    const background = backgroundProps.at(-1);
    expect(background?.gap).toBe(25);
    expect(background?.color).toBe(
      "var(--palette-c_editor_grid_color, var(--nt-color-divider))"
    );
    expect(background?.style).toEqual({
      backgroundColor: "var(--palette-c_editor_bg_color, var(--nt-color-bg))"
    });
  });
});
