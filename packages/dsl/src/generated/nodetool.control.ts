// Auto-generated — do not edit manually

import { createNode, Connectable, NodeWithOutputs, NodeOptions } from "../core.js";

// If — nodetool.control.If
export type IfInputs = {
  /** The condition to evaluate */
  condition?: Connectable<boolean>;
  /** The value to pass to the next node */
  value?: Connectable<unknown>;
};

export interface IfOutputs {
  if_true: any;
  if_false: any;
}

/**
 * Conditionally executes one of two branches based on a condition.
 * control, flow, condition, logic, else, true, false, switch, toggle, flow-control
 *
 * Use cases:
 * - Branch workflow based on conditions
 * - Handle different cases in data processing
 * - Implement decision logic
 */
export function if_(inputs: IfInputs, options?: NodeOptions): NodeWithOutputs<IfOutputs> {
  return createNode("nodetool.control.If", inputs, { id: options?.id, outputNames: ["if_true", "if_false"], outputTypes: {"if_true":"any","if_false":"any"}, streaming: true, inputMode: "buffered", outputCorrelation: {"if_true":{"kind":"forward","source":"value"},"if_false":{"kind":"forward","source":"value"}} });
}

// Loop — nodetool.control.Loop
export type LoopInputs = {
  /** The value the first iteration starts from. */
  initial?: Connectable<unknown>;
  /** The value for the next iteration. Wire it from the end of the loop body. */
  next?: Connectable<unknown>;
  /** Loop again while true. Wire it from the loop body. Unwired, the body runs max_iterations times. */
  condition?: Connectable<boolean>;
  /** Upper bound on how many times the body runs. The loop exits through done when it is reached. */
  max_iterations?: Connectable<number>;
};

export interface LoopOutputs {
  value: any;
  index: number;
  done: any;
}

/**
 * Repeat part of a workflow, using each result as the input for the next pass.
 * loop, repeat, while, until, iterate, retry, refine, feedback, cycle, flow-control
 *
 * Set Initial to the starting value. Connect Value to the nodes you want to repeat, then connect their result to Next. Index counts passes from 0.
 *
 * Connect a boolean result to Condition: true runs another pass, false sends the current Next value through Done. The nodes run at least once. Max Iterations also stops the loop. If Condition is unwired, the nodes run exactly Max Iterations times.
 *
 * Example: Start at 0, add 1 to Value, send the sum to Next, and send whether the sum is less than 3 to Condition. Done outputs 3.
 */
export function loop(inputs: LoopInputs, options?: NodeOptions): NodeWithOutputs<LoopOutputs> {
  return createNode("nodetool.control.Loop", inputs, { id: options?.id, outputNames: ["value", "index", "done"], outputTypes: {"value":"any","index":"int","done":"any"}, streaming: true, inputMode: "buffered", outputCorrelation: {"value":{"kind":"iteration","source":"initial","group":"loop"},"index":{"kind":"iteration","source":"initial","group":"loop"},"done":{"kind":"single","source":"initial"}} });
}

// For Each — nodetool.control.ForEach
export type ForEachInputs = {
  /** The list of items to iterate over. */
  input_list?: Connectable<unknown[]>;
  /** Maximum number of items to emit. -1 (default) emits the full list. Useful for testing pipelines on a small subset. */
  limit?: Connectable<number>;
};

export interface ForEachOutputs {
  output: any;
  index: number;
}

/**
 * Iterate over a list and emit each item sequentially.
 * iterator, loop, list, sequence, repeat, enumerate, stream, collection
 *
 * Use cases:
 * - Process each item of a collection in order
 * - Drive downstream nodes with individual elements
 */
export function forEach(inputs: ForEachInputs, options?: NodeOptions): NodeWithOutputs<ForEachOutputs> {
  return createNode("nodetool.control.ForEach", inputs, { id: options?.id, outputNames: ["output", "index"], outputTypes: {"output":"any","index":"int"}, streaming: true, inputMode: "buffered", outputCorrelation: {"output":{"kind":"iteration","source":"__execution__","group":"items"},"index":{"kind":"iteration","source":"__execution__","group":"items"}} });
}

