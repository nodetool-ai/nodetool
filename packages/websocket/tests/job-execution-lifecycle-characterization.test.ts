import { propagation, trace } from "@opentelemetry/api";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";

const m = vi.hoisted(() => ({
  getAppRun: vi.fn(),
  settleAppRun: vi.fn(),
  reconcileAppRunCost: vi.fn(),
  findAppRunByInvocation: vi.fn(),
  settleInvocation: vi.fn(),
  getRegisteredRunTrace: vi.fn(),
  ensureRunTraceTelemetry: vi.fn(),
  openAppRunTrace: vi.fn(),
  registerWorkflowRunTrace: vi.fn(),
  settleRegisteredRunTrace: vi.fn(),
  createSession: vi.fn(),
  preflight: vi.fn(),
  nativeSession: vi.fn(),
  autoSaveAssets: vi.fn(),
  captureError: vi.fn()
}));

vi.mock("@nodetool-ai/models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nodetool-ai/models")>()),
  getAppRun: m.getAppRun,
  settleAppRun: m.settleAppRun,
  reconcileAppRunCost: m.reconcileAppRunCost,
  findAppRunByInvocation: m.findAppRunByInvocation,
  settleInvocation: m.settleInvocation,
  getRegisteredRunTrace: m.getRegisteredRunTrace
}));

vi.mock("@nodetool-ai/execution", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@nodetool-ai/execution")>();
  return {
    ...actual,
    ensureRunTraceTelemetry: m.ensureRunTraceTelemetry,
    openAppRunTrace: m.openAppRunTrace,
    registerWorkflowRunTrace: m.registerWorkflowRunTrace,
    settleRegisteredRunTrace: m.settleRegisteredRunTrace,
    ExecutionSession: { create: m.createSession }
  };
});

vi.mock("../src/session/native-graph-session.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/session/native-graph-session.js")
  >()),
  runExecutionPreflight: m.preflight,
  tryCreateNativeGraphSession: m.nativeSession
}));

vi.mock("../src/session/asset-autosave.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/session/asset-autosave.js")
  >()),
  autoSaveAssets: m.autoSaveAssets
}));

vi.mock("@nodetool-ai/error-trace-services", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@nodetool-ai/error-trace-services")
  >()),
  captureError: m.captureError
}));

import { ExecutionPreflightError } from "@nodetool-ai/execution";
import { Asset, initTestDb, Job } from "@nodetool-ai/models";
import { jobRunRegistry } from "../src/job-run-registry.js";
import {
  JobExecutionManager,
  resolveRunJobExecutionOptions,
  type ActiveJob,
  type RunJobRequest
} from "../src/session/job-execution.js";

type Frame = Record<string, any>;

let seq = 0;
const nextId = (label: string): string => `${label}-${++seq}`;

const createRow = (row: Record<string, unknown>): Promise<Job> =>
  Job.create<Job>({ workflow_id: "wf", ...row });

function setup(sessionOverrides: Record<string, unknown> = {}) {
  const sent: Frame[] = [];
  const session = {
    userId: "u1",
    requireUserId: () => "u1",
    appSession: null,
    mode: "binary",
    localPaths: false,
    send: vi.fn(async (frame: Frame) => {
      sent.push(frame);
    }),
    sendDetached: (frame: Frame) => sent.push(frame),
    logError: vi.fn(),
    resolveExecutor: () => ({ process: async () => ({}) }),
    ...sessionOverrides
  };
  const deps = {
    getMaxConcurrentJobs: async () => 5,
    getMaxConcurrentRunsPerWorkflow: async () => 5,
    defaultMaxConcurrentJobs: 5,
    defaultMaxConcurrentRunsPerWorkflow: 5,
    sendToSocket: async () => {},
    isSocketConnected: () => true,
    defaults: { provider: "p", model: "m" }
  };
  const manager = new JobExecutionManager(session as never, deps as never);
  const statuses = () =>
    sent.filter((f) => f.type === "job_update").map((f) => f.status);
  return { manager, session, sent, statuses };
}

function executionSession(status = "completed") {
  return {
    cancel: vi.fn(),
    pushInput: vi.fn(),
    finishInputStream: vi.fn(),
    updateNodeProperties: vi.fn(),
    result: Promise.resolve({ status, outputs: {} })
  };
}

const graph = {
  nodes: [{ id: "n1", type: "nodetool.text.Concat", properties: {} }],
  edges: []
};

function start(
  manager: JobExecutionManager,
  req: RunJobRequest
): Promise<void> {
  return (manager as any).startJob(req);
}

