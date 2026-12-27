import { BaseNode, prop } from "@nodetool-ai/node-sdk";
import type { StreamingInputs, StreamingOutputs } from "@nodetool-ai/node-sdk";
import {
  EMPTY_LINEAGE,
  LOOP_ITERATION_GROUP,
  type CorrelationLineage,
  type CorrelationToken,
  type InputMode,
  type OutputCorrelation
} from "@nodetool-ai/protocol";
import { tagAsUniversal } from "@nodetool-ai/nodes-utils";
import { compileSafePredicate, compileSafeKey } from "./safe-expression.js";
import {
  DEFAULT_MAX_ITERATIONS,
  MAX_ITERATIONS_LIMIT
} from "@nodetool-ai/kernel";
import type { MessageEnvelopeLike } from "@nodetool-ai/runtime";

function projectParentLineage(
  lineage: CorrelationLineage,
  parentScope: ReadonlyArray<string>,
  missingRootMessage: (root: string) => string
): { key: string; lineage: CorrelationLineage } {
  if (parentScope.length === 0) {
    return { key: "", lineage: EMPTY_LINEAGE };
  }
  const parts: string[] = [];
  const parentLineage: Record<string, CorrelationToken> = {};
  for (const root of parentScope) {
    const tok = Object.hasOwn(lineage, root) ? lineage[root] : undefined;
    if (!tok) {
      throw new Error(missingRootMessage(root));
    }
    parts.push(`${root}=${tok.index}`);
    parentLineage[root] = tok;
  }
  return { key: parts.join(","), lineage: parentLineage };
}

export class IfNode extends BaseNode {
  static readonly nodeType = "nodetool.control.If";
  static readonly retrySafe = true;
  static readonly title = "If";
  static readonly description =
    "Conditionally executes one of two branches based on a condition.\n    control, flow, condition, logic, else, true, false, switch, toggle, flow-control\n\n    Use cases:\n    - Branch workflow based on conditions\n    - Handle different cases in data processing\n    - Implement decision logic";
  static readonly metadataOutputTypes = {
    if_true: "any",
    if_false: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["value", "condition"];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    if_true: { kind: "forward", source: "value" },
    if_false: { kind: "forward", source: "value" }
  } satisfies Record<string, OutputCorrelation>;
  @prop({
    type: "bool",
    default: false,
    title: "Condition",
    description: "The condition to evaluate"
  })
  declare condition: boolean;

  @prop({
    type: "any",
    default: [],
    title: "Value",
    description: "The value to pass to the next node"
  })
  declare value: unknown;

  async process(): Promise<Record<string, unknown>> {
    const condition = Boolean(this.condition ?? false);
    const value = this.value ?? null;

    // Emit only the taken branch. Omitting the other key means no message is
    // sent on that output, so the untaken branch's inbox closes empty and the
    // actor skips those nodes instead of running them on their defaults
    // (`_runCorrelatedImpl`, "received nothing" check) — the skip cascades down
    // the whole untaken subgraph.
    if (condition) {
      return { if_true: value };
    }
    return { if_false: value };
  }
}

/**
 * Runs a loop body until a condition turns false. The body is wired from
 * `value`/`index` back into `next`/`condition`, the only way a workflow graph
 * may contain a cycle. The kernel runs this node in its own actor mode
 * (`packages/kernel/src/loop.ts`); `process()` is never called during a run.
 * Design: docs/workflow-loops.md.
 */
export class LoopNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Loop";
  static readonly title = "Loop";
  static readonly description =
    "Repeat part of a workflow, using each result as the input for the next pass.\n    loop, repeat, while, until, iterate, retry, refine, feedback, cycle, flow-control\n\n    Set Initial to the starting value. Connect Value to the nodes you want to repeat, then connect their result to Next. Index counts passes from 0.\n\n    Connect a boolean result to Condition: true runs another pass, false sends the current Next value through Done. The nodes run at least once. Max Iterations also stops the loop. If Condition is unwired, the nodes run exactly Max Iterations times.\n\n    Example: Start at 0, add 1 to Value, send the sum to Next, and send whether the sum is less than 3 to Condition. Done outputs 3.";
  static readonly metadataOutputTypes = {
    value: "any",
    index: "int",
    done: "any"
  };
  static readonly inlineFields = ["max_iterations"];
  static readonly inputFields = ["initial", "next", "condition"];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    value: { kind: "iteration", source: "initial", group: LOOP_ITERATION_GROUP },
    index: { kind: "iteration", source: "initial", group: LOOP_ITERATION_GROUP },
    done: { kind: "single", source: "initial" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Initial",
    description: "The value the first iteration starts from."
  })
  declare initial: unknown;

  @prop({
    type: "any",
    default: null,
    title: "Next",
    description:
      "The value for the next iteration. Wire it from the end of the loop body."
  })
  declare next: unknown;

  @prop({
    type: "bool",
    default: true,
    title: "Condition",
    description:
      "Loop again while true. Wire it from the loop body. Unwired, the body runs max_iterations times."
  })
  declare condition: boolean;

  @prop({
    type: "int",
    default: DEFAULT_MAX_ITERATIONS,
    min: 1,
    max: MAX_ITERATIONS_LIMIT,
    title: "Max Iterations",
    description:
      "Upper bound on how many times the body runs. The loop exits through done when it is reached."
  })
  declare max_iterations: number;

  async process(): Promise<Record<string, unknown>> {
    throw new Error(
      "Loop runs only inside a workflow: wire its value into a loop body and the body's result back into next."
    );
  }
}

