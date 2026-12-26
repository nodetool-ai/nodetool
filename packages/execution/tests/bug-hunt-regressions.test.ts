import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  GenerationAttempt,
  Job,
  Message,
  Prediction,
  Thread,
  Workflow,
  createAppInstance,
  getRunTrace,
  initTestDb,
  registerRunTrace,
  reserveAppRun,
  writeRunTraceUpdate
} from "@nodetool-ai/models";
import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { BaseNode, NodeRegistry, prop } from "@nodetool-ai/node-sdk";
import type { ProcessingMessage, TraceRecord } from "@nodetool-ai/protocol";
import { emptyJsScriptDocument } from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
import {
  ProcessingContext,
  type JobBoundary,
  type PythonJobLifecycle
} from "@nodetool-ai/runtime";
import {
  browserTracePolicy,
  rememberBrowserTracePolicy
} from "../src/browser-trace-policy.js";
import { attachRunCostLedger } from "../src/cost-ledger.js";
import { createFalGenerationLifecycleHooks } from "../src/generation-lifecycle.js";
import { DurableGenerationRecoveryWorker } from "../src/generation-recovery-worker.js";
import { getRunLogs } from "../src/runs.js";
import { ExecutionSession } from "../src/session.js";
import { runApplicationDebug } from "../src/service/app-debug-service.js";
import {
  InteractiveEscalationHandle,
  MAX_LIVE_SESSIONS_PER_USER,
  TooManyDebugSessionsError,
  debugSessions
} from "../src/service/debug-sessions.js";
import {
  registerAppRunTrace,
  registerChatRunTrace,
  registerWorkflowRunTrace,
  settleRegisteredRunTrace,
  type RunTraceStore
} from "../src/service/run-trace-lifecycle.js";
import { runWorkflow } from "../src/service/workflow-run.js";
import { memoryFolder } from "./_helpers/memory-folder.js";
import { buildTestRegistry } from "./fixtures.js";

