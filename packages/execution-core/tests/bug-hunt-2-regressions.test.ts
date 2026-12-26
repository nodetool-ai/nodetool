import { describe, it, expect } from "vitest";
import type { Edge, NodeDescriptor } from "@nodetool-ai/protocol";
import { LOOP_NODE_TYPE } from "@nodetool-ai/protocol";
import { analyzeCorrelation } from "../src/correlation-analysis.js";
import { MemoryDurableInboxStore } from "../src/durable-inbox.js";
import { withExplicitNodeFlags } from "../src/graph.js";
import { rewriteBypassedNodes } from "../src/graph-utils.js";
import { WorkflowRunner } from "../src/runner.js";
import {
  hasFullValidatorCoverage,
  validateSubstituteOutputs
} from "../src/substitute-validator.js";
import {
  MemoryTriggerInputStore,
  TriggerWakeupService,
  type TriggerInput,
  type TriggerInputStore
} from "../src/trigger-wakeup.js";

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

describe("1. correlation-analysis: root-scope repeatsPerKey propagation", () => {
  it("propagates repeatsPerKey through __execution__ outputs at root scope", () => {
    const nodes: NodeDescriptor[] = [
      {
        id: "llm",
        type: "test.LLM",
        outputs: { chunk: "str" },
        output_correlation: {
          chunk: { kind: "chunk", source: "__execution__" }
        }
      },
      {
        id: "mid",
        type: "test.Transform",
        outputs: { output: "str" },
        output_correlation: {
          output: { kind: "single", source: "__execution__" }
        }
      },
      {
        id: "sink",
        type: "test.Sink",
        outputs: { output: "str" }
      }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "llm", sourceHandle: "chunk", target: "mid", targetHandle: "text" },
      { id: "e2", source: "mid", sourceHandle: "output", target: "sink", targetHandle: "text" }
    ];

    const result = analyzeCorrelation({ nodes, edges });
    expect(result.issues).toEqual([]);
    expect(result.nodes.get("mid")?.outputs.get("output")?.repeatsPerKey).toBe(true);
    expect(result.edges.get("e2")?.repeatsPerKey).toBe(true);
    expect(result.nodes.get("sink")?.inputs.get("text")?.repeatsPerKey).toBe(true);
  });

  it("delivers every chunk downstream of a buffered transform at root scope", async () => {
    const seen: string[] = [];
    const nodes: NodeDescriptor[] = [
      {
        id: "llm",
        type: "test.LLM",
        is_streaming_output: true,
        outputs: { chunk: "str" },
        output_correlation: {
          chunk: { kind: "chunk", source: "__execution__" }
        }
      },
      {
        id: "mid",
        type: "test.Upper",
        outputs: { output: "str" }
      },
      {
        id: "sink",
        type: "test.Sink",
        outputs: { output: "str" }
      }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "llm", sourceHandle: "chunk", target: "mid", targetHandle: "text" },
      { id: "e2", source: "mid", sourceHandle: "output", target: "sink", targetHandle: "text" }
    ];

    const runner = new WorkflowRunner("j-root-repeats", {
      resolveExecutor: (node) => {
        if (node.id === "llm") {
          return {
            async process() {
              return {};
            },
            async *genProcess() {
              yield { chunk: "a" };
              yield { chunk: "b" };
              yield { chunk: "c" };
            }
          };
        }
        if (node.id === "mid") {
          return {
            async process(inputs) {
              return { output: String(inputs.text).toUpperCase() };
            }
          };
        }
        return {
          async process(inputs) {
            seen.push(String(inputs.text));
            return { output: inputs.text };
          }
        };
      }
    });

    const result = await runner.run(
      { job_id: "j-root-repeats" },
      withExplicitNodeFlags({ nodes, edges })
    );
    expect(result.status).toBe("completed");
    expect(seen).toEqual(["A", "B", "C"]);
  });
});