export class ForEachNode extends BaseNode {
  static readonly nodeType = "nodetool.control.ForEach";
  static readonly retrySafe = true;
  static readonly title = "For Each";
  static readonly description =
    "Iterate over a list and emit each item sequentially.\n    iterator, loop, list, sequence, repeat, enumerate, stream, collection\n\n    Use cases:\n    - Process each item of a collection in order\n    - Drive downstream nodes with individual elements";
  static readonly metadataOutputTypes = {
    output: "any",
    index: "int"
  };
  static readonly inlineFields = ["limit"];
  static readonly inputFields = ["input_list"];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "iteration", source: "__execution__", group: "items" },
    index: { kind: "iteration", source: "__execution__", group: "items" }
  } satisfies Record<string, OutputCorrelation>;
  @prop({
    type: "list[any]",
    default: [],
    title: "Input List",
    description: "The list of items to iterate over."
  })
  declare input_list: unknown[];

  @prop({
    type: "int",
    default: -1,
    title: "Limit",
    description:
      "Maximum number of items to emit. -1 (default) emits the full list. " +
      "Useful for testing pipelines on a small subset."
  })
  declare limit: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async *genProcess(): AsyncGenerator<Record<string, unknown>> {
    const values = this.input_list ?? [];
    const list = Array.isArray(values) ? values : [values];
    const rawLimit = Number(this.limit ?? -1);
    const cap =
      Number.isFinite(rawLimit) && rawLimit >= 0 ? rawLimit : list.length;

    for (const [index, item] of list.entries()) {
      if (index >= cap) break;
      yield { output: item, index };
    }
  }
}

export class AssetCollectionNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Collection";
  static readonly retrySafe = true;
  static readonly title = "Asset Collection";
  static readonly description =
    "A curated collection of assets of a single type. Streams each item one at a time for downstream processing.\n    collection, gallery, assets, curate, pick, winners, iterator, stream, batch\n\n    Use cases:\n    - Hand-pick the best generations and feed them to the next step\n    - Gather assets dropped from the asset panel, files, or generation history\n    - Drive a downstream pipeline with a fixed set of media";
  static readonly metadataOutputTypes = {
    output: "any",
    index: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = [];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "iteration", source: "__execution__", group: "items" },
    index: { kind: "iteration", source: "__execution__", group: "items" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "list[any]",
    default: [],
    title: "Items",
    description:
      "The curated items, all of a single asset type. Emitted one at a time, " +
      "in order. Usually populated by drag-and-drop in the editor."
  })
  declare items: unknown[];

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async *genProcess(): AsyncGenerator<Record<string, unknown>> {
    const values = this.items ?? [];
    const list = Array.isArray(values) ? values : [values];
    for (const [index, item] of list.entries()) {
      yield { output: item, index };
    }
  }
}

/** Output handles RepeatCountNode.genProcess() emits. */
type RepeatCountNodeStreamOutputs = {
  output: number;
  index: number;
};

export class RepeatCountNode extends BaseNode {
  static readonly nodeType = "nodetool.control.RepeatCount";
  static readonly retrySafe = true;
  static readonly title = "Repeat Count";
  static readonly description =
    "Emit N sequential ticks without needing an input list.\n    repeat, loop, count, times, iterate, batch\n\n    Use cases:\n    - Run the same downstream step N times (e.g. generate N images from one prompt)\n    - Drive iteration by count instead of building a range list\n    - Pair with Collect to gather N results";
  static readonly metadataOutputTypes = {
    output: "int",
    index: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = [];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "iteration", source: "__execution__", group: "items" },
    index: { kind: "iteration", source: "__execution__", group: "items" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "int",
    default: 1,
    min: 0,
    title: "Count",
    description: "Number of ticks to emit (0 emits nothing)."
  })
  declare count: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async *genProcess(): AsyncGenerator<RepeatCountNodeStreamOutputs> {
    const total = Math.max(0, Math.floor(Number(this.count ?? 0)));
    for (let index = 0; index < total; index++) {
      yield { output: index, index };
    }
  }
}

export class RepeatValueStreamNode extends BaseNode {
  static readonly nodeType = "nodetool.control.RepeatValue";
  static readonly retrySafe = true;
  static readonly title = "Repeat Value";
  static readonly description =
    "Emit the same value N times without building a list first.\n    repeat, loop, duplicate, scalar, batch, stream\n\n    Use cases:\n    - Run downstream steps N times with a wired prompt or parameter\n    - Repeat one image ref, text, or dict through a pipeline\n    - Pair with Collect to gather N results";
  static readonly metadataOutputTypes = {
    output: "any",
    index: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["value"];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "iteration", source: "__execution__", group: "items" },
    index: { kind: "iteration", source: "__execution__", group: "items" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Value",
    description: "Single value to emit on each tick."
  })
  declare value: unknown;

  @prop({
    type: "int",
    default: 1,
    min: 0,
    title: "Count",
    description: "Number of times to emit the value (0 emits nothing)."
  })
  declare count: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async *genProcess(): AsyncGenerator<Record<string, unknown>> {
    const value = this.value ?? null;
    const total = Math.max(0, Math.floor(Number(this.count ?? 0)));
    for (let index = 0; index < total; index++) {
      yield { output: value, index };
    }
  }
}

