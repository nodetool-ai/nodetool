/**
 * The web adapter around the shared runtime core: which operation a run
 * targets, what a collision with a live run does, where an output lands, and
 * what a declared timeout means.
 */
import React from "react";
import { stub } from "../../../../test-utils/doubles";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApplicationDocument } from "@nodetool-ai/app-runtime";

import type { Workflow, NodeMetadata } from "../../../../stores/ApiTypes";

// These tests exercise reducer/transport semantics independently of persistence.
jest.mock("../useAppInstance", () => ({
  useAppInstance: () => ({ enabled: false, visitor: false, account: "1", instance: undefined, attach: () => undefined, flush: async () => undefined, serverFold: (apply: () => void) => apply(), refresh: async () => undefined, loading: false })
}));

const fetchWorkflow = jest.fn();

jest.mock("../../../../contexts/WorkflowManagerContext", () => ({
  useWorkflowManager: <T,>(selector: (s: { fetchWorkflow: unknown }) => T) =>
    selector({ fetchWorkflow })
}));

jest.mock("../../../../stores/WorkflowRunner", () => ({
  getWorkflowRunnerStore: jest.fn()
}));

const subscribers: Array<(message: Record<string, unknown>) => void> = [];
jest.mock("../../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    subscribe: (_id: string, handler: (message: Record<string, unknown>) => void) => {
      subscribers.push(handler);
      return () => {
        const at = subscribers.indexOf(handler);
        if (at >= 0) subscribers.splice(at, 1);
      };
    }
  }
}));

jest.mock("../../../../lib/workflow/browserWorkflowRunner", () => ({
  runBrowserGraphJob: jest.fn(async () => ({ success: true, outputs: {} })),
  browserSupportsSync: () => true
}));

const cancelJob = jest.fn(async (_input: { id: string }) => ({ ok: true }));
const getScript = jest.fn(async (_input: { id: string }) => ({
  id: "script-1",
  name: "Adder",
  document: {
    schemaVersion: 1,
    description: "",
    code: 'await output("sum", inputs.a + 1);',
    inputs: [{ name: "a", type: "int" }],
    outputs: [{ name: "sum", type: "int" }],
    packages: [],
    secrets: [],
    timeoutSeconds: 30,
    tests: []
  }
}));
const getScriptVersion = jest.fn(async (input: {id: string; version: number}) => {
  if (input.version < 1) {
    throw new Error("JS script version not found");
  }
  return getScript(input);
});
jest.mock("../../../../trpc/client", () => ({
  trpcClient: {
    jobs: { cancel: { mutate: (input: { id: string }) => cancelJob(input) } },
    jsScripts: {get: {query: (input: {id: string}) => getScript(input)}, documentVersions: {get: { query: (input: { id: string; version: number }) => getScriptVersion(input) }} }
  }
}));

const runJsScript = jest.fn();
jest.mock("../../../../editor_host/jsScript/runJsScript", () => ({
  runJsScript: (
    id: string,
    inputs: Record<string, unknown>,
    inputStreams?: Record<string, unknown[]>,
    version?: number,
    onLine?: (line: unknown) => void
  ) => runJsScript(id, inputs, inputStreams, version, onLine)
}));

import { getWorkflowRunnerStore } from "../../../../stores/WorkflowRunner";
import { useAppRuntime } from "../useAppRuntime";
import { runBrowserGraphJob } from "../../../../lib/workflow/browserWorkflowRunner";
import useMetadataStore from "../../../../stores/MetadataStore";
import {
  appInstanceId,
  disposeAppRuntimeStore,
  workflowInstanceId
} from "../appRuntimeStore";
import { variableStorageKey } from "../variablePersistence";
import useProviderSignInStore from "../../../../stores/ProviderSignInStore";

interface FakeRunnerState {
  job_id: string | null;
  state: string;
  isBrowserRun: boolean;
  run: jest.Mock;
  cancel: jest.Mock;
  streamInput: jest.Mock;
}

const runners = new Map<string, { getState: () => FakeRunnerState; subscribe: jest.Mock }>();
let jobCounter = 0;

const makeRunner = (id: string) => {
  const state: FakeRunnerState = {
    job_id: null,
    state: "idle",
    isBrowserRun: false,
    run: jest.fn(async () => {
      jobCounter += 1;
      return `job-${id}-${jobCounter}`;
    }),
    cancel: jest.fn(async () => undefined),
    streamInput: jest.fn()
  };
  const store = { getState: () => state, subscribe: jest.fn(() => () => undefined) };
  runners.set(id, store);
  return store;
};

const runnerState = (id: string): FakeRunnerState => runners.get(id)!.getState();

const graph = (nodeId: string, outputId: string) => ({
  nodes: [
    {
      id: nodeId,
      type: "nodetool.input.StringInput",
      data: { name: "prompt", label: "Prompt" }
    },
    {
      id: outputId,
      type: "nodetool.output.StringOutput",
      data: { name: "result", label: "Result" }
    }
  ],
  edges: []
});

