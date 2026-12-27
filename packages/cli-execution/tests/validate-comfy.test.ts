import { describe, expect, it } from "vitest";
import { COMFY_CLOUD_GRAPH_NODE_TYPE } from "@nodetool-ai/protocol";
import { runValidate } from "../src/validate/index.js";

// Comfy node classes are supplied by the remote catalog. Only their runner
// belongs to the local execution registry.
const registry = {
  has: (type: string) => type === COMFY_CLOUD_GRAPH_NODE_TYPE || type === "nodetool.input.StringInput",
  getMetadata: () => undefined,
  validateNode: () => []
};

describe("native Comfy workflow validation", () => {
  it("validates the same collapsed graph that the execution host runs", async () => {
    const { report } = await runValidate("workflow-id", {
      registry,
      loadFromDb: async () => ({ graph: {
        nodes: [
          { id: "load", type: "comfy.CheckpointLoaderSimple", data: { ckpt_name: "model.safetensors" } },
          { id: "encode", type: "comfy.CLIPTextEncode", data: { text: "A lighthouse" } }
        ],
        edges: [{ id: "clip", source: "load", sourceHandle: "CLIP", target: "encode", targetHandle: "clip" }]
      } })
    });
    expect(report.ok).toBe(true);
    expect(report.nodeCount).toBe(2);
    expect(report.issues).toEqual([]);
  });

  it("still rejects dangling links inside the authored Comfy graph", async () => {
    const { report } = await runValidate("workflow-id", {
      registry,
      loadFromDb: async () => ({ graph: {
        nodes: [{ id: "load", type: "comfy.CheckpointLoaderSimple" }],
        edges: [{ id: "broken", source: "load", sourceHandle: "CLIP", target: "missing", targetHandle: "clip" }]
      } })
    });
    expect(report.ok).toBe(false);
    expect(report.issues).toContainEqual(expect.objectContaining({ code: "dangling_edge" }));
    expect(report.issues.some((issue) => issue.code === "unknown_node")).toBe(false);
  });

  it("reports boundary node and edge issues once instead of double-counting them", async () => {
    const boundaryRegistry = {
      has: (type: string) =>
        type === COMFY_CLOUD_GRAPH_NODE_TYPE ||
        type === "nodetool.input.StringInput" ||
        type === "nodetool.output.ImageOutput",
      getMetadata: (type: string) => {
        if (type === "nodetool.input.StringInput") {
          return {
            node_type: type,
            title: "String Input",
            description: "",
            namespace: "nodetool.input",
            properties: [{ name: "name", type: { type: "str" }, default: "" }],
            outputs: [{ name: "output", type: { type: "str" } }]
          };
        }
        if (type === "nodetool.output.ImageOutput") {
          return {
            node_type: type,
            title: "Image Output",
            description: "",
            namespace: "nodetool.output",
            properties: [{ name: "value", type: { type: "image" } }],
            outputs: []
          };
        }
        return undefined;
      },
      validateNode: (descriptor: { id: string; type: string; properties?: Record<string, unknown> }) => {
        if (descriptor.type === "nodetool.input.StringInput" && descriptor.properties?.name === "") {
          return [{ property: "name", message: "Input name must not be empty" }];
        }
        return [];
      }
    };

    const { report } = await runValidate("workflow-id", {
      registry: boundaryRegistry,
      loadFromDb: async () => ({
        graph: {
          nodes: [
            { id: "in1", type: "nodetool.input.StringInput", data: { name: "" } },
            { id: "encode", type: "comfy.CLIPTextEncode", data: { text: "A lighthouse" } },
            { id: "out1", type: "nodetool.output.ImageOutput", data: {} }
          ],
          edges: [
            { id: "e_bad_handle", source: "in1", sourceHandle: "missing_port", target: "encode", targetHandle: "text" },
            { id: "e_out", source: "encode", sourceHandle: "IMAGE", target: "out1", targetHandle: "value" }
          ]
        }
      })
    });

    expect(report.ok).toBe(false);
    const propertyIssues = report.issues.filter((i) => i.code === "property");
    const handleIssues = report.issues.filter((i) => i.code === "unknown_handle");
    expect(propertyIssues).toHaveLength(1);
    expect(handleIssues).toHaveLength(1);
    expect(report.counts.errors).toBe(2);
    expect(report.counts.warnings).toBe(0);
  });

  it("preserves multiple distinct authored issues while still including runner-only issues", async () => {
    const missingRunnerRegistry = {
      has: (type: string) => type === "nodetool.input.StringInput",
      getMetadata: () => undefined,
      validateNode: () => []
    };

    const { report } = await runValidate("workflow-id", {
      registry: missingRunnerRegistry,
      loadFromDb: async () => ({
        graph: {
          nodes: [
            { id: "", type: "nodetool.input.StringInput" },
            { id: "", type: "nodetool.input.StringInput" },
            { id: "load", type: "comfy.CheckpointLoaderSimple" }
          ],
          edges: []
        }
      })
    });

    const missingIds = report.issues.filter((i) => i.code === "missing_id");
    const unknownRunner = report.issues.filter(
      (i) => i.code === "unknown_node" && i.nodeType === COMFY_CLOUD_GRAPH_NODE_TYPE
    );
    expect(missingIds).toHaveLength(2);
    expect(unknownRunner).toHaveLength(1);
    expect(report.counts.errors).toBe(3);
  });
});
