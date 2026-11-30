import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  releasedApplicationRelease: vi.fn(),
  ensureDefaultAppInstance: vi.fn(),
  reserveAppRun: vi.fn(),
  getAppRun: vi.fn(),
  getAppInstance: vi.fn(),
  updateAppRunEstimate: vi.fn(),
  claimAppRun: vi.fn(),
  setAppRunInputs: vi.fn(),
  settleAppRun: vi.fn()
}));

vi.mock("@nodetool-ai/models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nodetool-ai/models")>()),
  ...m
}));

import { createEmptyDocument } from "@nodetool-ai/app-runtime";
import { AppRunError } from "@nodetool-ai/models";
import { JobExecutionManager } from "../src/session/job-execution.js";

const op = (over: Record<string, unknown> = {}) => ({
  id: "op1",
  workflowId: "wf1",
  ...over
});

function setup(appSession: unknown = null) {
  const sent: Array<Record<string, any>> = [];
  const logError = vi.fn();
  const session = {
    appSession,
    requireUserId: () => "u1",
    sendDetached: (msg: Record<string, any>) => sent.push(msg),
    logError
  };
  const manager = new JobExecutionManager(session as never, {} as never);
  const admit = (req: Record<string, any>): Promise<boolean> =>
    (manager as any).admitDurableAppRun(req);
  return { admit, sent, logError };
}

const baseRun = (over: Record<string, unknown> = {}) => ({
  id: "run1",
  instance_id: "inst1",
  invocation_id: "job1",
  status: "running",
  operation_id: "op1",
  origin: "public",
  application_id: "app1",
  version: 3,
  snapshot: null,
  ...over
});

const baseInstance = (over: Record<string, unknown> = {}) => ({
  id: "inst1",
  variables: {},
  snapshot: { document: { operations: [op()] } },
  ...over
});

function arrange(run: unknown = baseRun(), instance: unknown = baseInstance()) {
  m.getAppRun.mockResolvedValue(run);
  m.getAppInstance.mockResolvedValue(instance);
  m.claimAppRun.mockResolvedValue(true);
}

const baseReq = (over: Record<string, unknown> = {}) => ({
  job_id: "job1",
  app_run_id: "run1",
  instance_id: "inst1",
  ...over
});

beforeEach(() => {
  vi.resetAllMocks();
});