const workflowA = stub<Workflow>({
  id: "wf-a",
  name: "A",
  access: "private",
  graph: graph("in1", "out1")
});

const workflowB = stub<Workflow>({
  id: "wf-b",
  name: "B",
  access: "private",
  graph: graph("in2", "out2")
});

const emptyUi = { root: { props: {} }, content: [], zones: {} };

const doc = (over: Partial<ApplicationDocument> = {}): ApplicationDocument => ({
  schemaVersion: 3,
  ui: emptyUi,
  operations: [],
  resources: [],
  variables: [],
  ...over
});

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

const strictWrapper = ({ children }: { children: React.ReactNode }) => (
  <React.StrictMode>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  </React.StrictMode>
);

const renderRuntime = (
  workflow: Workflow | undefined,
  document?: ApplicationDocument,
  application?: { id: string }
) =>
  renderHook(() => useAppRuntime(workflow, false, { document, application }), {
    wrapper
  });

it("gives repeated reactive browser invocations distinct identities", async () => {
  const workflow = { ...workflowA, graph: { ...workflowA.graph!, edges: [
    { id: "edge", source: "in1", sourceHandle: "output", target: "out1", targetHandle: "value" }
  ] } };
  const metadata = jest.spyOn(useMetadataStore.getState(), "getMetadata").mockImplementation(() => stub<NodeMetadata>({ effect: "pure" }));
  const { result } = renderRuntime(workflow, doc({ operations: [
    { id: "main", name: "Run", workflowId: "wf-a", inputs: {}, outputs: {}, policy: "replace" }
  ] }));
  await waitFor(() => expect(result.current.ioFor("main").inputs).toHaveLength(1));
  const trigger = () => act(() => result.current.dispatch({ kind: "run", operationId: "main", from: "op:main/in:in1" }));
  trigger();
  await waitFor(() => expect(runnerState("wf-a").run).toHaveBeenCalledTimes(1));
  const first = runnerState("wf-a").run.mock.results[0].value;
  deliver({ type: "job_update", job_id: await first, status: "completed" });
  jest.mocked(runBrowserGraphJob).mockClear();
  trigger();
  await waitFor(() => expect(runBrowserGraphJob).toHaveBeenCalledTimes(1));
  await act(async () => { await Promise.resolve(); });
  trigger();
  await waitFor(() => expect(runBrowserGraphJob).toHaveBeenCalledTimes(2));
  const ids = jest.mocked(runBrowserGraphJob).mock.calls.map(([options]) => options.jobId);
  expect(new Set(ids).size).toBe(2);
  metadata.mockRestore();
});

/** Deliver a streaming message the way the websocket manager would. */
const deliver = (message: Record<string, unknown>) =>
  act(() => {
    for (const handler of [...subscribers]) handler(message);
  });

beforeEach(() => {
  jobCounter = 0;
  runners.clear();
  subscribers.length = 0;
  cancelJob.mockClear();
  getScript.mockClear();
  getScriptVersion.mockClear();
  runJsScript.mockReset();
  window.localStorage.clear();
  disposeAppRuntimeStore(appInstanceId("application:app-script"));
  disposeAppRuntimeStore(workflowInstanceId("wf-a"));
  disposeAppRuntimeStore(appInstanceId("application:app-1"));
  disposeAppRuntimeStore(appInstanceId("application:app-2"));
  (getWorkflowRunnerStore as jest.Mock).mockImplementation(
    (id: string) => runners.get(id) ?? makeRunner(id)
  );
  fetchWorkflow.mockImplementation(async (id: string) =>
    id === "wf-b" ? workflowB : workflowA
  );
});

describe("useAppRuntime — outputs into variables", () => {
  it("writes a node's streamed output to the variable the operation maps it to", async () => {
    const document = doc({
      operations: [
        {
          id: "main",
          name: "Run",
          workflowId: "wf-a",
          inputs: {},
          outputs: { out1: { to: "variable", variableId: "summary" } },
          policy: "replace"
        }
      ],
      variables: [
        { id: "summary", name: "Summary", scope: "instance", persist: false }
      ]
    });
    const { result } = renderRuntime(workflowA, document);

    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    const jobId = runnerState("wf-a").run.mock.results.length
      ? await runnerState("wf-a").run.mock.results[0].value
      : "";

    deliver({
      type: "output_update",
      job_id: jobId,
      node_id: "out1",
      value: "Hello",
      disposition: "replace"
    });

    await waitFor(() =>
      expect(result.current.store.getState().variables.summary).toBe("Hello")
    );
    // The display slot still gets it — a mapped output lands in both places.
    expect(result.current.store.getState().outputs["main:out1"]?.value).toBe(
      "Hello"
    );
  });
});

