/**
 * Types for the guest half of the workflow DSL (`core.js`).
 *
 * Hand-written beside the hand-written `core.js`, and kept to the wiring model
 * the generated namespace declarations import: handles, the node a factory
 * returns, and the graph `workflow()` produces. The host checks guest programs
 * against these declarations before they run, so a field that is wrong here
 * either rejects a valid program or passes a broken one.
 */

/** One output slot of one node: what an edge starts from. */
export interface OutputHandle<T> {
  readonly __handle: true;
  /** The producing node's id. */
  readonly source: string;
  /** The producing node's output slot. */
  readonly sourceHandle: string;
  /** The slot's runtime type name (`image`, `str`, `list[int]`), when known. */
  readonly valueType?: string;
  /** Carries the slot's value type for the checker; never set at run time. */
  readonly __phantom?: T;
}

/** A node with exactly one output, which wires as that output. */
export interface SingleOutputNode<T> {
  readonly defaultOutputHandle: OutputHandle<T>;
}

type Wire<T> = OutputHandle<T> | SingleOutputNode<T>;

/**
 * What an input accepts: a literal value, a handle or single-output node of
 * the same type, or, for a `list[...]` input, an array of handles (one edge
 * per element) or one element handle. The runner wraps a single value that
 * reaches a list input in a one-element list (`coerceToDeclaredType`), so an
 * image wired into an `images` input is a valid graph. An array may not mix
 * handles and literals.
 */
export type Connectable<T> =
  | T
  | Wire<T>
  | (T extends readonly (infer E)[] ? Wire<E> | readonly Wire<E>[] : never);

export type OutputSlot<TOutputs extends object> = Extract<keyof TOutputs, string>;

type IsUnion<T, TWhole = T> = T extends TWhole
  ? [TWhole] extends [T]
    ? false
    : true
  : never;

type DefaultOutputSlot<TOutputs extends object> = [OutputSlot<TOutputs>] extends [never]
  ? undefined
  : IsUnion<OutputSlot<TOutputs>> extends false
    ? OutputSlot<TOutputs>
    : undefined;

/**
 * `node.output()` returns the default slot's handle and exists only on a node
 * with one output. `node.output("slot")` names a slot the node has.
 */
export interface OutputAccessor<
  TOutputs extends object,
  TDefault extends OutputSlot<TOutputs> | undefined = undefined
> {
  (): TDefault extends OutputSlot<TOutputs> ? OutputHandle<TOutputs[TDefault]> : never;
  <K extends OutputSlot<TOutputs>>(slot: K): OutputHandle<TOutputs[K]>;
}

export interface DslNode<
  TOutputs extends object,
  TDefault extends OutputSlot<TOutputs> | undefined = DefaultOutputSlot<TOutputs>
> {
  readonly defaultOutputHandle: [DefaultOutputSlot<TOutputs>] extends [undefined]
    ? undefined
    : TDefault extends OutputSlot<TOutputs>
      ? OutputHandle<TOutputs[TDefault]>
      : undefined;
  /** The node's id: readable, from its type (`resize`, `resize_2`). */
  readonly nodeId: string;
  readonly nodeType: string;
  readonly inputs: Record<string, unknown>;
  readonly output: OutputAccessor<TOutputs, TDefault>;
}

export type OutputHandles<TOutputs extends object> = {
  readonly [K in OutputSlot<TOutputs>]: OutputHandle<TOutputs[K]>;
};

export type NamedOutputs<TOutputs extends object> = {
  readonly outputs: OutputHandles<TOutputs>;
} & (string extends keyof TOutputs
  ? object
  : {
      readonly [K in Exclude<
        OutputSlot<TOutputs>,
        keyof DslNode<TOutputs> | "outputs" | "then" | "constructor" | "__proto__"
      >]: OutputHandle<TOutputs[K]>;
    });

/** What a generated node function returns. */
export type NodeWithOutputs<
  TOutputs extends object,
  TDefault extends OutputSlot<TOutputs> | undefined = DefaultOutputSlot<TOutputs>
> = DslNode<TOutputs, TDefault> & NamedOutputs<TOutputs>;

/** Optional authored identity. The generated wrappers do not forward it. */
export interface NodeOptions {
  id?: string;
}

export interface CreateNodeOptions extends NodeOptions {
  streaming?: boolean;
  streamingInput?: boolean;
  outputNames?: readonly string[];
  defaultOutput?: string;
  multiOutput?: boolean;
  outputTypes?: Record<string, string>;
  dynamicOutputs?: Record<string, { type: string; type_args: never[] }>;
  inputMode?: string;
  outputCorrelation?: Record<string, unknown>;
}

/** A node in the kernel graph shape `workflow()` returns. */
export interface WorkflowNode {
  readonly id: string;
  readonly type: string;
  readonly properties: Record<string, unknown>;
  readonly is_streaming_output?: boolean;
  readonly is_streaming_input?: boolean;
  readonly dynamic_outputs?: Record<string, { type: string; type_args: never[] }>;
  readonly input_mode?: string;
  readonly output_correlation?: Record<string, unknown>;
}

/** An edge in the kernel graph shape `workflow()` returns. */
export interface WorkflowEdge {
  readonly id: string;
  readonly source: string;
  readonly sourceHandle: string;
  readonly target: string;
  readonly targetHandle: string;
}

/** `{nodes, edges}`: hand it to `validate_workflow` or `create_workflow`. */
export interface Workflow {
  readonly nodes: WorkflowNode[];
  readonly edges: WorkflowEdge[];
}

/** Anything `workflow()` can walk back from: a node this program built. */
export interface WorkflowTerminal {
  readonly nodeId: string;
}

export declare function createNode<
  TOutputs extends object = Record<string, unknown>,
  TDefault extends OutputSlot<TOutputs> | undefined = DefaultOutputSlot<TOutputs>
>(
  nodeType: string,
  inputs: Record<string, unknown>,
  opts?: CreateNodeOptions
): NodeWithOutputs<TOutputs, TDefault>;

export declare function isOutputHandle(value: unknown): value is OutputHandle<unknown>;

export declare function resolveConnection(value: unknown): OutputHandle<unknown> | undefined;

/** Collect the graph reachable from `terminals` and reset the registry. */
export declare function workflow(...terminals: WorkflowTerminal[]): Workflow;

/** @internal */
export declare function withBuildScope<T>(
  build: () => T,
  capture?: (handle: OutputHandle<unknown>) => OutputHandle<unknown>
): T;

/** @internal */
export declare function withNodeScope<T>(id: string | undefined, build: () => T): T;

/** @internal */
export declare function connectionIdentity(handle: OutputHandle<unknown>): object;

/** @internal */
export declare function connectionSlot(handle: OutputHandle<unknown>): string;