// Asset Collection — nodetool.control.Collection
export type CollectionInputs = {
  /** The curated items, all of a single asset type. Emitted one at a time, in order. Usually populated by drag-and-drop in the editor. */
  items?: Connectable<unknown[]>;
};

export interface CollectionOutputs {
  output: any;
  index: number;
}

/**
 * A curated collection of assets of a single type. Streams each item one at a time for downstream processing.
 * collection, gallery, assets, curate, pick, winners, iterator, stream, batch
 *
 * Use cases:
 * - Hand-pick the best generations and feed them to the next step
 * - Gather assets dropped from the asset panel, files, or generation history
 * - Drive a downstream pipeline with a fixed set of media
 */
export function collection(inputs: CollectionInputs, options?: NodeOptions): NodeWithOutputs<CollectionOutputs> {
  return createNode("nodetool.control.Collection", inputs, { id: options?.id, outputNames: ["output", "index"], outputTypes: {"output":"any","index":"int"}, streaming: true, inputMode: "buffered", outputCorrelation: {"output":{"kind":"iteration","source":"__execution__","group":"items"},"index":{"kind":"iteration","source":"__execution__","group":"items"}} });
}

// Repeat Count — nodetool.control.RepeatCount
export type RepeatCountInputs = {
  /** Number of ticks to emit (0 emits nothing). */
  count?: Connectable<number>;
};

export interface RepeatCountOutputs {
  output: number;
  index: number;
}

/**
 * Emit N sequential ticks without needing an input list.
 * repeat, loop, count, times, iterate, batch
 *
 * Use cases:
 * - Run the same downstream step N times (e.g. generate N images from one prompt)
 * - Drive iteration by count instead of building a range list
 * - Pair with Collect to gather N results
 */
export function repeatCount(inputs: RepeatCountInputs, options?: NodeOptions): NodeWithOutputs<RepeatCountOutputs> {
  return createNode("nodetool.control.RepeatCount", inputs, { id: options?.id, outputNames: ["output", "index"], outputTypes: {"output":"int","index":"int"}, streaming: true, inputMode: "buffered", outputCorrelation: {"output":{"kind":"iteration","source":"__execution__","group":"items"},"index":{"kind":"iteration","source":"__execution__","group":"items"}} });
}

// Repeat Value — nodetool.control.RepeatValue
export type RepeatValueInputs = {
  /** Single value to emit on each tick. */
  value?: Connectable<unknown>;
  /** Number of times to emit the value (0 emits nothing). */
  count?: Connectable<number>;
};

export interface RepeatValueOutputs {
  output: any;
  index: number;
}

/**
 * Emit the same value N times without building a list first.
 * repeat, loop, duplicate, scalar, batch, stream
 *
 * Use cases:
 * - Run downstream steps N times with a wired prompt or parameter
 * - Repeat one image ref, text, or dict through a pipeline
 * - Pair with Collect to gather N results
 */
export function repeatValue(inputs: RepeatValueInputs, options?: NodeOptions): NodeWithOutputs<RepeatValueOutputs> {
  return createNode("nodetool.control.RepeatValue", inputs, { id: options?.id, outputNames: ["output", "index"], outputTypes: {"output":"any","index":"int"}, streaming: true, inputMode: "buffered", outputCorrelation: {"output":{"kind":"iteration","source":"__execution__","group":"items"},"index":{"kind":"iteration","source":"__execution__","group":"items"}} });
}

// Take — nodetool.control.Take
export type TakeInputs = {
  /** Streaming input — each item is forwarded until the limit is reached. */
  input_item?: Connectable<unknown>;
  /** Number of items to take from the head of the stream. */
  n?: Connectable<number>;
};

export interface TakeOutputs {
  output: any;
  index: number;
}

/**
 * Pass through the first N items of a stream and stop.
 * take, head, limit, first, stream, slice, sample, truncate
 *
 * Use cases:
 * - Test a pipeline on a small subset of inputs
 * - Cap expensive downstream work at N items
 * - Implement "first N matches" semantics over a stream
 */