describe("useAppRuntime — provider sign-in", () => {
  it("offers the Codex sign-in when a node fails on an expired login", async () => {
    useProviderSignInStore.getState().dismiss();
    const document = doc({
      operations: [
        {
          id: "main",
          name: "Run",
          workflowId: "wf-a",
          inputs: {},
          outputs: {},
          policy: "replace"
        }
      ]
    });
    const { result } = renderRuntime(workflowA, document);
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    const jobId = await runnerState("wf-a").run.mock.results[0].value;

    deliver({
      type: "node_update",
      job_id: jobId,
      node_id: "ag",
      node_name: "Agent",
      node_type: "nodetool.agents.Agent",
      status: "error",
      error: "Codex request failed (401)",
      error_detail: {
        code: "provider_auth",
        provider: "codex",
        secret_key: "CODEX_ACCESS_TOKEN"
      }
    });

    expect(useProviderSignInStore.getState().provider?.label).toBe("ChatGPT");
  });
});

describe("useAppRuntime — variable defaults and persistence", () => {
  it("seeds declared defaults into the instance", () => {
    const document = doc({
      variables: [
        {
          id: "tone",
          name: "Tone",
          default: "warm",
          scope: "instance",
          persist: false
        }
      ]
    });
    const { result } = renderRuntime(workflowA, document);
    expect(result.current.store.getState().variables.tone).toBe("warm");
  });

  it("restores a persisted user-scoped variable over its declared default", () => {
    window.localStorage.setItem(
      variableStorageKey("workflow:wf-a"),
      JSON.stringify({ tone: "cool" })
    );
    const document = doc({
      variables: [
        {
          id: "tone",
          name: "Tone",
          default: "warm",
          scope: "user",
          persist: true
        }
      ]
    });
    const { result } = renderRuntime(workflowA, document);
    expect(result.current.store.getState().variables.tone).toBe("cool");
  });

  it("writes a persisting variable back, and never an instance one", async () => {
    const document = doc({
      variables: [
        { id: "tone", name: "Tone", scope: "user", persist: true },
        { id: "draft", name: "Draft", scope: "instance", persist: false }
      ]
    });
    const { result } = renderRuntime(workflowA, document);

    act(() => {
      result.current.dispatch({
        kind: "setVariable",
        variableId: "tone",
        value: "cool"
      });
      result.current.dispatch({
        kind: "setVariable",
        variableId: "draft",
        value: "scratch"
      });
    });

    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem(variableStorageKey("workflow:wf-a")) ?? "{}"
      );
      expect(stored).toEqual({ tone: "cool" });
    });
  });
});

describe("useAppRuntime — restart", () => {
  it("deletes saved values and seeds the declared defaults again", async () => {
    window.localStorage.setItem(
      variableStorageKey("workflow:wf-a"),
      JSON.stringify({ tone: "cool" })
    );
    const document = doc({
      variables: [
        { id: "tone", name: "Tone", default: "warm", scope: "user", persist: true },
        { id: "draft", name: "Draft", scope: "instance", persist: false }
      ]
    });
    const { result } = renderRuntime(workflowA, document);
    act(() => {
      result.current.dispatch({ kind: "setVariable", variableId: "draft", value: "scratch" });
    });
    act(() => {
      result.current.restart?.();
    });
    const { variables } = result.current.store.getState();
    expect(variables.tone).toBe("warm");
    expect(variables.draft).toBeUndefined();
    await waitFor(() => {
      const stored = JSON.parse(
        window.localStorage.getItem(variableStorageKey("workflow:wf-a")) ?? "{}"
      );
      expect(stored).toEqual({ tone: "warm" });
    });
  });
});