describe("2. actor: _runCorrelatedImpl observes markSourceDone while other handles stay open", () => {
  it("unblocks a Loop body node when an empty-scope optional input closes without emitting", async () => {
    const finalValues: unknown[] = [];
    const nodes: NodeDescriptor[] = [
      {
        id: "init",
        type: "test.Init",
        outputs: { output: "int" }
      },
      {
        id: "opt",
        type: "test.EmptyBranch",
        outputs: { output: "int" }
      },
      {
        id: "loop",
        type: LOOP_NODE_TYPE,
        properties: { max_iterations: 3 },
        outputs: { value: "int", index: "int", done: "int" }
      },
      {
        id: "step",
        type: "test.Step",
        properties: { delta: 10 },
        outputs: { output: "int" }
      },
      {
        id: "out",
        type: "test.Sink",
        outputs: { output: "int" }
      }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "init", sourceHandle: "output", target: "loop", targetHandle: "initial" },
      { id: "e2", source: "loop", sourceHandle: "value", target: "step", targetHandle: "x" },
      { id: "e3", source: "opt", sourceHandle: "output", target: "step", targetHandle: "delta" },
      { id: "e4", source: "step", sourceHandle: "output", target: "loop", targetHandle: "next" },
      { id: "e5", source: "loop", sourceHandle: "done", target: "out", targetHandle: "value" }
    ];

    const runner = new WorkflowRunner("j-loop-empty-close", {
      resolveExecutor: (node) => {
        if (node.id === "init") {
          return {
            async process() {
              return { output: 0 };
            }
          };
        }
        if (node.id === "opt") {
          return {
            async process() {
              // Finish AFTER loop iteration 0 has already reached `step`,
              // emitting nothing so `step` must unblock on markSourceDone.
              await tick(30);
              return {};
            }
          };
        }
        if (node.id === "step") {
          return {
            async process(inputs) {
              return { output: Number(inputs.x) + Number(inputs.delta) };
            }
          };
        }
        return {
          async process(inputs) {
            finalValues.push(inputs.value);
            return { output: inputs.value };
          }
        };
      }
    });

    const result = await runner.run(
      { job_id: "j-loop-empty-close" },
      withExplicitNodeFlags({ nodes, edges })
    );
    expect(result.status).toBe("completed");
    expect(finalValues).toEqual([30]);
  });

  it("unblocks a Loop body node when a multi-edge list input closes while Loop.value stays open", async () => {
    const finalValues: unknown[] = [];
    const nodes: NodeDescriptor[] = [
      { id: "init", type: "test.Init", outputs: { output: "int" } },
      { id: "a", type: "test.Const", outputs: { output: "int" } },
      { id: "b", type: "test.SlowConst", outputs: { output: "int" } },
      {
        id: "loop",
        type: LOOP_NODE_TYPE,
        properties: { max_iterations: 2 },
        outputs: { value: "int", index: "int", done: "int" }
      },
      {
        id: "step",
        type: "test.Step",
        propertyTypes: { weights: "list[int]" },
        outputs: { output: "int" }
      },
      {
        id: "out",
        type: "test.Sink",
        outputs: { output: "int" }
      }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "init", sourceHandle: "output", target: "loop", targetHandle: "initial" },
      { id: "e2", source: "loop", sourceHandle: "value", target: "step", targetHandle: "x" },
      { id: "e3", source: "a", sourceHandle: "output", target: "step", targetHandle: "weights" },
      { id: "e4", source: "b", sourceHandle: "output", target: "step", targetHandle: "weights" },
      { id: "e5", source: "step", sourceHandle: "output", target: "loop", targetHandle: "next" },
      { id: "e6", source: "loop", sourceHandle: "done", target: "out", targetHandle: "value" }
    ];

    const runner = new WorkflowRunner("j-loop-list-close", {
      resolveExecutor: (node) => {
        if (node.id === "init") return { async process() { return { output: 1 }; } };
        if (node.id === "a") return { async process() { return { output: 2 }; } };
        if (node.id === "b") {
          return {
            async process() {
              await tick(30);
              return {}; // closes second list upstream without emitting
            }
          };
        }
        if (node.id === "step") {
          return {
            async process(inputs) {
              const weights = inputs.weights as number[];
              const sum = weights.reduce((acc, n) => acc + n, 0);
              return { output: Number(inputs.x) + sum };
            }
          };
        }
        return {
          async process(inputs) {
            finalValues.push(inputs.value);
            return { output: inputs.value };
          }
        };
      }
    });

    const result = await runner.run(
      { job_id: "j-loop-list-close" },
      withExplicitNodeFlags({ nodes, edges })
    );
    expect(result.status).toBe("completed");
    expect(finalValues).toEqual([5]);
  });
});

