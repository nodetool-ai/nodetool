/**
 * Regression tests for streaming control-node correlation behavior:
 *  - Nested ZipNode and CrossNode preserve parent correlation lineage
 *  - ChunkNode emits shared iteration tokens across `output` and `index`
 *  - FilterEqualNode honors a wired `value` handle and preserves lineage
 *  - Nested CollectNode, LastNode, and CountStreamNode aggregate per parent scope
 */

import { describe, expect, it } from "vitest";
import { Graph, WorkflowRunner } from "@nodetool-ai/kernel";
import {
  BaseNode,
  NodeRegistry,
  createGraphNodeTypeResolver,
  prop
} from "@nodetool-ai/node-sdk";
import type {
  Edge,
  InputMode,
  NodeDescriptor,
  OutputCorrelation
} from "@nodetool-ai/protocol";
import type {
  StreamingInputs,
  StreamingOutputs
} from "@nodetool-ai/node-sdk";
import type { MessageEnvelopeLike } from "@nodetool-ai/runtime";
import {
  ChunkNode,
  CollectNode,
  ConstantIntegerNode,
  CountStreamNode,
  CrossNode,
  FilterEqualNode,
  ForEachNode,
  LastNode,
  ZipNode,
  registerCoreNodes
} from "../src/index.js";

class SplitRecordNode extends BaseNode {
  static readonly nodeType = "test.corr.SplitRecord";
  static readonly description = "Split an object into left, right, label, and target handles.";
  static readonly metadataOutputTypes = {
    left: "any",
    right: "any",
    label: "str",
    target: "any"
  };
  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    left: { kind: "single", source: "__execution__" },
    right: { kind: "single", source: "__execution__" },
    label: { kind: "single", source: "__execution__" },
    target: { kind: "single", source: "__execution__" }
  };

  @prop({ type: "any", default: {} })
  declare record: Record<string, unknown>;

  async process(): Promise<Record<string, unknown>> {
    const rec = (this.record ?? {}) as Record<string, unknown>;
    return {
      left: rec.left,
      right: rec.right,
      label: rec.label ?? "",
      target: rec.target
    };
  }
}

class CombineThreeNode extends BaseNode {
  static readonly nodeType = "test.corr.CombineThree";
  static readonly description = "Combine up to three correlated inputs into a tuple.";
  static readonly metadataOutputTypes = { output: "any" };
  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "single", source: "__execution__" }
  };

  @prop({ type: "any", default: null })
  declare a: unknown;

  @prop({ type: "any", default: null })
  declare b: unknown;

  @prop({ type: "any", default: null })
  declare c: unknown;

  async process(): Promise<Record<string, unknown>> {
    return { output: [this.a, this.b, this.c] };
  }
}

class CombineTwoNode extends BaseNode {
  static readonly nodeType = "test.corr.CombineTwo";
  static readonly description = "Combine two correlated inputs into a pair.";
  static readonly metadataOutputTypes = { output: "any" };
  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "single", source: "__execution__" }
  };

  @prop({ type: "any", default: null })
  declare a: unknown;

  @prop({ type: "any", default: null })
  declare b: unknown;

  async process(): Promise<Record<string, unknown>> {
    return { output: [this.a, this.b] };
  }
}

function makeEnvelopeSink(
  captured: Record<string, MessageEnvelopeLike[]>,
  handles: string[]
) {
  return class EnvelopeSinkNode extends BaseNode {
    static readonly nodeType = "test.corr.EnvelopeSink";
    static readonly description = "Capture envelopes per handle.";
    static readonly isStreamingInput = true;
    static readonly inputMode: InputMode = "stream";
    static readonly metadataOutputTypes = {};

    async process(): Promise<Record<string, unknown>> {
      return {};
    }

    async run(
      inputs: StreamingInputs,
      _outputs: StreamingOutputs
    ): Promise<void> {
      await Promise.all(
        handles.map(async (handle) => {
          const list: MessageEnvelopeLike[] = [];
          captured[handle] = list;
          for await (const env of inputs.streamWithEnvelope(handle)) {
            list.push(env);
          }
        })
      );
    }
  };
}

function edge(
  source: string,
  sourceHandle: string,
  target: string,
  targetHandle: string
): Edge {
  return { source, sourceHandle, target, targetHandle };
}

async function runHydrated(
  nodes: NodeDescriptor[],
  edges: Edge[],
  extraNodes: Array<typeof BaseNode> = []
) {
  const registry = new NodeRegistry();
  registerCoreNodes(registry);
  registry.register(SplitRecordNode);
  registry.register(CombineTwoNode);
  registry.register(CombineThreeNode);
  for (const cls of extraNodes) {
    registry.register(cls);
  }
  const graph = await Graph.loadFromDict(
    { nodes, edges },
    { resolver: createGraphNodeTypeResolver(registry) }
  );
  const runner = new WorkflowRunner("control-correlation", {
    resolveExecutor: (node) => registry.resolve(node)
  });
  return runner.run(
    { job_id: `control-correlation-${Date.now()}`, params: {} },
    {
      nodes: [...graph.nodes] as NodeDescriptor[],
      edges: [...graph.edges] as Edge[]
    }
  );
}

