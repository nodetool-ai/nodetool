/** Durable owner registration precedes execution, while OTel owns span ancestry. */
import { trace, SpanStatusCode, type SpanContext } from "@opentelemetry/api";
import type { AppRunRecord } from "@nodetool-ai/protocol/api-schemas/app-runs.js";
import type { RunTraceParent } from "@nodetool-ai/protocol";
import { ProcessingContext, withRunTrace, withSpan, getRunTraceScope, type ProcessingContextModelInterfaces, type RunTraceScope } from "@nodetool-ai/runtime";
import { ensureRunTraceTelemetry } from "../run-trace-store.js";
import { rememberBrowserTracePolicy } from "../browser-trace-policy.js";
import { runTraceModelInterfaces } from "./run-trace-model-interfaces.js";

/**
 * The store port methods of a run trace. A store without `registerRunTrace`
 * keeps no trace: the run executes with no scope, and every later step of
 * its trace does nothing.
 */
export type RunTraceStore = Pick<ProcessingContextModelInterfaces, "registerRunTrace" | "getRunTrace" | "setRunTraceRoot" | "registerRunTraceParents" | "settleRunTrace">;

type RunTraceOutcome = Parameters<NonNullable<RunTraceStore["settleRunTrace"]>>[0]["outcome"];

/** The server's tables, for a caller that names no store. */
const serverTables: RunTraceStore = runTraceModelInterfaces();

interface RegisteredScopeMeta {
  readonly store: RunTraceStore;
  readonly kind: RegisterTraceInput["kind"];
  readonly sourceId: string;
}

/** The store and owner of each registered scope, so the root, parents and outcome of a run go where its record is. */
const scopeMeta = new WeakMap<RunTraceScope, RegisteredScopeMeta>();

function storeOf(scope: RunTraceScope): RunTraceStore {
  return scopeMeta.get(scope)?.store ?? serverTables;
}

export interface RegisterTraceInput {
  readonly kind: "app" | "workflow" | "chat";
  readonly sourceId: string;
  readonly id?: string;
  readonly traceId?: string;
  readonly origin?: "ui" | "agent" | "cli" | "debug" | "public";
  readonly parents: readonly RunTraceParent[];
  readonly parentSpanContext?: SpanContext;
  readonly inlineWorkflow?: boolean;
  /** Where the trace is kept. Unset, the server's tables. */
  readonly store?: RunTraceStore;
}

/** Register the run of `context` on its trace. Undefined when the store keeps no traces. */
export async function registerContextRunTrace(context: ProcessingContext, input: RegisterTraceInput): Promise<RunTraceScope | undefined> {
  const store = input.store ?? serverTables;
  if (!store.registerRunTrace) { return undefined; }
  await ensureRunTraceTelemetry();
  const inherited = context.runTraceContext ?? getRunTraceScope();
  const sameTrace = inherited && (!input.traceId || input.traceId === inherited.traceId);
  const registration = await store.registerRunTrace({
    userId: context.userId,
    run: {
      id: input.id,
      kind: input.kind,
      sourceId: input.sourceId,
      traceId: input.traceId ?? inherited?.traceId,
      parentRunId: sameTrace && inherited.runId !== input.id ? inherited.runId : undefined,
      origin: input.origin ?? inherited?.origin ?? "agent",
      parents: input.parents,
      inlineWorkflow: input.inlineWorkflow
    }
  });
  const scope: RunTraceScope = {
    userId: context.userId,
    runId: registration.id,
    traceId: registration.trace_id,
    origin: registration.origin,
    secretValues: context.getResolvedSecretValues(),
    policy: inherited?.policy ?? { contentSuppressed: false },
    ...(input.parentSpanContext ? { parentSpanContext: input.parentSpanContext } : sameTrace && inherited.parentSpanContext ? { parentSpanContext: inherited.parentSpanContext } : {})
  };
  scopeMeta.set(scope, { store, kind: input.kind, sourceId: input.sourceId });
  if (inherited && !sameTrace) {
    // Copied chat/tool content remains attributable when an app opens a fresh trace.
    const parent = await storeOf(inherited).getRunTrace?.({ userId: inherited.userId, runId: inherited.runId });
    if (parent) { await store.registerRunTraceParents?.({ userId: scope.userId, runId: scope.runId, parents: parent.parents }); }
  }
  context.runTraceContext = scope;
  rememberBrowserTracePolicy(scope);
  return scope;
}

export async function registerAppRunTrace(context: ProcessingContext, run: AppRunRecord, parentSpanContext?: SpanContext): Promise<RunTraceScope | undefined> {
  return registerContextRunTrace(context, {
    kind: "app", id: run.id, sourceId: run.id, traceId: run.trace_id, origin: run.origin,
    parents: [
      { kind: "app_run", id: run.id },
      { kind: "instance", id: run.instance_id },
      ...(run.application_id ? [{ kind: "app" as const, id: run.application_id }] : [])
    ], parentSpanContext
  });
}

