import { describe, expect, it } from "vitest";
import type { Graph } from "@nodetool-ai/protocol/api-schemas/workflows.js";
import { BaseNode } from "../src/base-node.js";
import { prop } from "../src/decorators.js";
import { estimateWorkflowCost } from "../src/cost-estimate.js";
import {
  collectJsScriptLinks,
  collectModelProviders,
  collectModelSelectionIssues,
  collectSecretRequirementSites,
  validateGraph,
  type GraphValidationRegistry
} from "../src/graph-validation.js";
import { coerceManifestScalar } from "../src/manifest-node-values.js";
import type { NodeMetadata } from "../src/metadata.js";
import {
  NodeRegistry,
  createGraphNodeTypeResolver,
  hydrateGraphNodeFlags
} from "../src/registry.js";
import { slotTypeToString } from "../src/type-compat.js";
import { validateNodeProperties } from "../src/validation.js";
import { applyWorkflowDocumentTool } from "../src/workflow-document-tools.js";
import { deriveWorkflowInterfaceV1 } from "../src/workflow-interface.js";

function makeMetadata(
  nodeType: string,
  inputs: Record<string, { type: string; required?: boolean; default?: unknown }>,
  outputs: Record<string, string>,
  extra: Partial<NodeMetadata> = {}
): NodeMetadata {
  return {
    title: nodeType,
    description: "",
    namespace: "test",
    node_type: nodeType,
    properties: Object.entries(inputs).map(([name, spec]) => ({
      name,
      required: spec.required ?? false,
      default: spec.default,
      type: { type: spec.type, type_args: [] }
    })),
    outputs: Object.entries(outputs).map(([name, type]) => ({
      name,
      type: { type, type_args: [] }
    })),
    ...extra
  };
}

describe("workflow-document-tools prototype lookup bypasses", () => {
  const metadataByType: Record<string, NodeMetadata> = {
    "test.Source": makeMetadata("test.Source", {}, { output: "str" }),
    "test.Sink": makeMetadata("test.Sink", { value: { type: "str", required: true } }, {}),
    "test.Concat": makeMetadata(
      "test.Concat",
      {},
      { output: "str" },
      { supports_dynamic_inputs: true }
    ),
    "test.ProtoProp": makeMetadata(
      "test.ProtoProp",
      { toString: { type: "str", default: "fallback" } },
      {}
    )
  };
  const options = {
    workflowId: "wf-1",
    resolveMetadata: (type: string) => metadataByType[type],
    createEdgeId: () => "edge-1"
  };

  it("rejects __proto__ and Object.prototype names as handles on fixed-port nodes", () => {
    const graph: Graph = {
      nodes: [
        { id: "src", type: "test.Source", data: {}, dynamic_outputs: {} },
        { id: "dst", type: "test.Sink", data: {}, dynamic_inputs: {}, dynamic_properties: {} }
      ],
      edges: []
    };

    expect(() =>
      applyWorkflowDocumentTool(
        graph,
        "ui_connect_nodes",
        {
          source_node_id: "src",
          source_handle: "__proto__",
          target_node_id: "dst",
          target_handle: "value"
        },
        options
      )
    ).toThrow(/Source handle '__proto__' not found/);

    for (const handle of ["__proto__", "toString", "constructor", "valueOf"]) {
      expect(() =>
        applyWorkflowDocumentTool(
          graph,
          "ui_connect_nodes",
          {
            source_node_id: "src",
            source_handle: "output",
            target_node_id: "dst",
            target_handle: handle
          },
          options
        )
      ).toThrow(new RegExp(`Target handle '${handle}' not found`));
    }
  });

  it("declares dynamic inputs named after Object.prototype keys instead of treating them as already present", () => {
    const graph: Graph = {
      nodes: [
        { id: "src", type: "test.Source", data: {} },
        { id: "concat", type: "test.Concat", data: {} }
      ],
      edges: []
    };

    const applied = applyWorkflowDocumentTool(
      graph,
      "ui_connect_nodes",
      {
        source_node_id: "src",
        source_handle: "output",
        target_node_id: "concat",
        target_handle: "toString"
      },
      options
    );
    expect(applied.result).toMatchObject({ ok: true, declared_input: "toString" });
  });

  it("applies default for declared properties named after Object.prototype keys in ui_add_node", () => {
    const applied = applyWorkflowDocumentTool(
      { nodes: [], edges: [] },
      "ui_add_node",
      { id: "n1", type: "test.ProtoProp" },
      options
    );
    expect(applied.graph.nodes[0]?.data).toEqual({ toString: "fallback" });
  });
});