export function take(inputs: TakeInputs, options?: NodeOptions): NodeWithOutputs<TakeOutputs> {
  return createNode("nodetool.control.Take", inputs, { id: options?.id, outputNames: ["output", "index"], outputTypes: {"output":"any","index":"int"}, streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"forward","source":"input_item"},"index":{"kind":"forward","source":"input_item"}} });
}

// Drop — nodetool.control.Drop
export type DropInputs = {
  /** Streaming input — items after the first N are forwarded. */
  input_item?: Connectable<unknown>;
  /** Number of items to drop from the head of the stream. */
  n?: Connectable<number>;
};

export interface DropOutputs {
  output: any;
  index: number;
}

/**
 * Skip the first N items of a stream, pass the rest through.
 * drop, skip, head, stream, slice, offset
 *
 * Use cases:
 * - Skip headers or warm-up items in a stream
 * - Pagination-style offsets
 * - Drop the first record from a CSV-like feed
 */
export function drop(inputs: DropInputs, options?: NodeOptions): NodeWithOutputs<DropOutputs> {
  return createNode("nodetool.control.Drop", inputs, { id: options?.id, outputNames: ["output", "index"], outputTypes: {"output":"any","index":"int"}, streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"forward","source":"input_item"},"index":{"kind":"forward","source":"input_item"}} });
}

// Take While — nodetool.control.TakeWhile
export type TakeWhileInputs = {
  /** Streaming input. */
  input_item?: Connectable<unknown>;
  /** Safe expression evaluated per item (comparisons, boolean logic, arithmetic, property access on `item`). Stream stops at the first item where the predicate is falsy. */
  predicate?: Connectable<string>;
};

export interface TakeWhileOutputs {
  output: any;
}

/**
 * Pass items through while a predicate is truthy. Stops at the first failure.
 * take, while, predicate, stream, prefix
 *
 * Use cases:
 * - Stream until a sentinel/terminator is reached
 * - Process items while a confidence threshold holds
 * - Cleaner than counting when N is unknown up front
 */
export function takeWhile(inputs: TakeWhileInputs, options?: NodeOptions): NodeWithOutputs<TakeWhileOutputs, "output"> {
  return createNode("nodetool.control.TakeWhile", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"forward","source":"input_item"}} });
}

// Drop While — nodetool.control.DropWhile
export type DropWhileInputs = {
  /** Streaming input. */
  input_item?: Connectable<unknown>;
  /** Safe expression evaluated per item (comparisons, boolean logic, arithmetic, property access on `item`). Items are dropped until the predicate first returns falsy; everything after is passed through. */
  predicate?: Connectable<string>;
};

export interface DropWhileOutputs {
  output: any;
}

/**
 * Drop items while a predicate is truthy, then pass everything after.
 * drop, skip, while, predicate, stream, suffix
 *
 * Use cases:
 * - Skip leading whitespace, headers, or warm-up
 * - Wait for a stream to enter a steady state
 * - Predicate-based version of Drop(N)
 */
export function dropWhile(inputs: DropWhileInputs, options?: NodeOptions): NodeWithOutputs<DropWhileOutputs, "output"> {
  return createNode("nodetool.control.DropWhile", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"forward","source":"input_item"}} });
}

// Filter Equal — nodetool.control.FilterEqual
export type FilterEqualInputs = {
  /** Streaming input — items pass through if they equal the target value. */
  input_item?: Connectable<unknown>;
  /** Target value. Items deep-equal to this are passed through. */
  value?: Connectable<unknown>;
  /** When true, pass items NOT equal to the target value. */
  invert?: Connectable<boolean>;
};

export interface FilterEqualOutputs {
  output: any;
}

/**
 * Pass items through only when they equal a target value.
 * filter, equal, match, predicate, stream, where
 *
 * Use cases:
 * - Keep only items matching a status, label, or category
 * - Drop sentinel/null markers from a stream
 * - Select rows by an exact id
 */