describe("ZipNode and CrossNode nested parent lineage", () => {
  it("ZipNode preserves outer parent lineage so downstream joins and nested Collect work", async () => {
    const captured: Record<string, MessageEnvelopeLike[]> = {};
    const SinkNode = makeEnvelopeSink(captured, ["value"]);
    const result = await runHydrated(
      [
        {
          id: "outer",
          type: ForEachNode.nodeType,
          properties: {
            input_list: [
              { label: "g0", left: ["a", "b"], right: [1, 2] },
              { label: "g1", left: ["c", "d"], right: [3, 4] }
            ]
          }
        },
        { id: "split", type: SplitRecordNode.nodeType },
        { id: "fe_l", type: ForEachNode.nodeType },
        { id: "fe_r", type: ForEachNode.nodeType },
        { id: "zip", type: ZipNode.nodeType },
        { id: "comb", type: CombineThreeNode.nodeType },
        { id: "inner_collect", type: CollectNode.nodeType },
        { id: "outer_collect", type: CollectNode.nodeType },
        { id: "sink", type: SinkNode.nodeType }
      ],
      [
        edge("outer", "output", "split", "record"),
        edge("split", "left", "fe_l", "input_list"),
        edge("split", "right", "fe_r", "input_list"),
        edge("fe_l", "output", "zip", "left"),
        edge("fe_r", "output", "zip", "right"),
        edge("split", "label", "comb", "a"),
        edge("zip", "left", "comb", "b"),
        edge("zip", "right", "comb", "c"),
        edge("comb", "output", "inner_collect", "input_item"),
        edge("inner_collect", "output", "outer_collect", "input_item"),
        edge("outer_collect", "output", "sink", "value")
      ],
      [SinkNode]
    );

    expect(result.status).toBe("completed");
    expect(captured.value).toHaveLength(1);
    expect(captured.value[0].data).toEqual([
      [
        ["g0", "a", 1],
        ["g0", "b", 2]
      ],
      [
        ["g1", "c", 3],
        ["g1", "d", 4]
      ]
    ]);
  });

  it("CrossNode preserves outer parent lineage and mints cross tokens per parent", async () => {
    const captured: Record<string, MessageEnvelopeLike[]> = {};
    const SinkNode = makeEnvelopeSink(captured, ["left", "right"]);
    const result = await runHydrated(
      [
        {
          id: "outer",
          type: ForEachNode.nodeType,
          properties: {
            input_list: [
              { label: "p0", left: ["a", "b"], right: [1, 2] },
              { label: "p1", left: ["x"], right: [9, 10] }
            ]
          }
        },
        { id: "split", type: SplitRecordNode.nodeType },
        { id: "fe_l", type: ForEachNode.nodeType },
        { id: "fe_r", type: ForEachNode.nodeType },
        { id: "cross", type: CrossNode.nodeType },
        { id: "sink", type: SinkNode.nodeType }
      ],
      [
        edge("outer", "output", "split", "record"),
        edge("split", "left", "fe_l", "input_list"),
        edge("split", "right", "fe_r", "input_list"),
        edge("fe_l", "output", "cross", "left"),
        edge("fe_r", "output", "cross", "right"),
        edge("cross", "left", "sink", "left"),
        edge("cross", "right", "sink", "right")
      ],
      [SinkNode]
    );

    expect(result.status).toBe("completed");
    expect(captured.left).toHaveLength(6);
    expect(captured.right).toHaveLength(6);

    const pairsWithLineage = captured.left.map((env, i) => ({
      left: env.data,
      right: captured.right[i].data,
      outer: env.correlation_lineage["outer:items"]?.index,
      cross: env.correlation_lineage["cross:cross"]?.index,
      rightOuter: captured.right[i].correlation_lineage["outer:items"]?.index,
      rightCross: captured.right[i].correlation_lineage["cross:cross"]?.index
    }));

    // Both sibling handles carry the parent outer:items token and share cross:cross.
    for (const p of pairsWithLineage) {
      expect(p.outer).toBeDefined();
      expect(p.cross).toBeDefined();
      expect(p.rightOuter).toBe(p.outer);
      expect(p.rightCross).toBe(p.cross);
    }

    const byParent = new Map<number, Array<[unknown, unknown]>>();
    const crossIndicesByParent = new Map<number, number[]>();
    for (const p of pairsWithLineage) {
      const list = byParent.get(p.outer!) ?? [];
      list.push([p.left, p.right]);
      byParent.set(p.outer!, list);
      const idxs = crossIndicesByParent.get(p.outer!) ?? [];
      idxs.push(p.cross!);
      crossIndicesByParent.set(p.outer!, idxs);
    }

    expect(byParent.get(0)).toEqual([
      ["a", 1],
      ["a", 2],
      ["b", 1],
      ["b", 2]
    ]);
    expect(byParent.get(1)).toEqual([
      ["x", 9],
      ["x", 10]
    ]);
    // Per-parent token counters restart at 0 for each outer parent.
    expect(crossIndicesByParent.get(0)).toEqual([0, 1, 2, 3]);
    expect(crossIndicesByParent.get(1)).toEqual([0, 1]);
  });
});