describe("graph-validation and validation malformed input & prototype lookups", () => {
  const fixedMeta = makeMetadata(
    "test.Fixed",
    { text: { type: "str" } },
    { output: "str" }
  );
  const dynamicMeta = makeMetadata(
    "test.Dynamic",
    {},
    { output: "str" },
    { supports_dynamic_inputs: true }
  );
  const registry: GraphValidationRegistry = {
    has: (t) => t === "test.Fixed" || t === "test.Dynamic",
    getMetadata: (t) =>
      t === "test.Fixed" ? fixedMeta : t === "test.Dynamic" ? dynamicMeta : undefined,
    validateNode: (desc, connected) =>
      validateNodeProperties([], desc.properties ?? {}, {
        connectedHandles: connected,
        nodeId: desc.id,
        nodeType: desc.type,
        dynamicSlots: desc.dynamic_inputs,
        dynamicValues: desc.dynamic_properties
      }),
    listProviderIds: () => ["openai"]
  };

  it("does not throw when dynamic_inputs contains a null slot entry", () => {
    const issues = validateNodeProperties([], {}, {
      nodeId: "n1",
      nodeType: "test.Dynamic",
      dynamicSlots: { broken: null as never },
      dynamicValues: {}
    });
    expect(issues).toEqual([]);

    const report = validateGraph(
      {
        nodes: [
          {
            id: "n1",
            type: "test.Dynamic",
            dynamic_inputs: { broken: null as never }
          }
        ],
        edges: []
      },
      registry,
      { sandboxModuleCatalog: null }
    );
    expect(report.ok).toBe(true);
  });

  it("rejects null/primitive entries in graph.nodes and graph.edges without throwing", () => {
    const badGraph = {
      nodes: [null, 42, "bad", { id: "n1", type: "test.Fixed" }],
      edges: [null, "bad-edge"]
    } as never;

    const report = validateGraph(badGraph, registry, { sandboxModuleCatalog: null });
    expect(report.ok).toBe(false);
    expect(report.issues.some((i) => i.code === "invalid_graph")).toBe(true);

    expect(() => collectModelSelectionIssues(badGraph, registry)).not.toThrow();
    expect(() => collectSecretRequirementSites(badGraph, registry)).not.toThrow();
    expect(() => collectModelProviders(badGraph)).not.toThrow();
    expect(() => collectJsScriptLinks(badGraph)).not.toThrow();
  });

  it("does not read Object.prototype functions for unset properties or dynamic slots", () => {
    const propIssues = validateNodeProperties(
      [{ name: "toString", options: { type: "str", required: true } }],
      {}
    );
    expect(propIssues.map((i) => i.code)).toEqual(["required"]);

    const dynIssues = validateNodeProperties([], {}, {
      dynamicSlots: { toString: { type: { type: "str" }, required: true } },
      dynamicValues: {}
    });
    expect(dynIssues.map((i) => i.code)).toEqual(["required"]);

    const report = validateGraph(
      {
        nodes: [
          {
            id: "d1",
            type: "test.Dynamic",
            dynamic_inputs: { toString: { type: { type: "str" } } },
            dynamic_properties: {}
          }
        ],
        edges: []
      },
      registry,
      { sandboxModuleCatalog: null }
    );
    expect(report.issues.filter((i) => i.code === "dynamic_type_mismatch")).toEqual([]);
  });

  it("flags Object.prototype property names as unknown_property on fixed nodes", () => {
    const report = validateGraph(
      {
        nodes: [
          {
            id: "f1",
            type: "test.Fixed",
            properties: { toString: "extra" }
          }
        ],
        edges: []
      },
      registry,
      { sandboxModuleCatalog: null }
    );
    expect(report.issues.some((i) => i.code === "unknown_property")).toBe(true);
  });

  it("reports unknown_property as a warning by default and an error on request", () => {
    const graph = {
      nodes: [{ id: "f1", type: "test.Fixed", properties: { typo: "x" } }],
      edges: []
    };
    const lenient = validateGraph(graph, registry, { sandboxModuleCatalog: null });
    const strict = validateGraph(graph, registry, {
      sandboxModuleCatalog: null,
      unknownPropertySeverity: "error"
    });
    const pick = (r: typeof lenient) =>
      r.issues.find((i) => i.code === "unknown_property");
    expect(pick(lenient)?.severity).toBe("warning");
    expect(pick(strict)?.severity).toBe("error");
    expect(strict.ok).toBe(false);
    expect(strict.counts.errors).toBe(lenient.counts.errors + 1);
  });
});