describe("3. dynamic_output_correlation in actor and loop validation", () => {
  it("mints iteration tokens and overrides index for dynamic_output_correlation in genProcess", async () => {
    const received: Array<{ item: unknown; idx: unknown }> = [];
    const nodes: NodeDescriptor[] = [
      {
        id: "src",
        type: "test.DynamicIter",
        is_streaming_output: true,
        dynamic_outputs: {
          item: { type: "str" },
          index: { type: "int" }
        },
        dynamic_output_correlation: {
          item: { kind: "iteration", source: "__execution__", group: "rows" },
          index: { kind: "iteration", source: "__execution__", group: "rows" }
        }
      },
      {
        id: "sink",
        type: "test.Sink",
        outputs: { output: "str" }
      }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "src", sourceHandle: "item", target: "sink", targetHandle: "item" },
      { id: "e2", source: "src", sourceHandle: "index", target: "sink", targetHandle: "idx" }
    ];

    const runner = new WorkflowRunner("j-dyn-iter", {
      resolveExecutor: (node) => {
        if (node.id === "src") {
          return {
            async process() {
              return {};
            },
            async *genProcess() {
              yield { item: "first", index: 99 };
              yield { item: "second", index: 99 };
            }
          };
        }
        return {
          async process(inputs) {
            received.push({ item: inputs.item, idx: inputs.idx });
            return { output: `${inputs.idx}:${inputs.item}` };
          }
        };
      }
    });

    const result = await runner.run(
      { job_id: "j-dyn-iter" },
      withExplicitNodeFlags({ nodes, edges })
    );
    expect(result.status).toBe("completed");
    expect(received).toEqual([
      { item: "first", idx: 0 },
      { item: "second", idx: 1 }
    ]);
  });

  it("mints tokens for dynamic iteration outputs and collapses root for dynamic aggregate outputs in run()", async () => {
    const receivedAggLineages: Array<Record<string, unknown>> = [];
    const collected: unknown[] = [];
    const nodes: NodeDescriptor[] = [
      {
        id: "emit",
        type: "test.DynStreamEmit",
        is_streaming_input: true,
        input_mode: "stream",
        dynamic_outputs: { item: { type: "str" } },
        dynamic_output_correlation: {
          item: { kind: "iteration", source: "__execution__" }
        }
      },
      {
        id: "agg",
        type: "test.DynAgg",
        is_streaming_input: true,
        input_mode: "stream",
        dynamic_outputs: { joined: { type: "str" } },
        dynamic_output_correlation: {
          joined: { kind: "aggregate", source: "item", collapse: "innermost" }
        }
      },
      {
        id: "sink",
        type: "test.DynSink",
        is_streaming_input: true,
        input_mode: "stream",
        outputs: { output: "str" }
      }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "emit", sourceHandle: "item", target: "agg", targetHandle: "item" },
      { id: "e2", source: "agg", sourceHandle: "joined", target: "sink", targetHandle: "value" }
    ];

    const runner = new WorkflowRunner("j-dyn-stream", {
      resolveExecutor: (node) => {
        if (node.id === "emit") {
          return {
            async process() {
              return {};
            },
            async run(_inputs, outputs) {
              await outputs.emit("item", "x");
              await outputs.emit("item", "y");
            }
          };
        }
        if (node.id === "agg") {
          return {
            async process() {
              return {};
            },
            async run(inputs, outputs) {
              const parts: string[] = [];
              const indices: number[] = [];
              for await (const env of inputs.streamWithEnvelope("item")) {
                expect(Object.keys(env.correlation_lineage)).toEqual(["emit:item"]);
                indices.push(env.correlation_lineage["emit:item"].index);
                parts.push(String(env.data));
              }
              expect(indices).toEqual([0, 1]);
              await outputs.emit("joined", parts.join(","));
            }
          };
        }
        return {
          async process() {
            return {};
          },
          async run(inputs) {
            for await (const env of inputs.streamWithEnvelope("value")) {
              receivedAggLineages.push({ ...env.correlation_lineage });
              collected.push(env.data);
            }
          }
        };
      }
    });

    const result = await runner.run(
      { job_id: "j-dyn-stream" },
      withExplicitNodeFlags({ nodes, edges })
    );
    expect(result.status).toBe("completed");
    expect(collected).toEqual(["x,y"]);
    // Collapsed innermost root `emit:item` must be stripped from the emitted lineage.
    expect(receivedAggLineages).toEqual([{}]);
  });

  it("shares a minted token across sibling handles in emitGroup for dynamic_output_correlation", async () => {
    const received: Array<{ left: unknown; right: unknown }> = [];
    const nodes: NodeDescriptor[] = [
      {
        id: "zip",
        type: "test.DynGroupEmit",
        is_streaming_input: true,
        input_mode: "stream",
        dynamic_outputs: { left: { type: "str" }, right: { type: "int" } },
        dynamic_output_correlation: {
          left: { kind: "iteration", source: "__execution__", group: "pair" },
          right: { kind: "iteration", source: "__execution__", group: "pair" }
        }
      },
      {
        id: "sink",
        type: "test.Sink",
        outputs: { output: "str" }
      }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "zip", sourceHandle: "left", target: "sink", targetHandle: "left" },
      { id: "e2", source: "zip", sourceHandle: "right", target: "sink", targetHandle: "right" }
    ];

    const runner = new WorkflowRunner("j-dyn-emit-group", {
      resolveExecutor: (node) => {
        if (node.id === "zip") {
          return {
            async process() {
              return {};
            },
            async run(_inputs, outputs) {
              await outputs.emitGroup({ left: "a", right: 1 });
              await outputs.emitGroup({ left: "b", right: 2 });
            }
          };
        }
        return {
          async process(inputs) {
            received.push({ left: inputs.left, right: inputs.right });
            return { output: `${inputs.left}:${inputs.right}` };
          }
        };
      }
    });

    const result = await runner.run(
      { job_id: "j-dyn-emit-group" },
      withExplicitNodeFlags({ nodes, edges })
    );
    expect(result.status).toBe("completed");
    expect(received).toEqual([
      { left: "a", right: 1 },
      { left: "b", right: 2 }
    ]);
  });

  it("rejects a loop body node declaring aggregate via dynamic_output_correlation", () => {
    const nodes: NodeDescriptor[] = [
      { id: "init", type: "test.Init", outputs: { output: "int" } },
      {
        id: "loop",
        type: LOOP_NODE_TYPE,
        outputs: { value: "int", index: "int", done: "int" }
      },
      {
        id: "agg",
        type: "test.DynAgg",
        input_mode: "stream",
        dynamic_outputs: { total: { type: "int" } },
        dynamic_output_correlation: {
          total: { kind: "aggregate", source: "x", collapse: "innermost" }
        }
      }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "init", sourceHandle: "output", target: "loop", targetHandle: "initial" },
      { id: "e2", source: "loop", sourceHandle: "value", target: "agg", targetHandle: "x" },
      { id: "e3", source: "agg", sourceHandle: "total", target: "loop", targetHandle: "next" }
    ];

    const result = analyzeCorrelation({ nodes, edges });
    expect(
      result.issues.some(
        (i) => i.nodeId === "agg" && i.message.includes("aggregates a stream inside the body of loop")
      )
    ).toBe(true);
  });
});