describe("ChunkNode emitGroup token sharing", () => {
  it("mints the same batch token for output and index so downstream joins match", async () => {
    const captured: Record<string, MessageEnvelopeLike[]> = {};
    const SinkNode = makeEnvelopeSink(captured, ["paired", "batch", "idx"]);
    const result = await runHydrated(
      [
        {
          id: "src",
          type: ForEachNode.nodeType,
          properties: { input_list: [10, 20, 30, 40, 50] }
        },
        {
          id: "chunk",
          type: ChunkNode.nodeType,
          properties: { size: 2 }
        },
        { id: "pair", type: CombineTwoNode.nodeType },
        { id: "sink", type: SinkNode.nodeType }
      ],
      [
        edge("src", "output", "chunk", "input_item"),
        edge("chunk", "index", "pair", "a"),
        edge("chunk", "output", "pair", "b"),
        edge("pair", "output", "sink", "paired"),
        edge("chunk", "output", "sink", "batch"),
        edge("chunk", "index", "sink", "idx")
      ],
      [SinkNode]
    );

    expect(result.status).toBe("completed");
    expect(captured.batch).toHaveLength(3);
    expect(captured.idx).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(captured.batch[i].correlation_lineage["chunk:batch"]).toEqual(
        captured.idx[i].correlation_lineage["chunk:batch"]
      );
      expect(captured.batch[i].correlation_lineage["src:items"]).toEqual(
        captured.idx[i].correlation_lineage["src:items"]
      );
    }
    expect(captured.paired.map((env) => env.data)).toEqual([
      [0, [10, 20]],
      [1, [30, 40]],
      [2, [50]]
    ]);
  });
});

describe("FilterEqualNode wired value", () => {
  it("filters against a wired scalar value and preserves input_item lineage", async () => {
    const captured: Record<string, MessageEnvelopeLike[]> = {};
    const SinkNode = makeEnvelopeSink(captured, ["value"]);
    const result = await runHydrated(
      [
        {
          id: "src",
          type: ForEachNode.nodeType,
          properties: { input_list: [1, 2, 3, 2, 4] }
        },
        {
          id: "target",
          type: ConstantIntegerNode.nodeType,
          properties: { value: 2 }
        },
        {
          id: "filter",
          type: FilterEqualNode.nodeType,
          // Static property intentionally differs from wired value.
          properties: { value: 999 }
        },
        { id: "pair", type: CombineTwoNode.nodeType },
        { id: "collect", type: CollectNode.nodeType },
        { id: "sink", type: SinkNode.nodeType }
      ],
      [
        edge("src", "output", "filter", "input_item"),
        edge("target", "output", "filter", "value"),
        edge("src", "index", "pair", "a"),
        edge("filter", "output", "pair", "b"),
        edge("pair", "output", "collect", "input_item"),
        edge("collect", "output", "sink", "value")
      ],
      [SinkNode]
    );

    expect(result.status).toBe("completed");
    expect(captured.value).toHaveLength(1);
    expect(captured.value[0].data).toEqual([
      [1, 2],
      [3, 2]
    ]);
  });

  it("supports a wired value per outer iteration when nested", async () => {
    const captured: Record<string, MessageEnvelopeLike[]> = {};
    const SinkNode = makeEnvelopeSink(captured, ["value"]);
    const result = await runHydrated(
      [
        {
          id: "outer",
          type: ForEachNode.nodeType,
          properties: {
            input_list: [
              { left: [1, 2, 1, 3], target: 1 },
              { left: [4, 5, 4], target: 4 }
            ]
          }
        },
        { id: "split", type: SplitRecordNode.nodeType },
        { id: "inner", type: ForEachNode.nodeType },
        { id: "filter", type: FilterEqualNode.nodeType },
        { id: "inner_collect", type: CollectNode.nodeType },
        { id: "outer_collect", type: CollectNode.nodeType },
        { id: "sink", type: SinkNode.nodeType }
      ],
      [
        edge("outer", "output", "split", "record"),
        edge("split", "left", "inner", "input_list"),
        edge("inner", "output", "filter", "input_item"),
        edge("split", "target", "filter", "value"),
        edge("filter", "output", "inner_collect", "input_item"),
        edge("inner_collect", "output", "outer_collect", "input_item"),
        edge("outer_collect", "output", "sink", "value")
      ],
      [SinkNode]
    );

    expect(result.status).toBe("completed");
    expect(captured.value).toHaveLength(1);
    expect(captured.value[0].data).toEqual([
      [1, 1],
      [4, 4]
    ]);
  });
});

