import { describe, expect, it } from "vitest";
import {
  WORKFLOW_OP_NAMES,
  workflowDocumentDeltaSchema,
  workflowOperationSchema,
  type WorkflowOperation
} from "../src/index.js";

const SAMPLE_GRAPH = {
  nodes: [
    {
      id: "n1",
      type: "nodetool.text.Constant",
      data: { value: "hello" },
      ui_properties: { position: { x: 10, y: 20 } }
    }
  ],
  edges: [
    {
      id: "e1",
      source: "n1",
      sourceHandle: "output",
      target: "n2",
      targetHandle: "text"
    }
  ],
  links: [{ id: "l1", source: "n1", target: "n2", label: "ref", kind: "lineage" }]
};

const VALID_OPS: readonly WorkflowOperation[] = [
  { op: "addNode", node: { type: "nodetool.text.Constant", data: { value: "hi" } } },
  { op: "removeNodes", ids: ["n1"], cascadeChildren: false },
  { op: "moveNodes", positions: { n1: { x: 10, y: 20 } }, space: "absolute" },
  { op: "renameNode", id: "n1", title: "Renamed" },
  { op: "setProperty", id: "n1", name: "value", value: "abc", storage: "data" },
  { op: "removeProperty", id: "n1", name: "value", storage: "dynamic_properties" },
  { op: "setNodeField", id: "n1", field: "parent_id", value: null },
  { op: "setDisabled", ids: ["n1"], disabled: true },
  { op: "setComment", id: "c1", value: "# Markdown comment" },
  { op: "setCommentColor", id: "c1", value: "#ffaa00" },
  { op: "setGroupColor", id: "g1", value: null },
  {
    op: "paste",
    fragment: SAMPLE_GRAPH,
    offset: { x: 24, y: 24 },
    nodeIdOverrides: { n1: "n1_copy" },
    edgeIdOverrides: { e1: "e1_copy" },
    linkIdOverrides: { l1: "l1_copy" }
  },
  {
    op: "addEdge",
    edge: {
      source: "n1",
      sourceHandle: "output",
      target: "n2",
      targetHandle: "input"
    }
  },
  { op: "removeEdge", id: "e1" },
  {
    op: "reconnectEdge",
    id: "e1",
    connection: {
      source: "n1",
      sourceHandle: "output",
      target: "n3",
      targetHandle: "input"
    }
  },
  {
    op: "insertReroute",
    id: "e1",
    position: { x: 120, y: 80 },
    rerouteId: "r1",
    upstreamEdgeId: "e_up"
  },
  { op: "addLink", link: { source: "n1", target: "n2", label: null, kind: "lineage" } },
  { op: "linkNodes", ids: ["n1", "n2"], id: "l2", label: "derived", kind: "lineage" },
  { op: "removeLink", id: "l1" },
  {
    op: "groupNodes",
    ids: ["n1", "n2"],
    id: "g1",
    title: "My Group",
    sizes: { n1: { width: 280, height: 120 } }
  },
  { op: "ungroupNodes", ids: ["g1"] },
  { op: "detachNodes", ids: ["n1"] },
  {
    op: "addDynamicInput",
    id: "n1",
    name: "prompt",
    type: { type: "str" },
    value: ""
  },
  { op: "renameDynamicInput", id: "n1", name: "prompt", newName: "prompt2" },
  { op: "removeDynamicInput", id: "n1", name: "prompt2" },
  { op: "setDynamicInputType", id: "n1", name: "prompt", type: { type: "int" } },
  { op: "addDynamicOutput", id: "n1", name: "result", type: { type: "str" } },
  { op: "renameDynamicOutput", id: "n1", name: "result", newName: "out" },
  { op: "removeDynamicOutput", id: "n1", name: "out" },
  { op: "setChildGraph", id: "sub1", graph: SAMPLE_GRAPH },
  { op: "setChildSnapshot", id: "sub1", snapshot: { graph: SAMPLE_GRAPH }, graph: SAMPLE_GRAPH },
  { op: "patchChatData", id: "n1", data: { properties: { text: "hi" }, title: "Chat" } },
  {
    op: "setWorkflowMeta",
    name: "My Workflow",
    description: "desc",
    tags: ["a", "b"],
    settings: { theme: "dark" },
    access: "private"
  },
  { op: "replaceGraph", graph: SAMPLE_GRAPH }
];

describe("workflow document ops protocol schemas", () => {
  it("parses all 34 canonical workflow ops", () => {
    expect(WORKFLOW_OP_NAMES).toHaveLength(34);
    const seen = new Set<string>();
    for (const op of VALID_OPS) {
      const parsed = workflowOperationSchema.parse(op);
      expect(parsed.op).toBe(op.op);
      seen.add(parsed.op);
    }
    expect([...seen].sort()).toEqual([...WORKFLOW_OP_NAMES].sort());
  });

  it("accepts Lexical JSON comment objects and rejects malformed colors/coordinates", () => {
    expect(
      workflowOperationSchema.safeParse({
        op: "setComment",
        id: "c1",
        value: { root: { type: "root", children: [] } }
      }).success
    ).toBe(true);

    expect(
      workflowOperationSchema.safeParse({
        op: "setCommentColor",
        id: "c1",
        value: "red"
      }).success
    ).toBe(false);

    expect(
      workflowOperationSchema.safeParse({
        op: "moveNodes",
        positions: { n1: { x: Number.NaN, y: 0 } }
      }).success
    ).toBe(false);

    expect(
      workflowOperationSchema.safeParse({
        op: "groupNodes",
        ids: ["n1"],
        sizes: { n1: { width: -10, height: 50 } }
      }).success
    ).toBe(false);
  });

  it("preserves unknown fields on nodes and edges via passthrough", () => {
    const parsed = workflowOperationSchema.parse({
      op: "addNode",
      node: {
        id: "n_custom",
        type: "custom.Node",
        custom_vendor_bag: { keep: true }
      }
    });
    expect(parsed.op).toBe("addNode");
    if (parsed.op === "addNode") {
      expect(parsed.node["custom_vendor_bag"]).toEqual({ keep: true });
    }
  });

  it("validates WorkflowDocumentDelta", () => {
    const delta = workflowDocumentDeltaSchema.parse({
      kind: "workflow",
      nodes: { removed: ["n2"], upserted: [{ id: "n1", type: "t" }] },
      edges: { removed: ["e1"], upserted: [] },
      links: { removed: [], upserted: [] },
      meta: { set: { name: "Updated" }, unset: ["description"] }
    });
    expect(delta.kind).toBe("workflow");
  });
});
