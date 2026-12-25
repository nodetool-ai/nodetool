import type { Edge, Node } from "@xyflow/react";
import { createReadOnlyNodeStore } from "../readOnlyNodeStore";
import type { NodeData } from "../NodeData";
import type { Workflow } from "../ApiTypes";

const node = (id: string): Node<NodeData> =>
  ({
    id,
    type: "nodetool.test.Node",
    position: { x: 0, y: 0 },
    data: { properties: {}, selectable: true, dynamic_properties: {} }
  }) as unknown as Node<NodeData>;

describe("createReadOnlyNodeStore", () => {
  const nodes = [node("a"), node("b")];
  const edges = [{ id: "e1", source: "a", target: "b" }] as Edge[];
  const workflow = { id: "wf", name: "wf" } as unknown as Workflow;

  it("exposes the fixed graph and workflow", () => {
    const state = createReadOnlyNodeStore(nodes, edges, workflow).getState();
    expect(state.nodes).toBe(nodes);
    expect(state.edges).toBe(edges);
    expect(state.workflow).toBe(workflow);
    expect(state.viewport).toBeNull();
    expect(state.shouldFitToScreen).toBe(false);
  });

  it("finds nodes by id and returns undefined for unknown ids", () => {
    const state = createReadOnlyNodeStore(nodes, edges, workflow).getState();
    expect(state.findNode("b")).toBe(nodes[1]);
    expect(state.findNode("missing")).toBeUndefined();
  });

  it("reports no selection and leaves state untouched when mutators are called", () => {
    const store = createReadOnlyNodeStore(nodes, edges, workflow);
    const state = store.getState();
    expect(state.getSelectedNodeCount()).toBe(0);
    state.updateNode("a", {} as never);
    state.updateNodeData("a", {} as never);
    state.deleteEdge("e1");
    state.onNodesChange([]);
    state.onEdgesChange([]);
    state.setShouldFitToScreen(true);
    const after = store.getState();
    expect(after.nodes).toBe(nodes);
    expect(after.edges).toBe(edges);
    expect(after.shouldFitToScreen).toBe(false);
  });
});