describe("useAppRuntime — run policy", () => {
  const operation = (policy: "replace" | "queue" | "parallel") =>
    doc({
      operations: [
        {
          id: "main",
          name: "Run",
          workflowId: "wf-a",
          inputs: {},
          outputs: {},
          policy
        }
      ]
    });

  it("starts runs after the Strict Mode mount probe", async () => {
    const { result } = renderHook(
      () => useAppRuntime(workflowA, false, { document: operation("replace") }),
      { wrapper: strictWrapper }
    );

    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });

    expect(runnerState("wf-a").run).toHaveBeenCalledTimes(1);
  });

  it("replace cancels the run in flight before starting the next", async () => {
    const { result } = renderRuntime(workflowA, operation("replace"));
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    await waitFor(() => expect(runnerState("wf-a").run).toHaveBeenCalled());
    const first = await runnerState("wf-a").run.mock.results[0].value;
    runnerState("wf-a").job_id = first;

    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });

    expect(runnerState("wf-a").cancel).toHaveBeenCalled();
    expect(
      result.current.store.getState().invocations[first]?.status
    ).toBe("cancelled");
    expect(runnerState("wf-a").run).toHaveBeenCalledTimes(2);
  });

  it("queue waits for the run in flight to settle", async () => {
    const { result } = renderRuntime(workflowA, operation("queue"));
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    await waitFor(() => expect(runnerState("wf-a").run).toHaveBeenCalled());
    const first = await runnerState("wf-a").run.mock.results[0].value;

    act(() => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    // Nothing new started while the first invocation is still live.
    expect(runnerState("wf-a").run).toHaveBeenCalledTimes(1);

    deliver({ type: "job_update", job_id: first, status: "completed" });

    await waitFor(() =>
      expect(runnerState("wf-a").run).toHaveBeenCalledTimes(2)
    );
  });

  it("keeps the result of the run in flight when a second run queues behind it", async () => {
    const { result } = renderRuntime(workflowA, operation("queue"));
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    await waitFor(() => expect(runnerState("wf-a").run).toHaveBeenCalled());
    const first = await runnerState("wf-a").run.mock.results[0].value;

    act(() => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    deliver({
      type: "output_update",
      job_id: first,
      node_id: "out1",
      value: "first result",
      disposition: "replace"
    });

    await waitFor(() =>
      expect(result.current.store.getState().outputs["main:out1"]?.value).toBe(
        "first result"
      )
    );
    deliver({ type: "job_update", job_id: first, status: "completed" });
    await waitFor(() =>
      expect(runnerState("wf-a").run).toHaveBeenCalledTimes(2)
    );
    // The admitted run now owns the slot and its result replaces the first.
    expect(result.current.store.getState().outputs["main:out1"]?.status).toBe(
      "pending"
    );
  });

  it("admits queued actions in FIFO order with captured input values", async () => {
    const queued = operation("queue");
    queued.operations[0].inputs = { in1: { from: "widget" } };
    const { result } = renderRuntime(workflowA, queued);

    act(() => {
      result.current.store.getState().dispatchEvent({
        type: "setInput",
        key: "main:in1",
        value: "first"
      });
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    await waitFor(() => expect(runnerState("wf-a").run).toHaveBeenCalled());
    const first = await runnerState("wf-a").run.mock.results[0].value;

    act(() => {
      result.current.store.getState().dispatchEvent({
        type: "setInput",
        key: "main:in1",
        value: "second"
      });
      result.current.dispatch({ kind: "run", operationId: "main" });
      result.current.store.getState().dispatchEvent({
        type: "setInput",
        key: "main:in1",
        value: "third"
      });
      result.current.dispatch({ kind: "run", operationId: "main" });
    });

    expect(runnerState("wf-a").run).toHaveBeenCalledTimes(1);
    deliver({ type: "job_update", job_id: first, status: "completed" });
    await waitFor(() =>
      expect(runnerState("wf-a").run).toHaveBeenCalledTimes(2)
    );
    expect(runnerState("wf-a").run.mock.calls[1][0]).toEqual({
      prompt: "second"
    });

    const second = await runnerState("wf-a").run.mock.results[1].value;
    deliver({ type: "job_update", job_id: second, status: "completed" });
    await waitFor(() =>
      expect(runnerState("wf-a").run).toHaveBeenCalledTimes(3)
    );
    expect(runnerState("wf-a").run.mock.calls[2][0]).toEqual({
      prompt: "third"
    });
  });

  it("cancels a pending reservation before provider startup completes", async () => {
    const { result } = renderRuntime(workflowA, operation("replace"));
    const resolvers: Array<(jobId: string) => void> = [];
    runnerState("wf-a").run.mockImplementation(
      () => new Promise<string>((resolve) => resolvers.push(resolve))
    );

    act(() => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    await waitFor(() => expect(resolvers).toHaveLength(1));
    const pendingId =
      result.current.store.getState().activeInvocation.main ?? "";
    expect(result.current.store.getState().invocations[pendingId]?.status).toBe(
      "pending"
    );

    act(() => {
      result.current.dispatch({ kind: "cancel", operationId: "main" });
    });
    expect(result.current.store.getState().invocations[pendingId]?.status).toBe(
      "cancelled"
    );

    resolvers[0]?.("job-wf-a-delayed");
    await waitFor(() =>
      expect(cancelJob).toHaveBeenCalledWith({ id: "job-wf-a-delayed" })
    );
    expect(
      result.current.store.getState().invocations["job-wf-a-delayed"]?.status
    ).toBe("cancelled");
  });

  it("parallel starts immediately and asks the server for a concurrent slot", async () => {
    const { result } = renderRuntime(workflowA, operation("parallel"));
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });

    expect(runnerState("wf-a").cancel).not.toHaveBeenCalled();
    expect(runnerState("wf-a").run).toHaveBeenCalledTimes(2);
    // 7th argument is the runner's `concurrent` flag.
    expect(runnerState("wf-a").run.mock.calls[0][6]).toBe(true);
  });
});

describe("useAppRuntime — timeoutMs", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const timedDoc = doc({
    operations: [
      {
        id: "main",
        name: "Summarize",
        workflowId: "wf-a",
        inputs: {},
        outputs: {},
        policy: "replace",
        timeoutMs: 5_000
      }
    ]
  });

  it("fails the invocation once the declared timeout elapses", async () => {
    const { result } = renderRuntime(workflowA, timedDoc);
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    const jobId = await runnerState("wf-a").run.mock.results[0].value;

    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });

    const invocation = result.current.store.getState().invocations[jobId];
    expect(invocation?.status).toBe("failed");
    expect(invocation?.error).toMatch(/timed out after 5000 ms/);
  });

  it("does not fail a run that finished before the timeout", async () => {
    const { result } = renderRuntime(workflowA, timedDoc);
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    const jobId = await runnerState("wf-a").run.mock.results[0].value;

    deliver({ type: "job_update", job_id: jobId, status: "completed" });
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });

    const invocation = result.current.store.getState().invocations[jobId];
    expect(invocation?.status).toBe("completed");
    expect(invocation?.error).toBeUndefined();
  });
});

