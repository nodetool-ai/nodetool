jest.mock("../../../components/node_types/PlaceholderNode", () => () => null);

import type { Edge, Node } from "@xyflow/react";
import type { GraphLink } from "@nodetool-ai/protocol";
import { createNodeStore } from "../../../stores/NodeStore";
import type { NodeData } from "../../../stores/NodeData";
import useErrorStore from "../../../stores/ErrorStore";
import useResultsStore from "../../../stores/ResultsStore";
import { insertGraphFragment } from "../insertGraphFragment";

const makeNode = (
  id: string,
  x: number,
  y: number,
  overrides: Partial<Node<NodeData>> = {}
): Node<NodeData> => ({
  id,
  type: "test",
  position: { x, y },
  data: {
    properties: {},
    dynamic_properties: {},
    selectable: true,
    workflow_id: "source-workflow"
  },
  ...overrides
});

const makeEdge = (id: string, source: string, target: string): Edge => ({
  id,
  source,
  target,
  sourceHandle: "out",
  targetHandle: "in"
});

describe("insertGraphFragment", () => {
  const originalError = useErrorStore.getState();
  const originalResults = useResultsStore.getState();
  let store: ReturnType<typeof createNodeStore>;

  beforeEach(() => {
    useErrorStore.setState({ ...originalError, clearErrors: jest.fn() }, true);
    useResultsStore.setState(
      { ...originalResults, clearResults: jest.fn() },
      true
    );
    store = createNodeStore();
  });

  afterEach(() => {
    useErrorStore.setState(originalError, true);
    useResultsStore.setState(originalResults, true);
  });

  it("leaves the graph untouched for an empty fragment", () => {
    insertGraphFragment(store, { nodes: [], edges: [] }, { x: 5, y: 5 });
    expect(store.getState().nodes).toHaveLength(0);
    expect(store.temporal.getState().pastStates).toHaveLength(0);
  });

  it("places the first node at the target and keeps relative offsets", () => {
    insertGraphFragment(
      store,
      { nodes: [makeNode("a", 100, 200), makeNode("b", 160, 230)], edges: [] },
      { x: 10, y: 20 }
    );
    const { nodes } = store.getState();
    expect(nodes).toHaveLength(2);
    expect(nodes[0].position).toEqual({ x: 10, y: 20 });
    expect(nodes[1].position).toEqual({ x: 70, y: 50 });
  });

  it("assigns fresh ids and rewires edges between copied nodes only", () => {
    insertGraphFragment(
      store,
      {
        nodes: [makeNode("a", 0, 0), makeNode("b", 50, 0)],
        edges: [makeEdge("e1", "a", "b"), makeEdge("e2", "a", "outside")]
      },
      { x: 0, y: 0 }
    );
    const { nodes, edges } = store.getState();
    const ids = nodes.map((n) => n.id);
    expect(ids).not.toContain("a");
    expect(new Set(ids).size).toBe(2);
    expect(edges).toHaveLength(1);
    expect(edges[0].id).not.toBe("e1");
    expect(edges[0].source).toBe(ids[0]);
    expect(edges[0].target).toBe(ids[1]);
    expect(edges[0].sourceHandle).toBe("out");
  });

  it("stamps the destination workflow id and shifts positionAbsolute", () => {
    const node = makeNode("a", 100, 100);
    node.data.positionAbsolute = { x: 300, y: 400 };
    insertGraphFragment(store, { nodes: [node], edges: [] }, { x: 0, y: 0 });
    const [copy] = store.getState().nodes;
    expect(copy.data.workflow_id).toBe(store.getState().workflow.id);
    expect(copy.data.positionAbsolute).toEqual({ x: 200, y: 300 });
  });

  it("anchors on a top-level node and keeps group children relative", () => {
    const child = makeNode("child", 10, 20, { parentId: "group" });
    const group = makeNode("group", 500, 300);
    insertGraphFragment(
      store,
      { nodes: [child, group], edges: [] },
      { x: 0, y: 0 }
    );
    const { nodes } = store.getState();
    const newGroup = nodes.find((n) => !n.parentId)!;
    const newChild = nodes.find((n) => n.parentId)!;
    expect(newGroup.position).toEqual({ x: 0, y: 0 });
    expect(newChild.parentId).toBe(newGroup.id);
    expect(newChild.position).toEqual({ x: 10, y: 20 });
  });

  it("drops the parent reference when the parent was not copied", () => {
    const child = makeNode("child", 10, 20, { parentId: "elsewhere" });
    insertGraphFragment(store, { nodes: [child], edges: [] }, { x: 100, y: 100 });
    const [copy] = store.getState().nodes;
    expect(copy.parentId).toBeUndefined();
    expect(copy.position).toEqual({ x: 100, y: 100 });
  });

  it("selects the copies and deselects existing nodes and edges", () => {
    const existing = makeNode("old-1", 0, 0, { selected: true });
    const existingEdge = { ...makeEdge("old-e", "old-1", "old-2"), selected: true };
    store.getState().setNodes([existing, makeNode("old-2", 10, 0)]);
    store.getState().setEdges([existingEdge]);
    insertGraphFragment(
      store,
      { nodes: [makeNode("a", 0, 0)], edges: [] },
      { x: 0, y: 0 }
    );
    const { nodes, edges } = store.getState();
    expect(nodes.filter((n) => n.selected).map((n) => n.id)).toHaveLength(1);
    expect(nodes.find((n) => n.id === "old-1")?.selected).toBe(false);
    expect(edges.find((e) => e.id === "old-e")?.selected).toBe(false);
  });

  it("copies lineage links between copied nodes with new ids", () => {
    const keep: GraphLink = {
      id: "k".repeat(32),
      source: "a",
      target: "b",
      label: null,
      kind: null
    };
    const drop: GraphLink = { ...keep, id: "d".repeat(32), target: "gone" };
    insertGraphFragment(
      store,
      {
        nodes: [makeNode("a", 0, 0), makeNode("b", 10, 0)],
        edges: [],
        links: [keep, drop]
      },
      { x: 0, y: 0 }
    );
    const { nodes, links } = store.getState();
    expect(links).toHaveLength(1);
    expect(links[0].id).toMatch(/^[0-9a-f]{32}$/);
    expect(links[0].id).not.toBe(keep.id);
    expect(links[0].source).toBe(nodes[0].id);
    expect(links[0].target).toBe(nodes[1].id);
  });

  it("is a single undo step", () => {
    insertGraphFragment(
      store,
      {
        nodes: [makeNode("a", 0, 0), makeNode("b", 10, 0)],
        edges: [makeEdge("e1", "a", "b")]
      },
      { x: 0, y: 0 }
    );
    expect(store.getState().nodes).toHaveLength(2);
    store.temporal.getState().undo();
    expect(store.getState().nodes).toHaveLength(0);
    expect(store.getState().edges).toHaveLength(0);
  });
});