export class TakeNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Take";
  static readonly retrySafe = true;
  static readonly title = "Take";
  static readonly description =
    "Pass through the first N items of a stream and stop.\n    take, head, limit, first, stream, slice, sample, truncate\n\n    Use cases:\n    - Test a pipeline on a small subset of inputs\n    - Cap expensive downstream work at N items\n    - Implement \"first N matches\" semantics over a stream";
  static readonly metadataOutputTypes = {
    output: "any",
    index: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_item" },
    index: { kind: "forward", source: "input_item" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — each item is forwarded until the limit is reached."
  })
  declare input_item: unknown;

  @prop({
    type: "int",
    default: 1,
    title: "N",
    description: "Number of items to take from the head of the stream."
  })
  declare n: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const rawN = Number(this.n ?? 1);
    const cap = Number.isFinite(rawN) && rawN > 0 ? Math.floor(rawN) : 0;
    if (cap === 0) return;

    let emitted = 0;
    for await (const item of inputs.stream("input_item")) {
      if (emitted < cap) {
        await outputs.emit("output", item);
        await outputs.emit("index", emitted);
        emitted += 1;
        if (emitted === cap) {
          outputs.complete("output");
          outputs.complete("index");
        }
      }
      // Continue draining without re-emitting so upstream can finish cleanly.
    }
  }
}

export class CollectNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Collect";
  static readonly retrySafe = true;
  static readonly title = "Collect";
  static readonly description =
    "Collect items until the end of the stream and return them as a list.\n    collector, aggregate, list, stream\n\n    Use cases:\n    - Gather results from multiple processing steps\n    - Collect streaming data into batches\n    - Aggregate outputs from parallel operations";
  static readonly metadataOutputTypes = {
    output: "list[any]"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "aggregate", source: "input_item", collapse: "innermost" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: [],
    title: "Input Item",
    description: "The input item to collect."
  })
  declare input_item: unknown;

  async process(): Promise<Record<string, unknown>> {
    return { output: [] };
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const inputScope = inputs.scopeFor("input_item");
    const parentScope = inputScope.length > 1 ? inputScope.slice(0, -1) : [];
    if (parentScope.length === 0) {
      const items: unknown[] = [];
      for await (const item of inputs.stream("input_item")) {
        items.push(item);
      }
      await outputs.emit("output", items);
      return;
    }

    const groups = new Map<
      string,
      { lineage: CorrelationLineage; items: unknown[] }
    >();
    for await (const env of inputs.streamWithEnvelope("input_item")) {
      const { key, lineage } = projectParentLineage(
        env.correlation_lineage,
        parentScope,
        (root) =>
          `Collect received an envelope missing parent root "${root}" — ` +
          `upstream correlation failed to propagate the parent token.`
      );
      let group = groups.get(key);
      if (!group) {
        group = { lineage, items: [] };
        groups.set(key, group);
      }
      group.items.push(env.data);
    }
    for (const group of groups.values()) {
      await outputs.emit("output", group.items, { lineage: group.lineage });
    }
  }
}

export class RerouteNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Reroute";
  static readonly retrySafe = true;
  static readonly title = "Reroute";
  static readonly description =
    "Pass data through unchanged for tidier workflow layouts.\n    reroute, passthrough, organize, tidy, flow, connection, redirect\n\n    Use cases:\n    - Organize complex workflows by routing connections\n    - Create cleaner visual layouts\n    - Redirect data flow without modification";
  static readonly metadataOutputTypes = {
    output: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_value"];

  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_value" }
  } satisfies Record<string, OutputCorrelation>;
  @prop({
    type: "any",
    default: [],
    title: "Input Value",
    description: "Value to pass through unchanged"
  })
  declare input_value: unknown;

  async process(): Promise<Record<string, unknown>> {
    return { output: this.input_value ?? null };
  }
}

export class SwitchNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Switch";
  static readonly retrySafe = true;
  static readonly title = "Switch";
  static readonly description =
    "Multi-branch routing: match a value against cases and route to the matching output.\n    control, switch, match, case, branch, route, multi-branch, flow-control\n\n    Use cases:\n    - Route data based on string/number matching\n    - Implement multi-way branching logic\n    - Replace chains of If nodes";
  static readonly metadataOutputTypes = {
    matched: "any",
    default: "any",
    index: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["value", "cases", "input"];
  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    matched: { kind: "forward", source: "input" },
    default: { kind: "forward", source: "input" },
    index: { kind: "single", source: "input" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: "",
    title: "Value",
    description: "The value to match against cases."
  })
  declare value: unknown;

  @prop({
    type: "list[any]",
    default: [],
    title: "Cases",
    description: "List of values to match against. The first match wins."
  })
  declare cases: unknown[];

  @prop({
    type: "any",
    default: null,
    title: "Input",
    description: "The data to route to the matched output."
  })
  declare input: unknown;

  async process(): Promise<Record<string, unknown>> {
    const value = this.value;
    const cases = Array.isArray(this.cases) ? this.cases : [];
    const input = this.input ?? null;

    // Emit only the relevant branch (matched or default); the other key is
    // omitted so no message is sent on that output. `index` is always emitted.
    for (let i = 0; i < cases.length; i++) {
      if (deepEqual(value, cases[i])) {
        return { matched: input, index: i };
      }
    }
    return { default: input, index: -1 };
  }
}