describe("useAppRuntime — multiple operations", () => {
  const twoOperations = doc({
    operations: [
      {
        id: "main",
        name: "Draft",
        workflowId: "wf-a",
        inputs: {},
        outputs: {},
        policy: "replace"
      },
      {
        id: "publish",
        name: "Publish",
        workflowId: "wf-b",
        inputs: {},
        outputs: {},
        policy: "replace"
      }
    ]
  });

  it("runs the named operation's own workflow, not operation 0's", async () => {
    const { result } = renderRuntime(workflowA, twoOperations);
    // The second operation's workflow is fetched; wait for its graph to land.
    await waitFor(() =>
      expect(
        result.current.scope.operations.find((o) => o.operationId === "publish")
          ?.nodeIds
      ).toHaveLength(2)
    );

    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "publish" });
    });

    await waitFor(() => expect(runnerState("wf-b").run).toHaveBeenCalled());
    expect(runnerState("wf-a").run).not.toHaveBeenCalled();
    expect(runnerState("wf-b").run.mock.calls[0][1]).toMatchObject({
      id: "wf-b"
    });
  });

  it("covers every operation in the binding scope", async () => {
    const { result } = renderRuntime(workflowA, twoOperations);
    await waitFor(() =>
      expect(result.current.scope.operations).toHaveLength(2)
    );
    expect(
      result.current.scope.operations.map((o) => o.operationId).sort()
    ).toEqual(["main", "publish"]);
  });

  it("reads a node property from the binding's own operation when node ids repeat", async () => {
    const sharedNode = (model: string) => ({
      nodes: [
        { id: "bg", type: "nodetool.image.RemoveBackground", data: { model } }
      ],
      edges: []
    });
    fetchWorkflow.mockImplementation(async (id: string) =>
      id === "wf-b"
        ? { ...workflowB, graph: sharedNode("backdrop-model") }
        : { ...workflowA, graph: sharedNode("cutout-model") }
    );
    const { result } = renderRuntime(
      { ...workflowA, graph: sharedNode("cutout-model") },
      twoOperations
    );
    await waitFor(() =>
      expect(
        result.current.scope.operations.find((o) => o.operationId === "publish")
          ?.nodeIds
      ).toHaveLength(1)
    );

    expect(result.current.getNodeProperty("bg", "model", "publish")).toBe(
      "backdrop-model"
    );
    expect(result.current.getNodeProperty("bg", "model", "main")).toBe(
      "cutout-model"
    );
  });

  it("refuses a run naming an operation the app does not have", async () => {
    const { result } = renderRuntime(workflowA, twoOperations);
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "ghost" });
    });

    expect(runnerState("wf-a").run).not.toHaveBeenCalled();
    const failed = Object.values(result.current.store.getState().invocations);
    expect(failed).toHaveLength(1);
    expect(failed[0].status).toBe("failed");
    expect(failed[0].error).toMatch(/no operation "ghost"/);
  });
});

describe("useAppRuntime — instance identity", () => {
  const document = doc({
    variables: [{ id: "tone", name: "Tone", scope: "instance", persist: false }]
  });

  it("gives two applications over the same workflow their own state", () => {
    const one = renderRuntime(workflowA, document, { id: "app-1" });
    const two = renderRuntime(workflowA, document, { id: "app-2" });

    act(() => {
      one.result.current.dispatch({
        kind: "setVariable",
        variableId: "tone",
        value: "warm"
      });
    });

    expect(one.result.current.store).not.toBe(two.result.current.store);
    expect(two.result.current.store.getState().variables.tone).toBeUndefined();
  });

  it("keeps one application's state across a remount", () => {
    const first = renderRuntime(workflowA, document, { id: "app-1" });
    act(() => {
      first.result.current.dispatch({
        kind: "setVariable",
        variableId: "tone",
        value: "warm"
      });
    });
    first.unmount();

    const again = renderRuntime(workflowA, document, { id: "app-1" });
    expect(again.result.current.store.getState().variables.tone).toBe("warm");
  });
});

