import { expect, it } from "vitest";
import { ALL_BROWSER_NODES } from "@nodetool-ai/base-nodes/platforms/browser";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { validateGraph } from "@nodetool-ai/node-sdk";
import { nodeTypeContractSchema, type Edge } from "@nodetool-ai/protocol";
import { createBrowserRegistry, runBrowserWorkflow } from "../src/browser.js";

interface WorkflowDocument {
  graph: {
    nodes: { id: string; type: string; data: Record<string, unknown> }[];
    edges: Edge[];
  };
}

it("edits a graph using browser metadata and observes a local run without web stores", async () => {
  const registry = createBrowserRegistry(ALL_BROWSER_NODES);
  const type = "nodetool.constant.String";
  const nodeTypeContracts = {
    [type]: nodeTypeContractSchema.parse(registry.getMetadata(type))
  };
  const id = "3".repeat(32);
  const host = createMemoryHost({
    documents: [
      {
        kind: "workflow",
        id,
        document: {
          id,
          name: "Local workflow",
          graph: { nodes: [], edges: [] }
        }
      }
    ]
  });
  const ref = { kind: "workflow" as const, id, userId: host.userId };
  const snapshot = () => host.documents.getSnapshot<WorkflowDocument>(ref);
  try {
    await host.documents.applyBatch({
      ...ref,
      nodeTypeContracts,
      ops: [
        { op: "addNode", node: { id: "in", type, data: { value: "signal" } } },
        { op: "addNode", node: { id: "out", type } }
      ],
      expectedRevision: 0,
      mutationId: "4".repeat(32)
    });
    const edge = {
      id: "link",
      source: "in",
      sourceHandle: "output",
      target: "out",
      targetHandle: "value"
    };
    await expect(
      host.documents.applyOp({
        ...ref,
        nodeTypeContracts,
        op: { op: "addEdge", edge: { ...edge, targetHandle: "absent" } },
        expectedRevision: 1,
        mutationId: "5".repeat(32)
      })
    ).rejects.toThrow("Unknown target input port");
    const afterRejection = await snapshot();
    expect(afterRejection.revision).toBe(1);
    expect(afterRejection.document.graph.nodes[1]?.data.value).toBe("");

    await host.documents.applyOp({
      ...ref,
      nodeTypeContracts,
      op: { op: "addEdge", edge },
      expectedRevision: 1,
      mutationId: "6".repeat(32)
    });
    await host.documents.undo({
      ...ref,
      expectedRevision: 2,
      mutationId: "7".repeat(32)
    });
    expect((await snapshot()).document.graph.edges).toEqual([]);
    await host.documents.redo({
      ...ref,
      expectedRevision: 3,
      mutationId: "8".repeat(32)
    });
    const { graph } = (await snapshot()).document;
    expect(validateGraph(graph, registry)).toMatchObject({
      ok: true,
      nodeCount: 2,
      edgeCount: 1
    });
    const jobId = "9".repeat(32);
    const run = runBrowserWorkflow({
      registry,
      workflowId: id,
      jobId,
      graph: {
        nodes: graph.nodes.map(({ id, type, data }) => ({
          id,
          type,
          name: id,
          properties: data
        })),
        edges: graph.edges
      }
    });
    const observed = [];
    for (;;) {
      const step = await run.next();
      if (step.done) {
        expect(step.value.status).toBe("completed");
        expect(step.value.outputs.out).toEqual(["signal"]);
        break;
      }
      expect(step.value).toMatchObject({ workflow_id: id, job_id: jobId });
      observed.push(step.value);
    }
    expect(observed).toContainEqual(
      expect.objectContaining({
        type: "node_update",
        node_id: "out",
        status: "completed"
      })
    );
    expect(observed).toContainEqual(
      expect.objectContaining({
        type: "job_update",
        status: "completed"
      })
    );
  } finally {
    host.dispose();
  }
});