export class TryCatchNode extends BaseNode {
  static readonly nodeType = "nodetool.control.TryCatch";
  static readonly retrySafe = true;
  static readonly title = "Fallback";
  static readonly description =
    "Substitute a fallback value when the input is null or undefined. Does not catch exceptions — it only detects a missing value and swaps in the fallback.\n    control, fallback, default, null, undefined, missing, coalesce, flow-control\n\n    Use cases:\n    - Provide a default when an upstream step produced no value\n    - Detect missing values in workflows\n    - Flag whether the fallback was used";
  static readonly metadataOutputTypes = {
    output: "any",
    error: "str",
    has_error: "bool"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["value", "fallback"];
  static readonly inputMode: InputMode = "buffered";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "value" },
    error: { kind: "single", source: "value" },
    has_error: { kind: "single", source: "value" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Value",
    description: "The value to pass through. When null/undefined, the fallback is used."
  })
  declare value: unknown;

  @prop({
    type: "any",
    default: null,
    title: "Fallback",
    description: "Value to return when the input value is null/undefined."
  })
  declare fallback: unknown;

  async process(): Promise<Record<string, unknown>> {
    const value = this.value;
    if (value !== null && value !== undefined) {
      return { output: value, error: "", has_error: false };
    }
    return {
      output: this.fallback ?? null,
      error: "Value is null or undefined",
      has_error: true
    };
  }
}

export class DropNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Drop";
  static readonly retrySafe = true;
  static readonly title = "Drop";
  static readonly description =
    "Skip the first N items of a stream, pass the rest through.\n    drop, skip, head, stream, slice, offset\n\n    Use cases:\n    - Skip headers or warm-up items in a stream\n    - Pagination-style offsets\n    - Drop the first record from a CSV-like feed";
  static readonly metadataOutputTypes = {
    output: "any",
    index: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_item" },
    index: { kind: "forward", source: "input_item" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — items after the first N are forwarded."
  })
  declare input_item: unknown;

  @prop({
    type: "int",
    default: 1,
    title: "N",
    description: "Number of items to drop from the head of the stream."
  })
  declare n: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const rawN = Number(this.n ?? 0);
    const skipCount =
      Number.isFinite(rawN) && rawN > 0 ? Math.floor(rawN) : 0;

    let seen = 0;
    let emitted = 0;
    for await (const item of inputs.stream("input_item")) {
      if (seen < skipCount) {
        seen += 1;
        continue;
      }
      await outputs.emit("output", item);
      await outputs.emit("index", emitted);
      emitted += 1;
    }
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

export class FilterEqualNode extends BaseNode {
  static readonly nodeType = "nodetool.control.FilterEqual";
  static readonly retrySafe = true;
  static readonly title = "Filter Equal";
  static readonly description =
    "Pass items through only when they equal a target value.\n    filter, equal, match, predicate, stream, where\n\n    Use cases:\n    - Keep only items matching a status, label, or category\n    - Drop sentinel/null markers from a stream\n    - Select rows by an exact id";
  static readonly metadataOutputTypes = {
    output: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item", "value"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_item" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — items pass through if they equal the target value."
  })
  declare input_item: unknown;

  @prop({
    type: "any",
    default: null,
    title: "Value",
    description: "Target value. Items deep-equal to this are passed through."
  })
  declare value: unknown;

  @prop({
    type: "bool",
    default: false,
    title: "Invert",
    description: "When true, pass items NOT equal to the target value."
  })
  declare invert: boolean;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const invert = Boolean(this.invert);
    const hasWiredValue =
      inputs.hasStream("value") || Boolean(inputs.hasBuffered?.("value"));
    const valueScope = hasWiredValue ? inputs.scopeFor("value") : [];
    const inputScope = inputs.scopeFor("input_item");

    const emitOrDrop = async (
      env: MessageEnvelopeLike,
      target: unknown
    ): Promise<void> => {
      const eq = deepEqual(env.data, target);
      if (eq !== invert) {
        await outputs.forward("output", env);
      } else {
        await outputs.drop("output", env);
      }
    };

    if (
      hasWiredValue &&
      valueScope.length > 0 &&
      valueScope.length <= inputScope.length
    ) {
      const targets = new Map<string, unknown>();
      const pending = new Map<string, MessageEnvelopeLike[]>();

      const valueLoop = (async () => {
        for await (const env of inputs.streamWithEnvelope("value")) {
          const { key } = projectParentLineage(
            env.correlation_lineage,
            valueScope,
            (root) =>
              `FilterEqual received a "value" envelope missing root "${root}".`
          );
          targets.set(key, env.data);
          const waiting = pending.get(key);
          if (waiting) {
            pending.delete(key);
            for (const itemEnv of waiting) {
              await emitOrDrop(itemEnv, env.data);
            }
          }
        }
      })();

      const itemLoop = (async () => {
        for await (const env of inputs.streamWithEnvelope("input_item")) {
          const { key } = projectParentLineage(
            env.correlation_lineage,
            valueScope,
            (root) =>
              `FilterEqual received an "input_item" envelope missing root "${root}".`
          );
          if (targets.has(key)) {
            await emitOrDrop(env, targets.get(key));
          } else {
            let waiting = pending.get(key);
            if (!waiting) {
              waiting = [];
              pending.set(key, waiting);
            }
            waiting.push(env);
          }
        }
      })();

      await Promise.all([valueLoop, itemLoop]);
      for (const waiting of pending.values()) {
        for (const itemEnv of waiting) {
          await outputs.drop("output", itemEnv);
        }
      }
      return;
    }

    const target = hasWiredValue
      ? await inputs.first("value", this.value)
      : this.value;
    for await (const env of inputs.streamWithEnvelope("input_item")) {
      await emitOrDrop(env, target);
    }
  }
}