describe("useAppRuntime — messages that arrive before a job id", () => {
  const parallelPair = doc({
    operations: [
      {
        id: "main",
        name: "Draft",
        workflowId: "wf-a",
        inputs: {},
        outputs: {},
        policy: "parallel"
      },
      {
        id: "second",
        name: "Draft again",
        workflowId: "wf-a",
        inputs: {},
        outputs: {},
        policy: "parallel"
      }
    ]
  });

  it("replays each pending start only its own buffered messages", async () => {
    const { result } = renderRuntime(workflowA, parallelPair);
    const resolvers: Array<(jobId: string) => void> = [];
    runnerState("wf-a").run.mockImplementation(
      () => new Promise<string>((resolve) => resolvers.push(resolve))
    );

    act(() => {
      result.current.dispatch({ kind: "run", operationId: "main" });
      result.current.dispatch({ kind: "run", operationId: "second" });
    });
    await waitFor(() => expect(resolvers).toHaveLength(2));

    // Both runs stream before either has reported its job id.
    deliver({
      type: "output_update",
      job_id: "job-main",
      node_id: "out1",
      value: "first",
      disposition: "replace"
    });
    deliver({
      type: "output_update",
      job_id: "job-second",
      node_id: "out1",
      value: "second",
      disposition: "replace"
    });

    await act(async () => {
      resolvers[0]("job-main");
      resolvers[1]("job-second");
    });

    const outputs = result.current.store.getState().outputs;
    expect(outputs["main:out1"]?.value).toBe("first");
    expect(outputs["second:out1"]?.value).toBe("second");
  });

  it("keeps a sibling's buffer when one start fails", async () => {
    const { result } = renderRuntime(workflowA, parallelPair);
    const resolvers: Array<{
      resolve: (jobId: string) => void;
      reject: (error: Error) => void;
    }> = [];
    runnerState("wf-a").run.mockImplementation(
      () =>
        new Promise<string>((resolve, reject) => {
          resolvers.push({ resolve, reject });
        })
    );

    act(() => {
      result.current.dispatch({ kind: "run", operationId: "main" });
      result.current.dispatch({ kind: "run", operationId: "second" });
    });
    await waitFor(() => expect(resolvers).toHaveLength(2));

    deliver({
      type: "output_update",
      job_id: "job-second",
      node_id: "out1",
      value: "second",
      disposition: "replace"
    });

    await act(async () => {
      resolvers[0].reject(new Error("no capacity"));
    });
    await act(async () => {
      resolvers[1].resolve("job-second");
    });

    expect(result.current.store.getState().outputs["second:out1"]?.value).toBe(
      "second"
    );
  });
});

describe("useAppRuntime — design canvas", () => {
  it("keeps its store when the document identity changes", () => {
    const { result, rerender } = renderHook(
      ({ document }: { document: ApplicationDocument }) =>
        useAppRuntime(workflowA, true, { document }),
      { wrapper, initialProps: { document: doc() } }
    );
    const store = result.current.store;
    act(() => {
      store
        .getState()
        .dispatchEvent({ type: "setView", key: "Slider-1:value", value: 7 });
    });

    rerender({ document: doc() });

    expect(result.current.store).toBe(store);
    expect(result.current.store.getState().view["Slider-1:value"]).toBe(7);
  });
});

describe("useAppRuntime — queued runs", () => {
  const queued = doc({
    operations: [
      {
        id: "main",
        name: "Run",
        workflowId: "wf-a",
        inputs: {},
        outputs: {},
        policy: "queue"
      }
    ]
  });

  it("drops the wait when the app unmounts before the predecessor settles", async () => {
    const { result, unmount } = renderRuntime(workflowA, queued);
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    await waitFor(() => expect(runnerState("wf-a").run).toHaveBeenCalled());
    const first = await runnerState("wf-a").run.mock.results[0].value;

    act(() => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    expect(runnerState("wf-a").run).toHaveBeenCalledTimes(1);

    const store = result.current.store;
    unmount();
    await act(async () => {
      store.getState().dispatchEvent({
        type: "invocationStatus",
        invocationId: first,
        status: "completed"
      });
    });

    expect(runnerState("wf-a").run).toHaveBeenCalledTimes(1);
  });
});

describe("useAppRuntime — activity", () => {
  it("records what a streaming agent run reports it is doing", async () => {
    const { result } = renderRuntime(workflowA, doc());
    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });
    const jobId = await runnerState("wf-a").run.mock.results[0].value;

    deliver({
      type: "tool_call_update",
      job_id: jobId,
      name: "search",
      message: "Searching the web"
    });

    await waitFor(() =>
      expect(result.current.store.getState().activity[jobId]).toBe(
        "Searching the web"
      )
    );
  });
});