describe("Nested CollectNode, LastNode, and CountStreamNode parent-scope aggregation", () => {
  it("CollectNode aggregates per outer parent and preserves parent lineage", async () => {
    const captured: Record<string, MessageEnvelopeLike[]> = {};
    const SinkNode = makeEnvelopeSink(captured, ["value"]);
    const result = await runHydrated(
      [
        {
          id: "outer",
          type: ForEachNode.nodeType,
          properties: {
            input_list: [
              ["a", "b"],
              ["c", "d", "e"]
            ]
          }
        },
        { id: "inner", type: ForEachNode.nodeType },
        { id: "inner_collect", type: CollectNode.nodeType },
        { id: "pair", type: CombineTwoNode.nodeType },
        { id: "outer_collect", type: CollectNode.nodeType },
        { id: "sink", type: SinkNode.nodeType }
      ],
      [
        edge("outer", "output", "inner", "input_list"),
        edge("inner", "output", "inner_collect", "input_item"),
        edge("outer", "index", "pair", "a"),
        edge("inner_collect", "output", "pair", "b"),
        edge("pair", "output", "outer_collect", "input_item"),
        edge("outer_collect", "output", "sink", "value")
      ],
      [SinkNode]
    );

    expect(result.status).toBe("completed");
    expect(captured.value).toHaveLength(1);
    expect(captured.value[0].data).toEqual([
      [0, ["a", "b"]],
      [1, ["c", "d", "e"]]
    ]);
  });

  it("LastNode emits the last item per outer parent and preserves parent lineage", async () => {
    const captured: Record<string, MessageEnvelopeLike[]> = {};
    const SinkNode = makeEnvelopeSink(captured, ["value"]);
    const result = await runHydrated(
      [
        {
          id: "outer",
          type: ForEachNode.nodeType,
          properties: {
            input_list: [
              ["a", "b"],
              ["c", "d", "e"]
            ]
          }
        },
        { id: "inner", type: ForEachNode.nodeType },
        { id: "inner_last", type: LastNode.nodeType },
        { id: "pair", type: CombineTwoNode.nodeType },
        { id: "outer_collect", type: CollectNode.nodeType },
        { id: "sink", type: SinkNode.nodeType }
      ],
      [
        edge("outer", "output", "inner", "input_list"),
        edge("inner", "output", "inner_last", "input_item"),
        edge("outer", "index", "pair", "a"),
        edge("inner_last", "output", "pair", "b"),
        edge("pair", "output", "outer_collect", "input_item"),
        edge("outer_collect", "output", "sink", "value")
      ],
      [SinkNode]
    );

    expect(result.status).toBe("completed");
    expect(captured.value).toHaveLength(1);
    expect(captured.value[0].data).toEqual([
      [0, "b"],
      [1, "e"]
    ]);
  });

  it("CountStreamNode emits the count per outer parent and preserves parent lineage", async () => {
    const captured: Record<string, MessageEnvelopeLike[]> = {};
    const SinkNode = makeEnvelopeSink(captured, ["value"]);
    const result = await runHydrated(
      [
        {
          id: "outer",
          type: ForEachNode.nodeType,
          properties: {
            input_list: [
              ["a", "b"],
              ["c", "d", "e"]
            ]
          }
        },
        { id: "inner", type: ForEachNode.nodeType },
        { id: "inner_count", type: CountStreamNode.nodeType },
        { id: "pair", type: CombineTwoNode.nodeType },
        { id: "outer_collect", type: CollectNode.nodeType },
        { id: "sink", type: SinkNode.nodeType }
      ],
      [
        edge("outer", "output", "inner", "input_list"),
        edge("inner", "output", "inner_count", "input_item"),
        edge("outer", "index", "pair", "a"),
        edge("inner_count", "output", "pair", "b"),
        edge("pair", "output", "outer_collect", "input_item"),
        edge("outer_collect", "output", "sink", "value")
      ],
      [SinkNode]
    );

    expect(result.status).toBe("completed");
    expect(captured.value).toHaveLength(1);
    expect(captured.value[0].data).toEqual([
      [0, 2],
      [1, 3]
    ]);
  });
});