export class FilterCodeNode extends BaseNode {
  static readonly nodeType = "nodetool.control.FilterCode";
  static readonly title = "Filter (Expression)";
  static readonly description =
    "Pass items through when a safe expression returns truthy (comparisons, boolean logic, arithmetic, property access on `item`).\n    filter, predicate, expression, condition, stream, where\n\n    Use cases:\n    - Keep items matching arbitrary criteria (e.g. item.score > 0.5)\n    - Drop empty or malformed records\n    - Custom field-based filtering";
  static readonly metadataOutputTypes = {
    output: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_item" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — each item is tested against the predicate."
  })
  declare input_item: unknown;

  @prop({
    type: "str",
    default: "true",
    title: "Predicate",
    description:
      "Safe expression evaluated per item (comparisons, boolean logic, arithmetic, property access). The current value is bound to `item`. Examples: `item > 0`, `item.score > 0.5`, `typeof item === 'string'`."
  })
  declare predicate: string;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const test = compileSafePredicate(String(this.predicate ?? "true"));
    for await (const item of inputs.stream("input_item")) {
      if (test(item)) {
        await outputs.emit("output", item);
      }
    }
  }
}

export class ChunkNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Chunk";
  static readonly retrySafe = true;
  static readonly title = "Chunk";
  static readonly description =
    "Group every N items into a list and emit as a batch. Trailing partial batch is emitted at end of stream.\n    chunk, batch, group, window, buffer, stream\n\n    Use cases:\n    - Batched LLM/API calls without giving up streaming\n    - Window-based aggregation\n    - Group rows for bulk inserts";
  static readonly metadataOutputTypes = {
    output: "list[any]",
    index: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "iteration", source: "input_item", group: "batch" },
    index: { kind: "iteration", source: "input_item", group: "batch" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — items are buffered into batches of size N."
  })
  declare input_item: unknown;

  @prop({
    type: "int",
    default: 10,
    title: "Size",
    description: "Number of items per batch."
  })
  declare size: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const rawSize = Number(this.size ?? 10);
    const size =
      Number.isFinite(rawSize) && rawSize > 0 ? Math.floor(rawSize) : 1;

    let buffer: unknown[] = [];
    let batchIndex = 0;
    for await (const item of inputs.stream("input_item")) {
      buffer.push(item);
      if (buffer.length >= size) {
        await outputs.emitGroup({ output: buffer, index: batchIndex });
        batchIndex += 1;
        buffer = [];
      }
    }
    if (buffer.length > 0) {
      await outputs.emitGroup({ output: buffer, index: batchIndex });
    }
  }
}

export class LastNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Last";
  static readonly retrySafe = true;
  static readonly title = "Last";
  static readonly description =
    "Emit only the final item of a stream.\n    last, final, tail, fold, stream, reduce\n\n    Use cases:\n    - Keep the final answer from an agent token stream\n    - Pick the most recent item in a feed\n    - Cheap fold to a single value";
  static readonly metadataOutputTypes = {
    output: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "aggregate", source: "input_item", collapse: "innermost" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — only the final value is forwarded."
  })
  declare input_item: unknown;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const inputScope = inputs.scopeFor("input_item");
    const parentScope = inputScope.length > 1 ? inputScope.slice(0, -1) : [];
    if (parentScope.length === 0) {
      let last: unknown = null;
      let seen = false;
      for await (const item of inputs.stream("input_item")) {
        last = item;
        seen = true;
      }
      if (seen) {
        await outputs.emit("output", last);
      }
      return;
    }

    const groups = new Map<
      string,
      { lineage: CorrelationLineage; last: unknown }
    >();
    for await (const env of inputs.streamWithEnvelope("input_item")) {
      const { key, lineage } = projectParentLineage(
        env.correlation_lineage,
        parentScope,
        (root) =>
          `Last received an envelope missing parent root "${root}" — ` +
          `upstream correlation failed to propagate the parent token.`
      );
      const group = groups.get(key);
      if (group) {
        group.last = env.data;
      } else {
        groups.set(key, { lineage, last: env.data });
      }
    }
    for (const group of groups.values()) {
      await outputs.emit("output", group.last, { lineage: group.lineage });
    }
  }
}

/** Output handles CountStreamNode.process() emits. */
type CountStreamNodeOutputs = {
  output: number;
};

export class CountStreamNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Count";
  static readonly retrySafe = true;
  static readonly title = "Count";
  static readonly description =
    "Emit the total number of items when the stream ends.\n    count, length, size, total, fold, stream\n\n    Use cases:\n    - Report how many items a pipeline produced\n    - Measure stream throughput without buffering items\n    - Avoid collecting just to call .length";
  static readonly metadataOutputTypes = {
    output: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "aggregate", source: "input_item", collapse: "innermost" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — items are counted but not forwarded."
  })
  declare input_item: unknown;

  async process(): Promise<CountStreamNodeOutputs> {
    return { output: 0 };
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const inputScope = inputs.scopeFor("input_item");
    const parentScope = inputScope.length > 1 ? inputScope.slice(0, -1) : [];
    if (parentScope.length === 0) {
      let count = 0;
      for await (const _ of inputs.stream("input_item")) {
        count += 1;
      }
      await outputs.emit("output", count);
      return;
    }

    const groups = new Map<
      string,
      { lineage: CorrelationLineage; count: number }
    >();
    for await (const env of inputs.streamWithEnvelope("input_item")) {
      const { key, lineage } = projectParentLineage(
        env.correlation_lineage,
        parentScope,
        (root) =>
          `Count received an envelope missing parent root "${root}" — ` +
          `upstream correlation failed to propagate the parent token.`
      );
      const group = groups.get(key);
      if (group) {
        group.count += 1;
      } else {
        groups.set(key, { lineage, count: 1 });
      }
    }
    for (const group of groups.values()) {
      await outputs.emit("output", group.count, { lineage: group.lineage });
    }
  }
}