describe("useAppRuntime — script operations", () => {
  const scriptDoc = () =>
    doc({
      operations: [
        {
          id: "main",
          name: "Add one",
          workflowId: "",
          target: { kind: "script", scriptId: "script-1", scriptVersion: 1 },
          inputs: {},
          outputs: { sum: { to: "variable", variableId: "total" } },
          policy: "replace"
        }
      ],
      variables: [
        { id: "total", name: "Total", scope: "instance", persist: false }
      ]
    });

  const renderScriptApp = (scriptVersion = 1, scriptId = "script-1") =>
    renderHook(
      () =>
        useAppRuntime(workflowA, false, {
          document: {...scriptDoc(), operations: scriptDoc().operations.map(operation => ({...operation, target: {kind: "script", scriptId, scriptVersion}}))},
          application: { id: "app-script" }
        }),
      { wrapper }
    );

  it("uses a bundled script and its runner without fetching an installed document", async () => {
    const bundled = (await getScript({ id: "bundle-adder" })).document;
    getScript.mockClear();
    const bundledRunner = jest.fn(async () => ({
      ok: true, outputs: { sum: 4 }, streamed: [], logs: [], duration_ms: 3
    }));
    const { result } = renderHook(() => useAppRuntime(workflowA, false, {
      document: scriptDoc(),
      scriptOverrides: { "script-1": { ...bundled, schemaVersion: 1 } },
      scriptRunner: bundledRunner
    }), { wrapper });
    await waitFor(() => expect(result.current.ioFor("main").inputs).toHaveLength(1));
    await act(async () => {
      result.current.write({ kind: "input", operationId: "main", nodeId: "a" }, 3);
      await result.current.dispatch({ kind: "run", operationId: "main" });
    });
    expect(getScript).not.toHaveBeenCalled();
    expect(bundledRunner).toHaveBeenCalledWith("script-1", { a: 3 }, undefined, 1, expect.any(Function), undefined);
    expect(runJsScript).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.store.getState().variables.total).toBe(4));
  });

  it("runs a script whose optional image port is left empty", async () => {
    const bundled = (await getScript({ id: "bundle-adder" })).document;
    const bundledRunner = jest.fn(async () => ({
      ok: true, outputs: { sum: 4 }, streamed: [], logs: [], duration_ms: 3
    }));
    const { result } = renderHook(() => useAppRuntime(workflowA, false, {
      document: scriptDoc(),
      scriptOverrides: {
        "script-1": {
          ...bundled,
          schemaVersion: 1,
          inputs: [...bundled.inputs, { name: "reference", type: "image" }]
        }
      },
      scriptRunner: bundledRunner
    }), { wrapper });
    await waitFor(() => expect(result.current.ioFor("main").inputs).toHaveLength(2));
    await act(async () => {
      result.current.write({ kind: "input", operationId: "main", nodeId: "a" }, 3);
      await result.current.dispatch({ kind: "run", operationId: "main" });
    });
    expect(bundledRunner).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.store.getState().variables.total).toBe(4));
  });

  it("folds an agent's streamed lines while the script runs, then settles once", async () => {
    let release: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      release = resolve;
    });
    runJsScript.mockImplementation(
      async (
        _id: string,
        _inputs: unknown,
        _streams: unknown,
        _version: unknown,
        onLine?: (line: unknown) => void
      ) => {
        onLine?.({ type: "message", message: { type: "chunk", node_id: "agent", content: "Reading.", content_type: "text" } });
        onLine?.({ type: "message", message: { type: "tool_call_update", node_id: "agent", tool_call_id: "c1", name: "get_storyboard", args: {}, message: "Reading the board" } });
        onLine?.({ type: "emit", name: "sum", value: 1 });
        await settled;
        return { ok: true, outputs: {}, streamed: [{ name: "sum", value: 1 }], logs: [], duration_ms: 3 };
      }
    );
    const { result } = renderScriptApp();
    await waitFor(() => expect(result.current.ioFor("main").inputs).toHaveLength(1));

    await act(async () => {
      void result.current.dispatch({ kind: "run", operationId: "main" });
    });
    const state = () => result.current.store.getState();
    const jobId = () => state().activeInvocation.main;
    await waitFor(() =>
      expect(state().transcripts[jobId()]).toEqual([
        { kind: "text", text: "Reading.", source: "agent" },
        expect.objectContaining({ kind: "tool", id: "c1", label: "Reading the board", status: "running" })
      ])
    );
    expect(state().variables.total).toBe(1);
    expect(state().invocations[jobId()].status).not.toBe("completed");

    await act(async () => {
      release();
    });
    await waitFor(() => expect(state().invocations[jobId()].status).toBe("completed"));
    // The streamed emit is not replayed from the result, which would append it twice.
    expect(state().variables.total).toBe(1);
  });

  it("derives the bindable surface from the script's declared ports", async () => {
    const { result } = renderScriptApp();

    await waitFor(() =>
      expect(result.current.ioFor("main").inputs).toEqual([
        expect.objectContaining({ nodeId: "a", name: "a", kind: "integer" })
      ])
    );
    expect(result.current.ioFor("main").outputs).toEqual([
      expect.objectContaining({ nodeId: "sum", name: "sum" })
    ]);
  });

  it("retains a persistent checkpoint when refresh fails and reloads it", async () => {
    runJsScript.mockRejectedValue(new Error("Storyboard revision conflict"));
    const document = scriptDoc();
    document.variables = [{id: "total", name: "Checkpoint", scope: "user", persist: true}];
    window.localStorage.setItem(variableStorageKey("application:app-checkpoint"), JSON.stringify({total: 42}));
    const render = () => renderHook(() => useAppRuntime(workflowA, false, {document, application: {id: "app-checkpoint"}}), {wrapper});
    const app = render();
    await waitFor(() => expect(app.result.current.ioFor("main").outputs).toHaveLength(1));
    await act(async () => {app.result.current.dispatch({kind: "run", operationId: "main"});});
    await waitFor(() => expect(Object.values(app.result.current.store.getState().invocations).some(invocation => invocation.status === "failed")).toBe(true));
    expect(app.result.current.store.getState().variables.total).toBe(42);
    expect(JSON.parse(window.localStorage.getItem(variableStorageKey("application:app-checkpoint")) ?? "{}")).toEqual({total: 42});
    app.unmount();
    disposeAppRuntimeStore(appInstanceId("app-checkpoint"));
    const resumed = render();
    expect(resumed.result.current.store.getState().variables.total).toBe(42);
  });

  it("runs the script and folds its result the way a workflow run folds", async () => {
    runJsScript.mockResolvedValue({
      ok: true,
      outputs: { sum: 4 },
      streamed: [],
      logs: [],
      duration_ms: 3
    });
    const { result } = renderScriptApp();
    await waitFor(() =>
      expect(result.current.ioFor("main").inputs).toHaveLength(1)
    );

    await act(async () => {
      result.current.write({ kind: "input", operationId: "main", nodeId: "a" }, 3);
    });
    await act(async () => {
      await result.current.dispatch({ kind: "run", operationId: "main" });
    });

    expect(getScript).toHaveBeenCalledWith({id: "script-1", version: 1});
    // Ports are the wire names, so the mapped value arrives keyed by port name.
    expect(runJsScript).toHaveBeenCalledWith("script-1", { a: 3 }, undefined, 1, expect.any(Function));
    // No graph was submitted: a script run never touches a workflow runner.
    expect(runnerState("wf-a").run).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(result.current.store.getState().variables.total).toBe(4)
    );
  });

  it("does not query an unselected script target while authoring", async () => {
    const {result} = renderScriptApp(0, "");
    await act(async () => { await Promise.resolve(); });
    expect(result.current.ioFor("main").inputs).toEqual([]);
    expect(getScript).not.toHaveBeenCalled();
  });

  it("never falls back to the live head for a malformed negative version", async () => {
    const {result} = renderScriptApp(-1);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await result.current.dispatch({kind: "run", operationId: "main"}); });
    expect(getScriptVersion).toHaveBeenCalledWith({id: "script-1", version: -1});
    expect(getScript).not.toHaveBeenCalled();
    expect(runJsScript).not.toHaveBeenCalled();
  });

  it("keeps unpinned version-zero draft operations on the saved head", async () => {
    runJsScript.mockResolvedValue({ok: true, outputs: {sum: 4}, streamed: [], logs: [], duration_ms: 1});
    const {result} = renderScriptApp(0);
    await waitFor(() => expect(result.current.ioFor("main").inputs).toHaveLength(1));
    await act(async () => { await result.current.dispatch({kind: "run", operationId: "main"}); });
    expect(getScript).toHaveBeenCalledWith({id: "script-1"});
    expect(runJsScript).toHaveBeenCalledWith("script-1", {}, undefined, undefined, expect.any(Function));
  });

  it("reports a failed script run as a failed invocation", async () => {
    runJsScript.mockResolvedValue({
      ok: false,
      logs: [],
      error: "ReferenceError: nope",
      duration_ms: 1
    });
    const { result } = renderScriptApp();
    await waitFor(() =>
      expect(result.current.ioFor("main").outputs).toHaveLength(1)
    );

    await act(async () => {
      await result.current.dispatch({ kind: "run", operationId: "main" });
    });

    await waitFor(() => {
      const state = result.current.store.getState();
      const invocation = Object.values(state.invocations)[0];
      expect(invocation?.status).toBe("failed");
      expect(invocation?.error).toBe("ReferenceError: nope");
    });
  });
});