export function filterEqual(inputs: FilterEqualInputs, options?: NodeOptions): NodeWithOutputs<FilterEqualOutputs, "output"> {
  return createNode("nodetool.control.FilterEqual", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"forward","source":"input_item"}} });
}

// Filter (Expression) — nodetool.control.FilterCode
export type FilterCodeInputs = {
  /** Streaming input — each item is tested against the predicate. */
  input_item?: Connectable<unknown>;
  /** Safe expression evaluated per item (comparisons, boolean logic, arithmetic, property access). The current value is bound to `item`. Examples: `item > 0`, `item.score > 0.5`, `typeof item === 'string'`. */
  predicate?: Connectable<string>;
};

export interface FilterCodeOutputs {
  output: any;
}

/**
 * Pass items through when a safe expression returns truthy (comparisons, boolean logic, arithmetic, property access on `item`).
 * filter, predicate, expression, condition, stream, where
 *
 * Use cases:
 * - Keep items matching arbitrary criteria (e.g. item.score > 0.5)
 * - Drop empty or malformed records
 * - Custom field-based filtering
 */
export function filterCode(inputs: FilterCodeInputs, options?: NodeOptions): NodeWithOutputs<FilterCodeOutputs, "output"> {
  return createNode("nodetool.control.FilterCode", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"forward","source":"input_item"}} });
}

// Chunk — nodetool.control.Chunk
export type ChunkInputs = {
  /** Streaming input — items are buffered into batches of size N. */
  input_item?: Connectable<unknown>;
  /** Number of items per batch. */
  size?: Connectable<number>;
};

export interface ChunkOutputs {
  output: any[];
  index: number;
}

/**
 * Group every N items into a list and emit as a batch. Trailing partial batch is emitted at end of stream.
 * chunk, batch, group, window, buffer, stream
 *
 * Use cases:
 * - Batched LLM/API calls without giving up streaming
 * - Window-based aggregation
 * - Group rows for bulk inserts
 */
export function chunk(inputs: ChunkInputs, options?: NodeOptions): NodeWithOutputs<ChunkOutputs> {
  return createNode("nodetool.control.Chunk", inputs, { id: options?.id, outputNames: ["output", "index"], outputTypes: {"output":"list[any]","index":"int"}, streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"iteration","source":"input_item","group":"batch"},"index":{"kind":"iteration","source":"input_item","group":"batch"}} });
}

// Last — nodetool.control.Last
export type LastInputs = {
  /** Streaming input — only the final value is forwarded. */
  input_item?: Connectable<unknown>;
};

export interface LastOutputs {
  output: any;
}

/**
 * Emit only the final item of a stream.
 * last, final, tail, fold, stream, reduce
 *
 * Use cases:
 * - Keep the final answer from an agent token stream
 * - Pick the most recent item in a feed
 * - Cheap fold to a single value
 */
export function last(inputs: LastInputs, options?: NodeOptions): NodeWithOutputs<LastOutputs, "output"> {
  return createNode("nodetool.control.Last", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"aggregate","source":"input_item","collapse":"innermost"}} });
}

// Count — nodetool.control.Count
export type CountInputs = {
  /** Streaming input — items are counted but not forwarded. */
  input_item?: Connectable<unknown>;
};

export interface CountOutputs {
  output: number;
}

/**
 * Emit the total number of items when the stream ends.
 * count, length, size, total, fold, stream
 *
 * Use cases:
 * - Report how many items a pipeline produced
 * - Measure stream throughput without buffering items
 * - Avoid collecting just to call .length
 */
export function count(inputs: CountInputs, options?: NodeOptions): NodeWithOutputs<CountOutputs, "output"> {
  return createNode("nodetool.control.Count", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"int"}, defaultOutput: "output", streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"aggregate","source":"input_item","collapse":"innermost"}} });
}

// Distinct — nodetool.control.Distinct
export type DistinctInputs = {
  /** Streaming input — duplicate items are dropped. */
  input_item?: Connectable<unknown>;
  /** Optional safe expression for the dedup key (property access on `item`, plus comparisons, boolean logic, and arithmetic). Examples: `item.id`, `item.url`. Empty means use the whole item. */
  key?: Connectable<string>;
};