function wholeItemKey(item: unknown): string {
  try {
    return JSON.stringify(item);
  } catch {
    return String(item);
  }
}

function distinctKey(
  item: unknown,
  keyFn: ((item: unknown) => unknown) | null
): string {
  if (keyFn) {
    const key = keyFn(item);
    if (key !== undefined) {
      if (
        typeof key === "string" ||
        typeof key === "number" ||
        typeof key === "boolean"
      ) {
        return String(key);
      }
      try {
        return JSON.stringify(key);
      } catch {
        // fall through to whole-item key
      }
    }
  }
  return wholeItemKey(item);
}

export class DistinctNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Distinct";
  static readonly retrySafe = true;
  static readonly title = "Distinct";
  static readonly description =
    "Drop duplicate items from a stream. Optional key expression for grouping.\n    distinct, unique, dedup, deduplicate, stream, set\n\n    Use cases:\n    - Deduplicate URLs, ids, or records\n    - Keep only the first sighting of each value\n    - Field-based dedup with a key expression";
  static readonly metadataOutputTypes = {
    output: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_item" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — duplicate items are dropped."
  })
  declare input_item: unknown;

  @prop({
    type: "str",
    default: "",
    title: "Key",
    description:
      "Optional safe expression for the dedup key (property access on `item`, plus comparisons, boolean logic, and arithmetic). Examples: `item.id`, `item.url`. Empty means use the whole item."
  })
  declare key: string;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const keyExpr = String(this.key ?? "").trim();
    const keyFn = keyExpr ? compileSafeKey(keyExpr) : null;
    const seen = new Set<string>();
    for await (const item of inputs.stream("input_item")) {
      const k = distinctKey(item, keyFn);
      if (!seen.has(k)) {
        seen.add(k);
        await outputs.emit("output", item);
      }
    }
  }
}

export class TakeWhileNode extends BaseNode {
  static readonly nodeType = "nodetool.control.TakeWhile";
  static readonly retrySafe = true;
  static readonly title = "Take While";
  static readonly description =
    "Pass items through while a predicate is truthy. Stops at the first failure.\n    take, while, predicate, stream, prefix\n\n    Use cases:\n    - Stream until a sentinel/terminator is reached\n    - Process items while a confidence threshold holds\n    - Cleaner than counting when N is unknown up front";
  static readonly metadataOutputTypes = {
    output: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_item" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input."
  })
  declare input_item: unknown;

  @prop({
    type: "str",
    default: "true",
    title: "Predicate",
    description:
      "Safe expression evaluated per item (comparisons, boolean logic, arithmetic, property access on `item`). Stream stops at the first item where the predicate is falsy."
  })
  declare predicate: string;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const test = compileSafePredicate(String(this.predicate ?? "true"));
    let stopped = false;
    for await (const item of inputs.stream("input_item")) {
      if (stopped) continue;
      if (!test(item)) {
        stopped = true;
        outputs.complete("output");
        continue;
      }
      await outputs.emit("output", item);
    }
  }
}

export class DropWhileNode extends BaseNode {
  static readonly nodeType = "nodetool.control.DropWhile";
  static readonly retrySafe = true;
  static readonly title = "Drop While";
  static readonly description =
    "Drop items while a predicate is truthy, then pass everything after.\n    drop, skip, while, predicate, stream, suffix\n\n    Use cases:\n    - Skip leading whitespace, headers, or warm-up\n    - Wait for a stream to enter a steady state\n    - Predicate-based version of Drop(N)";
  static readonly metadataOutputTypes = {
    output: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_item" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input."
  })
  declare input_item: unknown;

  @prop({
    type: "str",
    default: "false",
    title: "Predicate",
    description:
      "Safe expression evaluated per item (comparisons, boolean logic, arithmetic, property access on `item`). Items are dropped until the predicate first returns falsy; everything after is passed through."
  })
  declare predicate: string;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const test = compileSafePredicate(String(this.predicate ?? "false"));
    let dropping = true;
    for await (const item of inputs.stream("input_item")) {
      if (dropping) {
        if (test(item)) continue;
        dropping = false;
      }
      await outputs.emit("output", item);
    }
  }
}

export class TapNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Tap";
  static readonly title = "Tap";
  static readonly description =
    "Passthrough that logs each item to the console as a side effect.\n    tap, log, debug, inspect, peek, side-effect, stream\n\n    Use cases:\n    - Inspect a streaming pipeline without altering it\n    - Add lightweight per-item logging\n    - Debug intermediate stages of a workflow";
  static readonly metadataOutputTypes = {
    output: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["input_item"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    output: { kind: "forward", source: "input_item" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Input Item",
    description: "Streaming input — forwarded unchanged after logging."
  })
  declare input_item: unknown;

  @prop({
    type: "str",
    default: "tap",
    title: "Label",
    description: "Label printed alongside each logged item."
  })
  declare label: string;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const label = String(this.label ?? "tap");
    for await (const item of inputs.stream("input_item")) {
      // eslint-disable-next-line no-console
      console.log(`[${label}]`, item);
      await outputs.emit("output", item);
    }
  }
}