describe("useAppRuntime — required models", () => {
  it("stops a run with an unset model and names the widget to fill", async () => {
    const workflow = {
      ...workflowA,
      graph: {
        nodes: [
          { id: "in-model", type: "nodetool.input.LanguageModelInput", data: { name: "model" } }
        ],
        edges: []
      }
    } as typeof workflowA;
    const document = doc({
      ui: {
        root: { props: {} },
        content: [
          { type: "ModelSelect", props: { id: "picker", label: "Finishing model", binding: "var:finishModel" } }
        ],
        zones: {}
      },
      operations: [
        {
          id: "main",
          name: "Suggest",
          workflowId: "wf-a",
          inputs: { "in-model": { from: "variable", variableId: "finishModel" } },
          outputs: {},
          policy: "replace"
        }
      ],
      variables: [
        {
          id: "finishModel",
          name: "Model",
          scope: "instance",
          persist: false,
          default: { type: "language_model", provider: "", id: "", name: "" }
        }
      ]
    });
    const { result } = renderRuntime(workflow, document);

    await act(async () => {
      result.current.dispatch({ kind: "run", operationId: "main" });
    });

    await waitFor(() => {
      const [invocation] = Object.values(result.current.store.getState().invocations);
      expect(invocation?.error).toBe('Choose a model in "Finishing model" before you run this operation.');
    });
    expect(runnerState("wf-a").run).not.toHaveBeenCalled();
  });
});