describe("admitDurableAppRun refusals", () => {
  const refused = (sent: Array<Record<string, any>>) => ({
    code: sent[0]?.error_code,
    error: sent[0]?.error,
    status: sent[0]?.status
  });

  it("refuses when the run or instance is missing", async () => {
    const { admit, sent } = setup();
    arrange(null, baseInstance());
    expect(await admit(baseReq())).toBe(false);
    expect(refused(sent)).toEqual({
      code: "NOT_FOUND",
      error: "App run not found",
      status: "failed"
    });
    expect(m.claimAppRun).not.toHaveBeenCalled();
  });

  it("refuses when no instance id is named", async () => {
    const { admit, sent } = setup();
    arrange();
    expect(await admit(baseReq({ instance_id: undefined }))).toBe(false);
    expect(sent[0].error).toBe("App run not found");
  });

  it("refuses an instance or invocation that does not match the run", async () => {
    const a = setup();
    arrange(baseRun({ instance_id: "other" }));
    expect(await a.admit(baseReq())).toBe(false);
    expect(a.sent[0].error).toBe("App run not found");
    const b = setup();
    arrange(baseRun({ invocation_id: "other" }));
    expect(await b.admit(baseReq())).toBe(false);
    expect(b.sent[0].error).toBe("App run not found");
  });

  it("refuses a run that already finished", async () => {
    const { admit, sent } = setup();
    arrange(baseRun({ status: "completed" }));
    expect(await admit(baseReq())).toBe(false);
    expect(sent[0].error).toBe("App run has already finished");
    expect(sent[0].error_code).toBe("ALREADY_EXISTS");
  });

  it.each([
    ["operation missing", baseInstance({ snapshot: { document: { operations: [] } } }), {}],
    [
      "script operation",
      baseInstance({
        snapshot: {
          document: {
            operations: [op({ target: { kind: "script", scriptId: "s" } })]
          }
        }
      }),
      {}
    ],
    ["request names another operation", baseInstance(), { operation_id: "op2" }]
  ])("refuses when the operation does not match: %s", async (_n, inst, extra) => {
    const { admit, sent } = setup();
    arrange(baseRun(), inst);
    expect(await admit(baseReq(extra))).toBe(false);
    expect(sent[0].error).toBe("Operation does not match this run");
    expect(sent[0].error_code).toBe("INVALID_INPUT");
  });

  it("accepts a request that names the run's own operation", async () => {
    const { admit } = setup();
    arrange();
    expect(await admit(baseReq({ operation_id: "op1" }))).toBe(true);
  });

  it("refuses an operation with no workflow id", async () => {
    const { admit, sent } = setup();
    arrange(
      baseRun(),
      baseInstance({
        snapshot: { document: { operations: [op({ workflowId: "" })] } }
      })
    );
    expect(await admit(baseReq())).toBe(false);
    expect(sent[0].error).toBe("Workflow does not match this run");
  });

  it("refuses a request that names another workflow", async () => {
    const { admit, sent } = setup();
    arrange();
    expect(await admit(baseReq({ workflow_id: "wf2" }))).toBe(false);
    expect(sent[0].error).toBe("Workflow does not match this run");
  });

  it("refuses a non-public run with no frozen workflow", async () => {
    const { admit, sent } = setup();
    arrange(baseRun({ origin: "owner", snapshot: { workflow_graphs: {} } }));
    expect(await admit(baseReq())).toBe(false);
    expect(sent[0].error).toBe("Run has no frozen workflow");
    expect(m.claimAppRun).not.toHaveBeenCalled();
  });

  it("refuses a non-public run that has no snapshot at all", async () => {
    const { admit, sent } = setup();
    arrange(baseRun({ origin: "owner", snapshot: null }));
    expect(await admit(baseReq())).toBe(false);
    expect(sent[0].error).toBe("Run has no frozen workflow");
  });

  it("refuses when another worker already claimed the run", async () => {
    const { admit, sent } = setup();
    arrange();
    m.claimAppRun.mockResolvedValue(false);
    expect(await admit(baseReq())).toBe(false);
    expect(sent[0].error).toBe("App run execution already started");
    expect(sent[0].error_code).toBe("ALREADY_EXISTS");
    expect(m.setAppRunInputs).not.toHaveBeenCalled();
    expect(m.settleAppRun).not.toHaveBeenCalled();
  });
});