/**
 * Zip — explicit join for two independent iteration sources.
 *
 * §7 of docs/correlation-design.md. Pairs values by matched iteration
 * `index` within the longest common parent prefix. V1 accepts at most one
 * differing iteration root per input after the prefix; deeper differences
 * must be aggregated or zipped in stages first. Emits a new iteration root
 * `${node.id}:zip` so downstream nodes see one ordinary correlated stream.
 *
 * Pairing strategy (matches the analyzer's static facts):
 *   1. `inputs.invocationScope()` is the common parent prefix.
 *   2. For each handle, `inputs.scopeFor(handle)` minus the parent prefix
 *      is the set of "differing" roots; V1 requires exactly one.
 *   3. Bucket key per arrival = `parentKey | differingIndex`. Pair when both
 *      sides have a value for the same bucket key.
 *   4. Emit via `outputs.emitGroup({ left, right, index })` so all three
 *      sibling handles share one minted `${nodeId}:zip` token — the actor
 *      mints once per emitGroup call.
 */
export class ZipNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Zip";
  static readonly retrySafe = true;
  static readonly title = "Zip";
  static readonly description =
    "Pair items from two independent iteration sources by matched index within the common parent.\n    zip, pair, combine, merge, join, index, stream, iterate\n\n    Use cases:\n    - Combine matching items from two parallel streams\n    - Pair inputs and outputs by position\n    - Merge two iteration sources into tuples";
  static readonly metadataOutputTypes = {
    left: "any",
    right: "any",
    index: "int"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["left", "right"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly isJoinNode = true;
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    left: { kind: "iteration", source: "__execution__", group: "zip" },
    right: { kind: "iteration", source: "__execution__", group: "zip" },
    index: { kind: "iteration", source: "__execution__", group: "zip" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Left",
    description: "Left iteration source."
  })
  declare left: unknown;

  @prop({
    type: "any",
    default: null,
    title: "Right",
    description: "Right iteration source."
  })
  declare right: unknown;

  @prop({
    type: "int",
    default: 1024,
    title: "Max Unmatched Pairs",
    description:
      "Maximum number of unmatched items to buffer before failing. §7."
  })
  declare max_unmatched_pairs: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const limit = Math.max(1, Number(this.max_unmatched_pairs ?? 1024));
    const parentScope = inputs.invocationScope();
    const parentSet = new Set(parentScope);

    const findDiffering = (handle: string): string => {
      const scope = inputs.scopeFor(handle);
      const differing = scope.filter((r) => !parentSet.has(r));
      if (differing.length !== 1) {
        throw new Error(
          `Zip handle "${handle}" must have exactly one iteration root ` +
            `after the common parent prefix; got ${differing.length} ` +
            `(${differing.join(", ") || "none"}). Aggregate or zip in stages.`
        );
      }
      return differing[0];
    };
    const leftDiff = findDiffering("left");
    const rightDiff = findDiffering("right");

    const bucketKey = (
      env: { correlation_lineage: CorrelationLineage },
      diff: string
    ) => {
      // Canonical projection in scope order — matches analyzeCorrelation.
      // Missing parent tokens indicate an upstream correlation bug; we
      // fail fast rather than collapsing distinct parents into the same
      // bucket (which would silently cross-pair items from independent
      // parent scopes). §7.
      const parent = projectParentLineage(
        env.correlation_lineage,
        parentScope,
        (root) =>
          `Zip received an envelope missing parent root "${root}" — ` +
          `the analyzer requires the common parent prefix to be present ` +
          `on both sides. Upstream correlation likely failed to mint or ` +
          `propagate the parent token.`
      );
      const tok = Object.hasOwn(env.correlation_lineage, diff)
        ? env.correlation_lineage[diff]
        : undefined;
      if (!tok) {
        throw new Error(
          `Zip received an envelope on a side missing its differing ` +
            `root "${diff}" — upstream did not mint a token.`
        );
      }
      return {
        key: `${parent.key}|${tok.index}`,
        index: tok.index,
        parentLineage: parent.lineage
      };
    };

    interface Pending {
      data: unknown;
      index: number;
      parentLineage: CorrelationLineage;
    }
    const lefts = new Map<string, Pending>();
    const rights = new Map<string, Pending>();

    // A duplicate bucket key means upstream emitted two values with the same
    // iteration index; overwriting would silently drop the first one. §7.
    const setOnce = (
      side: Map<string, Pending>,
      handle: string,
      key: string,
      pending: Pending
    ) => {
      if (side.has(key)) {
        throw new Error(
          `Zip received a duplicate item for bucket "${key}" on handle ` +
            `"${handle}" — upstream emitted two values with the same ` +
            `iteration index.`
        );
      }
      side.set(key, pending);
    };

    const tryEmit = async () => {
      for (const [key, l] of lefts) {
        const r = rights.get(key);
        if (!r) continue;
        lefts.delete(key);
        rights.delete(key);
        // emitGroup mints one shared zip token; all three sibling handles
        // (left, right, index) end up as the SAME logical item downstream,
        // preserving the common parent lineage.
        await outputs.emitGroup(
          {
            left: l.data,
            right: r.data,
            index: l.index
          },
          { lineage: l.parentLineage }
        );
      }
    };

    const watchLimit = () => {
      if (lefts.size > limit || rights.size > limit) {
        throw new Error(
          `Zip node "${(this as { id?: string }).id ?? "?"}" exceeded ` +
            `max_unmatched_pairs (${limit}). §7 — likely one side is missing values.`
        );
      }
    };

    const leftLoop = (async () => {
      for await (const env of inputs.streamWithEnvelope("left")) {
        const { key, index, parentLineage } = bucketKey(env, leftDiff);
        setOnce(lefts, "left", key, { data: env.data, index, parentLineage });
        watchLimit();
        await tryEmit();
      }
    })();
    const rightLoop = (async () => {
      for await (const env of inputs.streamWithEnvelope("right")) {
        const { key, index, parentLineage } = bucketKey(env, rightDiff);
        setOnce(rights, "right", key, { data: env.data, index, parentLineage });
        watchLimit();
        await tryEmit();
      }
    })();
    await Promise.all([leftLoop, rightLoop]);
    await tryEmit();
  }
}