async function settled(
  manager: JobExecutionManager,
  jobId: string
): Promise<void> {
  await vi.waitFor(() => expect(manager.hasActiveJob(jobId)).toBe(false));
}

const appRun = {
  id: "run1",
  instance_id: "inst1",
  trace_id: "0af7651916cd43dd8448eb211c80319c",
  origin: "private"
};

beforeEach(() => {
  initTestDb();
  vi.resetAllMocks();
  m.preflight.mockResolvedValue(undefined);
  m.nativeSession.mockResolvedValue(null);
  m.createSession.mockImplementation(async () => executionSession());
  m.openAppRunTrace.mockResolvedValue(vi.fn(async () => {}));
});

describe("startJob: claiming the job row", () => {
  it("refuses a job id another user owns", async () => {
    const jobId = nextId("taken");
    await createRow({ id: jobId, user_id: "u2", status: "completed" });
    const { manager, sent } = setup();

    await start(manager, { job_id: jobId, workflow_id: "wf", graph });

    expect(sent).toEqual([
      {
        type: "job_update",
        status: "failed",
        job_id: jobId,
        workflow_id: "wf",
        error: "Job id already in use",
        error_code: "ALREADY_EXISTS"
      }
    ]);
    expect((await Job.get<Job>(jobId))?.status).toBe("completed");
    expect(m.createSession).not.toHaveBeenCalled();
    expect(manager.slotCounters).toEqual({ activeJobs: 0, startingJobs: 0 });
  });

  it("does not start a job whose row is already cancelled", async () => {
    const jobId = nextId("cancelled-row");
    await createRow({ id: jobId, user_id: "u1", status: "cancelled" });
    m.getAppRun.mockResolvedValue(appRun);
    const { manager, sent } = setup();

    await start(manager, { job_id: jobId, app_run_id: "run1", graph });

    expect(sent).toEqual([
      {
        type: "job_update",
        status: "cancelled",
        job_id: jobId,
        workflow_id: null
      }
    ]);
    expect(m.settleAppRun).toHaveBeenCalledWith("u1", "run1", {
      status: "cancelled"
    });
    expect(m.createSession).not.toHaveBeenCalled();
  });

  it("flips a queued row to running and stamps a run token", async () => {
    const jobId = nextId("queued-row");
    await createRow({
      id: jobId,
      user_id: "u1",
      status: "queued",
      project_id: "old"
    });
    const { manager } = setup();
    const save = vi.spyOn(Job.prototype, "save");

    await start(manager, { job_id: jobId, project_id: "proj", graph });

    const saved = save.mock.contexts[0] as unknown as Job;
    expect(saved.project_id).toBe("proj");
    expect(saved.started_at).toBeTruthy();
    expect(saved.metadata_json?.run_token).toEqual(expect.any(String));
    save.mockRestore();
    await settled(manager, jobId);
  });

  it("creates a running row for a new job", async () => {
    const jobId = nextId("new-row");
    const { manager } = setup();
    const create = vi.spyOn(Job, "create");

    await start(manager, { job_id: jobId, job_name: "title", graph });

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        id: jobId,
        status: "running",
        name: "title",
        project_id: "default"
      })
    );
    create.mockRestore();
    await settled(manager, jobId);
  });

  it("starts the run when persistence fails", async () => {
    const jobId = nextId("db-down");
    const get = vi.spyOn(Job, "get").mockRejectedValueOnce(new Error("db"));
    const { manager, session } = setup();

    await start(manager, { job_id: jobId, graph });

    expect(session.logError).toHaveBeenCalledWith(
      "runJob persistence failed",
      expect.any(Error)
    );
    expect(m.createSession).toHaveBeenCalledOnce();
    get.mockRestore();
    await settled(manager, jobId);
  });
});

describe("startJob: backend selection", () => {
  it("uses the native session when one is offered", async () => {
    const jobId = nextId("native");
    const native = executionSession();
    m.nativeSession.mockResolvedValue(native);
    const { manager } = setup();

    await start(manager, { job_id: jobId, graph });

    expect(m.createSession).not.toHaveBeenCalled();
    await settled(manager, jobId);
  });

  it("falls back to an ExecutionSession", async () => {
    const jobId = nextId("ts");
    const { manager } = setup();

    await start(manager, { job_id: jobId, graph });

    expect(m.createSession).toHaveBeenCalledOnce();
    await settled(manager, jobId);
  });
});