describe("4. runner: __control_output__ single delivery and stop event preservation", () => {
  it("delivers __control_output__ once when the control edge sourceHandle is __control_output__", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const nodes: NodeDescriptor[] = [
      { id: "ctl", type: "test.Controller" },
      { id: "proc", type: "test.Processor", is_controlled: true }
    ];
    const edges: Edge[] = [
      {
        id: "c1",
        source: "ctl",
        sourceHandle: "__control_output__",
        target: "proc",
        targetHandle: "__control__",
        edge_type: "control"
      }
    ];

    const runner = new WorkflowRunner("j-ctrl-once", {
      resolveExecutor: (node) => {
        if (node.id === "ctl") {
          return {
            async process() {
              return { __control_output__: { brightness: 0.8 } };
            }
          };
        }
        return {
          async process(inputs) {
            calls.push({ ...inputs });
            return { output: inputs.brightness };
          }
        };
      }
    });

    const result = await runner.run(
      { job_id: "j-ctrl-once" },
      withExplicitNodeFlags({ nodes, edges })
    );
    expect(result.status).toBe("completed");
    expect(calls).toHaveLength(1);
    expect(calls[0].brightness).toBe(0.8);
  });

  it("preserves stop ControlEvents emitted via __control_output__ without wrapping them as run events", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const nodes: NodeDescriptor[] = [
      { id: "ctl", type: "test.Controller", is_streaming_output: true },
      { id: "proc", type: "test.Processor", is_controlled: true }
    ];
    const edges: Edge[] = [
      {
        id: "c1",
        source: "ctl",
        sourceHandle: "__control__",
        target: "proc",
        targetHandle: "__control__",
        edge_type: "control"
      }
    ];

    const runner = new WorkflowRunner("j-ctrl-stop", {
      resolveExecutor: (node) => {
        if (node.id === "ctl") {
          return {
            async process() {
              return {};
            },
            async *genProcess() {
              yield { __control_output__: { event_type: "run", properties: { step: 1 } } };
              yield { __control_output__: { event_type: "stop" } };
              yield { __control_output__: { event_type: "run", properties: { step: 2 } } };
            }
          };
        }
        return {
          async process(inputs) {
            calls.push({ ...inputs });
            return { output: inputs.step };
          }
        };
      }
    });

    const result = await runner.run(
      { job_id: "j-ctrl-stop" },
      withExplicitNodeFlags({ nodes, edges })
    );
    expect(result.status).toBe("completed");
    expect(calls).toHaveLength(1);
    expect(calls[0].step).toBe(1);
  });
});