describe("packages/execution bug-hunt regressions", () => {
  beforeEach(() => {
    initTestDb({ strictProjects: true });
  });

  it("serializes prediction and node_update writes in attachRunCostLedger so provider_cost does not double-bill", async () => {
    const listeners = new Set<(msg: ProcessingMessage) => void>();
    const context = {
      addMessageListener(listener: (msg: ProcessingMessage) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    };
    const emit = (msg: ProcessingMessage): void => {
      for (const listener of listeners) listener(msg);
    };

    const ledger = attachRunCostLedger(context, {
      userId: "u1",
      workflowId: "wf-race",
      nodeType: () => "fal.text_to_image.FluxSchnell"
    });

    // Emit running -> completed (with provider receipt) -> node_update (same charge)
    // synchronously in the same turn, mirroring a real node completing right after its provider call.
    emit({
      type: "prediction",
      id: "gen-race-1",
      user_id: "u1",
      node_id: "n1",
      provider: "fal_ai",
      model: "fal-ai/flux/schnell",
      capability: "text_to_image",
      status: "running",
      params: {}
    });
    emit({
      type: "prediction",
      id: "gen-race-1",
      user_id: "u1",
      node_id: "n1",
      provider: "fal_ai",
      model: "fal-ai/flux/schnell",
      capability: "text_to_image",
      status: "completed",
      params: {},
      receipt: {
        cost: { amount: 0.05, currency: "USD" }
      }
    });
    emit({
      type: "node_update",
      node_id: "n1",
      node_name: "Flux",
      node_type: "fal.text_to_image.FluxSchnell",
      status: "completed",
      provider_cost: {
        provider: "fal_ai",
        amount: 0.05,
        unit: "USD",
        currency: "USD",
        model: "fal-ai/flux/schnell"
      }
    });

    await ledger.settled();
    ledger();

    const [rows] = await Prediction.paginate("u1", { limit: 50 });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.cost).toBe(0.05);
  });

  it("marks generation attachment_status as attached when finalizeAttemptWithLeases completes all attachments", async () => {
    const request = {
      provider: "fal_ai",
      capability: "text_to_image",
      model: "fal-ai/flux/dev",
      params: { prompt: "a cabin" },
      destination: {
        document_id: "storyboard-1",
        target_type: "storyboard_keyframe",
        target_id: "shot-1",
        selected: true
      }
    } as const;

    const hooks = createFalGenerationLifecycleHooks({
      userId: "u1",
      callbacks: false
    });
    await hooks.onGenerationAccepted?.({
      generationId: "gen-finalize-attach",
      request
    });
    await hooks.onProviderRequestBound?.(
      { providerRequestId: "fal-req-finalize" },
      "gen-finalize-attach"
    );

    const later = () => new Date(Date.now() + 5 * 60_000);
    const worker = new DurableGenerationRecoveryWorker({
      provider: {
        queueFor: () => ({
          bind: async (binding) => binding,
          wait: async () => ({
            state: "completed",
            result: { images: [{ url: "https://fal.example/cabin.png" }] }
          }),
          cancel: async () => undefined
        })
      },
      finalizeOutput: async () => ({
        status: "ready",
        asset_id: "asset-cabin",
        storage_key: "generations/gen-finalize-attach/cabin.png"
      }),
      attachOutput: async () => ({
        status: "attached",
        selected: true,
        error: null
      }),
      now: later
    });

    const result = await worker.runOnce();
    expect(result.completed).toBe(1);

    const generation = await Prediction.find("gen-finalize-attach");
    expect(generation?.status).toBe("completed");
    expect(generation?.attachment_status).toBe("attached");
    const [attempt] = await GenerationAttempt.forGeneration("gen-finalize-attach");
    expect(attempt?.next_check_at).toBeNull();
  });

  it("does not evict the owner's browserTracePolicy when another user queries the traceId", () => {
    const traceId = "trace-tenant-isolation-1";
    rememberBrowserTracePolicy({
      userId: "owner",
      runId: "run-1",
      traceId,
      origin: "ui",
      secretValues: new Set(["super-secret-token"]),
      policy: { contentSuppressed: false }
    });

    // Foreign user fails closed
    const foreign = browserTracePolicy("attacker", traceId);
    expect(foreign.contentSuppressed).toBe(true);
    expect(foreign.secretValues.size).toBe(0);

    // Owner's policy must remain intact
    const owner = browserTracePolicy("owner", traceId);
    expect(owner.contentSuppressed).toBe(false);
    expect(owner.secretValues.has("super-secret-token")).toBe(true);
  });

  it("does not attach a foreign user's workflow as a parent in registerWorkflowRunTrace for inline graphs", async () => {
    const foreignWorkflow = await Workflow.create<Workflow>({
      user_id: "victim",
      name: "Victim Workflow",
      graph: { nodes: [], edges: [] }
    });
    const job = await Job.create<Job>({
      id: "job-inline-foreign",
      user_id: "attacker",
      workflow_id: "",
      status: "running",
      graph: { nodes: [], edges: [] }
    });

    const context = new ProcessingContext({
      jobId: job.id,
      userId: "attacker"
    });
    const scope = await registerWorkflowRunTrace(context, {
      jobId: job.id,
      workflowId: foreignWorkflow.id,
      inlineGraph: true
    });

    const run = await getRunTrace("attacker", scope.runId);
    expect(run?.parents).toContainEqual({ kind: "job", id: job.id });
    expect(run?.parents.some((parent) => parent.kind === "workflow")).toBe(false);
  });

  it("settles the registered run trace as failed when ExecutionSession.create throws during runWorkflow", async () => {
    const registry = new NodeRegistry();
    let registeredRunId: string | null = null;
    const throwingRegistry = Object.create(registry) as NodeRegistry;
    throwingRegistry.resolveMetadata = () => {
      throw new Error("boom during session startup");
    };

    await expect(
      runWorkflow({
        workflowId: "",
        userId: "owner",
        graph: {
          nodes: [{ id: "n1", type: "nodetool.constant.String", properties: {} }],
          edges: []
        },
        resolveWorkspace: memoryFolder,
        environment: {
          registry: throwingRegistry,
          configureContext: (ctx) => {
            let current: ProcessingContext["runTraceContext"];
            Object.defineProperty(ctx, "runTraceContext", {
              configurable: true,
              set(value) {
                current = value;
                if (value?.runId) registeredRunId = value.runId;
              },
              get() {
                return current;
              }
            });
          }
        }
      })
    ).rejects.toThrow("boom during session startup");

    expect(registeredRunId).not.toBeNull();
    const trace = await getRunTrace("owner", registeredRunId!);
    expect(trace?.status).toBe("failed");
  });

  it("does not leak an orphaned app debug simulation when the user is at MAX_LIVE_SESSIONS_PER_USER", async () => {
    const userId = "session-limit-user";
    const resolvers: Array<(r: Record<string, unknown>) => void> = [];

    try {
      for (let i = 0; i < MAX_LIVE_SESSIONS_PER_USER; i++) {
        let resolve!: (r: Record<string, unknown>) => void;
        const done = new Promise<Record<string, unknown>>((r) => {
          resolve = r;
        });
        resolvers.push(resolve);
        debugSessions.create({
          userId,
          workflowId: null,
          jobId: `held-${i}`,
          handle: new InteractiveEscalationHandle(),
          done,
          cancel: () => resolve({ status: "cancelled" })
        });
      }

      const scriptRunner = vi.fn(async () => ({
        ok: true,
        outputs: { out: "ran" },
        logs: [],
        duration_ms: 1
      }));

      await expect(
        runApplicationDebug(
          userId,
          {
            document: {
              bundleVersion: 1,
              name: "Limit Test",
              app: {
                schemaVersion: 4,
                ui: { content: [], root: { props: {} } },
                resources: [],
                variables: [],
                operations: [
                  {
                    id: "main",
                    name: "Main",
                    workflowId: "",
                    target: { kind: "script", scriptId: "s1", scriptVersion: 1 },
                    policy: "parallel",
                    inputs: {},
                    outputs: {}
                  }
                ]
              },
              workflows: [],
              scripts: [
                {
                  key: "s1",
                  name: "S1",
                  document: {
                    ...emptyJsScriptDocument(),
                    outputs: [{ name: "out", type: "str" }],
                    code: 'await output("out", "ran")'
                  }
                }
              ]
            },
            interact: [{ run: "main" }],
            poll: true
          },
          new NodeRegistry(),
          { scriptRunner }
        )
      ).rejects.toThrow(TooManyDebugSessionsError);

      // Give any accidentally started simulation microtasks a chance to execute
      await new Promise((r) => setTimeout(r, 50));
      expect(scriptRunner).not.toHaveBeenCalled();
    } finally {
      for (const resolve of resolvers) {
        resolve({ status: "cancelled" });
      }
    }
  });

  it("does not prematurely settle an inherited parent app, chat, or foreign workflow trace when ExecutionSession finishes", async () => {
    const registry = buildTestRegistry();
    const graph = {
      nodes: [
        { id: "v", type: "nodetool.input.Value", properties: {} },
        { id: "double", type: "test.execution.Double", properties: {} }
      ],
      edges: [
        {
          source: "v",
          sourceHandle: "output",
          target: "double",
          targetHandle: "value"
        }
      ]
    };

    // 1. Inherited app run trace stays running until the app owner settles it.
    const instance = await createAppInstance({
      userId: "owner",
      sourceId: "app-trace-fixture",
      snapshot: {
        document: {
          ...createEmptyDocument(),
          operations: [
            {
              id: "op-1",
              name: "Op 1",
              workflowId: "wf-1",
              inputs: {},
              outputs: {},
              policy: "parallel"
            }
          ]
        },
        workflow_graphs: { "wf-1": { nodes: [], edges: [] } },
        script_documents: {}
      }
    });
    const reserved = await reserveAppRun({
      userId: "owner",
      instanceId: instance.id,
      operationId: "op-1",
      invocationId: "inv-app-trace-1",
      origin: "ui"
    });
    if (!reserved.allowed) {
      throw new Error(reserved.reason);
    }

    const appContext = new ProcessingContext({
      jobId: reserved.run.id,
      userId: "owner",
      secretResolver: () => "parent-secret"
    });
    await appContext.getSecret("PARENT_SECRET");
    const appScope = await registerAppRunTrace(appContext, reserved.run);
    expect(appScope).toBeDefined();

    const childAppContext = appContext.copy({ jobId: "app-child-job-1" });
    const appChildSession = await ExecutionSession.create({
      graph,
      registry,
      jobId: "app-child-job-1",
      context: childAppContext,
      bridgeFactory: async () => null,
      params: { v: 21 }
    });
    expect((await appChildSession.result).status).toBe("completed");
    expect((await getRunTrace("owner", appScope!.runId))?.status).toBe("running");
    expect(browserTracePolicy("owner", appScope!.traceId).secretValues.has("parent-secret")).toBe(true);

    await settleRegisteredRunTrace(appContext, "completed", null, 0.12);
    const settledApp = await getRunTrace("owner", appScope!.runId);
    expect(settledApp?.status).toBe("completed");
    expect(settledApp?.cost_usd).toBe(0.12);

    // 2. Inherited chat run trace stays running after a child workflow completes.
    const thread = await Thread.create<Thread>({ user_id: "owner" });
    const message = await Message.create<Message>({
      user_id: "owner",
      thread_id: thread.id,
      role: "assistant",
      content: "Chat trace source"
    });
    const chatContext = new ProcessingContext({
      jobId: message.id,
      userId: "owner"
    });
    const chatScope = await registerChatRunTrace(chatContext, {
      messageId: message.id,
      threadId: thread.id
    });
    expect(chatScope).toBeDefined();

    const chatChildSession = await ExecutionSession.create({
      graph,
      registry,
      jobId: "chat-child-job-1",
      context: chatContext.copy({ jobId: "chat-child-job-1" }),
      bridgeFactory: async () => null,
      params: { v: 5 }
    });
    expect((await chatChildSession.result).status).toBe("completed");
    expect((await getRunTrace("owner", chatScope!.runId))?.status).toBe("running");

    // 3. Owned workflow trace settles normally, while a nested session with a different jobId does not settle the parent workflow trace.
    const wfJob = await Job.create<Job>({
      id: "owned-wf-job",
      user_id: "owner",
      workflow_id: "",
      status: "running",
      graph: { nodes: [], edges: [] }
    });
    const wfContext = new ProcessingContext({
      jobId: wfJob.id,
      userId: "owner"
    });
    const wfScope = await registerWorkflowRunTrace(wfContext, {
      jobId: wfJob.id,
      workflowId: null,
      inlineGraph: true
    });
    expect(wfScope).toBeDefined();

    const nestedSession = await ExecutionSession.create({
      graph,
      registry,
      jobId: "nested-child-job",
      context: wfContext.copy({ jobId: "nested-child-job" }),
      bridgeFactory: async () => null,
      params: { v: 3 }
    });
    expect((await nestedSession.result).status).toBe("completed");
    expect((await getRunTrace("owner", wfScope!.runId))?.status).toBe("running");

    const ownedSession = await ExecutionSession.create({
      graph,
      registry,
      jobId: wfJob.id,
      context: wfContext,
      bridgeFactory: async () => null,
      params: { v: 7 }
    });
    expect((await ownedSession.result).status).toBe("completed");
    expect((await getRunTrace("owner", wfScope!.runId))?.status).toBe("completed");
  });

  it("still calls lifecycle.jobEnd and resolves session.result when settleRegisteredRunTrace throws", async () => {
    const registry = buildTestRegistry();
    const graph = {
      nodes: [
        { id: "v", type: "nodetool.input.Value", properties: {} },
        { id: "double", type: "test.execution.Double", properties: {} }
      ],
      edges: [
        {
          source: "v",
          sourceHandle: "output",
          target: "double",
          targetHandle: "value"
        }
      ]
    };

    const throwingStore: RunTraceStore = {
      registerRunTrace: async ({ run }) => ({
        id: "trace-run-throwing",
        kind: run.kind,
        source_id: run.sourceId,
        trace_id: "0123456789abcdef0123456789abcdef",
        origin: run.origin ?? "agent",
        status: "running",
        started_at: new Date().toISOString(),
        ended_at: null,
        cost_usd: null,
        error: null,
        parent_run_id: null,
        root_span_id: null,
        canonical_root_id: "trace-run-throwing",
        parents: [...run.parents],
        truncated: false,
        incomplete: false,
        content_expired: false
      }),
      settleRunTrace: async () => {
        throw new Error("trace store unavailable");
      }
    };

    const context = new ProcessingContext({
      jobId: "job-settle-throws",
      userId: "owner"
    });
    await registerWorkflowRunTrace(context, {
      jobId: "job-settle-throws",
      workflowId: null,
      inlineGraph: true,
      store: throwingStore
    });

    const ends: JobBoundary[] = [];
    const lifecycle: PythonJobLifecycle = {
      supportsJobLifecycle: () => true,
      jobStart: async () => undefined,
      jobEnd: async (job) => {
        ends.push(job);
      }
    };

    const session = await ExecutionSession.create({
      graph,
      registry,
      jobId: "job-settle-throws",
      context,
      bridgeFactory: async () => null,
      jobLifecycleBridge: lifecycle,
      params: { v: 21 }
    });

    const result = await session.result;
    expect(result.status).toBe("completed");
    expect(ends).toEqual([
      {
        jobId: "job-settle-throws",
        workflowId: null,
        userId: "owner",
        reason: "completed"
      }
    ]);
  });

  it("applies withRunParams before unsetModelErrors in runWorkflow", async () => {
    class ModelInput extends BaseNode {
      static readonly nodeType = "nodetool.input.TestModelInput";
      static readonly title = "Model Input";
      static readonly description = "Selects a model via params";

      @prop({ type: "str", default: "model" })
      declare name: string;

      @prop({ type: "image_model", default: {} })
      declare value: Record<string, unknown>;

      async process(): Promise<Record<string, unknown>> {
        return { output: this.value };
      }
    }

    const registry = new NodeRegistry();
    registry.register(ModelInput);

    const catalogs = {
      listProviderIds: () => ["fake"],
      listModelIds: (provider: string) =>
        provider === "fake" ? ["fake-image-1"] : undefined
    };

    const graphWithUnsetDefault = {
      nodes: [
        {
          id: "m1",
          type: "nodetool.input.TestModelInput",
          properties: { name: "model", value: {} }
        }
      ],
      edges: []
    };

    // Without params, the unset default is still refused.
    const refused = await runWorkflow({
      workflowId: "",
      userId: "owner",
      graph: graphWithUnsetDefault,
      catalogs,
      resolveWorkspace: memoryFolder,
      environment: { registry }
    });
    expect(refused).toMatchObject({ kind: "error", status: 400 });

    // With a valid model passed via params, runWorkflow accepts and runs the graph.
    const accepted = await runWorkflow({
      workflowId: "",
      userId: "owner",
      graph: graphWithUnsetDefault,
      params: {
        model: { type: "image_model", provider: "fake", id: "fake-image-1" }
      },
      catalogs,
      resolveWorkspace: memoryFolder,
      environment: { registry }
    });
    expect(accepted).toMatchObject({
      kind: "payload",
      payload: { status: "completed" }
    });

    // Conversely, overriding a valid default with an unset model via params is refused.
    const graphWithValidDefault = {
      nodes: [
        {
          id: "m1",
          type: "nodetool.input.TestModelInput",
          properties: {
            name: "model",
            value: { type: "image_model", provider: "fake", id: "fake-image-1" }
          }
        }
      ],
      edges: []
    };
    const refusedOverride = await runWorkflow({
      workflowId: "",
      userId: "owner",
      graph: graphWithValidDefault,
      params: {
        model: { type: "image_model", provider: "empty", id: "" }
      },
      catalogs,
      resolveWorkspace: memoryFolder,
      environment: { registry }
    });
    expect(refusedOverride).toMatchObject({ kind: "error", status: 400 });
  });

  it("paginates getRunLogs consistently across mixed-case event ids sharing the same time_ms", async () => {
    const job = await Job.create<Job>({
      user_id: "owner",
      workflow_id: ""
    });
    const run = await registerRunTrace("owner", {
      kind: "workflow",
      sourceId: job.id,
      origin: "ui",
      parents: []
    });
    const eventIds = ["a", "B", "A", "b", "Z", "c"];
    const record: TraceRecord = {
      trace_id: run.trace_id,
      span_id: "1111111111111111",
      parent_span_id: null,
      name: "workflow.run",
      kind: "INTERNAL",
      start_time_ms: 1,
      end_time_ms: 100,
      duration_ms: 99,
      status: { code: "OK" },
      attributes: {},
      events: eventIds.map((eventId) => ({
        id: eventId,
        name: "log",
        time_ms: 50,
        attributes: { "log.level": "info", "log.source": "test" }
      })),
      resource: {}
    };
    await writeRunTraceUpdate(
      "owner",
      run.id,
      { kind: "span_ended", record },
      { isRoot: true }
    );

    const allInOne = await getRunLogs("owner", run.id, { limit: 100 });
    expect(allInOne.logs).toHaveLength(eventIds.length);

    const pagedIds: string[] = [];
    let cursor: string | undefined;
    for (let step = 0; step < 20; step++) {
      const page = await getRunLogs("owner", run.id, { limit: 1, cursor });
      for (const entry of page.logs) {
        pagedIds.push(entry.id);
      }
      if (!page.next_cursor) break;
      cursor = page.next_cursor;
    }

    expect(pagedIds).toEqual(allInOne.logs.map((entry) => entry.id));
    expect(new Set(pagedIds).size).toBe(eventIds.length);
  });
});