describe("startJob: failure and cancellation during start-up", () => {
  const traceArgs = (status: string, error: string | null, jobId: string) => [
    expect.anything(),
    status,
    error,
    undefined,
    { kind: "workflow", sourceId: jobId }
  ];

  for (const [label, error] of [
    ["a preflight refusal", new ExecutionPreflightError([])],
    ["an unexpected backend error", new Error("boom")]
  ] as const) {
    it(`reports ${label} once and closes both traces`, async () => {
      const jobId = nextId("fail");
      const finish = vi.fn(async () => {});
      m.getAppRun.mockResolvedValue(appRun);
      m.openAppRunTrace.mockResolvedValue(finish);
      m.preflight.mockRejectedValue(error);
      const { manager, sent, statuses } = setup();

      await start(manager, { job_id: jobId, app_run_id: "run1", graph });

      expect(statuses()).toEqual(["failed"]);
      expect(sent[0].error).toBe(error.message);
      expect(m.settleRegisteredRunTrace.mock.calls).toEqual([
        traceArgs("failed", error.message, jobId)
      ]);
      expect(finish).toHaveBeenCalledWith("failed", error.message);
      expect((await Job.get<Job>(jobId))?.status).toBe("failed");
      expect(manager.slotCounters).toEqual({ activeJobs: 0, startingJobs: 0 });
    });
  }

  it("reports a trace registration failure", async () => {
    const jobId = nextId("trace-fail");
    const finish = vi.fn(async () => {});
    m.getAppRun.mockResolvedValue(appRun);
    m.openAppRunTrace.mockResolvedValue(finish);
    m.registerWorkflowRunTrace.mockRejectedValue(new Error("no trace"));
    const { manager, statuses } = setup();

    await start(manager, { job_id: jobId, app_run_id: "run1", graph });

    expect(statuses()).toEqual(["failed"]);
    expect(finish).toHaveBeenCalledWith("failed", "no trace");
    expect(m.settleRegisteredRunTrace).not.toHaveBeenCalled();
    expect(m.preflight).not.toHaveBeenCalled();
  });

  it("cancels after trace registration without creating a session", async () => {
    const jobId = nextId("cancel-trace");
    const finish = vi.fn(async () => {});
    m.getAppRun.mockResolvedValue(appRun);
    m.openAppRunTrace.mockResolvedValue(finish);
    const { manager, statuses } = setup();
    m.registerWorkflowRunTrace.mockImplementation(async () => {
      await manager.cancelJob(jobId);
    });

    await start(manager, { job_id: jobId, app_run_id: "run1", graph });

    expect(statuses()).toEqual(["cancelled"]);
    expect(m.settleRegisteredRunTrace.mock.calls).toEqual([
      traceArgs("cancelled", null, jobId)
    ]);
    expect(finish).toHaveBeenCalledOnce();
    const [status, error] = finish.mock.calls[0] as unknown[];
    expect([status, error]).toEqual(["cancelled", undefined]);
    expect(m.preflight).not.toHaveBeenCalled();
  });

  it("cancels during preflight", async () => {
    const jobId = nextId("cancel-preflight");
    const finish = vi.fn(async () => {});
    m.getAppRun.mockResolvedValue(appRun);
    m.openAppRunTrace.mockResolvedValue(finish);
    const { manager, statuses } = setup();
    m.preflight.mockImplementation(async () => {
      await manager.cancelJob(jobId);
    });

    await start(manager, { job_id: jobId, app_run_id: "run1", graph });

    expect(statuses()).toEqual(["cancelled"]);
    expect(m.settleRegisteredRunTrace.mock.calls).toEqual([
      traceArgs("cancelled", null, jobId)
    ]);
    expect(finish).toHaveBeenCalledOnce();
    const [status, error] = finish.mock.calls[0] as unknown[];
    expect([status, error]).toEqual(["cancelled", undefined]);
    expect(m.createSession).not.toHaveBeenCalled();
    expect((await Job.get<Job>(jobId))?.status).toBe("cancelled");
  });

  it("cancels a session that resolves after start-up was aborted", async () => {
    const jobId = nextId("late");
    const late = executionSession();
    let release: () => void = () => {};
    const { manager } = setup();
    m.createSession.mockImplementation(() => {
      void manager.cancelJob(jobId);
      return new Promise((resolve) => {
        release = () => resolve(late);
      });
    });

    await start(manager, { job_id: jobId, graph });
    release();

    await vi.waitFor(() => expect(late.cancel).toHaveBeenCalledOnce());
  });

  it("settles a late value when the signal is already aborted", async () => {
    const onLate = vi.fn();
    const controller = new AbortController();
    controller.abort();

    await expect(
      (JobExecutionManager as any).raceStartupWithSignal(
        Promise.resolve("v"),
        controller.signal,
        onLate
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(onLate).toHaveBeenCalledWith("v");
  });
});

describe("startJob: accepted trace parent", () => {
  beforeAll(() => {
    propagation.setGlobalPropagator({
      inject: () => {},
      fields: () => ["traceparent"],
      extract: (context, carrier) => {
        const header = (carrier as { traceparent: string }).traceparent;
        const [, traceId, spanId] = header.split("-");
        return trace.setSpanContext(context, {
          traceId,
          spanId,
          traceFlags: 1,
          isRemote: true
        });
      }
    });
  });
  afterAll(() => propagation.disable());

  const traceparent = `00-${appRun.trace_id}-b7ad6b7169203331-01`;

  async function parentFor(
    req: Partial<RunJobRequest>,
    sessionOverrides: Record<string, unknown> = {}
  ) {
    const jobId = nextId("parent");
    m.getAppRun.mockResolvedValue(appRun);
    const { manager } = setup(sessionOverrides);
    await start(manager, {
      job_id: jobId,
      app_run_id: "run1",
      graph,
      ...req
    });
    await settled(manager, jobId);
    return m.openAppRunTrace.mock.calls[0][2];
  }

  it("accepts a parent on the run's own registered trace", async () => {
    m.getRegisteredRunTrace.mockResolvedValue({});
    expect(await parentFor({ traceparent })).toMatchObject({
      traceId: appRun.trace_id
    });
    expect(m.getRegisteredRunTrace).toHaveBeenCalledWith(
      "u1",
      appRun.trace_id,
      "run1"
    );
  });

  it("rejects an unregistered trace", async () => {
    m.getRegisteredRunTrace.mockResolvedValue(null);
    expect(await parentFor({ traceparent })).toBeUndefined();
  });

  it("rejects another trace id", async () => {
    m.getRegisteredRunTrace.mockResolvedValue({});
    const other = `00-${"a".repeat(32)}-b7ad6b7169203331-01`;
    expect(await parentFor({ traceparent: other })).toBeUndefined();
    expect(m.getRegisteredRunTrace).not.toHaveBeenCalled();
  });

  it("rejects a parent from an app session", async () => {
    m.getRegisteredRunTrace.mockResolvedValue({});
    expect(
      await parentFor({ traceparent }, { appSession: { applicationId: "a" } })
    ).toBeUndefined();
  });

  it("opens no app trace without an app run", async () => {
    const jobId = nextId("no-app-run");
    const { manager } = setup();
    await start(manager, { job_id: jobId, traceparent, graph });
    await settled(manager, jobId);
    expect(m.openAppRunTrace).not.toHaveBeenCalled();
  });
});

describe("cancellation of a starting job", () => {
  const handle = (over: Record<string, unknown> = {}) => ({
    jobId: nextId("starting"),
    workflowId: "wf",
    persistence: "job",
    controller: new AbortController(),
    cancelled: false,
    cancelNotified: false,
    ...over
  });

  it("notifies once, settles the app run and marks the row", async () => {
    const starting = handle();
    await createRow({ id: starting.jobId, user_id: "u1", status: "running" });
    m.findAppRunByInvocation.mockResolvedValue({ id: "found" });
    const { manager, sent } = setup();

    await (manager as any).emitStartingCancellation(starting);
    await (manager as any).emitStartingCancellation(starting);

    expect(sent).toEqual([
      {
        type: "job_update",
        status: "cancelled",
        job_id: starting.jobId,
        workflow_id: "wf"
      }
    ]);
    expect(m.settleAppRun).toHaveBeenCalledWith("u1", "found", {
      status: "cancelled"
    });
    expect((await Job.get<Job>(starting.jobId))?.status).toBe("cancelled");
  });

  it("leaves the row alone for a session-scoped run", async () => {
    const starting = handle({ persistence: "session" });
    await createRow({ id: starting.jobId, user_id: "u1", status: "running" });
    const { manager } = setup();

    await (manager as any).emitStartingCancellation(starting);

    expect((await Job.get<Job>(starting.jobId))?.status).toBe("running");
  });

  for (const persistence of ["job", "session"] as const) {
    it(`cancelJob on a starting ${persistence} run`, async () => {
      const starting = handle({ persistence });
      await createRow({
        id: starting.jobId,
        user_id: "u1",
        status: "running"
      });
      m.findAppRunByInvocation.mockResolvedValue({ id: "found" });
      const { manager, sent } = setup();
      (manager as any).startingJobHandles.set(starting.jobId, starting);

      await expect(manager.cancelJob(starting.jobId)).resolves.toEqual({
        message: "Job cancellation requested",
        job_id: starting.jobId,
        workflow_id: "wf"
      });

      expect(starting.cancelled).toBe(true);
      expect(starting.controller.signal.aborted).toBe(true);
      expect(sent).toEqual([]);
      expect((await Job.get<Job>(starting.jobId))?.status).toBe(
        persistence === "job" ? "cancelled" : "running"
      );
    });
  }

  it("cancelJob logs a failed row update and still answers", async () => {
    const starting = handle();
    const mark = vi
      .spyOn(Job, "markCancelledIfActive")
      .mockRejectedValueOnce(new Error("db"));
    const { manager, session } = setup();
    (manager as any).startingJobHandles.set(starting.jobId, starting);

    await expect(manager.cancelJob(starting.jobId)).resolves.toMatchObject({
      message: "Job cancellation requested"
    });
    expect(session.logError).toHaveBeenCalledWith(
      "cancel persistence failed",
      expect.any(Error)
    );
    mark.mockRestore();
  });
});

describe("queued and reconnected runs", () => {
  const persistences = ["job", "session"] as const;

  for (const persistence of persistences) {
    const req = (jobId: string): RunJobRequest => ({
      job_id: jobId,
      workflow_id: "wf",
      graph,
      execution_options: { persistence }
    });

    it(`writes a queued row only for job persistence (${persistence})`, async () => {
      const jobId = nextId("enqueue");
      const { manager } = setup();

      await (manager as any).persistQueuedJob(req(jobId), jobId);

      expect((await Job.get<Job>(jobId))?.status).toBe(
        persistence === "job" ? "queued" : undefined
      );
    });

    it(`cancels a queued ${persistence} run`, async () => {
      const jobId = nextId("queued");
      await createRow({ id: jobId, user_id: "u1", status: "queued" });
      const { manager, sent } = setup();
      manager.jobQueue.enqueue(req(jobId));

      await expect(manager.cancelJob(jobId)).resolves.toEqual({
        message: "Queued job cancelled",
        job_id: jobId,
        workflow_id: "wf"
      });

      expect(sent).toEqual([
        {
          type: "job_update",
          status: "cancelled",
          job_id: jobId,
          workflow_id: "wf"
        }
      ]);
      expect((await Job.get<Job>(jobId))?.status).toBe(
        persistence === "job" ? "cancelled" : "queued"
      );
    });
  }

  it("cancels a run another connection still owns", async () => {
    const jobId = nextId("registered");
    await createRow({ id: jobId, user_id: "u1", status: "running" });
    const cancel = vi.fn();
    jobRunRegistry.open("u1", jobId, "wf", {
      cancel,
      pushInput: vi.fn(),
      finishInputStream: vi.fn(),
      updateNodeProperties: vi.fn()
    });
    const { manager } = setup();

    await expect(manager.cancelJob(jobId)).resolves.toEqual({
      message: "Job cancellation requested",
      job_id: jobId,
      workflow_id: "wf"
    });

    expect(cancel).toHaveBeenCalledOnce();
    expect((await Job.get<Job>(jobId))?.status).toBe("cancelled");
    jobRunRegistry.get("u1", jobId)?.finish("cancelled");
  });
});

// ---------------------------------------------------------------------------
// Relay and terminal bookkeeping
// ---------------------------------------------------------------------------

function activeJob(
  messages: Frame[],
  over: Partial<ActiveJob> & {
    nodes?: Frame[];
    options?: RunJobRequest["execution_options"];
    appRunContext?: unknown;
  } = {}
): ActiveJob {
  const queue = [...messages];
  const { nodes = [], options, appRunContext, ...rest } = over;
  const context = {
    appRunContext,
    hasMessages: () => queue.length > 0,
    popMessage: () => queue.shift(),
    addMessageListener: () => () => {},
    normalizeOutputValue: async (value: unknown) => ({ normalized: value }),
    getNodeStatuses: () => ({ n1: { type: "node_update", node_id: "n1" } }),
    getEdgeStatuses: () => ({ e1: { type: "edge_update", edge_id: "e1" } }),
    getAppRunDocuments: () => [],
    getAppRunLlmCost: () => null,
    getResolvedSecretValues: () => []
  };
  const now = performance.now();
  return {
    jobId: nextId("relay"),
    workflowId: "wf",
    context,
    session: executionSession(),
    graph: { nodes, edges: [] },
    finished: false,
    status: "running",
    requireTerminalResult: false,
    executionOptions: resolveRunJobExecutionOptions(options),
    timings: {
      acceptedAt: now,
      queueMs: 0,
      graphLoadedMs: 0,
      graphHydratedMs: 0,
      preRunMs: 0,
      persistenceMs: 0,
      kernelStartedAt: now
    },
    ...rest
  } as unknown as ActiveJob;
}

const completed = (outputs: Record<string, unknown[]> = {}) =>
  Promise.resolve({ status: "completed" as const, outputs });

const nodes = [
  { id: "gen", type: "test.Generator" },
  { id: "const", type: "nodetool.constant.String" },
  { id: "in", type: "nodetool.input.StringInput" },
  { id: "plain", type: "test.Plain" },
  { id: "preview", type: "nodetool.workflows.base_node.Preview" }
];

const relayMessages = (): Frame[] => [
  { type: "node_update", node_id: "gen", status: "completed", result: 1 },
  { type: "node_update", node_id: "gen", status: "error", error: "bad" },
  { type: "node_update", node_id: "const", status: "completed" },
  { type: "output_update", node_id: "in", value: 1 },
  { type: "generation_complete", node_id: "gen", outputs: { a: 1 } },
  { type: "generation_complete", node_id: "gen" },
  { type: "output_update", node_id: "preview", value: 2 },
  { type: "output_update", node_id: "plain", value: 3 },
  { type: "edge_update", edge_id: "e1" }
];

const summarize = (frames: Frame[]) =>
  frames
    .filter((f) => f.type !== "job_update")
    .map(({ job_id: _job, workflow_id: _workflow, ...frame }) => frame);

describe("relaying run messages", () => {
  async function relay(options?: RunJobRequest["execution_options"]) {
    const { manager, sent } = setup({
      getNodeMetadata: () => undefined
    });
    await manager.streamJobMessages(
      activeJob(relayMessages(), { nodes, options }),
      completed()
    );
    return summarize(sent);
  }

  it("relays and normalizes every node frame at full detail", async () => {
    expect(await relay()).toEqual([
      {
        type: "node_update",
        node_id: "gen",
        status: "completed",
        result: { normalized: 1 }
      },
      { type: "node_update", node_id: "gen", status: "error", error: "bad" },
      {
        type: "generation_complete",
        node_id: "gen",
        outputs: { normalized: { a: 1 } },
        index: 0
      },
      { type: "generation_complete", node_id: "gen", index: 1 },
      {
        type: "output_update",
        node_id: "preview",
        value: { normalized: 2 }
      },
      { type: "edge_update", edge_id: "e1" }
    ]);
  });

  it("keeps outputs and node errors at outputs detail", async () => {
    expect(await relay({ event_detail: "outputs" })).toEqual([
      { type: "node_update", node_id: "gen", status: "error", error: "bad" },
      {
        type: "output_update",
        node_id: "preview",
        value: { normalized: 2 }
      }
    ]);
  });

  it("keeps only node errors at terminal detail", async () => {
    expect(await relay({ event_detail: "terminal" })).toEqual([
      { type: "node_update", node_id: "gen", status: "error", error: "bad" }
    ]);
  });
});

describe("autosaving generations", () => {
  const generation = (): Frame => ({
    type: "generation_complete",
    node_id: "gen",
    node_name: "Gen",
    node_type: "test.Generator",
    properties: { p: 1 },
    outputs: { out: 1 }
  });

  async function relay(
    count: number,
    over: Parameters<typeof activeJob>[1] = {},
    autoSave = true
  ) {
    const { manager, session } = setup({
      getNodeMetadata: () => ({ auto_save_asset: autoSave, outputs: [] })
    });
    const active = activeJob(Array.from({ length: count }, generation), {
      nodes,
      ...over
    });
    await manager.streamJobMessages(active, completed());
    expect(session.logError).not.toHaveBeenCalled();
    return active;
  }

  const savedIndices = () =>
    m.autoSaveAssets.mock.calls.map((call) => call[1].generationIndex);

  it("saves each arrival once and reads persisted rows once", async () => {
    const paginate = vi
      .spyOn(Asset, "paginate")
      .mockResolvedValue([
        [{ metadata: { generation_index: 1 } }],
        ""
      ] as never);

    const active = await relay(3);

    expect(savedIndices()).toEqual([0, 2]);
    expect(paginate).toHaveBeenCalledOnce();
    expect(paginate).toHaveBeenCalledWith("u1", {
      jobId: active.jobId,
      nodeId: "gen",
      limit: 1000
    });
    expect(m.autoSaveAssets.mock.calls[0]).toEqual([
      { out: 1 },
      expect.objectContaining({
        userId: "u1",
        workflowId: "wf",
        jobId: active.jobId,
        nodeId: "gen",
        nodeName: "Gen",
        generationIndex: 0,
        properties: { p: 1 },
        nodeType: "test.Generator"
      })
    ]);
    paginate.mockRestore();
  });

  it("saves when the replay-dedupe read or a save fails", async () => {
    const paginate = vi
      .spyOn(Asset, "paginate")
      .mockRejectedValue(new Error("db"));
    m.autoSaveAssets.mockRejectedValueOnce(new Error("disk"));

    await relay(2);

    expect(savedIndices()).toEqual([0, 1]);
    expect(paginate).toHaveBeenCalledOnce();
    paginate.mockRestore();
  });

  it("saves nothing for temporary assets or nodes that do not auto-save", async () => {
    await relay(1, { options: { asset_persistence: "temporary" } });
    await relay(1, {}, false);
    expect(m.autoSaveAssets).not.toHaveBeenCalled();
  });
});

describe("terminal job_update", () => {
  const jobFrames = (sent: Frame[]) =>
    sent.filter((f) => f.type === "job_update");

  it("acknowledges an authoritative run before its terminal frame", async () => {
    const { manager, sent } = setup();
    await manager.streamJobMessages(
      activeJob([], { requireTerminalResult: true }),
      Promise.resolve({
        status: "failed" as const,
        error: "nope",
        errorCode: "E",
        validationIssues: [{ node_id: "n" }] as never,
        missingPack: { pack: "p" }
      })
    );

    expect(jobFrames(sent).map((f) => f.status)).toEqual(["running", "failed"]);
    expect(jobFrames(sent)[1]).toMatchObject({
      error: "nope",
      error_code: "E",
      validation_issues: [{ node_id: "n" }],
      missing_pack: { pack: "p" },
      result: { outputs: {} }
    });
  });

  it("replaces a completion without outputs on an authoritative run", async () => {
    const { manager, sent } = setup();
    await manager.streamJobMessages(
      activeJob([{ type: "job_update", status: "completed" }], {
        requireTerminalResult: true
      }),
      completed({ out: [1] })
    );

    expect(jobFrames(sent).map((f) => f.status)).toEqual([
      "running",
      "completed"
    ]);
    expect(jobFrames(sent)[1].result).toEqual({
      outputs: { out: [{ normalized: 1 }] }
    });
  });

  it("does not repeat a kernel terminal frame that carries a result", async () => {
    const { manager, sent } = setup();
    await manager.streamJobMessages(
      activeJob(
        [{ type: "job_update", status: "completed", result: { outputs: {} } }],
        { requireTerminalResult: true }
      ),
      completed({ out: [1] })
    );

    expect(jobFrames(sent).map((f) => f.status)).toEqual([
      "running",
      "completed"
    ]);
    expect(jobFrames(sent)[1].result).toEqual({ outputs: {} });
  });

  it("holds back an app run's kernel terminal frame", async () => {
    const { manager, sent } = setup();
    await manager.streamJobMessages(
      activeJob([{ type: "job_update", status: "failed" }], {
        appRunContext: { userId: "u1", appRunId: "run1" }
      }),
      completed()
    );

    expect(jobFrames(sent).map((f) => f.status)).toEqual([
      "running",
      "completed"
    ]);
  });
});

describe("persisting the terminal status", () => {
  async function persist(
    status: ActiveJob["status"],
    rowStatus = "running",
    over: Partial<ActiveJob> = {}
  ) {
    const active = activeJob([], { status, providerCostTotal: 2, ...over });
    await createRow({ id: active.jobId, user_id: "u1", status: rowStatus });
    const { manager, session } = setup();
    await (manager as any).persistTerminalJobStatus(active, { out: [1] });
    expect(session.logError).not.toHaveBeenCalled();
    return { active, row: (await Job.get<Job>(active.jobId))! };
  }

  it("stores outputs and cost for a completed run", async () => {
    const { row } = await persist("completed");
    expect(row.status).toBe("completed");
    expect(row.cost).toBe(2);
    expect(row.metadata_json?.outputs).toEqual({ out: [1] });
  });

  it("stores the error and captures it for a failed run", async () => {
    const { active, row } = await persist("failed", "running", {
      error: "broke"
    });
    expect(row.status).toBe("failed");
    expect(row.error).toBe("broke");
    expect(m.captureError).toHaveBeenCalledWith("broke", {
      source: "job",
      userId: "u1",
      context: { job_id: active.jobId, workflow_id: "wf" }
    });
  });

  it("marks a cancelled run", async () => {
    const { row } = await persist("cancelled");
    expect(row.status).toBe("cancelled");
    expect(row.cost).toBe(2);
  });

  it("only adds cost to a row already cancelled", async () => {
    const { row } = await persist("completed", "cancelled");
    expect(row.status).toBe("cancelled");
    expect(row.cost).toBe(2);
    expect(row.metadata_json?.outputs).toBeUndefined();
  });

  it("adds cost when a cancel wins the conditional save", async () => {
    const save = vi
      .spyOn(Job.prototype, "saveIfActive")
      .mockImplementationOnce(async function (this: Job) {
        await Job.markCancelledIfActive(this.id, "u1");
        this.status = "cancelled";
        return false;
      });
    const { row } = await persist("failed", "running", { error: "broke" });
    expect(row.status).toBe("cancelled");
    expect(row.cost).toBe(2);
    expect(m.captureError).not.toHaveBeenCalled();
    save.mockRestore();
  });
});

describe("settling an app run", () => {
  const cases = [
    ["failed", "failed"],
    ["cancelled", "cancelled"],
    ["completed", "completed"],
    ["running", "completed"]
  ] as const;

  for (const [status, settledStatus] of cases) {
    it(`settles a ${status} run as ${settledStatus}`, async () => {
      const finish = vi.fn(async () => {});
      const { manager } = setup();
      const settle = (active: ActiveJob) =>
        (manager as any).settleApplicationInvocation(active);

      await settle(
        activeJob([], {
          status,
          finishAppTrace: finish,
          appRunContext: { userId: "u1", appRunId: "run1" }
        })
      );
      const legacy = activeJob([], { status, applicationId: "app1" });
      await settle(legacy);

      expect(finish).toHaveBeenCalledWith(settledStatus, undefined, null);
      expect(m.settleAppRun).toHaveBeenCalledWith(
        "u1",
        "run1",
        expect.objectContaining({ status: settledStatus })
      );
      expect(m.reconcileAppRunCost).toHaveBeenCalledWith("u1", "run1");
      expect(m.settleInvocation).toHaveBeenCalledWith(
        "app1",
        legacy.jobId,
        null,
        settledStatus
      );
    });
  }
});

describe("reconnect without a resilient session", () => {
  const unavailable =
    "Job event replay is unavailable after the execution connection was lost.";

  async function reconnect(row: Record<string, unknown> | null) {
    const jobId = nextId("lost");
    if (row) {
      await createRow({ id: jobId, user_id: "u1", ...row });
    }
    const { manager, sent } = setup();
    await manager.reconnectJob(jobId);
    expect(sent).toHaveLength(1);
    return { frame: sent[0], jobId };
  }

  it("echoes a completed row with the replay note", async () => {
    const { frame } = await reconnect({ status: "completed" });
    expect(frame).toMatchObject({
      status: "completed",
      workflow_id: "wf",
      error: unavailable
    });
  });

  it("echoes a failed row's own error", async () => {
    const { frame } = await reconnect({ status: "failed", error: "broke" });
    expect(frame).toMatchObject({ status: "failed", error: "broke" });
  });

  it("echoes a cancelled row without an error", async () => {
    const { frame } = await reconnect({ status: "cancelled" });
    expect(frame.status).toBe("cancelled");
    expect(frame).not.toHaveProperty("error");
  });

  it("fails a zombie row and persists the failure", async () => {
    const { frame, jobId } = await reconnect({ status: "running" });
    expect(frame).toMatchObject({ status: "failed", error: unavailable });
    expect((await Job.get<Job>(jobId))?.status).toBe("failed");
  });

  it("reports a missing job and another user's job alike", async () => {
    for (const row of [null, { user_id: "u2", status: "running" }]) {
      const { frame, jobId } = await reconnect(row);
      expect(frame).toEqual({
        type: "job_update",
        status: "failed",
        job_id: jobId,
        workflow_id: null,
        error: `Job ${jobId} not found`
      });
    }
  });

  it("resends the statuses of a job still held here", async () => {
    const { manager, sent } = setup();
    const active = activeJob([]);
    manager.registerJob(active.jobId, active);

    await manager.reconnectJob(active.jobId);

    const scope = { job_id: active.jobId, workflow_id: "wf" };
    expect(sent).toEqual([
      { type: "job_update", status: "running", ...scope },
      { type: "node_update", node_id: "n1", ...scope },
      { type: "edge_update", edge_id: "e1", ...scope }
    ]);
  });
});