describe("5. substitute-validator: parameterized list coverage and element validation", () => {
  it("requires ref resolution for list[image] and rejects list[any] coverage", () => {
    expect(hasFullValidatorCoverage({ imgs: "list[image]" }, false)).toBe(false);
    expect(hasFullValidatorCoverage({ imgs: "list[image]" }, true)).toBe(true);
    expect(hasFullValidatorCoverage({ grid: "list[list[image]]" }, false)).toBe(false);
    expect(hasFullValidatorCoverage({ grid: "list[list[image]]" }, true)).toBe(true);
    expect(hasFullValidatorCoverage({ xs: "list[any]" }, true)).toBe(false);
    expect(hasFullValidatorCoverage({ xs: "list[custom.Thing]" }, true)).toBe(false);
    expect(hasFullValidatorCoverage({ xs: "list[int]" }, false)).toBe(true);
  });

  it("validates elements of list[image], list[int], and rejects list[any]", async () => {
    const unresolvedImg = await validateSubstituteOutputs(
      { imgs: [{ type: "image", uri: "asset://missing" }] },
      { declaredOutputs: { imgs: "list[image]" }, resolveRef: async () => false }
    );
    expect(unresolvedImg.ok).toBe(false);
    expect(unresolvedImg.issues[0]).toContain("imgs[0]");
    expect(unresolvedImg.issues[0]).toContain("does not resolve");

    const noResolverImg = await validateSubstituteOutputs(
      { imgs: [{ type: "image", uri: "asset://ok" }] },
      { declaredOutputs: { imgs: "list[image]" } }
    );
    expect(noResolverImg.ok).toBe(false);

    const validImg = await validateSubstituteOutputs(
      { imgs: [{ type: "image", uri: "asset://ok" }] },
      { declaredOutputs: { imgs: "list[image]" }, resolveRef: async () => true }
    );
    expect(validImg.ok).toBe(true);

    const badInts = await validateSubstituteOutputs(
      { nums: [1, "two", 3] },
      { declaredOutputs: { nums: "list[int]" } }
    );
    expect(badInts.ok).toBe(false);
    expect(badInts.issues[0]).toContain("nums[1]");
    expect(badInts.issues[0]).toContain("integer");

    const goodInts = await validateSubstituteOutputs(
      { nums: [1, 2, 3] },
      { declaredOutputs: { nums: "list[int]" } }
    );
    expect(goodInts.ok).toBe(true);

    const anyList = await validateSubstituteOutputs(
      { xs: [] },
      { declaredOutputs: { xs: "list[any]" } }
    );
    expect(anyList.ok).toBe(false);
    expect(anyList.issues[0]).toContain("no runtime validation rule");
  });
});