describe("cost-estimate prototype-keyed node ids", () => {
  it("does not throw when a node id matches an Object.prototype key", () => {
    const result = estimateWorkflowCost({
      nodes: [{ id: "toString", type: "nodetool.image.TextToImage", data: {} }],
      getMetadata: () => ({ title: "Text To Image" })
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.node_title).toBe("Text To Image");
  });
});

describe("workflow-interface prototype lookups and malformed type_args", () => {
  const registry = {
    resolveMetadata: () => undefined
  };

  it("does not treat nodes with Object.prototype type names as dedicated outputs", () => {
    const iface = deriveWorkflowInterfaceV1({
      workflowId: "wf-1",
      graph: {
        nodes: [{ id: "n1", type: "toString", data: { name: "x" } }],
        edges: []
      },
      registry
    });
    expect(iface.outputs).toEqual([]);
  });

  it("does not resolve __proto__ on dynamic_outputs or crash on null type_args", () => {
    const iface = deriveWorkflowInterfaceV1({
      workflowId: "wf-1",
      graph: {
        nodes: [
          {
            id: "src",
            type: "unknown.PackNode",
            dynamic_outputs: {
              broken: { type: "list", type_args: [null] }
            }
          },
          { id: "out1", type: "nodetool.output.Output", data: { name: "o1" } },
          { id: "out2", type: "nodetool.output.Output", data: { name: "o2" } }
        ],
        edges: [
          { source: "src", sourceHandle: "__proto__", target: "out1", targetHandle: "value" },
          { source: "src", sourceHandle: "broken", target: "out2", targetHandle: "value" }
        ]
      },
      registry
    });
    expect(
      iface.diagnostics.some(
        (d) => d.pin_name === "__proto__" && d.code === "missing_node_metadata"
      )
    ).toBe(true);
    expect(iface.outputs).toHaveLength(2);
  });
});

describe("BaseNode trigger payload and dynamic slot validation hardening", () => {
  class TriggerNode extends BaseNode {
    static readonly nodeType = "test.Trigger";
    static readonly isTrigger = true;
    static readonly outputTypes = { message: "str" };

    @prop({ type: "str", default: "" })
    label = "";

    async process(): Promise<Record<string, unknown>> {
      return { message: "" };
    }
  }

  it("does not emit inherited Object.prototype keys from trigger payloads", async () => {
    const node = new TriggerNode();
    const emitted: Array<[string, unknown]> = [];
    await node.emitTriggerEvent(
      {
        trigger_id: "t1",
        node_id: "n1",
        payload: { message: "ok", toString: "evil", constructor: "evil" }
      } as never,
      {
        emit: async (handle: string, value: unknown) => {
          emitted.push([handle, value]);
        }
      } as never
    );
    expect(emitted).toEqual([["message", "ok"]]);
  });

  it("does not read Object.prototype properties when collecting dynamic slot values", () => {
    const issues = TriggerNode.validateProperties(
      {},
      {
        dynamicSlots: { toString: { type: { type: "str" }, required: true } }
      }
    );
    expect(issues.map((i) => i.code)).toEqual(["required"]);

    const reg = new NodeRegistry();
    reg.loadCatalog([
      {
        node_type: "cat.Dynamic",
        pack: "cat",
        declared: [],
        metadata: makeMetadata("cat.Dynamic", {}, {}, { supports_dynamic_inputs: true })
      }
    ]);
    const catIssues = reg.validateNode({
      id: "c1",
      type: "cat.Dynamic",
      properties: {},
      dynamic_inputs: { toString: { type: { type: "str" }, required: true } }
    });
    expect(catIssues.map((i) => i.code)).toEqual(["required"]);
  });
});

describe("coerceManifestScalar NaN and blank string handling", () => {
  it("returns null instead of NaN/Infinity for invalid numeric enum values", () => {
    expect(coerceManifestScalar("auto", "enum", [1024, 2048])).toBeNull();
    expect(coerceManifestScalar(Number.POSITIVE_INFINITY, "enum", [1024, 2048])).toBeNull();
    expect(coerceManifestScalar("", "enum", [1024, 2048])).toBeNull();
    expect(coerceManifestScalar("1024", "enum", [1024, 2048])).toBe(1024);
  });

  it("returns null instead of 0 for blank strings in int and float fields", () => {
    expect(coerceManifestScalar("", "int")).toBeNull();
    expect(coerceManifestScalar("   ", "int")).toBeNull();
    expect(coerceManifestScalar("", "float")).toBeNull();
    expect(coerceManifestScalar("   ", "float")).toBeNull();
  });
});

describe("NodeRegistry.resolve dynamic_properties and _dynamic_inputs precedence", () => {
  class DynamicEchoNode extends BaseNode {
    static readonly nodeType = "test.DynamicEcho";
    static readonly title = "Dynamic Echo";
    static readonly supportsDynamicInputs = true;

    @prop({ type: "str", default: "default" })
    declare template: string;

    async process(): Promise<Record<string, unknown>> {
      return {
        template: this.template,
        images: this.getDynamic("images"),
        caption: this.getDynamic("caption")
      };
    }
  }

  it("merges descriptor.dynamic_properties and coerces them against descriptor.dynamic_inputs", async () => {
    const reg = new NodeRegistry();
    reg.register(DynamicEchoNode);
    const executor = reg.resolve({
      id: "n1",
      type: "test.DynamicEcho",
      properties: { template: "hello", caption: "from-props" },
      dynamic_properties: {
        images: { uri: "a.png" },
        caption: "from-dynamic"
      },
      dynamic_inputs: {
        images: {
          type: { type: "list", type_args: [{ type: "image", type_args: [] }] }
        }
      }
    });

    const result = await executor.process({});
    expect(result).toEqual({
      template: "hello",
      images: [{ uri: "a.png" }],
      caption: "from-dynamic"
    });
  });

  it("keeps descriptor.dynamic_inputs authoritative over stale _dynamic_inputs in properties", async () => {
    const reg = new NodeRegistry();
    reg.register(DynamicEchoNode);
    const executor = reg.resolve({
      id: "n1",
      type: "test.DynamicEcho",
      properties: {
        _dynamic_inputs: { images: { type: { type: "str", type_args: [] } } },
        images: { uri: "b.png" }
      },
      dynamic_inputs: {
        images: {
          type: { type: "list", type_args: [{ type: "image", type_args: [] }] }
        }
      }
    });

    const result = await executor.process({});
    expect(result.images).toEqual([{ uri: "b.png" }]);
  });
});

describe("flat string and flat TypeMetaLike dynamic_inputs shapes", () => {
  it("slotTypeToString handles bare string, flat object, and nested DynamicSlotMeta shapes", () => {
    expect(slotTypeToString("str")).toBe("str");
    expect(slotTypeToString("list[image]")).toBe("list[image]");
    expect(slotTypeToString({ type: "str" })).toBe("str");
    expect(
      slotTypeToString({
        type: "list",
        type_args: [{ type: "image", type_args: [] }]
      })
    ).toBe("list[image]");
    expect(
      slotTypeToString({ type: { type: "int", type_args: [] } })
    ).toBe("int");
    expect(slotTypeToString(null)).toBe("");
    expect(slotTypeToString(undefined)).toBe("");
  });

  it("validateGraph flags slot_type_alias, type_mismatch, and dynamic_type_mismatch on flat dynamic_inputs", () => {
    class StrSource extends BaseNode {
      static readonly nodeType = "test.FlatStrSource";
      static readonly outputTypes = { out: "str" };
      async process(): Promise<Record<string, unknown>> {
        return { out: "x" };
      }
    }

    class FlatDyn extends BaseNode {
      static readonly nodeType = "test.FlatDyn";
      static readonly supportsDynamicInputs = true;
      async process(): Promise<Record<string, unknown>> {
        return {};
      }
    }

    const reg = new NodeRegistry();
    reg.register(StrSource);
    reg.register(FlatDyn);

    const aliasReport = validateGraph(
      {
        nodes: [
          {
            id: "d1",
            type: "test.FlatDyn",
            dynamic_inputs: {
              a: "integer" as never,
              b: { type: "string" } as never,
              c: "list[boolean]" as never
            }
          }
        ],
        edges: []
      },
      reg,
      { sandboxModuleCatalog: null }
    );
    const aliasMessages = aliasReport.issues
      .filter((i) => i.code === "slot_type_alias")
      .map((i) => i.message);
    expect(aliasMessages).toHaveLength(3);
    expect(aliasMessages[0]).toContain('use "int"');
    expect(aliasMessages[1]).toContain('use "str"');
    expect(aliasMessages[2]).toContain('use "bool"');

    const edgeAndInlineReport = validateGraph(
      {
        nodes: [
          { id: "src", type: "test.FlatStrSource" },
          {
            id: "d2",
            type: "test.FlatDyn",
            dynamic_inputs: {
              wired: "int" as never,
              inline: { type: "int" } as never
            },
            dynamic_properties: {
              inline: "not-an-int"
            }
          }
        ],
        edges: [
          {
            id: "e1",
            source: "src",
            sourceHandle: "out",
            target: "d2",
            targetHandle: "wired"
          }
        ]
      },
      reg,
      { sandboxModuleCatalog: null }
    );
    expect(
      edgeAndInlineReport.issues.find((i) => i.code === "type_mismatch")
        ?.severity
    ).toBe("error");
    expect(
      edgeAndInlineReport.issues.filter(
        (i) => i.code === "dynamic_type_mismatch"
      )
    ).toHaveLength(1);
    expect(
      edgeAndInlineReport.issues.filter((i) => i.code === "property")
    ).toEqual([]);

    const directIssues = validateNodeProperties([], {}, {
      dynamicSlots: { count: "int" as never },
      dynamicValues: { count: "nope" }
    });
    expect(directIssues.map((i) => i.code)).toEqual(["dynamic_type_mismatch"]);
  });
});

describe("validateGraph dynamic_type_mismatch deduplication and properties fallback", () => {
  class RealDynNode extends BaseNode {
    static readonly nodeType = "test.RealDyn";
    static readonly supportsDynamicInputs = true;
    @prop({ type: "str", default: "" })
    declare label: string;
    async process(): Promise<Record<string, unknown>> {
      return {};
    }
  }

  it("reports dynamic_type_mismatch once as a warning with a real NodeRegistry", () => {
    const reg = new NodeRegistry();
    reg.register(RealDynNode);

    const report = validateGraph(
      {
        nodes: [
          {
            id: "d1",
            type: "test.RealDyn",
            properties: {},
            dynamic_inputs: { count: { type: { type: "int", type_args: [] } } },
            dynamic_properties: { count: "twelve" }
          }
        ],
        edges: []
      },
      reg,
      { sandboxModuleCatalog: null }
    );
    expect(report.ok).toBe(true);
    expect(report.counts.errors).toBe(0);
    expect(report.counts.warnings).toBe(1);
    expect(report.issues.map((i) => [i.severity, i.code])).toEqual([
      ["warning", "dynamic_type_mismatch"]
    ]);
  });

  it("allows BaseNode.validateProperties to fall back to properties when dynamic_properties is absent", () => {
    const reg = new NodeRegistry();
    reg.register(RealDynNode);

    const satisfied = validateGraph(
      {
        nodes: [
          {
            id: "d1",
            type: "test.RealDyn",
            properties: { caption: "present" },
            dynamic_inputs: {
              caption: {
                type: { type: "str", type_args: [] },
                required: true
              }
            }
          }
        ],
        edges: []
      },
      reg,
      { sandboxModuleCatalog: null }
    );
    expect(satisfied.ok).toBe(true);
    expect(satisfied.issues).toEqual([]);

    const mismatched = validateGraph(
      {
        nodes: [
          {
            id: "d2",
            type: "test.RealDyn",
            properties: { count: "twelve" },
            dynamic_inputs: {
              count: { type: { type: "int", type_args: [] } }
            }
          }
        ],
        edges: []
      },
      reg,
      { sandboxModuleCatalog: null }
    );
    expect(mismatched.ok).toBe(true);
    expect(mismatched.issues.map((i) => [i.severity, i.code])).toEqual([
      ["warning", "dynamic_type_mismatch"]
    ]);
  });
});

describe("BaseNode.toExecutor clears _secrets and _control_context in finally", () => {
  class StatefulInternalsNode extends BaseNode {
    static readonly nodeType = "test.StatefulInternals";
    static readonly requiredSettings = ["API_KEY"];
    shouldThrow = false;

    async process(): Promise<Record<string, unknown>> {
      const snapshot = {
        secrets: { ...this._secrets },
        control: this.getDynamic("_control_context")
      };
      if (this.shouldThrow) {
        throw new Error("boom");
      }
      return snapshot;
    }

    async *genProcess(): AsyncGenerator<Record<string, unknown>> {
      yield {
        step: 1,
        secrets: { ...this._secrets },
        control: this.getDynamic("_control_context")
      };
      if (this.shouldThrow) {
        throw new Error("gen-boom");
      }
      yield {
        step: 2,
        secrets: { ...this._secrets },
        control: this.getDynamic("_control_context")
      };
    }

    async run(
      _inputs: never,
      outputs: { emit: (key: string, value: unknown) => Promise<void> }
    ): Promise<void> {
      await outputs.emit("secrets", { ...this._secrets });
      if (this.shouldThrow) {
        throw new Error("run-boom");
      }
    }
  }

  const secretCtx = {
    getSecret: async (k: string) => (k === "API_KEY" ? "sk-secret" : undefined)
  } as never;
  const emptyCtx = {
    getSecret: async () => undefined
  } as never;

  it("does not leak _secrets or _control_context across sequential process() calls or after throws", async () => {
    const node = new StatefulInternalsNode();
    const exec = node.toExecutor();

    const first = await exec.process(
      { _control_context: { route: "a" } },
      secretCtx
    );
    expect(first).toEqual({
      secrets: { API_KEY: "sk-secret" },
      control: { route: "a" }
    });
    expect(node._secrets).toEqual({});
    expect(node.getDynamic("_control_context")).toBeUndefined();

    const second = await exec.process({}, emptyCtx);
    expect(second).toEqual({ secrets: {}, control: undefined });

    node.shouldThrow = true;
    await expect(
      exec.process({ _control_context: { route: "b" } }, secretCtx)
    ).rejects.toThrow("boom");
    expect(node._secrets).toEqual({});
    expect(node.getDynamic("_control_context")).toBeUndefined();

    node.shouldThrow = false;
    const afterThrow = await exec.process({}, emptyCtx);
    expect(afterThrow).toEqual({ secrets: {}, control: undefined });
  });

  it("does not leak _secrets or _control_context across genProcess() calls, early breaks, or throws", async () => {
    const node = new StatefulInternalsNode();
    const exec = node.toExecutor();

    // Early break closes generator and triggers finally.
    const iter = exec.genProcess(
      { _control_context: { route: "gen" } },
      secretCtx
    );
    const firstYield = await iter.next();
    expect(firstYield.value).toEqual({
      step: 1,
      secrets: { API_KEY: "sk-secret" },
      control: { route: "gen" }
    });
    await iter.return?.(undefined as never);
    expect(node._secrets).toEqual({});
    expect(node.getDynamic("_control_context")).toBeUndefined();

    const secondYields: Record<string, unknown>[] = [];
    for await (const chunk of exec.genProcess({}, emptyCtx)) {
      secondYields.push(chunk);
    }
    expect(secondYields).toEqual([
      { step: 1, secrets: {}, control: undefined },
      { step: 2, secrets: {}, control: undefined }
    ]);

    node.shouldThrow = true;
    await expect(async () => {
      for await (const _chunk of exec.genProcess(
        { _control_context: { route: "err" } },
        secretCtx
      )) {
        // drain until throw
      }
    }).rejects.toThrow("gen-boom");
    expect(node._secrets).toEqual({});
    expect(node.getDynamic("_control_context")).toBeUndefined();
  });

  it("clears _secrets after run() completes or throws", async () => {
    const node = new StatefulInternalsNode();
    const exec = node.toExecutor();
    const emitted: unknown[] = [];
    const outputs = {
      emit: async (_k: string, v: unknown) => {
        emitted.push(v);
      }
    };

    await exec.run!({} as never, outputs as never, secretCtx);
    expect(emitted).toEqual([{ API_KEY: "sk-secret" }]);
    expect(node._secrets).toEqual({});

    node.shouldThrow = true;
    await expect(
      exec.run!({} as never, outputs as never, secretCtx)
    ).rejects.toThrow("run-boom");
    expect(node._secrets).toEqual({});
  });
});

describe("legacy ...Node suffix preserves resolveStreamingInput and resolveDynamicSlots", () => {
  class LegacyHooksNode extends BaseNode {
    static readonly nodeType = "test.LegacyHooks";
    static readonly title = "Legacy Hooks";
    static readonly supportsDynamicInputs = true;
    static readonly supportsDynamicOutputs = true;

    static readonly resolveStreamingInput = (node: {
      properties?: Record<string, unknown>;
    }): boolean => node.properties?.streaming === true;

    static readonly resolveDynamicSlots = (node: {
      properties?: Record<string, unknown>;
    }) => {
      const slotName = String(node.properties?.slotName ?? "");
      if (!slotName) return undefined;
      return {
        dynamic_inputs: {
          [slotName]: { type: { type: "str", type_args: [] } }
        },
        dynamic_outputs: {
          [slotName]: { type: "str", type_args: [] }
        }
      };
    };

    @prop({ type: "bool", default: false })
    declare streaming: boolean;

    @prop({ type: "str", default: "" })
    declare slotName: string;

    async process(): Promise<Record<string, unknown>> {
      return {};
    }
  }

  it("hydrateGraphNodeFlags resolves both hooks when graph node type has legacy Node suffix", () => {
    const reg = new NodeRegistry();
    reg.register(LegacyHooksNode);

    const hydrated = hydrateGraphNodeFlags(
      {
        nodes: [
          {
            id: "n1",
            type: "test.LegacyHooksNode",
            properties: { streaming: true, slotName: "topic" }
          }
        ],
        edges: []
      } as never,
      reg
    );

    expect(hydrated.nodes[0].is_streaming_input).toBe(true);
    expect(Object.keys(hydrated.nodes[0].dynamic_inputs ?? {})).toEqual([
      "topic"
    ]);
    expect(Object.keys(hydrated.nodes[0].dynamic_outputs ?? {})).toEqual([
      "topic"
    ]);
  });

  it("createGraphNodeTypeResolver exposes resolveInstanceFlags and resolveInstanceSlots for legacy Node suffix", async () => {
    const reg = new NodeRegistry();
    reg.register(LegacyHooksNode);

    const resolver = createGraphNodeTypeResolver(reg);
    const resolved = await resolver.resolveNodeType("test.LegacyHooksNode");

    expect(resolved?.nodeType).toBe("test.LegacyHooks");
    expect(
      resolved?.resolveInstanceFlags?.({ properties: { streaming: true } })
    ).toEqual({ is_streaming_input: true });
    expect(resolved?.resolveInstanceSlots).toBe(
      LegacyHooksNode.resolveDynamicSlots
    );
  });
});