export interface DistinctOutputs {
  output: any;
}

/**
 * Drop duplicate items from a stream. Optional key expression for grouping.
 * distinct, unique, dedup, deduplicate, stream, set
 *
 * Use cases:
 * - Deduplicate URLs, ids, or records
 * - Keep only the first sighting of each value
 * - Field-based dedup with a key expression
 */
export function distinct(inputs: DistinctInputs, options?: NodeOptions): NodeWithOutputs<DistinctOutputs, "output"> {
  return createNode("nodetool.control.Distinct", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"forward","source":"input_item"}} });
}

// Tap — nodetool.control.Tap
export type TapInputs = {
  /** Streaming input — forwarded unchanged after logging. */
  input_item?: Connectable<unknown>;
  /** Label printed alongside each logged item. */
  label?: Connectable<string>;
};

export interface TapOutputs {
  output: any;
}

/**
 * Passthrough that logs each item to the console as a side effect.
 * tap, log, debug, inspect, peek, side-effect, stream
 *
 * Use cases:
 * - Inspect a streaming pipeline without altering it
 * - Add lightweight per-item logging
 * - Debug intermediate stages of a workflow
 */
export function tap(inputs: TapInputs, options?: NodeOptions): NodeWithOutputs<TapOutputs, "output"> {
  return createNode("nodetool.control.Tap", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"forward","source":"input_item"}} });
}

// Collect — nodetool.control.Collect
export type CollectInputs = {
  /** The input item to collect. */
  input_item?: Connectable<unknown>;
};

export interface CollectOutputs {
  output: any[];
}

/**
 * Collect items until the end of the stream and return them as a list.
 * collector, aggregate, list, stream
 *
 * Use cases:
 * - Gather results from multiple processing steps
 * - Collect streaming data into batches
 * - Aggregate outputs from parallel operations
 */
export function collect(inputs: CollectInputs, options?: NodeOptions): NodeWithOutputs<CollectOutputs, "output"> {
  return createNode("nodetool.control.Collect", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"list[any]"}, defaultOutput: "output", streamingInput: true, inputMode: "stream", outputCorrelation: {"output":{"kind":"aggregate","source":"input_item","collapse":"innermost"}} });
}

// Reroute — nodetool.control.Reroute
export type RerouteInputs = {
  /** Value to pass through unchanged */
  input_value?: Connectable<unknown>;
};

export interface RerouteOutputs {
  output: any;
}

/**
 * Pass data through unchanged for tidier workflow layouts.
 * reroute, passthrough, organize, tidy, flow, connection, redirect
 *
 * Use cases:
 * - Organize complex workflows by routing connections
 * - Create cleaner visual layouts
 * - Redirect data flow without modification
 */
export function reroute(inputs: RerouteInputs, options?: NodeOptions): NodeWithOutputs<RerouteOutputs, "output"> {
  return createNode("nodetool.control.Reroute", inputs, { id: options?.id, outputNames: ["output"], outputTypes: {"output":"any"}, defaultOutput: "output", streaming: true, inputMode: "buffered", outputCorrelation: {"output":{"kind":"forward","source":"input_value"}} });
}

// Switch — nodetool.control.Switch
export type SwitchInputs = {
  /** The value to match against cases. */
  value?: Connectable<unknown>;
  /** List of values to match against. The first match wins. */
  cases?: Connectable<unknown[]>;
  /** The data to route to the matched output. */
  input?: Connectable<unknown>;
};

export interface SwitchOutputs {
  matched: any;
  default: any;
  index: number;
}

/**
 * Multi-branch routing: match a value against cases and route to the matching output.
 * control, switch, match, case, branch, route, multi-branch, flow-control
 *
 * Use cases:
 * - Route data based on string/number matching
 * - Implement multi-way branching logic
 * - Replace chains of If nodes
 */
