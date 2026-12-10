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

  it("leaves a type the Python bridge serves to the bridge", async () => {
    const registry = buildTestRegistry();
    // Every other bridge call (job lifecycle, close) is a no-op here.
    const bridge = new Proxy(
      { hasNodeType: (type: string) => type === "test.python.Served" },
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
      params: { a: 1 }
    });
    session.cancel("test");
    await session.result;
  });
});
