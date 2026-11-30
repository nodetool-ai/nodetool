// Built from @nodetool-ai/dsl by scripts/build.mjs — do not edit
import { type Connectable, type OutputHandle, type SingleOutputNode, type NodeOptions, type Workflow, type WorkflowTerminal } from "./core.js";
import type { ImageRef, AudioRef, VideoRef } from "./types.js";
/** Workflow parameter type with an optional explicit fallback. */
export interface InputType<T, Optional extends boolean = boolean> {
    readonly type: string;
    readonly optionalInput: Optional;
    readonly fallback?: T;
    readonly __type?: T;
    optional(): InputType<T | null, true>;
    optional(value: T): InputType<T, true>;
}
/** The workflow parameter descriptors {@link t} offers. */
export interface InputTypes {
    string(): InputType<string, false>;
    int(): InputType<number, false>;
    float(): InputType<number, false>;
    boolean(): InputType<boolean, false>;
    image(): InputType<ImageRef, false>;
    audio(): InputType<AudioRef, false>;
    video(): InputType<VideoRef, false>;
    value<T = unknown>(): InputType<T, false>;
    list<T>(item: InputType<T>): InputType<T[], false>;
}
/** Descriptors for symbolic workflow inputs. Optional values default to null. */
export declare const t: Readonly<InputTypes>;
export type InputSchema = Record<string, InputType<unknown>>;
type InputValue<S> = S extends InputType<infer T> ? T : never;
export type WorkflowParams<I extends InputSchema> = {
    [K in keyof I as I[K] extends InputType<unknown, true> ? never : K]: InputValue<I[K]>;
} & {
    [K in keyof I as I[K] extends InputType<unknown, true> ? K : never]?: InputValue<I[K]>;
};
export type SymbolicInputs<I extends InputSchema> = {
    readonly [K in keyof I]: OutputHandle<InputValue<I[K]>>;
};
export type WorkflowValues<O extends Record<string, unknown>> = {
    [K in keyof O]: O[K] extends OutputHandle<infer V> ? V : O[K] extends SingleOutputNode<infer V> ? V : O[K];
};
export type WorkflowBuilder<I extends InputSchema, O extends Record<string, unknown>> = (inputs: SymbolicInputs<I>) => O;
export type WorkflowDefinition<I extends InputSchema, O extends Record<string, unknown>> = Workflow & {
    (params: {
        [K in keyof WorkflowParams<I>]: Connectable<WorkflowParams<I>[K]>;
    }, options?: NodeOptions): O;
    readonly inputSchema: I;
    readonly outputNames: readonly string[];
    toJSON(): Workflow;
};
/** Build a legacy graph or a callable graph with a typed parameter schema. */
export declare function workflow<I extends InputSchema, O extends Record<string, unknown>>(schema: I, builder: WorkflowBuilder<I, O>): WorkflowDefinition<I, O>;
export declare function workflow(...terminals: WorkflowTerminal[]): Workflow;
/** Runtime port type used when lowering typed helpers to existing graph nodes. */
export declare function valueType(value: unknown): string;
/** @internal Build a callable workflow using the ordinary graph representation. */
export declare function defineWorkflow<I extends InputSchema, O extends Record<string, unknown>>(schema: I, builder: WorkflowBuilder<I, O>): WorkflowDefinition<I, O>;
/** Convert the host graph envelope to the existing kernel envelope. */
export interface KernelWorkflow {
    nodes: Array<Record<string, unknown>>;
    edges: Workflow["edges"];
}
export declare function toKernelGraph(graph: Workflow): KernelWorkflow;
/** Build two isolated bodies and execute only the runtime-selected branch. */
export declare function choose<T>(condition: Connectable<boolean>, branches: {
    then: () => Connectable<T>;
    else: () => Connectable<NoInfer<T>>;
}): OutputHandle<T>;
/** Map through the kernel's iteration and collection primitives. */
export declare function map<T, U>(items: Connectable<T[]>, build: (item: OutputHandle<T>, index: OutputHandle<number>) => Connectable<U>): OutputHandle<U[]>;
/** Interpolate symbolic values through the existing dynamic-input Template node. */
export declare function template(strings: TemplateStringsArray, ...values: unknown[]): OutputHandle<string>;
export {};