/**
 * Cross — cartesian product of two iteration sources within their common
 * parent prefix. §7.
 *
 * V1 buffers both sides until their scopes close for the common parent key
 * and errors before emitting more than `max_output_count` pairs.
 */
export class CrossNode extends BaseNode {
  static readonly nodeType = "nodetool.control.Cross";
  static readonly retrySafe = true;
  static readonly title = "Cross";
  static readonly description =
    "Emit the cartesian product of two iteration sources within their common parent.\n    cross, cartesian, product, combine, pairs, matrix, stream, iterate\n\n    Use cases:\n    - Generate every combination of two input sets\n    - Build a grid of parameter combinations\n    - Pair each item of one stream with all items of another";
  static readonly metadataOutputTypes = {
    left: "any",
    right: "any"
  };
  static readonly inlineFields = [];
  static readonly inputFields = ["left", "right"];

  static readonly isStreamingInput = true;
  static readonly inputMode: InputMode = "stream";
  static readonly isJoinNode = true;
  static readonly outputCorrelation: Record<string, OutputCorrelation> = {
    left: { kind: "iteration", source: "__execution__", group: "cross" },
    right: { kind: "iteration", source: "__execution__", group: "cross" }
  } satisfies Record<string, OutputCorrelation>;

  @prop({
    type: "any",
    default: null,
    title: "Left",
    description: "Left iteration source."
  })
  declare left: unknown;

  @prop({
    type: "any",
    default: null,
    title: "Right",
    description: "Right iteration source."
  })
  declare right: unknown;

  @prop({
    type: "int",
    default: 1024,
    title: "Max Output Count",
    description:
      "Maximum number of pairs to emit. Buffering both sides without a cap can blow memory."
  })
  declare max_output_count: number;

  async process(): Promise<Record<string, unknown>> {
    return {};
  }

  async run(
    inputs: StreamingInputs,
    outputs: StreamingOutputs
  ): Promise<void> {
    const limit = Math.max(1, Number(this.max_output_count ?? 1024));
    const parentScope = inputs.invocationScope();
    const projectCrossParent = (env: {
      correlation_lineage: CorrelationLineage;
    }) =>
      // Fail fast on missing parent tokens; collapsing distinct parents
      // into the empty bucket would generate cross-products across
      // independent parent scopes. §7.
      projectParentLineage(
        env.correlation_lineage,
        parentScope,
        (root) =>
          `Cross received an envelope missing parent root "${root}" — ` +
          `the analyzer requires the common parent prefix to be present ` +
          `on both sides.`
      );

    // Group each side by parent key so the cartesian product stays within
    // a shared parent scope. Cross-parent products are not what Cross is
    // for; they would conflate independent items.
    const leftByParent = new Map<
      string,
      { lineage: CorrelationLineage; items: unknown[] }
    >();
    const rightByParent = new Map<string, unknown[]>();

    const leftLoop = (async () => {
      for await (const env of inputs.streamWithEnvelope("left")) {
        const { key: pk, lineage } = projectCrossParent(env);
        let bucket = leftByParent.get(pk);
        if (!bucket) {
          bucket = { lineage, items: [] };
          leftByParent.set(pk, bucket);
        }
        bucket.items.push(env.data);
      }
    })();
    const rightLoop = (async () => {
      for await (const env of inputs.streamWithEnvelope("right")) {
        const { key: pk } = projectCrossParent(env);
        let bucket = rightByParent.get(pk);
        if (!bucket) {
          bucket = [];
          rightByParent.set(pk, bucket);
        }
        bucket.push(env.data);
      }
    })();
    await Promise.all([leftLoop, rightLoop]);

    let emitted = 0;
    for (const [pk, leftBucket] of leftByParent) {
      const rights = rightByParent.get(pk);
      if (!rights) continue;
      for (const l of leftBucket.items) {
        for (const r of rights) {
          if (emitted >= limit) {
            throw new Error(
              `Cross node exceeded max_output_count (${limit}); ` +
                `truncate the inputs or raise the limit. §7.`
            );
          }
          // emitGroup mints one shared cross token per pair so left and
          // right end up as the SAME logical item downstream, preserving
          // the common parent lineage.
          await outputs.emitGroup(
            { left: l, right: r },
            { lineage: leftBucket.lineage }
          );
          emitted++;
        }
      }
    }
  }
}

export const CONTROL_NODES = tagAsUniversal([
  IfNode,
  LoopNode,
  ForEachNode,
  AssetCollectionNode,
  RepeatCountNode,
  RepeatValueStreamNode,
  TakeNode,
  DropNode,
  TakeWhileNode,
  DropWhileNode,
  FilterEqualNode,
  FilterCodeNode,
  ChunkNode,
  LastNode,
  CountStreamNode,
  DistinctNode,
  TapNode,
  CollectNode,
  RerouteNode,
  SwitchNode,
  TryCatchNode,
  ZipNode,
  CrossNode
]);