export function switch_(inputs: SwitchInputs, options?: NodeOptions): NodeWithOutputs<SwitchOutputs> {
  return createNode("nodetool.control.Switch", inputs, { id: options?.id, outputNames: ["matched", "default", "index"], outputTypes: {"matched":"any","default":"any","index":"int"}, streaming: true, inputMode: "buffered", outputCorrelation: {"matched":{"kind":"forward","source":"input"},"default":{"kind":"forward","source":"input"},"index":{"kind":"single","source":"input"}} });
}

// Fallback — nodetool.control.TryCatch
export type TryCatchInputs = {
  /** The value to pass through. When null/undefined, the fallback is used. */
  value?: Connectable<unknown>;
  /** Value to return when the input value is null/undefined. */
  fallback?: Connectable<unknown>;
};

export interface TryCatchOutputs {
  output: any;
  error: string;
  has_error: boolean;
}

/**
 * Substitute a fallback value when the input is null or undefined. Does not catch exceptions — it only detects a missing value and swaps in the fallback.
 * control, fallback, default, null, undefined, missing, coalesce, flow-control
 *
 * Use cases:
 * - Provide a default when an upstream step produced no value
 * - Detect missing values in workflows
 * - Flag whether the fallback was used
 */
export function tryCatch(inputs: TryCatchInputs, options?: NodeOptions): NodeWithOutputs<TryCatchOutputs> {
  return createNode("nodetool.control.TryCatch", inputs, { id: options?.id, outputNames: ["output", "error", "has_error"], outputTypes: {"output":"any","error":"str","has_error":"bool"}, streaming: true, inputMode: "buffered", outputCorrelation: {"output":{"kind":"forward","source":"value"},"error":{"kind":"single","source":"value"},"has_error":{"kind":"single","source":"value"}} });
}

// Zip — nodetool.control.Zip
export type ZipInputs = {
  /** Left iteration source. */
  left?: Connectable<unknown>;
  /** Right iteration source. */
  right?: Connectable<unknown>;
  /** Maximum number of unmatched items to buffer before failing. §7. */
  max_unmatched_pairs?: Connectable<number>;
};

export interface ZipOutputs {
  left: any;
  right: any;
  index: number;
}

/**
 * Pair items from two independent iteration sources by matched index within the common parent.
 * zip, pair, combine, merge, join, index, stream, iterate
 *
 * Use cases:
 * - Combine matching items from two parallel streams
 * - Pair inputs and outputs by position
 * - Merge two iteration sources into tuples
 */
export function zip(inputs: ZipInputs, options?: NodeOptions): NodeWithOutputs<ZipOutputs> {
  return createNode("nodetool.control.Zip", inputs, { id: options?.id, outputNames: ["left", "right", "index"], outputTypes: {"left":"any","right":"any","index":"int"}, streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"left":{"kind":"iteration","source":"__execution__","group":"zip"},"right":{"kind":"iteration","source":"__execution__","group":"zip"},"index":{"kind":"iteration","source":"__execution__","group":"zip"}} });
}

// Cross — nodetool.control.Cross
export type CrossInputs = {
  /** Left iteration source. */
  left?: Connectable<unknown>;
  /** Right iteration source. */
  right?: Connectable<unknown>;
  /** Maximum number of pairs to emit. Buffering both sides without a cap can blow memory. */
  max_output_count?: Connectable<number>;
};

export interface CrossOutputs {
  left: any;
  right: any;
}

/**
 * Emit the cartesian product of two iteration sources within their common parent.
 * cross, cartesian, product, combine, pairs, matrix, stream, iterate
 *
 * Use cases:
 * - Generate every combination of two input sets
 * - Build a grid of parameter combinations
 * - Pair each item of one stream with all items of another
 */
export function cross(inputs: CrossInputs, options?: NodeOptions): NodeWithOutputs<CrossOutputs> {
  return createNode("nodetool.control.Cross", inputs, { id: options?.id, outputNames: ["left", "right"], outputTypes: {"left":"any","right":"any"}, streaming: true, streamingInput: true, inputMode: "stream", outputCorrelation: {"left":{"kind":"iteration","source":"__execution__","group":"cross"},"right":{"kind":"iteration","source":"__execution__","group":"cross"}} });
}
