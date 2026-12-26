/**
 * `Graph.loadFromDict` drops a node whose type nothing resolves, with its
 * edges. `nodetool workflows run` then reported a graph with a typo or a
 * node from another host as completed, with that node never run and its
 * outputs empty. `ExecutionSession.create` refuses such a graph.
 */
import { describe, expect, it } from "vitest";
import { createGraphNodeTypeResolver } from "@nodetool-ai/node-sdk";
import type { PythonBridgeBase } from "@nodetool-ai/runtime";
import { ExecutionSession } from "../src/index.js";
import { buildTestRegistry } from "./fixtures.js";

const NO_BRIDGE = async () => null;

function graphWith(type: string) {
  return {
    nodes: [
      { id: "a", type: "nodetool.input.Value", name: "a", properties: {} },
      { id: "missing", type, name: "missing", properties: {} }
    ],
    edges: [
      {
        source: "a",
        sourceHandle: "output",
        target: "missing",
        targetHandle: "value"
      }
    ]
  };
}

describe("ExecutionSession — node types nothing resolves", () => {
  it("refuses the graph instead of dropping the node", async () => {
    const registry = buildTestRegistry();
    await expect(
      ExecutionSession.create({
        graph: graphWith("test.execution.DoesNotExist"),
        registry,
        resolveNodeType: createGraphNodeTypeResolver(registry).resolveNodeType,
        bridgeFactory: NO_BRIDGE
      })
    ).rejects.toThrow("Unknown node type: test.execution.DoesNotExist");
  });

  it("keeps and executes a Python bridge node and its edges when resolveNodeType is provided", async () => {
    const registry = buildTestRegistry();
    const executed: Array<{ nodeType: string; inputs: Record<string, unknown> }> = [];
    const bridge = new Proxy(
      {
        isConnected: true,
        hasNodeType: (type: string) => type === "test.python.Served",
        getNodeMetadata: () => [
          {
            node_type: "test.python.Served",
            title: "Served",
            description: "Python node served by bridge",
            properties: [{ name: "value", type: { type: "int" } }],
            outputs: [{ name: "output", type: { type: "int" } }],
            required_settings: []
          }
        ],
        execute: async (
          nodeType: string,
          inputs: Record<string, unknown>
        ) => {
          executed.push({ nodeType, inputs });
          return { outputs: { output: Number(inputs["value"]) * 2 }, blobs: {} };
        }
      },
      {
        get: (target, key) =>
          key in target
            ? Reflect.get(target, key)
            : key === "then"
              ? undefined
              : () => undefined
      }
    ) as unknown as PythonBridgeBase;

    const session = await ExecutionSession.create({
      graph: graphWith("test.python.Served"),
      registry,
      resolveNodeType: createGraphNodeTypeResolver(registry).resolveNodeType,
      bridgeFactory: async () => bridge,
      params: { a: 21 }
    });

    expect(session.graph.nodes.map((node) => node.id)).toEqual(["a", "missing"]);
    expect(session.graph.edges).toHaveLength(1);
    expect(session.graph.edges[0]).toMatchObject({
      source: "a",
      target: "missing",
      targetHandle: "value"
    });
    const pyNode = session.graph.nodes.find((node) => node.id === "missing");
    expect(pyNode?.propertyTypes).toMatchObject({ value: "int" });
    expect(pyNode?.outputs).toMatchObject({ output: "int" });

    const result = await session.result;
    expect(result.status).toBe("completed");
    expect(executed).toEqual([
      { nodeType: "test.python.Served", inputs: { value: 21 } }
    ]);
  });
});