describe("6. graph-utils: rewriteBypassedNodes on bypassed cycles and loops", () => {
  it("removes a bypassed self-looping node without leaving dangling edges", () => {
    const nodes: NodeDescriptor[] = [
      { id: "A", type: "test.A", outputs: { out: "str" } },
      {
        id: "B",
        type: "test.B",
        propertyTypes: { in: "str" },
        outputs: { out: "str" },
        ui_properties: { bypassed: true }
      },
      { id: "C", type: "test.C", propertyTypes: { in: "str" } }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "A", sourceHandle: "out", target: "B", targetHandle: "in" },
      { id: "e2", source: "B", sourceHandle: "out", target: "B", targetHandle: "in" },
      { id: "e3", source: "B", sourceHandle: "out", target: "C", targetHandle: "in" }
    ];

    const result = rewriteBypassedNodes({ nodes, edges });
    const remainingIds = new Set(result.nodes.map((n) => n.id));
    expect(result.nodes.map((n) => n.id)).toEqual(["A", "C"]);
    for (const edge of result.edges) {
      expect(remainingIds.has(edge.source)).toBe(true);
      expect(remainingIds.has(edge.target)).toBe(true);
    }
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0]).toMatchObject({
      source: "A",
      sourceHandle: "out",
      target: "C",
      targetHandle: "in"
    });
  });

  it("removes a bypassed Loop and its bypassed body without leaving dangling edges", () => {
    const nodes: NodeDescriptor[] = [
      { id: "A", type: "test.Init", outputs: { out: "str" } },
      {
        id: "L",
        type: LOOP_NODE_TYPE,
        propertyTypes: { initial: "str", next: "str" },
        outputs: { value: "str", done: "str" },
        ui_properties: { bypassed: true }
      },
      {
        id: "M",
        type: "test.Body",
        propertyTypes: { in: "str" },
        outputs: { out: "str" },
        ui_properties: { bypassed: true }
      },
      { id: "Out", type: "test.Out", propertyTypes: { in: "str" } }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "A", sourceHandle: "out", target: "L", targetHandle: "initial" },
      { id: "e2", source: "L", sourceHandle: "value", target: "M", targetHandle: "in" },
      { id: "e3", source: "M", sourceHandle: "out", target: "L", targetHandle: "next" },
      { id: "e4", source: "L", sourceHandle: "done", target: "Out", targetHandle: "in" }
    ];

    const result = rewriteBypassedNodes({ nodes, edges });
    const remainingIds = new Set(result.nodes.map((n) => n.id));
    expect(result.nodes.map((n) => n.id)).toEqual(["A", "Out"]);
    for (const edge of result.edges) {
      expect(remainingIds.has(edge.source)).toBe(true);
      expect(remainingIds.has(edge.target)).toBe(true);
    }
    expect(result.edges).toHaveLength(1);
    expect(result.edges[0]).toMatchObject({
      source: "A",
      sourceHandle: "out",
      target: "Out",
      targetHandle: "in"
    });
  });

  it("removes an isolated bypassed cycle with no external inputs and leaves zero dangling edges", () => {
    const nodes: NodeDescriptor[] = [
      {
        id: "B1",
        type: "test.B",
        propertyTypes: { in: "str" },
        outputs: { out: "str" },
        ui_properties: { bypassed: true }
      },
      {
        id: "B2",
        type: "test.B",
        propertyTypes: { in: "str" },
        outputs: { out: "str" },
        ui_properties: { bypassed: true }
      },
      { id: "Out", type: "test.Out", propertyTypes: { in: "str" } }
    ];
    const edges: Edge[] = [
      { id: "e1", source: "B1", sourceHandle: "out", target: "B2", targetHandle: "in" },
      { id: "e2", source: "B2", sourceHandle: "out", target: "B1", targetHandle: "in" },
      { id: "e3", source: "B2", sourceHandle: "out", target: "Out", targetHandle: "in" }
    ];

    const result = rewriteBypassedNodes({ nodes, edges });
    expect(result.nodes.map((n) => n.id)).toEqual(["Out"]);
    expect(result.edges).toEqual([]);
  });
});