describe("admitDurableAppRun admission", () => {
  it("pins the request to the run and claims it for a public run", async () => {
    const { admit } = setup();
    arrange();
    const req: Record<string, any> = baseReq({
      user_id: "spoof",
      params: { a: 1 }
    });
    expect(await admit(req)).toBe(true);
    expect(m.setAppRunInputs).toHaveBeenCalledWith("u1", "run1", { a: 1 });
    expect(m.updateAppRunEstimate).not.toHaveBeenCalled();
    expect(req).toMatchObject({
      job_id: "job1",
      app_run_id: "run1",
      instance_id: "inst1",
      user_id: "u1",
      workflow_id: "wf1",
      application_id: "app1",
      application_version: 3,
      operation_id: "op1"
    });
    expect(req.graph).toBeUndefined();
  });

  it("generates a job id when the request has none, then refuses the mismatch", async () => {
    const { admit, sent } = setup();
    arrange();
    const req: Record<string, any> = baseReq({ job_id: undefined });
    expect(await admit(req)).toBe(false);
    expect(typeof req.job_id).toBe("string");
    expect(sent[0].job_id).toBe(req.job_id);
  });

  it("defaults the stored inputs to an empty object", async () => {
    const { admit } = setup();
    arrange();
    await admit(baseReq());
    expect(m.setAppRunInputs).toHaveBeenCalledWith("u1", "run1", {});
  });

  it("builds the graph from the frozen workflow with input overlays", async () => {
    const { admit } = setup();
    const frozen = {
      nodes: [
        { id: "n1", type: "t", properties: { keep: 1, x: 0 } },
        { id: "n2", type: "t", data: { fromData: 1 } },
        { id: "n3", type: "t" },
        { id: "n4", type: "t", properties: { untouched: true } }
      ],
      edges: []
    };
    arrange(
      baseRun({
        origin: "owner",
        snapshot: { workflow_graphs: { wf1: frozen } }
      }),
      baseInstance({
        variables: {
          __app_inputs: {
            "op1:n1#x": 5,
            "op1:n2#y": 6,
            "op1:n3#z": 7,
            "op1:n1": "no-property",
            "op2:n4#w": "other-operation",
            "garbage": 1,
            "op1:n1#x2": 8
          }
        }
      })
    );
    const req: Record<string, any> = baseReq();
    expect(await admit(req)).toBe(true);
    expect(req.graph.nodes).toEqual([
      { id: "n1", type: "t", properties: { keep: 1, x: 5, x2: 8 } },
      { id: "n2", type: "t", data: { fromData: 1 }, properties: { fromData: 1, y: 6 } },
      { id: "n3", type: "t", properties: { z: 7 } },
      { id: "n4", type: "t", properties: { untouched: true } }
    ]);
    expect(m.updateAppRunEstimate).toHaveBeenCalledWith("u1", "run1", 0);
    expect(m.claimAppRun.mock.invocationCallOrder[0]).toBeGreaterThan(
      m.updateAppRunEstimate.mock.invocationCallOrder[0]
    );
  });

  it("ignores non-record app inputs", async () => {
    const { admit } = setup();
    arrange(
      baseRun({
        origin: "owner",
        snapshot: {
          workflow_graphs: { wf1: { nodes: [{ id: "n1", type: "t" }], edges: [] } }
        }
      }),
      baseInstance({ variables: { __app_inputs: "nope" } })
    );
    const req: Record<string, any> = baseReq();
    expect(await admit(req)).toBe(true);
    expect(req.graph.nodes).toEqual([{ id: "n1", type: "t" }]);
  });
});