export async function registerWorkflowRunTrace(context: ProcessingContext, input: { readonly jobId: string; readonly workflowId: string | null; readonly inlineGraph?: boolean; readonly origin?: RegisterTraceInput["origin"]; readonly parentSpanContext?: SpanContext; readonly store?: RunTraceStore }): Promise<RunTraceScope | undefined> {
  // The store names the workflow of an inline graph only when its row exists.
  const workflowParent = input.workflowId && !input.inlineGraph
    ? [{ kind: "workflow" as const, id: input.workflowId }]
    : [];
  return registerContextRunTrace(context, {
    kind: "workflow", sourceId: input.jobId, origin: input.origin, parentSpanContext: input.parentSpanContext,
    parents: [{ kind: "job", id: input.jobId }, ...workflowParent], inlineWorkflow: input.inlineGraph, store: input.store
  });
}

export async function registerChatRunTrace(context: ProcessingContext, input: { readonly messageId: string; readonly threadId: string; readonly store?: RunTraceStore }): Promise<RunTraceScope | undefined> {
  return registerContextRunTrace(context, { kind: "chat", sourceId: input.messageId, origin: "ui", parents: [{ kind: "message", id: input.messageId }, { kind: "thread", id: input.threadId }], store: input.store });
}

export async function withRegisteredRunTrace<T>(context: ProcessingContext, kind: "app.run" | "chat.turn" | "workflow.run", fn: () => Promise<T>): Promise<T> {
  const scope = context.runTraceContext;
  if (!scope) { return fn(); }
  return withRunTrace(scope, async () => {
    // The kernel already opens workflow.run inside this execution context.
    if (kind === "workflow.run") { return fn(); }
    return withSpan(kind, { "run.id": scope.runId }, async (span) => {
      if (span) { await storeOf(scope).setRunTraceRoot?.({ userId: scope.userId, runId: scope.runId, spanId: span.spanContext().spanId }); }
      return fn();
    });
  });
}

export interface SettleRunTraceExpectedOwner {
  readonly kind?: RegisterTraceInput["kind"];
  readonly sourceId?: string;
}

export async function settleRegisteredRunTrace(context: ProcessingContext, status: "completed" | "failed" | "cancelled", error?: string | null, costUsd?: number | null, expected?: SettleRunTraceExpectedOwner): Promise<void> {
  const scope = context.runTraceContext;
  if (scope) {
    if (expected) {
      const meta = scopeMeta.get(scope);
      if (!meta) { return; }
      if (expected.kind && meta.kind !== expected.kind) { return; }
      if (expected.sourceId !== undefined && meta.sourceId !== expected.sourceId) { return; }
    }
    rememberBrowserTracePolicy(scope, true);
    if (status !== "completed") { trace.getActiveSpan()?.setStatus({ code: SpanStatusCode.ERROR }); }
    const outcome: RunTraceOutcome = { status, secretValues: context.getResolvedSecretValues(), contentSuppressed: scope.policy.contentSuppressed };
    if (costUsd !== undefined) { outcome.costUsd = costUsd; }
    if (error) { outcome.error = scope.policy.contentSuppressed ? "Execution failed" : error; }
    await storeOf(scope).settleRunTrace?.({ userId: scope.userId, runId: scope.runId, outcome });
  }
}

export async function associateTraceMessage(context: ProcessingContext, messageId: string): Promise<void> {
  const scope = context.runTraceContext;
  if (scope) { await storeOf(scope).registerRunTraceParents?.({ userId: scope.userId, runId: scope.runId, parents: [{ kind: "message", id: messageId }] }); }
}

/** WebSocket jobs keep an app root open while their separately registered job runs. */
export async function openAppRunTrace(context: ProcessingContext, run: AppRunRecord, parentSpanContext?: SpanContext): Promise<(status: "completed" | "failed" | "cancelled", error?: string | null, costUsd?: number | null) => Promise<void>> {
  const scope = await registerAppRunTrace(context, run, parentSpanContext);
  if (!scope) { return async () => undefined; }
  const store = storeOf(scope);
  const { getTracer } = await import("@nodetool-ai/runtime");
  const span = withRunTrace(scope, () => getTracer()?.startSpan("app.run", { attributes: { "run.id": scope.runId } }));
  if (span) {
    await store.setRunTraceRoot?.({ userId: scope.userId, runId: scope.runId, spanId: span.spanContext().spanId });
    const rooted: RunTraceScope = { ...scope, parentSpanContext: span.spanContext() };
    scopeMeta.set(rooted, { store, kind: "app", sourceId: run.id });
    context.runTraceContext = rooted;
  }
  let closed = false;
  return async (status, error, costUsd) => {
    if (closed) { return; }
    closed = true;
    span?.setStatus({ code: status === "completed" ? SpanStatusCode.OK : SpanStatusCode.ERROR });
    span?.end();
    rememberBrowserTracePolicy(scope, true);
    const outcome: RunTraceOutcome = { status, secretValues: context.getResolvedSecretValues(), contentSuppressed: scope.policy.contentSuppressed };
    if (costUsd !== undefined) { outcome.costUsd = costUsd; }
    if (error) { outcome.error = scope.policy.contentSuppressed ? "Execution failed" : error; }
    await store.settleRunTrace?.({ userId: scope.userId, runId: scope.runId, outcome });
  };
}