describe("7. trigger-wakeup: deliverTriggerInput honors insertIfAbsent returning false", () => {
  it("returns false when insertIfAbsent loses a race and reports the input already existed", async () => {
    const backing = new MemoryTriggerInputStore();
    const sharedInbox = new MemoryDurableInboxStore();

    // Two service instances sharing one async store (simulating two workers)
    let releaseFirstHas!: () => void;
    let bothCheckedHas!: () => void;
    let hasCalls = 0;
    const gate = new Promise<void>((r) => (releaseFirstHas = r));
    const ready = new Promise<void>((r) => (bothCheckedHas = r));

    const racingStore: TriggerInputStore = {
      async has(inputId: string) {
        const present = backing.has(inputId);
        hasCalls += 1;
        if (hasCalls === 2) bothCheckedHas();
        await gate;
        return present;
      },
      async insertIfAbsent(input: TriggerInput) {
        return backing.insertIfAbsent(input);
      },
      findUnprocessed: (r, n, l) => backing.findUnprocessed(r, n, l),
      markProcessed: (id) => backing.markProcessed(id),
      cleanupProcessed: (r, n, h) => backing.cleanupProcessed(r, n, h),
      hasInputsFor: (r, n) => backing.hasInputsFor(r, n),
      deleteRun: (r) => backing.deleteRun(r)
    };

    const svcA = new TriggerWakeupService(sharedInbox, racingStore);
    const svcB = new TriggerWakeupService(sharedInbox, racingStore);

    const pA = svcA.deliverTriggerInput({
      runId: "run-1",
      nodeId: "trig-1",
      inputId: "dup-race-1",
      payload: { ok: true }
    });
    const pB = svcB.deliverTriggerInput({
      runId: "run-1",
      nodeId: "trig-1",
      inputId: "dup-race-1",
      payload: { ok: true }
    });

    await ready;
    releaseFirstHas();

    const results = await Promise.all([pA, pB]);
    expect(results.sort()).toEqual([false, true]);
  });
});