describe("admitDurableAppRun failure handling", () => {
  it("settles a claimed run as failed when a later step throws", async () => {
    const { admit, sent, logError } = setup();
    arrange();
    m.setAppRunInputs.mockRejectedValue(new Error("db down"));
    expect(await admit(baseReq())).toBe(false);
    expect(m.settleAppRun).toHaveBeenCalledWith("u1", "run1", {
      status: "failed",
      actualUsd: 0,
      knownLlmUsd: 0,
      error: "db down"
    });
    expect(sent[0]).toMatchObject({
      error: "db down",
      error_code: "INVALID_INPUT"
    });
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it("uses a generic message for a non-Error throw", async () => {
    const { admit, sent } = setup();
    arrange();
    m.setAppRunInputs.mockRejectedValue("boom");
    expect(await admit(baseReq())).toBe(false);
    expect(m.settleAppRun.mock.calls[0][2].error).toBe("App run admission failed");
    expect(sent[0].error).toBe("App run admission failed");
  });

  it("does not settle a run it never claimed", async () => {
    const { admit, sent } = setup();
    m.getAppRun.mockRejectedValue(new Error("lookup failed"));
    expect(await admit(baseReq())).toBe(false);
    expect(m.settleAppRun).not.toHaveBeenCalled();
    expect(sent[0].error).toBe("lookup failed");
  });

  it("maps a budget_exceeded AppRunError to BUDGET_EXCEEDED", async () => {
    const { admit, sent } = setup();
    m.getAppRun.mockRejectedValue(new AppRunError("budget_exceeded", "over"));
    expect(await admit(baseReq())).toBe(false);
    expect(sent[0].error_code).toBe("BUDGET_EXCEEDED");
  });

  it("maps another AppRunError code to INVALID_INPUT", async () => {
    const { admit, sent } = setup();
    m.getAppRun.mockRejectedValue(new AppRunError("not_found", "gone"));
    expect(await admit(baseReq())).toBe(false);
    expect(sent[0].error_code).toBe("INVALID_INPUT");
  });

  it("stays quiet when settling reports not_found, logs other settle errors", async () => {
    const quiet = setup();
    arrange();
    m.setAppRunInputs.mockRejectedValue(new Error("x"));
    m.settleAppRun.mockRejectedValue(new AppRunError("not_found", "gone"));
    await quiet.admit(baseReq());
    expect(quiet.logError).toHaveBeenCalledTimes(1);

    const loud = setup();
    arrange();
    m.setAppRunInputs.mockRejectedValue(new Error("x"));
    m.settleAppRun.mockRejectedValue(new Error("settle down"));
    await loud.admit(baseReq());
    expect(loud.logError).toHaveBeenCalledTimes(2);
    expect(loud.logError.mock.calls[0][0]).toBe(
      "app run admission settlement failed"
    );

    const typed = setup();
    arrange();
    m.setAppRunInputs.mockRejectedValue(new Error("x"));
    m.settleAppRun.mockRejectedValue(new AppRunError("budget_exceeded", "y"));
    await typed.admit(baseReq());
    expect(typed.logError).toHaveBeenCalledTimes(2);
  });
});

describe("admitDurableAppRun app-session reservation", () => {
  const scope = { applicationId: "app1" };
  const release = {
    version: 2,
    document: createEmptyDocument("t"),
    workflows: [
      { workflowId: "wf1", graph: { nodes: [], edges: [] } },
      { workflowId: "wf2", graph: null }
    ]
  };

  it("fails when the release is gone", async () => {
    const { admit, sent } = setup(scope);
    m.releasedApplicationRelease.mockResolvedValue(null);
    const req = { job_id: "job1", application_id: "app1" };
    expect(await admit(req)).toBe(false);
    expect(sent[0]).toMatchObject({
      error: "Application release not found",
      error_code: "INVALID_INPUT"
    });
  });

  it("refuses a denied reservation with BUDGET_EXCEEDED", async () => {
    const { admit, sent } = setup(scope);
    m.releasedApplicationRelease.mockResolvedValue(release);
    m.ensureDefaultAppInstance.mockResolvedValue({ id: "inst1" });
    m.reserveAppRun.mockResolvedValue({ allowed: false, reason: "no budget" });
    const req = { job_id: "job1", application_id: "app1" };
    expect(await admit(req)).toBe(false);
    expect(sent[0]).toMatchObject({
      error: "no budget",
      error_code: "BUDGET_EXCEEDED"
    });
  });

  it("reserves a run for the visitor, then continues through the lookups", async () => {
    const { admit } = setup(scope);
    m.releasedApplicationRelease.mockResolvedValue(release);
    m.ensureDefaultAppInstance.mockResolvedValue({ id: "inst1" });
    m.reserveAppRun.mockResolvedValue({ allowed: true, run: { id: "run1" } });
    arrange(
      baseRun(),
      baseInstance()
    );
    const req: Record<string, any> = {
      job_id: "job1",
      application_id: "app1"
    };
    expect(await admit(req)).toBe(true);
    expect(
      m.ensureDefaultAppInstance.mock.calls[0][0]
    ).toMatchObject({
      userId: "u1",
      applicationId: "app1",
      sourceId: "public:app1:2",
      version: 2,
      name: "Visitor runs"
    });
    expect(
      m.ensureDefaultAppInstance.mock.calls[0][0].snapshot.workflow_graphs
    ).toEqual({ wf1: { nodes: [], edges: [] } });
    expect(m.reserveAppRun.mock.calls[0][0]).toMatchObject({
      instanceId: "inst1",
      invocationId: "job1",
      operationId: "",
      origin: "public",
      requireFiniteBudget: true
    });
    expect(m.getAppRun).toHaveBeenCalledWith("u1", "run1");
    expect(m.getAppInstance).toHaveBeenCalledWith("u1", "inst1");
  });

  it("skips the reservation when the session has no application id", async () => {
    const { admit } = setup(scope);
    arrange();
    expect(await admit(baseReq())).toBe(true);
    expect(m.reserveAppRun).not.toHaveBeenCalled();
  });
});
